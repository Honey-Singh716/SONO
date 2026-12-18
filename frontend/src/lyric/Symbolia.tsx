import { useMemo } from 'react';
import { motion } from 'framer-motion';
import {
  Waves, Flame, Moon, Sun, Cloud, Star, Heart, CloudRain, Flower2,
  Music, Lightbulb, Wind, Clock, Ghost, Home,
  Sunrise, Sunset, Building2, Signpost, Smile, MoonStar, Radio,
  Camera, Coffee, BookOpen, Plane, Anchor, Gem, Zap, Snowflake,
  Umbrella, Tent, Bike, Sparkles, type LucideIcon,
} from 'lucide-react';
import { lineAtTime } from '../lib/lrc';
import { useAudioFrame } from './useAudioFrame';
import AmbientField from './AmbientField';
import type { LyricLine, LyricWord } from '../types';

interface Props {
  lyrics: LyricLine[];
  playing?: boolean;
}

// ---- semantic word -> icon map ----
const ICONS: Record<string, LucideIcon> = {
  water: Waves, sea: Waves, ocean: Waves, wave: Waves, waves: Waves, river: Waves, tide: Waves,
  fire: Flame, flame: Flame, burn: Flame, burning: Flame,
  moon: Moon, night: Moon, midnight: Moon, evening: Moon,
  sun: Sun, day: Sun, morning: Sunrise, dawn: Sunrise, sunset: Sunset, golden: Sun,
  sky: Cloud, cloud: Cloud, clouds: Cloud, blue: Cloud,
  star: Star, stars: Star,
  heart: Heart, love: Heart, beloved: Heart,
  rain: CloudRain, rainy: CloudRain, storm: CloudRain, tears: CloudRain, cry: CloudRain,
  flower: Flower2, flowers: Flower2, bloom: Flower2,
  music: Music, song: Music, sing: Music, melody: Music, rhythm: Music, beat: Music, sound: Music, sounds: Music,
  neon: Zap, colour: Sparkles, colors: Sparkles, colours: Sparkles, color: Sparkles,
  light: Lightbulb, lights: Lightbulb, bright: Lightbulb, shine: Lightbulb,
  wind: Wind, windstorm: Wind,
  time: Clock, clock: Clock, hour: Clock, hours: Clock, minute: Clock,
  ghost: Ghost, shadow: Ghost, shadows: Ghost,
  home: Home, house: Home,
  dream: MoonStar, dreams: MoonStar, dreamer: MoonStar,
  city: Building2, street: Signpost, streetlights: Signpost, road: Signpost, cars: Signpost,
  smile: Smile, smiling: Smile,
  radio: Radio, signal: Radio, static: Radio, frequency: Radio,
  photo: Camera, photograph: Camera, picture: Camera, camera: Camera,
  coffee: Coffee, cup: Coffee,
  book: BookOpen, read: BookOpen, reading: BookOpen,
  travel: Plane, fly: Plane, flight: Plane,
  anchor: Anchor, ship: Anchor, sailing: Anchor,
  gold: Gem, golden2: Gem, diamond: Gem, jewel: Gem,
  electric: Zap, shock: Zap, voltage: Zap,
  snow: Snowflake, winter: Snowflake, cold: Snowflake,
  umbrella: Umbrella, rain2: Umbrella,
  camp: Tent, tent: Tent,
  cycle: Bike, bicycle: Bike,
};

