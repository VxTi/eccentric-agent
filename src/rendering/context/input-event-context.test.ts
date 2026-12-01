import type { Key } from 'ink';
import { describe, expect, it, vi } from 'vitest';
import { createEventDispatcher } from './input-event-context';
import type { Event, KeyPressEvent } from '../../lib/events/types';

const ctrlE: Key = { ctrl: true, meta: false, shift: false } as Key;

describe('createKeyPressDispatcher', () => {
  it('delivers key presses as cancellable events to subscribers', () => {
    const dispatcher = createEventDispatcher();
    const received: Event[] = [];

    dispatcher.subscribe('keypress', event => {
      received.push(event);
    });
    dispatcher.dispatch({ type: 'keypress', char: 'e', key: ctrlE });

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject<KeyPressEvent>({
      type: 'keypress',
      char: 'e',
      key: expect.objectContaining<Partial<Key>>({ ctrl: true }),
      stopPropagation: expect.toSatisfy(some => typeof some === 'function'),
    });
  });

  it('is not cancelled when no handler stops propagation', () => {
    const dispatcher = createEventDispatcher();

    dispatcher.subscribe('keypress', () => undefined);

    expect(
      dispatcher.dispatch({ type: 'keypress', char: 'e', key: ctrlE })
    ).toBe(false);
  });

  it('is cancelled when a handler stops propagation', () => {
    const dispatcher = createEventDispatcher();

    dispatcher.subscribe('keypress', event => event.stopPropagation());

    expect(
      dispatcher.dispatch({ type: 'keypress', char: 'e', key: ctrlE })
    ).toBe(true);
  });

  it('skips later handlers once one stops propagation', () => {
    const dispatcher = createEventDispatcher();
    const consumer = vi.fn((event: Event) => event.stopPropagation());
    const bystander = vi.fn();

    dispatcher.subscribe('keypress', consumer);
    dispatcher.subscribe('keypress', bystander);
    dispatcher.dispatch({ type: 'keypress', char: 'e', key: ctrlE });

    expect(consumer).toHaveBeenCalledTimes(1);
    expect(bystander).not.toHaveBeenCalled();
  });

  it('keeps delivering to later handlers while propagation runs', () => {
    const dispatcher = createEventDispatcher();
    const bystander = vi.fn();

    dispatcher.subscribe('keypress', () => undefined);
    dispatcher.subscribe('keypress', bystander);
    dispatcher.dispatch({ type: 'keypress', char: 'e', key: ctrlE });

    expect(bystander).toHaveBeenCalledTimes(1);
  });

  it('stops delivering after unsubscribe', () => {
    const dispatcher = createEventDispatcher();
    const handler = vi.fn();

    const unsubscribe = dispatcher.subscribe('keypress', handler);
    unsubscribe();
    dispatcher.dispatch({ type: 'keypress', char: 'e', key: ctrlE });

    expect(handler).not.toHaveBeenCalled();
  });
});
