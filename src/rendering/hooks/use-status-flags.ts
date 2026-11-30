import { useCallback, useSyncExternalStore } from 'react';
import { type StatusFlag } from '../../lib/agent/agent-base';
import { useAgent } from './index';

export function useAgentStatusFlags(): StatusFlag {
  const { agent } = useAgent();
  const subscribe = useCallback(
    (onChange: () => void) => agent.status.onFlagChange(onChange),
    [agent]
  );

  return useSyncExternalStore(subscribe, () => agent.status.flags);
}
