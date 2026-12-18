import { useEffect, useState } from 'react';
import { EventName, eventOn, type ReasoningState } from '@eccentric-agent/core';
import { useAgent } from '../hooks';
import { ShimmerText } from './primitives/shimmer-text';

const ANIMATION_INTERVAL_MS = 120;
const BRIGHTNESS = { min: 90, max: 255 };
const LABEL = 'Thinking...';

export function ReasoningIndicator() {
  const { agent } = useAgent();
  const [reasoning, setReasoning] = useState<ReasoningState>({ active: false });

  useEffect(
    () =>
      eventOn(EventName.AGENT_REASONING, ({ detail }) => {
        // Only this TUI's session drives the indicator.
        if (detail.sessionId !== agent.sessionId) return;
        setReasoning(detail);
      }),
    [agent.sessionId]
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
