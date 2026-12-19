# Dual-stack migration map: serve ACP v1 + v2 from one `eca-acp` binary

Working hand-off for adding a v1 adapter next to the (already migrated) v2 app,
routed per connection with the SDK's `AgentProtocolRouter`.

Context: JetBrains Air offers `protocolVersion: 1` to manual `acp.json` agents
and never retries with v2 (verified on the wire: our v2 app answers a v1 offer
with `-32022 {"requested":1,"supported":[2]}` and Air gives up after retries).
The v2 app is complete and green; this doc describes the dual stack.

Sources: installed SDK 2.15.0 under `packages/acp/node_modules/@agentclientprotocol/sdk`
(entrypoints: `.` = stable v1, `./unstable` = full v1, `./experimental/v2` =
stable v2 draft, `./experimental/v2/unstable` = full v2 draft). The repo-root
node_modules has NO copy of the SDK — `packages/acp/node_modules/...` is the
only dist instance, so the router and both apps share one zod/schema instance.
Treat the field claims below as a map: verify exact shapes against the `.d.ts`
files before relying on them.

## Architecture

One version-neutral engine + two thin app adapters + the router:

- `agent-engine.ts` (new): version-neutral state — `SessionManager` ownership,
  prompt registries, child-session registry, elicitation capture,
  single-connection policy, `shutdown()`.
- `acp.ts` stays the v2 adapter (optionally rename `acp-v2.ts`), registering
  v2 handlers over the engine (as today).
- `acp-v1.ts` (new): v1 `agent()` app (root SDK entry) registering the v1
  surface over the same engine.
- `serve-agent.ts`: build TWO `AcpV2` instances (one per version), wire
  `agentProtocolRouter().withV1(v1App).withV2(v2App)`, `router.connect(stream)`,
  `await router.closed`. Do NOT register one `AcpV2` for both (its
  single-connection refusal would close the router's candidate route on a
  repeated `initialize` that switches version).

## v1 ↔ v2 schema delta (per feature)

### initialize
- v1 request: `{ protocolVersion, clientCapabilities?, clientInfo?: Implementation | null }`;
  v2: `{ protocolVersion, info: Implementation (required), capabilities? }`.
- v1 response: `{ protocolVersion, agentCapabilities?, authMethods?, agentInfo? }`;
  v2: `{ protocolVersion, info (required), capabilities?, authMethods? }`.
- v1 `AgentCapabilities` = `{ loadSession?, promptCapabilities?, mcpCapabilities?, sessionCapabilities?, auth? }`
  (prompt/MCP at top level, `PromptCapabilities` fields are booleans).
  v2 `AgentCapabilities` = `{ session?: SessionCapabilities, auth? }` with
  prompt/mcp inside `session`; v2 `PromptCapabilities` fields are capability
  objects. `PROMPT_CAPABILITIES = {}` is valid in both.
- v1 `ClientCapabilities` = `{ fs?, terminal?, session? (configOptions.boolean
  / notices / compaction), subagents?, plan?, auth?, elicitation? }`.
  v2 `ClientCapabilities` = `{ auth?, elicitation? }` only — everything else
  baseline. `elicitation` is the only surviving gate.
- v1 bindings do NOT check the requested version (echo `protocolVersion: 1`).
  v2 bindings throw `-32022` `RequestError.unsupportedProtocolVersion` for a
  requested version < 2 — this is what Air hits today.

### session/new
- v1 request: `{ cwd, additionalDirectories?, mcpServers (REQUIRED), systemPrompt? }`;
  v2: `mcpServers` optional.
- v1 response: `{ sessionId, modes?, configOptions? }`; v2:
  `{ sessionId, configOptions?, availableCommands? }` — no `modes` (mode
  selection is a config option with `category: "mode"` in v2).
- Config option key renames: v1 `id` ↔ v2 `configId`. `select` and `boolean`
  types exist in both; in v2 both are baseline (no client capability); in v1
  boolean requires `clientCapabilities.session.configOptions.boolean`.
- v1 `McpServer` transports include `http`/`sse`; v2 keeps `stdio`/`http`
  (`McpCapabilities = { stdio?, http? }`, no `sse`). `assertSupportedMcpServers`
  is exported only from the v2 entry — the v1 adapter keeps our own stdio-only
  rejection.

