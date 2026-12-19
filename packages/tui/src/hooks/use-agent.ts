import { useCallback, useContext, useSyncExternalStore } from 'react';
import type { StatusFlag } from '@eccentric-agent/core';
import type { BitSet } from '@eccentric-agent/utils';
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

  // The BitSet mutates in place, so it cannot serve as the snapshot — React
  // would never see it change. The primitive flags do; the re-render they
  // trigger reads the live BitSet's up-to-date flags.
  useSyncExternalStore(subscribe, () => agent.status.flags);

  return agent.status;
}
