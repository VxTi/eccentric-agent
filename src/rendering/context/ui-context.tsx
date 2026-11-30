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
import { UiKind } from '../../lib/ui/ui-kind';

export interface UiContextInstance {
  ui: UiKind;
  showUi: (kind: UiKind) => void;
  closeUi: () => void;
}

export const UiContext = createContext<UiContextInstance | undefined>(
  undefined
);

/**
 * Accesses the active UI mode provided by a `UiProvider` ancestor.
 *
 * @returns The current `UiContextInstance` for reading and switching screens.
 */
export function useUi(): UiContextInstance {
  const context = useContext(UiContext);

  if (!context) {
    throw new Error('useUi must be used within a UiProvider');
  }
  return context;
}

export function UiProvider({ children }: { children: ReactNode }): ReactNode {
  const [ui, setUi] = useState<UiKind>(UiKind.Chat);

  const showUi = useCallback((kind: UiKind) => setUi(kind), []);
  const closeUi = useCallback(() => setUi(UiKind.Chat), []);

  useEffect(
    () => eventOn(EventName.REQUEST_UI, ({ detail }) => setUi(detail)),
    []
  );

  const value = useMemo<UiContextInstance>(
    () => ({ ui, showUi, closeUi }),
    [ui, showUi, closeUi]
  );

  return <UiContext.Provider value={value}>{children}</UiContext.Provider>;
}
