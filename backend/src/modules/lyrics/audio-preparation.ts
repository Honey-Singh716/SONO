import { assertSafeExternalTarget } from '../../security/ssrf.ts';
import { inspectAudio } from '../../security/uploadValidation.ts';

export { inspectAudio } from '../../security/uploadValidation.ts';
export type LicensedAudioProvider = 'archive' | 'jamendo';

export interface PreparedAudio {
  audio: Buffer;
  contentType: string;
  filename: string;
}

export function downloadLicensedAudio(
  provider: LicensedAudioProvider,
  rawUrl: string,
  maxBytes: number,
  title: string,
): Promise<PreparedAudio> {
  const allowedDomain = provider === 'archive' ? 'archive.org' : 'jamendo.com';
  return downloadAudioFromUrl(rawUrl, [allowedDomain], maxBytes, title);
}

export function downloadLocalTranscriptionAudio(
  rawUrl: string,
  maxBytes: number,
  title: string,
): Promise<PreparedAudio> {
  return downloadAudioFromUrl(rawUrl, undefined, maxBytes, title);
}

async function downloadAudioFromUrl(
  rawUrl: string,
  allowedDomains: string[] | undefined,
  maxBytes: number,
  title: string,
): Promise<PreparedAudio> {
  let url = await assertSafeExternalTarget(rawUrl, allowedDomains);

  for (let redirects = 0; redirects <= 4; redirects += 1) {
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
      headers: { Accept: 'audio/*, application/octet-stream' },
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location || redirects === 4) throw new Error('Audio source redirected too many times.');
      url = await assertSafeExternalTarget(new URL(location, url).toString(), allowedDomains);
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`Audio source failed (${response.status}).`);
    }
    const declaredLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await response.body.cancel();
      throw new Error(`Audio exceeds the ${maxBytes}-byte transcription limit.`);
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new Error(`Audio exceeds the ${maxBytes}-byte transcription limit.`);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const audio = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), total);
    const format = inspectAudio(audio);
    if (!format) throw new Error('The source did not return a supported audio file.');
    const baseName = title.trim().replace(/[^\w.-]+/g, '_').slice(0, 80) || 'track';
    return {
      audio,
      contentType: format.contentType,
      filename: `${baseName}${format.extension}`,
    };
  }
  throw new Error('Audio source could not be resolved safely.');
}
