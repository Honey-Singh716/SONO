import { useMemo } from 'react';
import type { LyricLine } from '../types';

/** Keep actual word timestamps; a line without them remains one timed unit. */
export function useLineWords(line: LyricLine | undefined) {
  return useMemo(() => {
    if (!line) return [];
    return line.words?.length
      ? line.words
      : [{ text: line.text, start: line.start, end: line.end }];
  }, [line]);
}
