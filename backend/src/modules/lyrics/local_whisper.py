import argparse
import json
import os
import sys
import threading
import time
from pathlib import Path

_MODEL_CACHE = {}


def _emit_progress(percent: int, stage: str = "transcribing") -> None:
    try:
        sys.stderr.write(
            json.dumps(
                {
                    "type": "progress",
                    "percent": max(0, min(100, int(percent))),
                    "stage": stage,
                }
            )
            + "\n"
        )
        sys.stderr.flush()
    except Exception:
        pass


class _StageHeartbeat:
    """Keeps CPU transcription feedback fluid during heavy windows without overtaking completion."""

    def __init__(self, start_pct: int, cap_pct: int, interval_s: float, stage: str) -> None:
        self.pct = start_pct
        self.cap_pct = cap_pct
        self.interval_s = interval_s
        self.stage = stage
        self._stop = threading.Event()
        self._lock = threading.Lock()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def start(self) -> None:
        _emit_progress(self.pct, self.stage)
        self._thread.start()

    def advance(self, next_pct: int, next_cap: int | None = None, stage: str | None = None) -> None:
        with self._lock:
            if stage is not None:
                self.stage = stage
            if next_cap is not None:
                self.cap_pct = next_cap
            if next_pct > self.pct:
                self.pct = next_pct
            current_pct = self.pct
            current_stage = self.stage
        _emit_progress(current_pct, current_stage)

    def stop(self) -> None:
        self._stop.set()
        self._thread.join(timeout=0.4)

    def _run(self) -> None:
        while not self._stop.wait(self.interval_s):
            emit_val = None
            emit_stage = self.stage
            with self._lock:
                if self.pct < self.cap_pct:
                    self.pct += 1
                    emit_val = self.pct
                    emit_stage = self.stage
            if emit_val is not None:
                _emit_progress(emit_val, emit_stage)


def _load_whisper(torch, whisper, model_name: str, device: str, download_root: str | None):
    key = (model_name, device, download_root or "")
    model = _MODEL_CACHE.get(key)
    if model is not None:
        _emit_progress(10, "loading_model")
        return model

    hb = _StageHeartbeat(start_pct=4, cap_pct=11, interval_s=1.2, stage="loading_model")
    hb.start()
    try:
        # Evict old cached model on swap to keep laptop RAM bounded
        _MODEL_CACHE.clear()
        model = whisper.load_model(model_name, device=device, download_root=download_root)
        _MODEL_CACHE[key] = model
        return model
    finally:
        hb.stop()