### session/load, list, resume, close
- v1 stable also has `session/list` (`{ cwd?, cursor? }` → `{ sessions, nextCursor? }`),
  `session/resume` (`{ sessionId, cwd, additionalDirectories?, mcpServers?, systemPrompt? }`
  → `{ modes?, configOptions? }`, NO `replayFrom`), `session/close` (`{ sessionId }`).
  v1 `session/load` (`LoadSessionRequest`) is gated on
  `agentCapabilities.loadSession` — HEAD never implemented it; keep it that way.
- v2 `session/resume` adds `replayFrom?: ReplayFrom`; v2 `SessionInfo` gains
  `additionalDirectories?` and branded `AbsolutePath` paths.
- v1 first pass: implement `session/list` (same logic as v2), skip
  `session/resume`/`session/close` for parity with the pre-migration agent
  unless trivial.

### session/prompt
- v1 request: `{ sessionId, prompt: ContentBlock[] }` — no `idempotencyKey`.
- v1 response: `{ stopReason }` — COMPLETION semantics; v2 responds at
  insertion with `{ messageId }` and reports completion via `state_update` idle.
  THE core behavioral delta. v1 failures must surface as a JSON-RPC error
  response (v1 `StopReason` = `end_turn | max_tokens | max_turn_requests |
  refusal | cancelled` — NO `error` value).
- `ContentBlock` unions: same five variants in both; v2 adds `_${string}`
  unknown arms (why v2 code needs explicit predicates). Baseline accept set is
  `text` + `resource_link` in both.

### session/update notification deltas (v1 shape)
- Envelope: v1 `SessionNotification { sessionId, update }` (v2 renames the type
  only).
- v1 KEEPS the `tool_call` announce variant (`ToolCall` with required `title`)
  + `tool_call_update` patch — the v2 app collapsed to upsert-only; v1 needs
  the announce/update split.
- v1 diff content: `Diff { path, oldText?, newText }` per file part; v2 uses
  `Diff { changes: DiffChange[], patch? }`. v1 sink must emit the flat blocks.
- v1 `plan` (plain, whole-board `Plan { entries }`) exists; `plan_update` /
  `plan_removed` exist in v1 but are gated on `clientCapabilities.plan`.
  `PlanEntryStatus` has no `cancelled` in v1 (map failed → completed, as HEAD did).
- `available_commands_update`: v1 `AvailableCommand` has NO `type: "command"`.
- `config_option_update`: same name, gated on
  `clientCapabilities.session.configOptions` in v1; inner field `id`.
- `notice` gated on `clientCapabilities.session.notices`; `compaction_update`
  gated on `clientCapabilities.session.compaction` (v1 status field required);
  both baseline in v2.
- `subagent_update` / `session_message` / `session_message_chunk` / `session`
  tool-call content: gated on `clientCapabilities.subagents` in v1 — when
  absent, suppress child-session announcement AND the child input-request
  routing (permission/elicitation for child sessions).
- v2-only updates the v1 sink must never send: `state_update`, `user_message`,
  `agent_message`, `agent_thought`, `tool_call_content_chunk`, `terminal_update`,
  `terminal_output_chunk`, `replay_complete`.
- `tool_call_update` capabilities field (`ToolCallCapabilities { cancel? }`)
  is v2-only — omit in v1. `ToolCallStatus` gains `paused`/`cancelled` in v2.
- `usage_update` v1 requires `used`/`size` (our absolute snapshots are fine);
  `session_info_update` identical; `compaction_summary_chunk` unused by us.

### session/request_permission
- v1: `{ sessionId, toolCall: ToolCallUpdate (REQUIRED, full update), options }`.
  v2: `{ sessionId, title (required), description?, subject?, options }`.
  Outcomes and `PermissionOption { optionId, name, kind }` identical. The v1
  adapter must thread the announced tool-call identity from the mapper into the
  permission request.

### elicitation
- `CreateElicitationRequest` (mode form/url) + response identical in both; v2
  requires `type`/`properties` in `requestedSchema` (our builder always sets
  both) — one builder serves both. `elicitation/complete` unused.

