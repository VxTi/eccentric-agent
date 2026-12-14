# ACP v1 — missing parts and known issues

Findings from the spec-compliance review of `feature/add-acp-support` against
[ACP v1](https://agentclientprotocol.com/protocol/v1). `docs/ACP.md` describes
what is implemented; this file lists what is not, and what is implemented
incorrectly.

## Spec deviations (MUST-level)

### `mcpServers` is accepted but ignored

The v1 spec requires that **all** Agents support connecting to stdio MCP
servers passed in `session/new` (and `session/load` / `session/resume`).
`packages/acp/src/acp.ts` accepts the field and drops it, so the session never
gains the client-provided tools. HTTP and SSE transports are optional
capability-gated extras and can stay unimplemented for now, but stdio is a
MUST. Either implement stdio MCP support in `session/new` or gate the session
creation on `mcpCapabilities` being advertised — today the agent advertises
nothing, which is honest, but the ignored field itself is the deviation.

## Bugs / correctness caveats

### Cross-session tool-update attribution

Sub-agent and tool-channel messages are forwarded from the process-wide event
bus (`EventName.AGENT_MESSAGE`), which carries no session identity. Each
session serializes its own turns, but two **different** sessions on the same
connection can run turns concurrently, so a tool update can be attributed to
the wrong session's `sessionId` in `session/update`. The code acknowledges
this; options: serialize turns globally, tag bus events with a session id, or
drop the global-bus forwarding for multi-session connections.

### `agentInfo.version` is hardcoded

`AGENT_INFO.version` is `'1.0.0'` in `acp.ts` instead of the package version.
Client-visible and misleading once the package versions. Read it from
`packages/acp/package.json` (or the workspace version) at build time.

## Smaller gaps (optional per spec, listed for completeness)

- No initial `pending` status on tool calls: the first `tool_call` update
  already carries `in_progress` or a terminal status. Allowed by the spec
  (status defaults to `pending`), but some clients render pending tools
  differently while input is streaming / approval is awaited.
- Tool `locations`, `rawInput`, and `rawOutput` are never sent; `kind` is
  derived from internal tool names and anything unmapped (e.g. `delegate_task`)
  renders as `other`.
- Other `session/prompt` content block types (`image`, `resource`) are silently
  dropped. Correct only because `promptCapabilities` does not advertise them;
  consider rejecting them with `-32602` instead of dropping, so misbehaving
  clients fail loudly.
- `resource_link` blocks are converted to markdown link lines. Meets the
  baseline MUST (the block is accepted), but the URI intent is only preserved
  as prose.

## Not implemented (optional, correctly unadvertised)

All of these require an advertised agent capability that we do not send, so
clients must not call them. Listed so the surface stays deliberate:

- `session/load` (`loadSession`), `session/resume`, `session/close`,
  `session/delete`, `session/list`, `session/set_title`.
- `session/set_mode`, `session/set_config_option`, `available_commands_update`,
  plans (`plan` / `plan_update` / `plan_removed`), `usage_update`,
  `agent_thought_chunk`, `user_message_chunk`.
- `notice`, `compaction_update`, `compaction_summary_chunk`, subagent updates
  (all capability-gated on the client side as well).
- Client-side methods: `fs/*`, `terminal/*`, `elicitation/*`.
- Authentication: `authMethods` is empty and `authenticate` is not handled;
  clients that require an auth flow will see no advertised methods.
- Input requests that do not gate a tool call (`prompt_user_options`) are
  answered as cancelled — by design, since there is no wire representation for
  them today.
