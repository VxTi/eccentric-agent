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
| `initialize` | Returns `protocolVersion: 1`, `agentInfo: { name: "eccentric-agent", title: "Eccentric Agent", version: <the real package version> }`, `agentCapabilities: { promptCapabilities: {} }` (text and `resource_link` content blocks only), `authMethods: []`. |
| `session/new` | Accepts `cwd` (passed to the agent) and stdio `mcpServers`, which are started per-session and scoped to it — their tools are live before the response, their processes are stopped when the session is torn down, and the user's global MCP config is untouched. Non-stdio entries (`http`, `sse`, unstable `acp`) are rejected with `-32602`. A server that fails to start does not fail the session (it is logged). Skills are discovered per session exactly as the TUI does; a failed discovery is likewise only logged. Returns `sessionId` — plus `configOptions` when the client advertised config-option support (see Config options below) — after which the agent sends one `available_commands_update` (see Slash commands below) — written to the stream right after the response, never before it. |
| `session/set_config_option` | Applies a config option by id (`model`, `reasoning_effort`, `auto_approve`) and returns the full refreshed option set. Requires the client to have advertised config-option support at `initialize` (otherwise `-32602`); unknown option ids or values, a non-string value for a select option, or a non-boolean `auto_approve` (also when the client did not advertise boolean support) are all rejected with `-32602`. Each applied change also emits a `config_option_update` (see Config options below). |
| `session/prompt` | `text` content blocks are joined with newlines and submitted as a single user message — unless the joined text begins with `/<command>` naming an advertised command (see Slash commands below), in which case the command's agent operation runs instead and no message reaches the model; `resource_link` blocks (the other baseline-required type) are appended as markdown link lines, and a `resource_link` with a `file://` URI is additionally passed to core as a referenced file so its content is attached as structured excerpts — other URI schemes have no structured channel in core and survive only as the link line. Content block types the agent does not support (`image`, `audio`, `resource`) are rejected with a `-32602` invalid-params error naming the block type; a rejected prompt never creates a turn, so the session stays usable. Assistant output is streamed back as `session/update` notifications with `sessionUpdate: "agent_message_chunk"`, labelled with the `messageId` of the assistant message they belong to; the model's reasoning streams alongside as `agent_thought_chunk` updates under the reasoning block's own `messageId` (always sent — no capability gates it). Each tool call is announced with `sessionUpdate: "tool_call"` (the tool's display name as `name`, the explicit `acpKind` from its tool definition, its description as `title`, status `pending`) with `rawInput` (the JSON-serializable tool arguments) and, for tools that know a file (`create_file`, `replace_in_file`, `read_file`, `find_in_file`), `locations` (`{path, line?}`). A second lifecycle message reports `in_progress` once the tool actually runs, and completion sends `sessionUpdate: "tool_call_update"` with the tool's output as text `content`, `rawOutput` and — for `create_file`/`replace_in_file` — a `{type: "diff", path, oldText?, newText}` content block built from the message's diff part (`oldText` omitted for new files); status is `completed` or `failed`. Terminal content is never sent. Responds with `stopReason: "end_turn"` (turn completed) or `"cancelled"` (turn aborted). |
| `session/request_permission` (agent → client) | Sent when a tool call needs approval, referencing the announced `toolCallId`. Options map to `allow_once`, `allow_always` and `reject_once`. A `cancelled` outcome or a failed request denies the tool call. |
| `elicitation/create` (agent → client) | Sent for an input request that does not gate a tool call (`prompt_user_options` questions; the TUI's model and effort pickers never reach ACP) when the client advertised `elicitation.form` at `initialize`. Always `mode: "form"`, scoped to the session; a single choice becomes a `type: "string"` property with `oneOf` options (`const` = the option's value, `title` = its label, disabled options are dropped), `allowMultiple` becomes a `type: "array"` multi-select with `minItems: 1`, and `allowTextInput` adds a free-text `type: "string"` property. An `accept` reply resolves the input response (typed text wins over a selection and resolves as the reserved `free-text` option id); `decline`, `cancel` and any unusable reply — including a failed request — resolve as cancelled. Without the `elicitation.form` capability the request is answered as cancelled without contacting the client (logged as `input request not supported over ACP`). |
| `session/cancel` | Interrupts the currently running turn (and any turn queued behind another one, which then returns `stopReason: "cancelled"`). The session stays usable: a prompt sent after the cancel completes starts a fresh turn. |

**Usage reporting:** each completed primary-agent step emits a `session/update` with `sessionUpdate: "usage_update"`, carrying `used` (the absolute primary context occupancy — the step's prompt plus its appended reply; snapshots replace each other and are never summed) and `size` (the active model's context window from the core model definition). Updates are sent only to the session that produced them — a sub-agent's usage never occupies the primary window and is never forwarded. `cost` is omitted because core has no pricing source. Core's cumulative `RESPONSE_TOKENS` counter (output tokens across primary and sub-agents) has no `usage_update` field and is deliberately not mapped.