### fs / terminal (client methods)
- v1 `CLIENT_METHODS` include `fs/*` and `terminal/*`; v2 has NONE. Our agent
  never issues them — no code needed; just don't grow them in v1.

### set_config_option / set_mode / cancel / auth
- v1 `SetSessionConfigOptionRequest`: `({ type: "boolean", value: boolean } |
  { value: SessionConfigValueId }) & { sessionId, configId }` — the id arm has
  NO `type` discriminator. Dispatch on `typeof value === 'boolean'` in v1;
  dispatch on `type` in v2.
- `session/set_mode` is v1-only (we never implemented it). v1 `CancelNotification`
  = v2 `CancelSessionNotification` (same wire shape). Auth method names differ
  (`authenticate`/`logout` vs `auth_login`/`auth_logout`); we advertise
  `authMethods: []` and register none.

## App/binding API delta
- Same app API shape in both entries (`agent()`, `AgentApp.connect`,
  `onRequest`/`onNotification`, `AgentRequestContext { method, params, signal,
  client, requestId }`, shared `RequestError` from core/jsonrpc).
- v2 `AgentConnection` adds `initialized: Promise<InitializationSnapshot>`.
- v2 removes `AgentContext.createTerminal`; client handler map shrinks to
  `session_request_permission` + `elicitation_create`.
- v1 handler map: `initialize, session_new, session_load, session_list,
  session_delete, session_set_title, session_resume, session_close,
  session_set_mode, session_set_config_option, authenticate, logout,
  auth_status, session_prompt`; notification: `session_cancel`.
- `AgentProtocolRouter` is exported ONLY from the v2 entry; `AgentConnector`
  is a minimal structural type — both entries' `AgentApp` satisfy it directly
  (v1 app's runtime honors `deferConnectHandlers` and exposes
  `startConnectHandlers`). No adapter interface needed.
- Nothing we need is v2-unstable-only; `./experimental/v2` (stable draft) suffices.

## Router integration details (from dist/protocol-router.d.ts/.js)
- `agentProtocolRouter()` → router; `withV1(app)` / `withV2(app)` fluent.
- Waits for the client's `initialize`; selects the highest configured version
  ≤ requested. Rewrites initialize params per version (strict when requested
  == selected; lenient drop when client asked newer). On v2, request IDs must
  be string or integer.
- Client may REPEAT `initialize` to fall back; a repeat selecting the other
  version opens a candidate route and retires the old one (its sessions are
  torn down — acceptable, matches router contract).
- `router.connect(stream)` returns `AgentConnectionLifecycle & { closed }` —
  NO `close()`. SIGINT/SIGTERM must shut down via the apps: track the live
  connection per `AcpV2` and add a `shutdown()` calling `connection.close()`.
- Teardown propagation works: client disconnect ends implementation inputs →
  each `AcpV2`'s connection.signal abort listener fires → `sessions.teardownAll()`.
- Capability-claim hazard: when a client downgrades v2 → v1 through the router,
  the router fabricates v1 capabilities (`plan: {}`,
  `session.configOptions.boolean: {}` etc.) — the v1 gates then claim support.
  Acceptable (a v2 client can render those); document the choice.
- `serve.ts` (`ndJsonStream` over stdio) is unchanged; the transport is
  version-agnostic.

## File-by-file plan
- `acp.ts` → extract engine to `agent-engine.ts`; keep v2 adapter. New
  `acp-v1.ts` for the v1 surface.
- `prompt-turn.ts` → extract a neutral turn runner; v2 keeps insertion-ack
  machinery (`PromptRegistry`, `-32800` drop-on-cancel); v1 resolves the pending
  prompt with `{ stopReason }` at turn end (or rejects with `RequestError` for
  failures). v1 queuing: prompts arriving during active work are serialized by
  `Session.enqueueTurn`; `session/cancel` aborts queued turns → their responses
  resolve with `stopReason: "cancelled"`.
