import {
  createContext,
  type ReactNode,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  getCurrentBranch,
  getGitInfo,
  type GitInfo,
} from '../../lib/utils/git';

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
    let cancelled = false;

    getGitInfo(cwd)
      .then(gitInfo => {
        if (!cancelled) setState({ gitInfo, loading: false });
      })
      .catch(() => {
        if (!cancelled) setState({ loading: false });
      });

    setTimeout(() => {
      getCurrentBranch(cwd)
        .then(branch => {
          if (!cancelled) setState(prev => ({ ...prev, branch }));
        })
        .catch(() => {
          if (!cancelled) setState(prev => ({ ...prev, branch: undefined }));
        });
    }, 5000);

    return () => {
      cancelled = true;
    };
  }, [cwd]);

  const value = useMemo(() => state, [state]);

  return (
    <GitInfoContext.Provider value={value}>{children}</GitInfoContext.Provider>
  );
}
