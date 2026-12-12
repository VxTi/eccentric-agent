import chalk from 'chalk';
import { Text, useAnimation } from 'ink';

const WAVE_COUNT = 1;

interface BrightnessRange {
  min: number;
  max: number;
}

interface ShimmerTextProps {
  text: string;
  interval: number;
  brightness: BrightnessRange;
}

/** Text with a brightness wave sweeping across it, driven by ink's
 *  `useAnimation`. One full sine wave spans the text; brightness follows
 *  `brightness.min`–`brightness.max`. */
export function ShimmerText({ text, interval, brightness }: ShimmerTextProps) {
  const { frame } = useAnimation({ interval });

  return <Text>{shadedText(text, frame, brightness)}</Text>;
}

export function characterBrightness(
  charIndex: number,
  offset: number,
  length: number,
  { min, max }: BrightnessRange
): number {
  const wavelength = Math.max(length / WAVE_COUNT, 1);
  const phase = ((charIndex - offset) / wavelength) * Math.PI * 2;
  const brightness = (Math.sin(phase) + 1) / 2;
  return Math.round(min + brightness * (max - min));
}

function shadedText(
  text: string,
  offset: number,
  brightness: BrightnessRange
): string {
  return Array.from(text)
    .map((char, index) => {
      const level = characterBrightness(index, offset, text.length, brightness);
      return chalk.rgb(level, level, level)(char);
    })
    .join('');
}