- `update-mapper.ts` → extract neutral logic (suffix tracking, message routing,
  plan bookkeeping, status/location/severity mapping) into an `UpdateSink`
  abstraction; implement the v2 sink (today's `notify*`) and a v1 sink
  (announce/update split, flat diffs, gating, `id` fields, no v2-only updates).
- `input-requests.ts` → neutral elicitation; version-specific permission
  payload via a `requestPermission(...)` seam (v1 needs `toolCall`).
- `config-options.ts` → neutral model; map to v2 (`configId`, boolean
  baseline) or v1 (`id`, boolean gated on capability, select fallback when
  boolean not advertised — keep the Off/On fallback).
- `commands.ts` → `type: 'command'` only for v2.
- `content-blocks.ts` → structural predicates already version-neutral; type
  params as a minimal structural union both entries assign to.
- `lifecycle.ts` → `listSessions` reusable for v1; resume/close/reject stay v2.
- `subagents.ts` → registry/forwarder neutral; emission gated on v1
  `clientCapabilities.subagents` (suppress children entirely when absent).
- `mcp-servers.ts` → shared; capability constants need one form per version
  (v1 `mcpCapabilities: { stdio: {} }` top-level, v2 `session.mcp`).
- `serve-agent.ts` → router wiring + app shutdown. `index.ts` → export updates.

## Test plan
- Existing v2 tests stay untouched (pure engine refactor must not move them).
- New v1 harness (root-entry `client()`): initialize with
  `{ protocolVersion: 1, clientInfo, clientCapabilities: { session:
  { configOptions: { boolean: {} } }, plan: {}, subagents: {},
  elicitation: { form: {} } } }` plus gate-omitting variants; v1 completion
  contract (`stopReason`); `connectOverPipe` is entry-agnostic and shareable.
- Router tests in `serve.test.ts` (raw ndjson): v1 initialize →
  `protocolVersion: 1` v1 response; v2 initialize → `2` (existing test keeps
  passing once serve routes); `protocolVersion: 0` → `-32022` with
  `supported: [1, 2]`.

## Risk checklist
1. v1 prompt completion semantics (resolve with stopReason; error → JSON-RPC
   error response, never `stopReason: "error"`).
2. Six v1 capability gates (configOptions boolean, notices, compaction, plan,
   subagents, elicitation.form) — miss one and stock v1 clients get unknown
   updates (spec violation).
3. v1 `request_permission` needs the full `ToolCallUpdate` — identity plumbing
   from the mapper, including when the announce hasn't been sent yet.
4. Router lifecycle: no `close()` on routed connection; version-switch teardown;
   fabricated v1 capabilities on downgrade.
5. v2 boundary casts on unknown-variant arms must not leak into shared code
   (v1 unions are closed).

## As-built (2026-12-18)

All four steps landed. Final layout and the decisions the implementation added
on top of the plan. Since the restructure into version directories, `src/` is
split into `common/` (the version-neutral engine and interop layer a future v3
would reuse unchanged), `v1/` (the v1 adapter + v1-only wire mappers) and
`v2/` (the v2 adapter + v2-only machinery); `serve-agent.ts`, `serve.ts`,
`logger.ts`, `version.ts` and `index.ts` stay at the top level, and a version
directory only ever imports from `common/`, never the reverse.

- `common/agent-engine.ts` — `AgentEngine` owns the `SessionManager`,
  per-session `PromptRegistry` lifecycle (`common/prompt-registry.ts`, shared
  because the engine and the lifecycle options own it),
  `ChildSessionRegistry`, elicitation capture and the connection policy; both
  adapters share ONE engine instance created in `serve-agent.ts`.
- `v2/acp.ts` (`AcpV2`) and `v1/acp.ts` (`AcpV1`) are thin adapters over the
  engine; both take `AcpParams { engine?: AgentEngine }` and expose
  `connect(stream | ClientApp)` and `shutdown()`.
- `common/update-sink.ts` holds the `UpdateSink` interface, the neutral
  snapshot types and the neutral mappings; `v2/update-mapper.ts` holds
  `V2UpdateSink` and the v2 wire helpers; `v1/update-mapper.ts` holds
  `V1UpdateSink` and the v1 wire mappers (announce/update split, flat diffs,
  capability gates).
- The remaining shared pieces live in `common/`: `config-options.ts` (neutral
  option model; `v2/config-options.ts` adds the v2 wire mapping),
  `commands.ts` (neutral commands + slash handling; `v2/commands.ts` adds the
  `type: 'command'` wrapper), `lifecycle.ts` (`listSessions`, `setupSession`,
  `rejectChildSession`; `v2/lifecycle.ts` adds `resumeSession`/`closeSession`),
  `mcp-servers.ts` (the v2-shaped `MCP_CAPABILITIES` constant lives in
  `v2/acp.ts`), `input-requests.ts` (elicitation + the
  `PermissionPayloadBuilder` seam), `content-blocks.ts`, `subagents.ts` and
  `types.ts`.
- `common/turn-runner.ts` has the neutral `TurnRunner`; the v2 insertion-ack
  contract settles through `onPromptAccepted`, v1 resolves from the
  `TurnOutcome` at completion. `v2/prompt-turn.ts` holds `runPrompt` (the
  idempotency handling, the `-32800` drop-on-cancel contract) and the v2
  permission payload builder.
  `childSessionsAdvertised: false` (v1 without the `subagents`
  gate) routes a child's input request onto the PARENT session instead of a
  child id the client never saw.
- Router integration (`serve-agent.ts`): `agentProtocolRouter().withV1(v1)
  .withV2(v2).connect(stream)`, `await routed.closed`; SIGINT/SIGTERM call both
  adapters' `shutdown()` (each closes the engine's live connection; second call
  is a no-op). The routed handle exposes no `close()`.