function iconFor(word: string): LucideIcon | null {
  const clean = word.toLowerCase().replace(/[^a-z']/g, '');
  if (ICONS[clean]) return ICONS[clean];
  // try stripping possessive / suffixes
  for (const suf of ["'s", 's', 'ing', 'ed']) {
    if (clean.endsWith(suf) && ICONS[clean.slice(0, -suf.length)]) {
      return ICONS[clean.slice(0, -suf.length)];
    }
  }
  return null;
}

interface Row {
  key: string;
  text: string;
  icon: LucideIcon | null;
  start: number;
  end: number;
  emphasis: boolean;
  ghost: boolean;
}

function rowsFor(line: LyricLine, words: LyricWord[], ghost: boolean): Row[] {
  // chunk long lines into phrases of up to 3 words so the stack stays slim
  const chunks: { text: string; start: number; end: number; emphasis: boolean }[] = [];
  if (words.length <= 4) {
    words.forEach((w) => chunks.push({ text: w.text, start: w.start, end: w.end, emphasis: w.text.length >= 6 }));
  } else {
    for (let i = 0; i < words.length; i += 3) {
      const grp = words.slice(i, i + 3);
      chunks.push({
        text: grp.map((g) => g.text).join(' '),
        start: grp[0].start,
        end: grp[grp.length - 1].end,
        emphasis: grp.some((g) => g.text.length >= 6),
      });
    }
  }
  return chunks.map((c, i) => {
    const first = c.text.split(/\s+/)[0];
    return { key: `${line.start}-${i}`, text: c.text, icon: iconFor(first), start: c.start, end: c.end, emphasis: c.emphasis, ghost };
  });
}

/**
 * SYMBOLIA — centered vertical lyric stack pairing words with semantic icons.
 * Emerald/teal atmosphere is supplied by the backdrop; this layer adds the
 * typographic + iconographic composition.
 */
export default function Symbolia({ lyrics }: Props) {
  const audio = useAudioFrame();
  const t = audio.time;
  const idx = lineAtTime(lyrics, t);

  const rows = useMemo(() => {
    if (idx < 0) return [] as Row[];
    const out: Row[] = [];
    // current line + previous line (ghost)
    const cur = lyrics[idx];
    out.push(...rowsFor(cur, spreadFor(cur), false));
    if (idx > 0) {
      const prev = lyrics[idx - 1];
      const prevEnd = Number.isFinite(prev.end) ? prev.end : prev.start + 4;
      if (t - prevEnd < 3) {
        out.unshift(...rowsFor(prev, spreadFor(prev), true));
      }
    }
    return out.slice(-9);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lyrics, idx, Math.floor(t * 2)]);

  const beat = audio.beat;
  const energy = audio.energy;
  // fast songs: snappier rows + quicker icon motion; slow songs: gradual
  const stiffness = 180 + audio.motionSpeed * 160;
  const iconDur = Math.max(1.1, 2.6 / Math.max(0.5, audio.motionSpeed));
  const lead = Math.min(0.6, Math.max(0.15, 0.5 / Math.max(0.6, audio.motionSpeed)));

  return (
    <div className="symbolia-wrap">
      <div className="symbolia-scrim" />
      <AmbientField count={34} />
      <div className="symbolia-stack">
        {rows.map((r) => {
          const visible = t >= r.start - lead;
          const active = t >= r.start && t < r.end;
          const Icon = r.icon;
          return (
            <motion.div
              key={r.key}
              className={`sym-row ${r.emphasis ? 'em' : ''} ${r.ghost ? 'ghost' : ''} ${active ? 'active' : ''}`}
              initial={{ opacity: 0, y: 26, scale: 0.94 }}
              animate={{
                opacity: visible ? (r.ghost ? 0.35 : active ? 1 : 0.55) : 0,
                y: r.ghost ? -14 : 0,
                scale: active ? 1 + beat * 0.02 : 1,
              }}
              transition={{ type: 'spring', stiffness, damping: 19, mass: 0.9 }}
            >
              {Icon && (
                <motion.span
                  className={`sym-icon ${r.ghost ? 'ghost' : ''}`}
                  animate={{
                    y: [0, -2 - energy * 3, 0],
                    rotate: beat > 0.4 ? [0, 6, -4, 0] : 0,
                    scale: 1 + beat * 0.15,
                  }}
                  transition={{ duration: iconDur, repeat: Infinity, ease: 'easeInOut', delay: (r.start * 7) % 1.4 }}
                >
                  <Icon size={17} strokeWidth={1.6} />
                </motion.span>
              )}
              <span className={`sym-word ${active ? 'lit' : ''}`}>{r.text}</span>
            </motion.div>
          );
        })}
      </div>
    </div>
  );
}

function spreadFor(line: LyricLine): LyricWord[] {
  return line.words?.length
    ? line.words
    : [{ text: line.text, start: line.start, end: line.end }];
}
