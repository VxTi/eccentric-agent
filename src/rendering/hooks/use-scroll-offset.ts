import { useContext } from 'react';
import { ScrollOffsetContext } from '../context/scroll-offset-context';

export function useScrollOffset(): number {
  const offset = useContext(ScrollOffsetContext);

  return offset?.current ?? 0;
}
