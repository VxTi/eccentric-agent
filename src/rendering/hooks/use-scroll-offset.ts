import { type RefObject, useContext } from 'react';
import { ScrollOffsetContext } from '../context/scroll-offset-context';

export function useScrollOffset(): RefObject<number> {
  const offset = useContext(ScrollOffsetContext);
  if (!offset) {
    throw new Error('useScrollOffset requires a ScrollOffsetProvider');
  }
  return offset;
}
