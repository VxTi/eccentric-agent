# Agent Client Protocol (ACP)

## 1. What is ACP

The [Agent Client Protocol](https://agentclientprotocol.com) (ACP) is a JSON-RPC protocol that lets a code editor or other client drive a coding agent running as a subprocess over stdio. This repo implements the **agent** side of **ACP protocol version 1**, using the official [`@agentclientprotocol/sdk`](https://www.npmjs.com/package/@agentclientprotocol/sdk). The implementation lives in `packages/acp/`.

## 2. Running the agent

The ACP agent is a stdio process: it reads newline-delimited JSON-RPC requests from stdin and writes responses and notifications to stdout.

**Production** — build the binary, then run it (directly or via the npm bin declared in `packages/acp/package.json`):

```sh
pnpm run build        # produces packages/acp/dist/acp.js via build.ts (esbuild, with a node shebang)
./node_modules/.bin/eccentric-agent-acp    # equivalent: node packages/acp/dist/acp.js
```

**Development** — run the TypeScript entry point directly with vite-node:

```sh
pnpm run start:acp    # vite-node packages/acp/src/serve.ts
```

### Environment

- The agent's working directory is `ECA_CWD`, falling back to `CWD`, falling back to `process.cwd()`.
- API keys and other configuration come from the env files loaded by `loadEnv` (the same mechanism the TUI uses, in `packages/utils/src/env.ts`). The **first** existing file in the working directory wins, checked in this order: `.env`, `.env.json`, `.env.<name>.json`, `.env.<name>`, `.secrets.json`. Existing environment variables always take precedence over file values.

### Shutdown

- `SIGINT` / `SIGTERM`: the connection is closed and the process exits.
- Closing stdin tears down the connection and **all sessions** (running turns are aborted).

## 3. Wiring it up

### Zed

Add the agent to `~/.config/zed/settings.json`:

```json
{
  "agent": {
    "custom_servers": {
      "eccentric-agent": {
        "source": "custom",
        "command": "/Users/<you>/.nvm/versions/node/<version>/bin/node",
        "args": ["/absolute/path/to/eccentric-agent/packages/acp/dist/acp.js"]
      }
    }
  }
}
```

(`args` points at the bundled script; the binary speaks newline-delimited JSON-RPC on stdio by itself. Diagnostics go to the application log file, one timestamped line per protocol event — see Troubleshooting.)

Why the absolute `node` path: Zed spawns the agent process directly, without a login shell. A GUI process inherits `launchd`'s minimal PATH, so `#!/usr/bin/env node` (used by the `eccentric-agent-acp` bin) fails to find an nvm-managed node and the process exits instantly — Zed then reports "Server stopped". The trade-off is that the path hardcodes the nvm node version and must be updated after a node upgrade.

### Any other ACP client

Spawn the binary, connect the child's stdin/stdout to the client, and speak newline-delimited JSON (one JSON-RPC message per line) — framing compatible with the SDK's `ndJsonStream`. The SDK ships both client and agent-side helpers (`@agentclientprotocol/sdk`).

## 4. Protocol surface

What the agent implements today:

| Method | Behavior |
| --- | --- |
| `initialize` | Returns `protocolVersion: 1`, `agentInfo: { name: "eccentric-agent", title: "Eccentric Agent", version: "1.0.0" }`, `agentCapabilities: { promptCapabilities: {} }` (text and `resource_link` content blocks only), `authMethods: []`. |
| `session/new` | Accepts `cwd` (passed to the agent); `mcpServers` is accepted but ignored. Returns `sessionId`. |
| `session/prompt` | `text` content blocks are joined with newlines and submitted as a single user message; `resource_link` blocks (the other baseline-required type) are appended as markdown link lines. Assistant output is streamed back as `session/update` notifications with `sessionUpdate: "agent_message_chunk"`, labelled with the `messageId` of the assistant message they belong to. Each tool call is announced with `sessionUpdate: "tool_call"` (the tool's display name as `name`, the explicit `acpKind` from its tool definition, its description as `title`, status `pending`) with `rawInput` (the JSON-serializable tool arguments) and, for tools that know a file (`create_file`, `replace_in_file`, `read_file`, `find_in_file`), `locations` (`{path, line?}`). A second lifecycle message reports `in_progress` once the tool actually runs, and completion sends `sessionUpdate: "tool_call_update"` with the tool's output as text `content`, `rawOutput` and — for `create_file`/`replace_in_file` — a `{type: "diff", path, oldText?, newText}` content block built from the message's diff part (`oldText` omitted for new files); status is `completed` or `failed`. Terminal content is never sent. Responds with `stopReason: "end_turn"` (turn completed) or `"cancelled"` (turn aborted). |
| `session/request_permission` (agent → client) | Sent when a tool call needs approval, referencing the announced `toolCallId`. Options map to `allow_once`, `allow_always` and `reject_once`. A `cancelled` outcome or a failed request denies the tool call. |
| `session/cancel` | Interrupts the currently running turn (and any turn queued behind another one, which then returns `stopReason: "cancelled"`). The session stays usable: a prompt sent after the cancel completes starts a fresh turn. |

**Usage reporting:** each completed primary-agent step emits a `session/update` with `sessionUpdate: "usage_update"`, carrying `used` (the absolute primary context occupancy — the step's prompt plus its appended reply; snapshots replace each other and are never summed) and `size` (the active model's context window from the core model definition). Updates are sent only to the session that produced them — a sub-agent's usage never occupies the primary window and is never forwarded. `cost` is omitted because core has no pricing source. Core's cumulative `RESPONSE_TOKENS` counter (output tokens across primary and sub-agents) has no `usage_update` field and is deliberately not mapped.

**Not implemented yet** — the agent rejects or ignores these:

- `authenticate` / auth methods (`authMethods` is empty).
- `session/load`, `session/list`, `session/resume`, `session/close`, `session/delete`.
- `session/set_mode`, `session/set_title`.
- Plans, and tool call `locations` and `rawInput`/`rawOutput`.
- Input requests that do not gate a tool call (the `prompt_user_options` tool): they are answered as cancelled.
- Client-side `fs/*`, `terminal/*`, and `elicitation` methods.

**Behavioral contract:**

- One client connection per process. A second connection is rejected with `ACP: this agent serves a single client connection`.
- Each ACP session maps to an independent agent session with its own conversation state.
- Sessions are in-memory only and torn down when the client disconnects.
- Turns are serialized per session: a second `session/prompt` queues until the first turn ends (a failed turn does not break the queue).

## 5. Troubleshooting

**Agent exits immediately / IDE shows "Server stopped".** Two causes, both seen in the wild:

- The bundled script is missing: `pnpm run build` produces it, but `pnpm run sanity` (and any `pnpm -r clean`) deletes it — rebuild before launching the IDE. Confirm with `ls packages/acp/dist/acp.js`.
- The GUI process cannot resolve `node` on its PATH (nvm installs are invisible to launchd). Use the absolute node path in the Zed snippet above, or verify manually: `PATH=/usr/bin:/bin /Users/<you>/.nvm/versions/node/<version>/bin/node packages/acp/dist/acp.js` must answer an initialize request.

The process also exits as soon as the connection closes (e.g. when stdin closes) — that is expected behavior, not a crash.

**No output in the IDE.** Everything the agent writes to **stdout** is protocol: stray logging would corrupt the stream, so nothing in the ACP path prints to stdout. The server does log one line per protocol event (initialize, session/new, session/prompt with block count, stop reasons, session/cancel, refused connections, notify failures) — message text is never logged. Logs live in the per-user application directory: connection-level events go to `eccentric-agent.log`, session events go to `sessions/<sessionId>/session.log` — e.g. `~/Library/Application Support/Eccentric Agent/` on macOS, `%APPDATA%\Eccentric Agent\` on Windows, and `$XDG_DATA_HOME/Eccentric Agent/` (default `~/.local/share`) on Linux. Files are appended across runs; when they cannot be written, lines fall back to **stderr**, which stays free.

**Unknown session errors (`-32002`) after restarting the agent.** `session/prompt` for a session id the process does not know returns `sessionNotFound` (`-32002`). Sessions are in-memory only — there is no persistence across process restarts, and `session/load` is not implemented. Create a new session with `session/new`.

**Smoke-test by hand.** Feed a single-line `initialize` request over stdin and check the response line:

```sh
echo '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{}}}' | node packages/acp/dist/acp.js
```

You should get one JSON line back with `protocolVersion: 1` and `agentInfo.name: "eccentric-agent"`.
