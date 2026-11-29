import { Text } from 'ink';
import { useEffect, useState } from 'react';

const frames: string[] = ['⁘', '∷', '⁘', '∵'];

export function Spinner() {
  const [frame, setFrame] = useState(frames[0]);

  useEffect(() => {
    let frameIdx = 0;

    const interval = setInterval(() => {
      frameIdx = (frameIdx + 1) % frames.length;
      setFrame(frames[frameIdx]);
    }, 250);

    return () => clearInterval(interval);
  }, []);

  return <Text>{frame}</Text>;
}
