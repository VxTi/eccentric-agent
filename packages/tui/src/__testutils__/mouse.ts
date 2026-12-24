import { vi } from 'vitest';
import { PassThrough } from 'node:stream';
import type { EventPayload, MouseEvent, WheelEvent } from '../events/types';
import { createInkStdin, mouseEventEmitter } from '../utils/mouse-input';

type MousePayload = EventPayload<MouseEvent>;
type WheelPayload = EventPayload<WheelEvent>;

/** A left-button move event at viewport coordinates (x, y). */
export const move = (x: number, y: number): MouseEvent => ({
  type: 'mouse',
  kind: 'move',
  button: 0,
  x,
  y,
  stopPropagating: vi.fn(),
});

/** A left-button press event at viewport coordinates (x, y). */
export const leftDown = (x: number, y: number): MouseEvent => ({
  type: 'mouse',
  kind: 'down',
  button: 0,
  x,
  y,
  stopPropagating: vi.fn(),
});

/** A mock stdin stream wired to `createInkStdin`, plus a raw-write helper. */
export interface MockStdin {
  stdin: NodeJS.ReadStream;
  write: (chunk: string) => void;
}

export function createMockStdin(updates: Partial<MockStdin> = {}): MockStdin {
  const source = new PassThrough();
  source.setEncoding('utf8');
  const stdin = createInkStdin(source as unknown as NodeJS.ReadStream);

  return {
    stdin,
    write: chunk => {
      source.emit('data', chunk);
    },
    ...updates,
  };
}

/**
 * The raw emitter carries every report (mouse and wheel) on a single `mouse`
 * channel as payloads without `stopPropagation`; these helpers split it back
 * out by payload type.
 */

/** Subscribes a mouse-report listener and returns its unsubscribe function. */
export function onMouse(listener: (payload: MousePayload) => void): () => void {
  const deliver = (payload: EventPayload) => {
    if (payload.type === 'mouse') listener(payload);
  };
  mouseEventEmitter.on('mouse', deliver);
  return () => {
    mouseEventEmitter.off('mouse', deliver);
  };
}

/** Subscribes a wheel-report listener and returns its unsubscribe function. */
export function onWheel(listener: (payload: WheelPayload) => void): () => void {
  const deliver = (payload: EventPayload) => {
    if (payload.type === 'wheel') listener(payload);
  };
  mouseEventEmitter.on('mouse', deliver);
  return () => {
    mouseEventEmitter.off('mouse', deliver);
  };
}
