import chalk from 'chalk';
import { Text, useAnimation } from 'ink';
import { useEffect, useState } from 'react';
import {
  EventName,
  eventOn,
  type ReasoningState,
} from '../../lib/events/events';

const ANIMATION_INTERVAL_MS = 120;
const MIN_BRIGHTNESS = 90;
const MAX_BRIGHTNESS = 255;
const WAVE_COUNT = 1;
const LABEL = 'Thinking...';

function characterBrightness(
  charIndex: number,
  offset: number,
  length: number
): number {
  const wavelength = Math.max(length / WAVE_COUNT, 1);
  const phase = ((charIndex - offset) / wavelength) * Math.PI * 2;
  const brightness = (Math.sin(phase) + 1) / 2;
  return Math.round(
    MIN_BRIGHTNESS + brightness * (MAX_BRIGHTNESS - MIN_BRIGHTNESS)
  );
}

function shadedText(text: string, offset: number): string {
  return Array.from(text)
    .map((char, index) => {
      const level = characterBrightness(index, offset, text.length);
      return chalk.rgb(level, level, level)(char);
    })
    .join('');
}

export function ReasoningIndicator() {
  const [reasoning, setReasoning] = useState<ReasoningState>({ active: false });
  const { frame } = useAnimation({
    interval: ANIMATION_INTERVAL_MS,
    isActive: reasoning.active,
  });

  useEffect(
    () =>
      eventOn(EventName.AGENT_REASONING, ({ detail }) => setReasoning(detail)),
    []
  );

  if (!reasoning.active) return;

  return <Text>{shadedText(LABEL, frame)}</Text>;
}
