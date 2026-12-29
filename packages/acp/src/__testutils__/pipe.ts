import type { AnyMessage } from '@agentclientprotocol/sdk';

/** The stream pair an app connects over in tests: the same shape both protocol
 *  versions' `Stream` type declares. */
export interface PipeStreams {
  writable: WritableStream<AnyMessage>;
  readable: ReadableStream<AnyMessage>;
}

interface Connectable<Connection> {
  connect(target: PipeStreams): Connection;
}

export interface Pipe<Connection> {
  connection: Connection;
  close: () => void;
}

// Manually pumped pipe instead of two TransformStreams: a TransformStream side
// stays open when the peer connection closes, so a dropped client could never
// be simulated. Ending the agent's incoming stream is what a real transport
// does when the client disconnects.
/** Connects an agent app and a client app over an in-memory pipe. Entry-
 *  agnostic: both protocol versions' apps and connections satisfy it
 *  structurally. */
export function connectOverPipe<Connection>(
  agentApp: Connectable<unknown>,
  clientApp: Connectable<Connection>,
  onAgentMessage?: (message: AnyMessage) => void
): Pipe<Connection> {
  let agentInputController!: ReadableStreamDefaultController<AnyMessage>;
  const agentInput = new ReadableStream<AnyMessage>({
    start: controller => {
      agentInputController = controller;
    },
  });
  const clientInput = new TransformStream<AnyMessage, AnyMessage>();
  const clientInputWriter = clientInput.writable.getWriter();
  const agentOutput = new WritableStream<AnyMessage>({
    write: chunk => {
      onAgentMessage?.(chunk);
      return clientInputWriter.write(chunk);
    },
  });
  const clientOutput = new WritableStream<AnyMessage>({
    write: chunk => agentInputController.enqueue(chunk),
  });
  agentApp.connect({ writable: agentOutput, readable: agentInput });
  const connection = clientApp.connect({
    writable: clientOutput,
    readable: clientInput.readable,
  });
  return {
    connection,
    close: () => {
      try {
        agentInputController.close();
      } catch {
        // The agent may already have torn this pipe down (e.g. the
        // single-client refusal closes the connection at connect time).
      }
    },
  };
}
