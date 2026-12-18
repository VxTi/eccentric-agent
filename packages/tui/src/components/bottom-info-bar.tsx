import { Box, Text } from 'ink';
import { type ReactNode, useEffect, useState } from 'react';
import {
  ConfigKey,
  StatusFlag,
  type ContextUsageEvent,
  EventName,
  eventOn,
  type ResponseTokensEvent,
} from '@eccentric-agent/core';
import { KeyCombination } from '../constants';
import { Color, formatTokenCount } from '@eccentric-agent/utils';
import { useAgent } from '../hooks';
import { InputHint } from './input-hint';
import { Button, useButtonState, DotSeparator } from './primitives';

interface Occupancy {
  input: number;
  output: number;
}

const ZERO: Occupancy = { input: 0, output: 0 };

function contextOccupancyColor(percentage: number): Color {
  if (percentage >= 90) return Color.ERROR_FG;
  if (percentage >= 75) return Color.DANGER_FG;
  return Color.DISABLED_FG;
}

/**
 * The primary context window's metrics:
 *
 * - The leading percentage — occupancy of the window going into the next turn
 *   (prompt plus appended reply) against the active model's context window.
 * - **↑** — occupancy of the primary context window: the size of the prompt
 *   last sent, replaced each turn. Shrinks when ContextStore elides redundant
 *   file reads. Sub-agent work is excluded; it does not occupy the main window.
 * - **↓** — response tokens produced across the session, summed over every
 *   agent (primary and sub-agents). Reset by `/clear`.
 */
export function BottomInfoBar(): ReactNode {
  return (
    <Box
      flexDirection="row"
      flexShrink={0}
      width="100%"
      paddingX={1}
      justifyContent="space-between"
    >
      <Box flexDirection="row" gap={1}>
        <AgentStreamingCancellationNotice />
        <AutoApproveButton />
      </Box>
      <ContextOccupancyInfo />
    </Box>
  );
}

function AgentStreamingCancellationNotice() {
  const { agent } = useAgent();
  const [streaming, setStreaming] = useState(false);

  useEffect(() => {
    agent.status.onFlagChange(() => {
      const enabled = agent.status.has(StatusFlag.STREAMING);
      setStreaming(enabled);
    });
  }, [agent.status]);

  if (!streaming) return;

  return (
    <>
      <Button onMousePress={() => agent.cancelStreaming()}>
        <InputHint
          actionText="interrupt"
          shortcut={KeyCombination.INTERRUPT_TURN}
          onClick={() => agent.cancelStreaming()}
        />
      </Button>
      <DotSeparator />
    </>
  );
}

function AutoApproveButton() {
  const { autoApprove, toggleAutoApprove } = useAgent();
  const { ref, hovering } = useButtonState();
  return (
    <Button ref={ref} onMousePress={toggleAutoApprove}>
      <Box gap={1}>
        <Text
          dimColor={!hovering && !autoApprove}
          color={autoApprove ? Color.DANGER_FG : Color.FG}
        >
          ⏭ auto
        </Text>
        <Text color={Color.DISABLED_FG} dimColor={!hovering}>
          ({KeyCombination.AUTO_MODE})
        </Text>
      </Box>
    </Button>
  );
}

function ContextOccupancyInfo() {
  const { agent } = useAgent();

  const [contextWindow, setContextWindow] = useState(agent.model.contextWindow);
  const [occupancy, setOccupancy] = useState<Occupancy>(ZERO);
  const [responseTokens, setResponseTokens] = useState(0);

  useEffect(() => {
    const unsubscribeRes = eventOn(
      EventName.RESPONSE_TOKENS,
      ({ detail }: ResponseTokensEvent) => {
        // Only this TUI's session drives the counters.
        if (detail.sessionId !== agent.sessionId) return;
        const { output, reset } = detail;
        setResponseTokens(prev => (reset ? 0 : prev + output));
      }
    );
    const unsubscribeContextUsage = eventOn(
      EventName.CONTEXT_USAGE,
      ({ detail }: ContextUsageEvent) => {
        if (detail.sessionId !== agent.sessionId) return;
        const { input, output } = detail;
        setOccupancy({ input, output });
      }
    );
    const unsubscribeModelChange = agent.onConfigChange(ConfigKey.MODEL, () =>
      setContextWindow(agent.model.contextWindow)
    );

    return () => {
      unsubscribeRes();
      unsubscribeContextUsage();
      unsubscribeModelChange();
    };
  }, [agent]);

  const occupancyPercentage = Math.round(
    ((occupancy.input + occupancy.output) / contextWindow) * 100
  );

  return (
    <Box flexDirection="row" gap={1}>
      <Text color={contextOccupancyColor(occupancyPercentage)}>
        {`${occupancyPercentage}%`}
      </Text>
      <DotSeparator />
      <Text color={Color.DISABLED_FG}>
        {`↑ ${formatTokenCount(occupancy.input)} ↓ ${formatTokenCount(responseTokens)}`}
      </Text>
    </Box>
  );
}