def _transcribe_one(
    torch,
    whisper,
    audio_path: str,
    model_name: str,
    language: str,
    requested_device: str,
    models_dir: str,
) -> dict:
    audio_file = Path(audio_path)
    if not audio_file.is_file():
        raise FileNotFoundError("Audio file not found.")

    device = (requested_device or "").strip().lower()
    if not device or device == "auto":
        device = "cuda" if torch.cuda.is_available() else "cpu"

    if device == "cpu":
        # Physical core count avoids hyperthread lock contention in PyTorch CPU matmuls
        logical = os.cpu_count() or 4
        physical_est = max(2, logical // 2) if logical >= 4 else logical
        torch.set_num_threads(min(6, physical_est))

    download_root = (models_dir or "").strip() or os.environ.get("LOCAL_WHISPER_MODELS_DIR", "").strip() or None
    resolved_model = (model_name or "").strip() or "small"
    model = _load_whisper(torch, whisper, resolved_model, device, download_root)

    _emit_progress(12, "preparing_audio")
    audio_pcm = whisper.load_audio(str(audio_file))

    lang = (language or "").strip().lower()
    if not (lang and lang.isalpha() and 2 <= len(lang) <= 3):
        hb_lang = _StageHeartbeat(start_pct=14, cap_pct=19, interval_s=1.2, stage="detecting_language")
        hb_lang.start()
        try:
            mel = whisper.log_mel_spectrogram(whisper.pad_or_trim(audio_pcm), n_mels=model.dims.n_mels).to(model.device)
            _, probs = model.detect_language(mel)
            detected = max(probs, key=probs.get)
            if isinstance(detected, str) and 2 <= len(detected) <= 3:
                lang = detected.lower()
        except Exception:
            lang = ""
        finally:
            hb_lang.stop()

    transcribe_kwargs = {
        "task": "transcribe",
        "word_timestamps": True,
        "fp16": device == "cuda",
        "temperature": 0.0,
        "compression_ratio_threshold": 2.8,
        "condition_on_previous_text": False,
        "verbose": False,
    }
    if device == "cpu":
        transcribe_kwargs["beam_size"] = 1
        transcribe_kwargs["best_of"] = 1
    if lang and lang.isalpha() and 2 <= len(lang) <= 3:
        transcribe_kwargs["language"] = lang

    hb = _StageHeartbeat(start_pct=20, cap_pct=93, interval_s=2.0, stage="transcribing")
    hb.start()

    import tqdm as tqdm_mod
    orig_tqdm = tqdm_mod.tqdm
    devnull = open(os.devnull, "w", encoding="utf-8")

    class ProgressTqdm(orig_tqdm):
        def __init__(self, *args, **kwargs):
            kwargs["file"] = devnull
            super().__init__(*args, **kwargs)

        def update(self, n=1):
            super().update(n)
            total = getattr(self, "total", None) or 0
            if total > 0:
                ratio = min(1.0, max(0.0, self.n / total))
                pct = 20 + int(ratio * 75)
                next_cap = min(94, pct + 12)
                hb.advance(pct, next_cap=next_cap, stage="transcribing")

    tqdm_mod.tqdm = ProgressTqdm
    try:
        result = model.transcribe(audio_pcm, **transcribe_kwargs)
    finally:
        tqdm_mod.tqdm = orig_tqdm
        hb.stop()
        try:
            devnull.close()
        except Exception:
            pass

    _emit_progress(97, "aligning")
    segments_out = []
    words_out = []
    for seg in result.get("segments") or []:
        try:
            s_start = float(seg.get("start", 0.0))
            s_end = float(seg.get("end", 0.0))
            s_text = str(seg.get("text", "")).strip()
        except (TypeError, ValueError):
            continue
        if not s_text or s_end <= s_start:
            continue
        segments_out.append({
            "start": s_start,
            "end": s_end,
            "text": s_text,
        })
        for w in seg.get("words") or []:
            try:
                w_text = str(w.get("word", "")).strip()
                w_start = float(w.get("start", 0.0))
                w_end = float(w.get("end", 0.0))
            except (TypeError, ValueError):
                continue
            if not w_text:
                continue
            if w_end <= w_start:
                w_end = min(s_end, w_start + 0.02)
            if w_end > w_start:
                words_out.append({
                    "word": w_text,
                    "start": w_start,
                    "end": w_end,
                })

    _emit_progress(100, "complete")
    return {
        "language": lang or result.get("language"),
        "segments": segments_out,
        "words": words_out,
    }


def _run_worker(torch, whisper) -> int:
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = ""
        try:
            req = json.loads(line)
            req_id = str(req.get("id", ""))
            result = _transcribe_one(
                torch,
                whisper,
                audio_path=str(req.get("audioPath", "")),
                model_name=str(req.get("model", "small")),
                language=str(req.get("language", "")),
                requested_device=str(req.get("device", "auto")),
                models_dir=str(req.get("modelsDir", "")),
            )
            sys.stdout.write(json.dumps({"id": req_id, "ok": True, "result": result}, ensure_ascii=False) + "\n")
            sys.stdout.flush()
        except Exception as exc:
            sys.stdout.write(json.dumps({"id": req_id, "ok": False, "error": str(exc)}, ensure_ascii=False) + "\n")
            sys.stdout.flush()
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Songwrap local Whisper transcription worker")
    parser.add_argument("audio_path", nargs="?", default="", help="Path to audio file")
    parser.add_argument("--worker", action="store_true", help="Keep model warm and process JSONL requests on stdin")
    parser.add_argument("--model", default="small", help="Whisper model name or .pt path")
    parser.add_argument("--language", default="", help="Optional ISO language code")
    parser.add_argument("--device", default="auto", help="auto, cpu, or cuda")
    parser.add_argument("--models-dir", default="", help="Optional Whisper model cache directory")
    args = parser.parse_args()

    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    try:
        import torch
        import whisper
    except Exception as exc:
        print(json.dumps({"error": f"Failed to import local whisper environment: {exc}"}), file=sys.stderr)
        return 3

    if args.worker:
        return _run_worker(torch, whisper)

    if not args.audio_path:
        print(json.dumps({"error": "Audio path or --worker flag is required."}), file=sys.stderr)
        return 2

    try:
        payload = _transcribe_one(
            torch,
            whisper,
            audio_path=args.audio_path,
            model_name=args.model,
            language=args.language,
            requested_device=args.device,
            models_dir=args.models_dir,
        )
        print(json.dumps(payload, ensure_ascii=False))
        return 0
    except FileNotFoundError as exc:
        print(json.dumps({"error": str(exc)}), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
