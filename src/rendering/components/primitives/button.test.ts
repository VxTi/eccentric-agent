import type { MouseEvent } from '../../../lib/events/types';
import { leftDown, move } from '@__testutils__/mouse';
import { describe, expect, it, vi } from 'vitest';

/**
 * The component module pulls in the hooks barrel, whose members reach
 * `lib/state` and with it the whole agent graph — where a circular import
 * (`agent-base` → `tool-registry/skill` → `state` → `agent.ts` → `tools` →
 * `delegate-task` → `sub-agent` → `agent-base`) crashes class evaluation when
 * the graph is entered from a unit test. These tests only exercise the pure
 * helpers, so stub the rendering hooks and re-export the real pure
 * `isWithinBounds` from its agent-free submodule.
 */
vi.mock('../hooks', async () => {
  const { isWithinBounds } = await import('../../hooks/use-pointer-focus');

  return {
    isWithinBounds,
    useScrollOffset: () => ({ current: 0 }),
    useMouse: () => undefined,
  };
});

import {
  createButtonState,
  resolveButtonEvent,
  updateHoverState,
} from './button';

const FOOTER_BOUNDS = { x: 0, y: 10, width: 20, height: 1 };

describe('resolveButtonEvent', () => {
  it('hovers when the pointer moves inside the bounds', () => {
    expect(resolveButtonEvent(move(5, 10), FOOTER_BOUNDS, 0)).toBe('hover');
  });

  it('unhovers when the pointer moves outside the bounds', () => {
    expect(resolveButtonEvent(move(5, 5), FOOTER_BOUNDS, 0)).toBe('unhover');
  });

  it('unhovers when the pointer moves right past the text', () => {
    expect(resolveButtonEvent(move(20, 10), FOOTER_BOUNDS, 0)).toBe('unhover');
  });

  it('presses on left-button down inside the bounds', () => {
    expect(resolveButtonEvent(leftDown(5, 10), FOOTER_BOUNDS, 0)).toBe('press');
  });

  it('ignores left-button down outside the bounds', () => {
    expect(resolveButtonEvent(leftDown(5, 5), FOOTER_BOUNDS, 0)).toBe('ignore');
  });

  it('ignores presses from buttons other than the left one', () => {
    const rightDown: MouseEvent = {
      type:   'mouse',
      kind:   'down',
      button: 2,
      x:      5,
      y:      10,
      cancel: vi.fn(),
    };

    expect(resolveButtonEvent(rightDown, FOOTER_BOUNDS, 0)).toBe('ignore');
  });

  it('ignores up events even inside the bounds', () => {
    const leftUp: MouseEvent = {
      type:   'mouse',
      kind:   'up',
      button: 0,
      x:      5,
      y:      10,
      cancel: vi.fn(),
    };

    expect(resolveButtonEvent(leftUp, FOOTER_BOUNDS, 0)).toBe('ignore');
  });

  it('maps viewport coordinates through the scroll offset before hit-testing', () => {
    const scrolled: MouseEvent = {
      type:   'mouse',
      kind:   'down',
      button: 0,
      x:      5,
      y:      4,
      cancel: vi.fn(),
    };

    expect(resolveButtonEvent(scrolled, FOOTER_BOUNDS, 6)).toBe('press');
  });
});

describe('createButtonState', () => {
  it('starts unhovered', () => {
    expect(createButtonState().hovering).toBe(false);
  });

  it('notifies subscribers when hovering flips', () => {
    const state = createButtonState();
    const listener = vi.fn();
    state.subscribe(listener);

    state.hovering = true;

    expect(listener).toHaveBeenCalledTimes(1);
    expect(state.hovering).toBe(true);
  });

  it('notifies subscribers when hovering flips back', () => {
    const state = createButtonState();
    state.hovering = true;
    const listener = vi.fn();
    state.subscribe(listener);

    state.hovering = false;

    expect(listener).toHaveBeenCalledTimes(1);
    expect(state.hovering).toBe(false);
  });

  it('stays silent when hovering is set to its current value', () => {
    const state = createButtonState();
    const listener = vi.fn();
    state.subscribe(listener);

    state.hovering = false;

    expect(listener).not.toHaveBeenCalled();
  });

  it('notifies every subscriber', () => {
    const state = createButtonState();
    const first = vi.fn();
    const second = vi.fn();
    state.subscribe(first);
    state.subscribe(second);

    state.hovering = true;

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('stops notifying after unsubscribe', () => {
    const state = createButtonState();
    const listener = vi.fn();
    const unsubscribe = state.subscribe(listener);

    unsubscribe();
    state.hovering = true;

    expect(listener).not.toHaveBeenCalled();
  });
});

describe('updateHoverState', () => {
  it('marks the button hovered when the pointer moves inside', () => {
    expect(updateHoverState(false, 'hover')).toBe(true);
  });

  it('clears hover when the pointer moves outside', () => {
    expect(updateHoverState(true, 'unhover')).toBe(false);
  });

  it('stays hovered through a press', () => {
    expect(updateHoverState(true, 'press')).toBe(true);
  });

  it('counts a press as hover when no move event preceded it', () => {
    expect(updateHoverState(false, 'press')).toBe(true);
  });

  it('keeps the current hover state on ignored events', () => {
    expect(updateHoverState(true, 'ignore')).toBe(true);
    expect(updateHoverState(false, 'ignore')).toBe(false);
  });
});
