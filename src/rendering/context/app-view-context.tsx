import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { EventName, eventOn } from '../../lib/events/events';
import { AppView } from '../../lib/types/ui';

export interface AppViewContextInstance {
  view: AppView;
  showView: (kind: AppView) => void;
  closeView: () => void;
}

export const AppViewContext = createContext<AppViewContextInstance | undefined>(
  undefined
);

/**
 * Accesses the active UI mode provided by a `UiProvider` ancestor.
 *
 * @returns The current `UiContextInstance` for reading and switching screens.
 */
export function useAppView(): AppViewContextInstance {
  const context = useContext(AppViewContext);

  if (!context) {
    throw new Error('useAppView must be used within a ViewProvider');
  }
  return context;
}

export function ViewProvider({ children }: { children: ReactNode }): ReactNode {
  const [view, setView] = useState<AppView>(AppView.CHAT);

  const showView = useCallback((kind: AppView) => setView(kind), []);
  const closeView = useCallback(() => setView(AppView.CHAT), []);

  useEffect(
    () => eventOn(EventName.REQUEST_VIEW, ({ detail }) => setView(detail)),
    []
  );

  const value = useMemo<AppViewContextInstance>(
    () => ({ view, showView, closeView }),
    [view, showView, closeView]
  );

  return (
    <AppViewContext.Provider value={value}>{children}</AppViewContext.Provider>
  );
}