**Config options:** a client that advertised `session.configOptions` at `initialize` receives the session's option set in the `session/new` response and a `session/update` with `sessionUpdate: "config_option_update"` whenever one changes (a `CONFIG_CHANGE` for `reasoning_effort` / `auto_approve`, or any `MODEL_CHANGE`). Three options are exposed: `model` (select over the model catalog; provider-bound models whose id is not a plain string are omitted because they cannot be addressed by a select value), `reasoning_effort` (select over the effort levels), and `auto_approve` (boolean — only offered when the client advertised `session.configOptions.boolean`, since ACP cannot render a boolean as a select). `IGNORED_FILES` is deliberately absent: it is not a user control in the TUI today. Clients without the capability get no options in the response, no updates, and `session/set_config_option` fails with `-32602`. Setting `auto_approve` here is why `session/set_mode` is not implemented: auto-approval is a config option, not a mode.

**Plans:** a client that advertised `plan` receives `session/update` notifications with `sessionUpdate: "plan"` full-snapshot entry lists while a `delegate_task` batch progresses — one entry per delegated task (`pending` → `in_progress` → `completed`; a failed task also completes, with its report appended to the entry content). The board is emptied with an empty `plan` once the batch settles. Clients without the capability never receive plan updates.

**Thoughts:** the model's reasoning text streams as `session/update` notifications with `sessionUpdate: "agent_thought_chunk"` — same shape as `agent_message_chunk` (`content` text block plus `messageId`), but the `messageId` identifies the reasoning block, never the assistant message. Chunks carry only the text not yet delivered (core reports accumulated reasoning under a stable per-block id, and the agent forwards the suffix delta; tracking resets when a new reasoning block starts). Unlike plans, notices and compaction there is **no capability gate**: the ACP spec has no capability for thought chunks, so they are always sent — a client that renders them poorly owns that rendering.

**Sub-agents:** a client that advertised `subagents` (any object, including `{}`) at `initialize` sees every `delegate_task` task as its own child session. As soon as a task agent starts, the agent sends a `session/update` with `sessionUpdate: "subagent_update"` on the **parent** session — the child's `sessionId`, `title` (the task name), `description` (the goal) and `state: {state: "running"}` — before any of the child's traffic. Everything the child produces then carries the child `sessionId`: `agent_message_chunk`s for its text, `agent_thought_chunk`s for its reasoning, `tool_call`/`tool_call_update` for its tool calls (same name/kind/status/content mapping as the parent's), `plan` snapshots for its own delegated boards, and `session/request_permission` for its approvals — the same client that owns the parent answers them; nothing is auto-denied (a child mirrors the primary's auto-approve setting). The delegating `delegate_task` tool call is itself announced as a `tool_call` (`Delegate Task`, kind `think`, `in_progress`) whose `content` carries one `{type: "session", sessionId}` block per announced child, and completes once every child has settled; each child settles with a `subagent_update` of `state: {state: "idle", stopReason}` — `end_turn` on success, `error` on failure, `cancelled` when the turn was interrupted. Client ids stay per-session (child `messageId`s and `toolCallId`s are independent of the parent's), so clients must key their state by session id.

Clients **without** the capability keep the flattened parent-only view: no `subagent_update` is ever sent, child tool traffic arrives as updates on the parent's `delegate_task` tool call (marked internally with the producing child's session id so the agent never duplicates it), and child text/reasoning is not forwarded. `capabilities` is never set on a `subagent_update`: per-child cancellation (`SubagentSessionCapabilities.cancel`) is not implemented, so a child cannot be cancelled individually — `session/cancel` on the parent stops the whole turn (and thereby every running child, which then reports `idle`/`cancelled` — the turn waits up to a few seconds for those terminal updates before it finishes); a `session/cancel` addressed to a child session id is ignored.

