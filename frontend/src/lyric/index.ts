import type { ComponentType } from 'react';
import type { LyricLine, LyricTemplateId } from '../types';
import OrbitLetters from './OrbitLetters';
import LyricChat from './LyricChat';
import Symbolia from './Symbolia';
import Wordfall from './Wordfall';
import Lenswave from './Lenswave';
import CodeStyle from './CodeStyle';

interface TemplateProps {
  lyrics: LyricLine[];
  playing: boolean;
}

export const LYRIC_TEMPLATES: { id: LyricTemplateId; name: string; blurb: string; Component: ComponentType<TemplateProps> }[] = [
  { id: 'default', name: 'Classic', blurb: 'Centered synchronized subtitles', Component: () => null },
  { id: 'orbit', name: 'Orbit Letters', blurb: 'Words in elliptical orbits around the centre', Component: OrbitLetters },
  { id: 'chat', name: 'LyricChat', blurb: 'Lyrics as a floating conversation', Component: LyricChat },
  { id: 'symbolia', name: 'Symbolia', blurb: 'Words paired with semantic icons', Component: Symbolia },
  { id: 'wordfall', name: 'Wordfall', blurb: 'Words drop and settle into a floating composition', Component: Wordfall },
  { id: 'lenswave', name: 'Lenswave', blurb: 'Three-line type viewed through a fisheye lens', Component: Lenswave },
  { id: 'codestyle', name: 'CodeStyle', blurb: 'Lyrics formatted as code, under a blinking red cursor', Component: CodeStyle },
];
