import { Text, useAnimation } from 'ink';

const frames: string[] = ['⁘', '∷', '⁘', '∵'];
const ANIMATION_INTERVAL_MS = 250;

export function Spinner() {
  const { frame } = useAnimation({ interval: ANIMATION_INTERVAL_MS });

  return <Text>{frames[frame % frames.length]}</Text>;
}
