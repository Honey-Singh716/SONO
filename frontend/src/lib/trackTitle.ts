const AUDIO_EXTENSION = /\.(mp3|wav|ogg|m4a|flac|aac)$/i;

export function displayTrackTitle(title: string): string {
  const cleaned = title
    .replace(AUDIO_EXTENSION, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || title;
}