- Router gotchas found on the wire (verified against `dist/protocol-router.js`):
  1. The router calls `agent.connect(stream, { deferConnectHandlers: true })`
     and re-runs the connect handlers via its own `startConnectHandlers()`. An
     app that ignores the options runs them twice; the second
     `attachConnection` then hit the single-connection refusal and the
     connection closed itself before `initialize` was ever dispatched. Both
     adapters forward the options.
  2. The router opens the candidate route (the other version's app) while the
     old route is still live. Refusing that connection kills the ENTIRE routed
     connection and breaks client fallback, so `AgentEngine.attachConnection`
     distinguishes: same adapter → refuse (second client), other adapter →
     supersede (tear the old route's sessions down now, detach its abort
     listener). Sessions do not survive a version switch, per the router
     contract.
  3. The router fabricates v1 client capabilities when a client downgrades
     v2 → v1 (`fs`/`terminal` false, `session.configOptions.boolean: {}`,
     `plan: {}`). The v1 gates therefore claim support for a v2-originated
     connection — accepted, since a v2 client can render those updates. The
     v1 `initialize` handler logs the raw params so this stays debuggable.
- Decisions carried over from the v2 migration (folding
  `V2_MIGRATION_NOTES.md`, now deleted):
  - Unknown session ids in `session/resume` / `session/close` /
    `session/set_config_option` answer `-32002` (sessionNotFound), not
    `-32602` — the protocol's dedicated "session does not exist" error.
  - No persistence: `session/list` only reports sessions the current process
    holds; `session/resume` re-attaches a live session as-is (kept cwd and MCP
    servers, request's `mcpServers` not re-applied) and `replayFrom:
    { type: 'start' }` replays nothing (no transcript is ever fabricated; the
    successful response closes the replay window).
  - `session/close` sequencing: held prompts get `-32800`, turns interrupted
    (cancelling pending permission/elicitation requests with
    `$/cancel_request`), a no-op turn joins the chain so the interrupted
    work's final updates precede the close response, then teardown. Closing an
    unknown id succeeds.
  - Intentional non-adoptions in both versions (do not "fix"): `session/load`
    (v1), `session/set_mode`, fs/terminal client methods, `session/set_title`,
    `session/delete`, `additionalDirectories`, `systemPrompt`,
    tool-call/terminal `capabilities.cancel`, agent-owned terminal updates,
    `session_message`/`session_message_chunk`, background work reporting,
    `auth/*` methods.
- Test layout: the v2 suite is untouched (regression bar for the engine
  extraction); `acp-v1.test.ts` covers the v1 surface (32 tests);
  `__testutils__/pipe.ts` holds the entry-agnostic `connectOverPipe`;
  `serve.test.ts` covers version selection (v1 offer, v2 offer,
  `protocolVersion: 0` → `-32022 supported [1, 2]`, repeat-initialize
  downgrade). Package totals: 205 tests green.
