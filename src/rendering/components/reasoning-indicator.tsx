import { useEffect, useState } from 'react';
import {
  EventName,
  eventOn,
  type ReasoningState,
} from '../../lib/events/events';
import { ShimmerText } from './primitives/shimmer-text';

const ANIMATION_INTERVAL_MS = 120;
const BRIGHTNESS = { min: 90, max: 255 };
const LABEL = 'Thinking...';

export function ReasoningIndicator() {
  const [reasoning, setReasoning] = useState<ReasoningState>({ active: false });

  useEffect(
    () =>
      eventOn(EventName.AGENT_REASONING, ({ detail }) => setReasoning(detail)),
    []
  );

  if (!reasoning.active) return;

  return (
    <ShimmerText
      text={LABEL}
      interval={ANIMATION_INTERVAL_MS}
      brightness={BRIGHTNESS}
    />
  );
}
