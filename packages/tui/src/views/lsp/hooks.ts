import { AgentInstanceEvent, type LspServerEntry } from '@eccentric-agent/core';
import { useEffect, useState, useTransition } from 'react';
import { useAgent } from '../../hooks';

export function useLspEntries(): {
  entries: LspServerEntry[];
  loading: boolean;
} {
  const { agent, instance } = useAgent();
  const [entries, setEntries] = useState<LspServerEntry[]>([]);
  const [loading, startTransition] = useTransition();

  useEffect(() => {
    let cancelled = false;
    let requestId = 0;
    const controller = new AbortController();

    const refresh = (): void => {
      const id = ++requestId;

      startTransition(() => {
        void instance.lspRegistry.entries(agent.cwd).then(fetched => {
          if (cancelled || id !== requestId) return;

          setEntries(fetched);
        });
      });
    };

    refresh();
    instance.listen(
      AgentInstanceEvent.LSP_SERVER_STATE_CHANGE,
      refresh,
      controller.signal
    );

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [agent, instance]);

  return { entries, loading };
}
