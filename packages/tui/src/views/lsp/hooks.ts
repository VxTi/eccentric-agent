import type { LspServerEntry } from '../../../lib/agent/lsp';
import { useEffect, useState, useTransition } from 'react';
import { AgentEvents } from '../../../lib/agent/agent-base';
import { useAgent } from '../../hooks';

export function useLspEntries(): {
  entries: LspServerEntry[];
  loading: boolean;
} {
  const { agent } = useAgent();
  const [entries, setEntries] = useState<LspServerEntry[]>([]);
  const [loading, startTransition] = useTransition();

  useEffect(() => {
    let cancelled = false;
    let requestId = 0;

    const refresh = (): void => {
      const id = ++requestId;

      startTransition(() => {
        void agent.lspRegistry.entries(agent.cwd).then(fetched => {
          if (cancelled || id !== requestId) return;

          setEntries(fetched);
        });
      });
    };

    refresh();
    agent.on(AgentEvents.LSP_STATE_CHANGE, refresh);

    return () => {
      cancelled = true;
      agent.off(AgentEvents.LSP_STATE_CHANGE, refresh);
    };
  }, [agent]);

  return { entries, loading };
}
