import {
  createContext,
  type ReactNode,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { isNil } from '@vxti/typed';
import { runInterval } from '../../lib/utils/async-util';
import {
  getCurrentBranch,
  getGitInfo,
  type GitInfo,
} from '../../lib/utils/git';

const BRANCH_REFRESH_INTERVAL_MS = 5000;

export interface GitInfoContextInstance {
  gitInfo?: GitInfo;
  loading: boolean;
}

export const GitInfoContext = createContext<GitInfoContextInstance | undefined>(
  undefined
);

export function GitInfoProvider({
  children,
  cwd,
}: {
  children: ReactNode;
  cwd: string;
}): ReactNode {
  const [state, setState] = useState<GitInfoContextInstance>({
    loading: true,
  });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    getGitInfo(cwd, signal)
      .then(gitInfo => {
        if (!signal.aborted) setState({ gitInfo, loading: false });
      })
      .catch(() => {
        if (!signal.aborted) setState({ loading: false });
      });

    void runInterval({
      task: async () => {
        const branch = await getCurrentBranch(cwd, signal).catch(
          () => undefined
        );
        if (signal.aborted) return;
        setState(prev => ({
          ...prev,
          gitInfo: isNil(prev.gitInfo)
            ? undefined
            : { ...prev.gitInfo, currentBranch: branch },
        }));
      },
      intervalMs: BRANCH_REFRESH_INTERVAL_MS,
      signal,
    }).catch(() => {
      // Aborting on cleanup is the only rejection path: the task handles
      // its own git errors.
    });

    return () => controller.abort();
  }, [cwd]);

  const value = useMemo(() => state, [state]);

  return (
    <GitInfoContext.Provider value={value}>{children}</GitInfoContext.Provider>
  );
}
