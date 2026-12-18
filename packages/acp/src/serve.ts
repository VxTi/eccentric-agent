import { ndJsonStream } from '@agentclientprotocol/sdk/experimental/v2';
import { Readable, Writable } from 'node:stream';
import { loadEnv } from '@eccentric-agent/utils';
import { serve } from './serve-agent';

// Nothing but the ACP protocol may be written to stdout: an IDE parses the
// process output as ndjson, so any stray console output corrupts the stream.
function stdioStream() {
  // Node's web-stream adapters return loosely typed streams; the protocol
  // only carries bytes, so the boundary cast is exact here.
  return ndJsonStream(
    Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
    Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>
  );
}

const workingDirectory =
  process.env.ECA_CWD ?? process.env.CWD ?? process.cwd();

loadEnv(workingDirectory);

serve(stdioStream())
  .then(() => process.exit(0))
  // Startup failures must be visible: stderr is free, stdout is protocol.
  .catch((error: unknown) => {
    console.error(`ACP agent failed to start: ${String(error)}`);
    process.exit(1);
  });
