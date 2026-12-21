import { v7 as uuid } from 'uuid';

/** Streaming content accumulated so far, under the stable id consumers diff. */
export interface AccumulatedStreamBlock {
  id: string;
  content: string;
}

/** Appends `delta` to the block tracked under the stream part's `partId`,
 *  creating it — with its stable id — on first sight (a `start` part may be
 *  absent), and returns the accumulated block. */
export function aggregateStreamDelta(
  blocks: Map<string, AccumulatedStreamBlock>,
  partId: string,
  delta: string
): AccumulatedStreamBlock {
  const existing = blocks.get(partId);
  const content = (existing?.content ?? '') + delta;
  const id = existing?.id ?? uuid();
  blocks.set(partId, { id, content });
  return { id, content };
}
