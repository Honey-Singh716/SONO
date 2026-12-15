export type LicensedAudioProvider = 'archive' | 'jamendo';

export interface PreparedAudio {
  audio: Buffer;
  contentType: string;
  filename: string;
}

interface AudioFormat {
  contentType: string;
  extension: string;
}

export async function downloadLicensedAudio(
  provider: LicensedAudioProvider,
  rawUrl: string,
  maxBytes: number,
  title: string,
): Promise<PreparedAudio> {
  let url = allowedProviderUrl(provider, rawUrl);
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
      url = allowedProviderUrl(provider, new URL(location, url).toString());
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`Licensed audio source failed (${response.status}).`);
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
    if (!format) throw new Error('The licensed source did not return a supported audio file.');
    const baseName = title.trim().replace(/[^\w.-]+/g, '_').slice(0, 80) || 'track';
    return {
      audio,
      contentType: format.contentType,
      filename: `${baseName}${format.extension}`,
    };
  }
  throw new Error('Audio source could not be resolved safely.');
}

export function inspectAudio(audio: Buffer): AudioFormat | null {
  if (audio.length < 8) return null;
  if (audio.toString('ascii', 0, 3) === 'ID3' || hasMpegFrame(audio)) {
    return { contentType: 'audio/mpeg', extension: '.mp3' };
  }
  if (audio.toString('ascii', 0, 4) === 'RIFF' && audio.toString('ascii', 8, 12) === 'WAVE') {
    return { contentType: 'audio/wav', extension: '.wav' };
  }
  if (audio.toString('ascii', 0, 4) === 'fLaC') {
    return { contentType: 'audio/flac', extension: '.flac' };
  }
  if (audio.toString('ascii', 0, 4) === 'OggS') {
    return { contentType: 'audio/ogg', extension: '.ogg' };
  }
  if (audio.toString('hex', 0, 4) === '1a45dfa3') {
    return { contentType: 'audio/webm', extension: '.webm' };
  }
  if (audio.toString('ascii', 4, 8) === 'ftyp') {
    return { contentType: 'audio/mp4', extension: '.m4a' };
  }
  if (audio[0] === 0xff && (audio[1] & 0xf6) === 0xf0) {
    return { contentType: 'audio/aac', extension: '.aac' };
  }
  return null;
}

function hasMpegFrame(audio: Buffer): boolean {
  const searchEnd = Math.min(audio.length - 1, 16);
  for (let index = 0; index < searchEnd; index += 1) {
    if (audio[index] === 0xff && (audio[index + 1] & 0xe0) === 0xe0) return true;
  }
  return false;
}

function allowedProviderUrl(provider: LicensedAudioProvider, rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('Audio source URL is invalid.');
  }
  const hostname = url.hostname.toLowerCase();
  const allowedDomain = provider === 'archive' ? 'archive.org' : 'jamendo.com';
  if (
    url.protocol !== 'https:' || url.username || url.password
    || (hostname !== allowedDomain && !hostname.endsWith(`.${allowedDomain}`))
  ) {
    throw new Error('Audio source is outside the approved provider domain.');
  }
  return url;
}