**Slash commands:** the agent advertises its slash commands with a `session/update` notification of `sessionUpdate: "available_commands_update"`, sent once after `session/new` (skills are discovered per session, like the TUI does) and re-sent whenever the skill set changes (`SKILL_LOADED` / `SKILL_ACTIVATED` / `SKILL_DEACTIVATED`). The list is built from the agent-level command definitions core shares with the TUI (`packages/core/src/commands.ts`), so the two front ends cannot drift: `clear`, `compact`, `effort`, `model`, plus one command per toggleable skill — always-included skills are excluded because they cannot be switched off, and each command carries the shared description (`input` is not set; every command accepts unstructured trailing text). Per the [spec](https://agentclientprotocol.com/protocol/v1/slash-commands) there is **no dedicated invocation method**: the client sends the command as plain text in `session/prompt` (e.g. `{"type": "text", "text": "/clear"}`), everything after the command name is the command's input, and a prompt whose first text block does not name an advertised command is an ordinary prompt. Command semantics: `/clear` clears the context exactly like the TUI and follows it with a `usage_update` of `used: 0`; `/compact` runs and awaits a compaction (surfacing `compaction_update`s to capable clients); `/effort` cycles to the next reasoning-effort level without input and sets a named level with input (`/effort high`), reporting the result as a notice; `/model` sets a model from the catalog by id (`/model openai/gpt-6-luna`) or reports the current model without input; a skill name toggles the skill, announcing `Using skill \`x\`` or `Deactivated skill \`x\``. Feedback is delivered as GENERIC messages (assistant text, or `notice` updates for clients that advertised `session.notices`).

**Excluded TUI commands** — no protocol equivalent:

- `quit`: exits the TUI process; over ACP the client owns the process lifecycle.
- `diff`: renders the session's file changes as a TUI app view; ACP receives
  diffs per tool call instead.
- `mcp`: renders loaded MCP servers and their tools as a TUI app view.
- `lsp`: renders language-server state as a TUI app view.
- `system-prompt`: prints the current system prompt in the TUI (confirmed to
  be a display-only view); there is no client display channel for it.

**Not implemented yet** — the agent rejects or ignores these:

- `authenticate` / auth methods (`authMethods` is empty).
- `session/load`, `session/list`, `session/resume`, `session/close`, `session/delete`.
- `session/set_mode`, `session/set_title`.
- URL-mode elicitations: only `mode: "form"` is sent, and only to clients that advertised `elicitation.form`.
- Client-side `fs/*` and `terminal/*` methods.
- Image and embedded-resource prompt content. Supporting them means advertising
  `promptCapabilities.image` / `promptCapabilities.embeddedContext` and adding
  core multimodal input; until then such blocks are rejected with `-32602`
  rather than silently dropped. This is a separate feature decision (follow-up).

**Behavioral contract:**

- One client connection per process. A second connection is rejected with `ACP: this agent serves a single client connection`.
- Each ACP session maps to an independent agent session with its own conversation state.
- Sessions are in-memory only and torn down when the client disconnects.
- Turns are serialized per session: a second `session/prompt` queues until the first turn ends (a failed turn does not break the queue).

### Client capabilities honoured

What the agent reads from `clientCapabilities` at `initialize`, and what each gate controls:

| Capability (read at `initialize`) | Governs |
| --- | --- |
| `session.configOptions` | `configOptions` in the `session/new` response, `config_option_update`s, and whether `session/set_config_option` works at all; `.boolean` additionally offers the `auto_approve` option. |
| `session.notices` | GENERIC messages (skill toggles, model/effort feedback, compaction notices, errors) arrive as `notice` updates instead of plain `agent_message_chunk` text. |
| `session.compaction` | `compaction_update`s while the context is compacted. |
| `plan` | `plan` snapshots for `delegate_task` batches (parent and children). |
| `subagents` | Delegated tasks are presented as child sessions via `subagent_update`; without it the flattened parent-only view is kept. |
| `elicitation.form` | Non-tool input requests (`prompt_user_options`) are sent as `elicitation/create`; without it they are answered as cancelled without contacting the client. |

Everything else advertised by a client is ignored. There is no capability for thought chunks (`agent_thought_chunk`), so those are always sent.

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

**Sub-agent child sessions do not show up.** Child sessions are only presented when the **client** advertised `subagents` at `initialize` — the agent never sends `subagent_update` on its own initiative. When a capable client shows no children:

1. **Check the capability.** `clientCapabilities.subagents` must be present at `initialize` (any object, including `{}` — its content is not read). A client that adds the capability after connecting must reconnect: it is captured once per connection and never re-read. A capable client that still sees nothing should log its `initialize` params and confirm the field is inside `clientCapabilities`, not at the top level.
2. **Key client state by session id.** All child traffic (message chunks, thought chunks, tool calls, plans, permission requests) arrives with the **child's** `sessionId` in the `session/update` envelope, and the child's `messageId`s and `toolCallId`s are independent of the parent's — the official spec's example clients key their state by session id; a client that assumes one session per connection will attribute child output to the parent or drop it.
3. **The child session id is not a real ACP session.** It exists only as a routing label on `session/update`s (and on `session/request_permission`); it is not registered with the agent's session manager, so `session/prompt`, `session/cancel` or any other method addressed to it fails or is ignored. The child cannot be prompted or cancelled individually — cancel the parent instead.
4. **The delegating tool call carries the links.** The `delegate_task` `tool_call`'s `content` holds one `{type: "session", sessionId}` block per announced child; if a client renders the delegate call but no children, compare those ids against the `subagent_update` `sessionId`s. Children only appear while the parent's turn runs — the ids go stale after the turn, so a client replaying an old update list must not expect live sessions.
5. **Check the log.** Per-session events land in `sessions/<parentSessionId>/session.log`; a `subagent_update` delivery failure is logged there (`failed to deliver session/update to client`).

A client **without** the capability keeps the flattened view and sees no `subagent_update` at all — that is the intended degradation, not a bug; child output arrives as updates on the parent's `delegate_task` tool call and child text is not forwarded.
