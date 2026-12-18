import { resolve, sep } from 'node:path';

export interface AudioFormat {
  contentType: string;
  extension: string;
}

export interface ImageFormat {
  contentType: string;
  extension: string;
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

/** Rejects SVG / HTML / executable uploads; allows only raster PNG, JPEG, WebP, GIF. */
export function inspectRasterImage(data: Buffer): ImageFormat | null {
  if (data.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47
    && data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a
  ) {
    return { contentType: 'image/png', extension: '.png' };
  }
  // JPEG: FF D8 FF
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return { contentType: 'image/jpeg', extension: '.jpg' };
  }
  // WebP: RIFF....WEBP
  if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') {
    return { contentType: 'image/webp', extension: '.webp' };
  }
  // GIF87a / GIF89a
  const head6 = data.toString('ascii', 0, 6);
  if (head6 === 'GIF87a' || head6 === 'GIF89a') {
    return { contentType: 'image/gif', extension: '.gif' };
  }
  return null;
}

export function safeStoragePath(rootDir: string, ...segments: string[]): string {
  const base = resolve(rootDir);
  const cleaned = segments.map((seg) => {
    const s = seg.replace(/[^\w.-]/g, '_');
    if (!s || s === '.' || s === '..') {
      throw new Error('Invalid storage path segment.');
    }
    return s;
  });
  const target = resolve(base, ...cleaned);
  if (target !== base && !target.startsWith(base + sep)) {
    throw new Error('Storage path traversal blocked.');
  }
  return target;
}
