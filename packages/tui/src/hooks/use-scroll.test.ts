import { afterEach, describe, expect, it, vi } from 'vitest';

const reactMock = vi.hoisted(() => {
  const effects: Array<() => void | (() => void)> = [];
  return { effects };
});

const inputContextMock = vi.hoisted(() => {
  interface RegisteredPair {
    type: unknown;
    handler: (event: unknown) => void;
  }

  const registrations: RegisteredPair[] = [];

  return {
    registrations,
    subscribe: (type: unknown, handler: (event: unknown) => void) => {
      registrations.push({ type, handler });
      return () => {
        const index = registrations.findIndex(
          registered => registered.handler === handler
        );
        if (index >= 0) registrations.splice(index, 1);
      };
    },
  };
});

vi.mock('react', () => ({
  useRef: (initialValue: unknown) => ({ current: initialValue }),
  useEffect: (effect: () => void | (() => void)) => {
    reactMock.effects.push(effect);
  },
}));

vi.mock('../context/input-event-context', () => ({
  useEventWrapper: () => ({ subscribe: inputContextMock.subscribe }),
}));

import { useScroll, type ScrollCallback } from './use-scroll';

const runPendingEffects = (): void => {
  reactMock.effects.splice(0).forEach(effect => {
    effect();
  });
};

const dispatchWheel = (direction: 1 | -1): void => {
  inputContextMock.registrations.forEach(({ handler }) => {
    handler({
      type: 'wheel',
      direction,
      x: 0,
      y: 0,
      stopPropagating: () => {},
    });
  });
};

describe('useScroll', () => {
  afterEach(() => {
    inputContextMock.registrations.length = 0;
    reactMock.effects.length = 0;
    vi.restoreAllMocks();
  });

  it.each`
    direction | config                  | expectedScrollDy
    ${1}      | ${undefined}            | ${-1}
    ${-1}     | ${undefined}            | ${1}
    ${1}      | ${{ linesPerEvent: 3 }} | ${-3}
    ${-1}     | ${{ linesPerEvent: 3 }} | ${3}
  `(
    'yields scrollDy $expectedScrollDy for direction $direction with config $config',
    ({ direction, config, expectedScrollDy }) => {
      let scrollDy: number | undefined;
      const callback: ScrollCallback = event => {
        scrollDy = event.scrollDy;
      };

      useScroll(callback, config);
      runPendingEffects();
      dispatchWheel(direction);

      expect(scrollDy).toBe(expectedScrollDy);
    }
  );

  it('produces the same scrollDy regardless of the time between events', () => {
    const receivedScrollDys: number[] = [];
    const callback: ScrollCallback = event => {
      receivedScrollDys.push(event.scrollDy);
    };

    useScroll(callback, { linesPerEvent: 3 });
    runPendingEffects();

    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1_000);
    dispatchWheel(1);
    now.mockReturnValue(99_999);
    dispatchWheel(1);

    expect(receivedScrollDys).toEqual([-3, -3]);
  });
});
