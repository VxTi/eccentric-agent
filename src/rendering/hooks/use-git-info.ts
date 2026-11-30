import { isNil } from '@vxti/typed';
import { useContext } from 'react';
import {
  GitInfoContext,
  type GitInfoContextInstance,
} from '../context/git-info-context';

export function useGitInfo(): GitInfoContextInstance {
  const context = useContext(GitInfoContext);
  if (isNil(context)) {
    throw new Error('useGitInfo must be used within a GitInfoProvider');
  }
  return context;
}
