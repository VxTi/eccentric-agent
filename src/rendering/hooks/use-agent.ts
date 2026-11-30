import { useCallback, useContext, useSyncExternalStore } from 'react';
import type { StatusFlag } from '../../lib/agent/agent-base';
import type { BitSet } from '../../lib/utils/bitset';
import {
  AgentContext,
  type AgentContextInstance,
} from '../context/agent-context';

export function useAgent(): AgentContextInstance {
  const context = useContext(AgentContext);
  if (!context) {
    throw new Error('useAgent must be used within an AgentProvider');
  }
  return context;
}

export function useAgentStatus(): BitSet<StatusFlag> {
  const { agent } = useAgent();
  const subscribe = useCallback(
    (onChange: () => void) => agent.status.onFlagChange(onChange),
    [agent]
  );

  return useSyncExternalStore(subscribe, () => agent.status);
}
