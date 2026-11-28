import { PassThrough } from 'node:stream';
import type { MouseListener, WheelListener } from '../rendering/hooks';
import {
  createInkStdin,
  type MouseEvent,
  mouseEventEmitter,
} from '../lib/mouse-input';

/** A left-button move event at viewport coordinates (x, y). */
export const move = (x: number, y: number): MouseEvent => ({
  kind: 'move',
  button: 0,
  x,
  y,
});

/** A left-button press event at viewport coordinates (x, y). */
export const leftDown = (x: number, y: number): MouseEvent => ({
  kind: 'down',
  button: 0,
  x,
  y,
});

/** A fake stdin stream wired to `createInkStdin`, plus a raw-write helper. */
export function createFakeStdin(): {
  stdin: NodeJS.ReadStream;
  write: (chunk: string) => void;
} {
  const source = new PassThrough();
  source.setEncoding('utf8');
  const stdin = createInkStdin(source as unknown as NodeJS.ReadStream);

  return {
    stdin,
    write: chunk => {
      source.emit('data', chunk);
    },
  };
}

/** Subscribes a mouse listener and returns its unsubscribe function. */
export function onMouse(listener: MouseListener): () => void {
  mouseEventEmitter.on('mouse', listener);
  return () => {
    mouseEventEmitter.off('mouse', listener);
  };
}

/** Subscribes a wheel listener and returns its unsubscribe function. */
export function onWheel(listener: WheelListener): () => void {
  mouseEventEmitter.on('wheel', listener);
  return () => {
    mouseEventEmitter.off('wheel', listener);
  };
}
