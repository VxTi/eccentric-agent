/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import type { Key } from 'ink';
import { describe, expect, it, vi } from 'vitest';
import {
  createKeyPressDispatcher,
  type KeyPressEvent,
} from './user-input-context';

const ctrlE: Key = { ctrl: true, meta: false, shift: false } as Key;

describe('createKeyPressDispatcher', () => {
  it('delivers key presses as cancellable events to subscribers', () => {
    const dispatcher = createKeyPressDispatcher();
    const received: KeyPressEvent[] = [];

    dispatcher.subscribe(event => {
      received.push(event);
    });
    dispatcher.dispatch({ char: 'e', key: ctrlE });

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject<KeyPressEvent>({
      char: 'e',
      key: expect.objectContaining<Partial<Key>>({ ctrl: true }),
      stopPropagation: expect.toSatisfy(some => typeof some === 'function'),
    });
  });

  it('is not cancelled when no handler stops propagation', () => {
    const dispatcher = createKeyPressDispatcher();

    dispatcher.subscribe(() => undefined);

    expect(dispatcher.dispatch({ char: 'e', key: ctrlE })).toBe(false);
  });

  it('is cancelled when a handler stops propagation', () => {
    const dispatcher = createKeyPressDispatcher();

    dispatcher.subscribe(event => event.stopPropagation());

    expect(dispatcher.dispatch({ char: 'e', key: ctrlE })).toBe(true);
  });

  it('skips later handlers once one stops propagation', () => {
    const dispatcher = createKeyPressDispatcher();
    const consumer = vi.fn((event: KeyPressEvent) => event.stopPropagation());
    const bystander = vi.fn();

    dispatcher.subscribe(consumer);
    dispatcher.subscribe(bystander);
    dispatcher.dispatch({ char: 'e', key: ctrlE });

    expect(consumer).toHaveBeenCalledTimes(1);
    expect(bystander).not.toHaveBeenCalled();
  });

  it('keeps delivering to later handlers while propagation runs', () => {
    const dispatcher = createKeyPressDispatcher();
    const bystander = vi.fn();

    dispatcher.subscribe(() => undefined);
    dispatcher.subscribe(bystander);
    dispatcher.dispatch({ char: 'e', key: ctrlE });

    expect(bystander).toHaveBeenCalledTimes(1);
  });

  it('stops delivering after unsubscribe', () => {
    const dispatcher = createKeyPressDispatcher();
    const handler = vi.fn();

    const unsubscribe = dispatcher.subscribe(handler);
    unsubscribe();
    dispatcher.dispatch({ char: 'e', key: ctrlE });

    expect(handler).not.toHaveBeenCalled();
  });
});
