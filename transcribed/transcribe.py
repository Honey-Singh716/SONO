
import whisper
import json
from pathlib import Path


# Audio file and Whisper model
AUDIO_FILE = Path("your_audio.mp3")
MODEL = "small"


# Check audio file
if not AUDIO_FILE.exists():
    raise FileNotFoundError("Audio file not found.")


# Load Whisper model
print("Loading Whisper model...")
model = whisper.load_model(MODEL)


# Transcribe audio
print("Transcribing audio...")

result = model.transcribe(
    str(AUDIO_FILE),
    task="transcribe",
    word_timestamps=True,
    fp16=False,
    verbose=False
)


# Convert seconds into LRC timestamp format
def format_timestamp(seconds):
    total_cs = round(seconds * 100)

    minutes, remaining = divmod(total_cs, 6000)
    seconds, centiseconds = divmod(remaining, 100)

    return f"[{minutes:02d}:{seconds:02d}.{centiseconds:02d}]"


# Generate timestamped lines
lrc_lines = []

for segment in result["segments"]:
    timestamp = format_timestamp(segment["start"])
    text = segment["text"].strip()

    if text:
        lrc_lines.append(f"{timestamp}{text}")


# Combine all lines
lrc_output = "\n".join(lrc_lines)


# Save LRC file
Path("lyrics.lrc").write_text(
    lrc_output,
    encoding="utf-8"
)


# Save JSON with word-level timestamps
Path("transcription.json").write_text(
    json.dumps(result, ensure_ascii=False, indent=2),
    encoding="utf-8"
)


# Completion message
print("\nTranscription completed!")
print("Generated: lyrics.lrc")
print("Generated: transcription.json")
