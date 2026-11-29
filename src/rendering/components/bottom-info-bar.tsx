import { Box, Text } from 'ink';
import { type ReactNode, useEffect, useState } from 'react';
import { ConfigKey, StatusFlag } from '../../lib/agent/agent-base';
import {
  type ContextUsageEvent,
  EventName,
  eventOn,
  type ResponseTokensEvent,
} from '../../lib/events/events';
import { formatTokenCount } from '../../lib/text-formatting';
import { useAgent } from '../hooks/use-agent';
import { Button } from './button';

interface Occupancy {
  input: number;
  output: number;
}

const ZERO: Occupancy = { input: 0, output: 0 };

function contextOccupancyColor(percentage: number): string {
  if (percentage >= 90) return 'red';
  if (percentage >= 75) return 'yellow';
  return 'gray';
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
    <Button onMousePress={() => agent.cancelStreaming()}>
      <Text color="white">esc</Text>
      <Text color="gray">interrupt</Text>
    </Button>
  );
}

function AutoApproveButton() {
  const { autoApprove, toggleAutoApprove } = useAgent();
  const [hovering, setHovering] = useState(false);

  return (
    <Button
      onMousePress={toggleAutoApprove}
      onPointerEnter={() => setHovering(true)}
      onPointerLeave={() => setHovering(false)}
    >
      <Box gap={1}>
        <Text
          color={
            autoApprove
              ? hovering
                ? 'yellowBright'
                : 'yellow'
              : hovering
                ? 'white'
                : 'gray'
          }
        >
          ⏭ auto
        </Text>
        <Text color="gray" dimColor={!hovering}>
          (ctrl+a)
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
      ({ detail: { output, reset } }: ResponseTokensEvent) => {
        setResponseTokens(prev => (reset ? 0 : prev + output));
      }
    );
    const unsubscribeContextUsage = eventOn(
      EventName.CONTEXT_USAGE,
      ({ detail: { input, output } }: ContextUsageEvent) => {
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
    <Box flexDirection="row" gap={2}>
      <Text color={contextOccupancyColor(occupancyPercentage)}>
        {`${occupancyPercentage}%`}
      </Text>
      <Sep />
      <Text color="gray">
        {`↑ ${formatTokenCount(occupancy.input)} ↓ ${formatTokenCount(responseTokens)}`}
      </Text>
    </Box>
  );
}

function Sep() {
  return <Text color="gray">▪</Text>;
}
