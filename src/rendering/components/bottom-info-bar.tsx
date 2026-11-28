import { Box, Text } from 'ink';
import { type ReactNode, useEffect, useState } from 'react';
import { AgentEvents, ConfigKey } from '../../lib/agent/agent-base';
import {
  type ContextUsageEvent,
  EventName,
  eventOn,
  type ResponseTokensEvent,
} from '../../lib/events/events';
import { useAgent } from '../hooks/use-agent';
import { formatTokenCount } from '../../lib/text-formatting';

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
  const { autoApprove, agent } = useAgent();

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
    const handleConfigChange = (key: ConfigKey) => {
      if (key === ConfigKey.MODEL) setContextWindow(agent.model.contextWindow);
    };
    agent.on(AgentEvents.CONFIG_CHANGE, handleConfigChange);

    return () => {
      unsubscribeRes();
      unsubscribeContextUsage();
      agent.off(AgentEvents.CONFIG_CHANGE, handleConfigChange);
    };
  }, [agent]);

  const occupancyPercentage = Math.round(
    ((occupancy.input + occupancy.output) / contextWindow) * 100
  );

  return (
    <Box
      flexDirection="row"
      flexShrink={0}
      gap={2}
      width="100%"
      flexWrap="wrap"
      justifyContent="flex-start"
    >
      <Text color={contextOccupancyColor(occupancyPercentage)}>
        {`${occupancyPercentage}%`}
      </Text>
      <Sep />
      <Text color="gray">
        {`↑ ${formatTokenCount(occupancy.input)} ↓ ${formatTokenCount(responseTokens)}`}
      </Text>
      <Sep />
      <Text color={autoApprove ? 'yellow' : 'gray'}>
        ⏭ auto <Text dimColor>(ctrl+a)</Text>
      </Text>
    </Box>
  );
}

function Sep() {
  return <Text color="gray">▪</Text>;
}
