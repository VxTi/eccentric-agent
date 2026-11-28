import type { MouseEvent } from '../../lib/mouse-input';
import { describe, expect, it } from 'vitest';
import { resolveButtonEvent, updateHoverState } from './button';

const FOOTER_BOUNDS = { x: 0, y: 10, width: 20, height: 1 };

const move = (x: number, y: number): MouseEvent => ({
  kind: 'move',
  button: 0,
  x,
  y,
});

const leftDown = (x: number, y: number): MouseEvent => ({
  kind: 'down',
  button: 0,
  x,
  y,
});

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
    const rightDown: MouseEvent = { kind: 'down', button: 2, x: 5, y: 10 };

    expect(resolveButtonEvent(rightDown, FOOTER_BOUNDS, 0)).toBe('ignore');
  });

  it('ignores up events even inside the bounds', () => {
    const leftUp: MouseEvent = { kind: 'up', button: 0, x: 5, y: 10 };

    expect(resolveButtonEvent(leftUp, FOOTER_BOUNDS, 0)).toBe('ignore');
  });

  it('maps viewport coordinates through the scroll offset before hit-testing', () => {
    const scrolled: MouseEvent = { kind: 'down', button: 0, x: 5, y: 4 };

    expect(resolveButtonEvent(scrolled, FOOTER_BOUNDS, 6)).toBe('press');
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
