# Spec: ACP engine extraction + dual v1/v2 stack (`packages/acp`)

> **Status: IMPLEMENTED (2026-12-18).** All of §10 landed: engine extraction,
> v1 adapter (request side + update emission + permission payload), router +
> serve integration, docs. The as-built state, including the router gotchas
> found on the wire, is recorded in `packages/acp/DUAL_STACK_NOTES.md`
> (§ "As-built"). §0 below describes the pre-work state and is kept as
> history. Live verification against Air (§11) is still pending.

Hand-off document for the next agent. Read this fully before touching
`packages/acp`. It supersedes `packages/acp/V2_MIGRATION_NOTES.md`: everything
still relevant from that file (protocol deltas, intentional non-adoptions) is
folded in here, so that file can be deleted once this spec exists.

## 0. State of the world (verified 2026-12-18)

- **The v2 migration is already done** in the working tree (uncommitted). Every
  file under `packages/acp/src` imports from
  `@agentclientprotocol/sdk/experimental/v2`, `PROTOCOL_VERSION = 2`, v2
  insertion-ack prompt contract, `session/list` / `session/resume` /
  `session/close`, baseline config options (`configId`), v2 `tool_call_update`
  upserts, `plan_update`/`plan_removed`, child sessions. Typecheck + lint +
  full repo suite green (acp: 168 tests). A commit of this state is pending.
- **JetBrains Air offers v1 to manual `~/.jetbrains/acp.json` agents, always.**
  Verified empirically three ways:
  1. v1-only bundle (morning): Air's initialize succeeded over v1
     (`client=air-plugin:webstorm` in the agent log).
  2. v2-only bundle: Air sends `initialize` with `protocolVersion: 1`; the v2
     SDK binding throws `-32022` `{"requested":1,"supported":[2]}` before our
     handler runs; Air retries the *same* v1 offer ~5–7 times (~200 ms apart)
     and then kills the process. It never escalates to a v2 offer.
  3. Removing the agent from `acp.json` and re-adding it, then starting a
     **brand-new** session: identical v1 offer, identical failure. So it is
     not (only) cached launch-target state — Air's offer for custom agents is
     v1 unconditionally.
  Evidence lives in:
  - Agent log: `~/Library/Application Support/Eccentric Agent/eccentric-agent.log`
    (our `initialize client=<name>` line only prints when the handler runs;
    a missing line after `serving ACP over stdio` = the request was rejected
    by the SDK binding before user code).
  - IDE log: `~/Library/Logs/JetBrains/WebStorm2026.3/idea.log`
    (`AcpClientKey(..., protocolOffer=V1)`, launch targets of the form
    `acp.v1.<hex-of-agent-id>`; note even Junie's old sessions carry an
    `acp.v1.acp.registry.junie` target).
  - Air persists per-session launch targets in
    `~/Library/Application Support/JetBrains/WebStorm2026.3/app-internal-state.db`
    (non-sqlite proprietary format; do not edit it).
- `~/.jetbrains/acp.json` has **no** protocol/versions field for manual agents
  (documented schema: `command`, `args`, `env`, `use_idea_mcp`,
  `use_custom_mcp`, `execution_environment`). Registry agents in
  `~/Library/Application Support/JetBrains/acp-agents/installed.json` all have
  `"protocols": null` too, so there is no known declaration mechanism today.
- Consequence: **a v2-only agent cannot connect to current Air at all.** The
  original complaint ("auto mode button not appearing in Air") predates all of
  this and was never actually diagnosed — at that time we served v1 and Air
  connected fine; we simply had no visibility into what Air's v1 client
  advertised. Our `initialize` handler now logs
  `configOptionsCapability=<obj>` (packages/acp/src/acp.ts), which will
  answer that question the first time a v1 app talks to Air again.

## 1. Goal

Serve **both** protocol versions from the single `eca-acp` binary:

- v2 (current working tree) — future-proofing, and any client that offers ≥ 2
  (Air may start offering v2 in a later preview; Zed may too).
- v1 (reintroduced as a thin adapter) — required for current Air, and safe for
  any other v1 client.

Routing is done by the SDK's `AgentProtocolRouter` — see §3.

## 2. Installed SDK facts (`@agentclientprotocol/sdk` 2.15.0)

Located at `packages/acp/node_modules/@agentclientprotocol/sdk` (single dist
instance — the repo root has no copy; the router requires both apps to come
from the same dist, which is satisfied).

| Entrypoint | Surface |
|---|---|
| `.` | stable v1 (`dist/v1/stable`) |
| `./unstable` | full v1 incl. unstable (`dist/v1/unstable`) |
| `./experimental/v2` | stable v2 draft (`dist/v2/stable`) |
| `./experimental/v2/unstable` | full v2 draft incl. proxy methods, `session_fork`, `session_rewind`, `providers_*`, `mcp_message`, `session_status`, `session_options`, `quota_status_update` |

We need **nothing** from any `/unstable` entrypoint. v1 echoes
`protocolVersion: 1` in the initialize result regardless of what the client
requested; v2 throws `-32022` for requested < 2 and leniently accepts a newer
requested version.

## 3. `AgentProtocolRouter` (exported only from the v2 entrypoint)

`dist/protocol-router.d.ts` / `.js`. Construct with `agentProtocolRouter()`,
configure fluently with `withV1(agent: AgentConnector)` and
`withV2(agent: AgentConnector)`, then use it wherever a single agent app is
used: `router.connect(stream)`.

Behavior that matters to us:

- Waits for the client's `initialize`, selects the **highest configured
  version ≤ requested**. Notifications/responses before initialize are
  ignored; other requests get `-32600`.
- Repeats of `initialize` are supported (client fallback): a repeat selecting
  the other version opens a candidate route; success retires the previous
  route (its sessions are torn down — sessions do NOT survive a version
  switch), failure keeps the previous initialization.
- Rewrites `initialize` params per selected version. **Downgrade hazard:**
  when rewriting v2 → v1 it fabricates client capabilities
  (`fs.read/writeTextFile: false`, `terminal: false`,
  `session.configOptions.boolean: {}`, `plan: {}`) — a v1 handler must not
  treat those as the real client's declaration. Keep logging the raw
  `initialize` params (clientInfo + capabilities) so live debugging stays
  possible.
- `router.connect(stream)` returns `{ startConnectHandlers, closed }` — there
  is **no `close()`**. Shutdown (SIGINT/SIGTERM) must go through each app's
  own connection (`Acp` already tracks its live connection), or by closing
  the stdio stream inputs.
- Per-connection isolation: each routed connection gets its own
  TransformStream pair per app; two `Acp` instances never see each other's
  traffic. Use **two `Acp` instances** (one per version) — a single instance
  would refuse the second route (`acp.ts` single-connection policy) and break
  the repeat-initialize candidate window.
- Teardown: when the client disconnects or a route is retired, the routed
  inputs close, each `Acp`'s `connection.signal` abort listener fires and
  tears down its own `SessionManager`. `finish()` is suppressed for retired
  routes, so a version switch does not end `serve()`.

## 4. v1 ↔ v2 protocol delta (everything `packages/acp` uses)

### `initialize`
- v1 request: `{ protocolVersion, clientCapabilities?, clientInfo? | null }`;
  response: `{ protocolVersion, agentCapabilities?, authMethods?, agentInfo? }`.
- v2 request: `{ protocolVersion, info: Implementation (required),
  capabilities? }`; response: `{ protocolVersion, info (required),
  capabilities?, authMethods? }`.
- v1 `AgentCapabilities` = `{ loadSession?, promptCapabilities? (boolean
  fields), mcpCapabilities?, sessionCapabilities? (gates incl. list/resume/
  close), auth? }`; v2 = `{ session?: { prompt?, mcp?, delete?,
  additionalDirectories?, systemPrompt?, title? }, auth? }` — prompt/MCP
  moved inside `session`, `loadSession` gone (baseline `session/resume`).
- v1 `ClientCapabilities` = `{ fs?, terminal?, session? (configOptions,
  notices, compaction), subagents?, plan?, auth?, elicitation? }`; v2 = only
  `{ auth?, elicitation? }` — everything else is baseline or nonexistent.
  `elicitation` (`form`/`url`) is the only gate that survives in v2.

### `session/new`
- v1: `mcpServers` **required**; response `{ sessionId, modes?, configOptions?
  }` with config options keyed by `id`. v2: `mcpServers` optional; response
  `{ sessionId, configOptions?, availableCommands? }`, options keyed by
  `configId`. `modes`/`session/set_mode`/`current_mode_update` are v1-only
  (we never implemented them — keep it that way).
- v2-only export `assertSupportedMcpServers` enforces unique names,
  advertised transports, absolute stdio commands; v1 adapter reuses our own
  stdio-only rejection (`mcp-servers.ts`).

### `session/prompt` — the biggest semantic delta
- v1 `PromptResponse = { stopReason }` — the request resolves **at turn
  completion**. `StopReason = end_turn | max_tokens | max_turn_requests |
  refusal | cancelled` — **no `error`**; turn failures must surface as a
  JSON-RPC error response (throw `RequestError` from the handler).
- v2 `PromptResponse = { messageId }` — insertion acknowledgment; completion
  arrives via `state_update` → `idle` (`IdleStateUpdate.stopReason` adds
  `error` + `ErrorStopReason { code, message, data? }`). `idempotencyKey` on
  the request is v2-only; v1 has none.
- v1 queuing: prompts during active work are queued by
  `Session.enqueueTurn`; each queued prompt resolves with its own turn's
  stopReason; `session/cancel` aborts queued turns → `stopReason: "cancelled"`.
  The v2 `-32800` drop-on-cancel contract is v2-only.

### `session/update` notifications
- v1 envelope type `SessionNotification`, v2 `UpdateSessionNotification` —
  same wire shape.
- v1-only: `tool_call` announce variant (v2 = `tool_call_update` upserts
  only), plain `plan` variant, `current_mode_update`, `user_message_chunk`
  with optional `messageId`.
- Both, but v1-gated: `plan_update`/`plan_removed` (gate
  `clientCapabilities.plan`), `notice` (gate `session.notices`),
  `compaction_update` (gate `session.compaction`), `subagent_update` +
  `session_message(_chunk)` + `session` tool-call content (gate `subagents`),
  `config_option_update` (gate `session.configOptions`; v1 options use `id`,
  and the boolean type requires `session.configOptions.boolean`).
- Diff content differs: v1 `Diff = { path, oldText? | null, newText }` (one
  block per file part); v2 `Diff = { changes: DiffChange[], patch? }` with
  `operation: add|delete|modify|move|copy`.
- v2-only (never send on v1): `state_update`, `user_message`,
  `agent_message`, `agent_thought`, `tool_call_content_chunk`,
  `terminal_update`, `terminal_output_chunk`, `replay_complete`.
- `available_commands_update`: v1 `AvailableCommand` has **no** `type` field;
  v2 adds `type: 'command'`.
- `usage_update`: v1 `{ used, size }` required; v2 patch semantics with `null`
  clearing. Our absolute snapshots are valid for both.
- `ToolCallStatus`/`PlanEntryStatus` gain `paused`/`cancelled` in v2; the v1
  adapter keeps the current failed→`completed` plan mapping.

### `session/request_permission`
- v1: `{ sessionId, toolCall: ToolCallUpdate (REQUIRED, full object),
  options }` — needs the tool-call identity plumbed from the update mapper,
  including when the announce may not have been sent yet.
- v2: `{ sessionId, title (required), description?, subject? , options }`.
- Outcomes and `PermissionOption { optionId, name, kind }` are identical.

### Elicitation
Identical in both (`mode: form|url`, `requestedSchema`, response
`accept|decline|cancel` + `content`; `elicitation/complete` notification).
Our builder always sets `type` + `properties`, satisfying v2's stricter
schema. One builder serves both.

### fs / terminal client methods
v1 only (`fs/read_text_file`, `fs/write_text_file`, `terminal/*`). We never
issue them; the v1 adapter must not grow them. v2 keeps agent-owned
`terminal/cancel` + `terminal_update`/`terminal_output_chunk` (unused by us).

### Auth
v1 `authenticate` / `logout`; v2 `auth/login` / `auth/logout`. We advertise
`authMethods: []` and register no auth handlers in either version.

## 5. Target architecture

```
serve.ts (unchanged, ndjson over stdio)
  └─ serve-agent.ts
       ├─ AcpV1 (new, wraps v1 app from '@agentclientprotocol/sdk')
       ├─ AcpV2 (today's Acp, wraps v2 app from '.../experimental/v2')
       └─ agentProtocolRouter().withV1(v1).withV2(v2).connect(stream)
```

Both apps sit on a **shared version-neutral engine** that owns: the
`SessionManager`, prompt/turn registries, child-session registry, elicitation
capability capture, the single-connection policy, and `shutdown()`. The two
apps are thin adapters that (a) register version-shaped handlers over the
engine and (b) translate the engine's neutral update stream into each
version's wire shapes via an `UpdateSink` implementation.

## 6. File-by-file plan

| file | action |
|---|---|
| `acp.ts` | split: extract engine into `agent-engine.ts`; keep v2 adapter (rename to `acp-v2.ts` acceptable); new `acp-v1.ts` for the v1 app |
| `prompt-turn.ts` | extract a neutral `TurnRunner`; v2 keeps insertion-ack (`PromptAck`/`PromptRegistry`, `-32800` drop-on-cancel); v1 resolves the pending prompt at completion (`onComplete(stopReason, error?)` → resolve `{ stopReason }` or throw `RequestError`) |
| `update-mapper.ts` | extract `UpdateSink` + neutral routing/bookkeeping (`takeUnseenSuffix`, `forwardMessage`, plan bookkeeping, `toolCallStatus`, `toolLocations`, `noticeSeverity`, compaction flags); v2 sink = today's emitters; v1 sink = `tool_call` announce + update deltas, flat v1 `Diff`, plain/gated plan variants, gated notice/compaction, `id`-keyed config updates, no v2-only updates |
| `input-requests.ts` | neutral elicitation stays; make `requestPermission` a seam: v2 `title`+`subject`, v1 `toolCall: ToolCallUpdate` |
| `config-options.ts` | neutral option model; v2 mapping uses `configId` (boolean baseline); v1 mapping uses `id` + the `session.configOptions` / `.boolean` gates and the `off`/`on` select fallback (keep — it is correct for v1 clients without the boolean capability) |
| `commands.ts` | one flag per version for `type: 'command'` on `available_commands_update` |
| `content-blocks.ts` | keep structural predicates; type against a minimal structural union so both entries' `ContentBlock` assign |
| `lifecycle.ts` | `listSessions` shared (v1 has `session/list` too); `resume`/`close`/child-rejection stay v2; v1 first pass registers `session/list` only |
| `subagents.ts` | registry/forwarder neutral; v1 gates **all** child traffic (announce + `session` content + input-request routing) on `clientCapabilities.subagents` |
| `mcp-servers.ts` | shared; two capability shapes (v1 `mcpCapabilities`, v2 `session.mcp`); keep own stdio-only rejection for v1 |
| `types.ts` | `AcpStopReason` spans both; v1 adapter must throw instead of emitting `error` stop reasons |
| `serve-agent.ts` | router wiring (§3): two apps, `await routed.closed`, SIGINT/SIGTERM → per-app shutdown |
| `index.ts` | update exports for new module names |
| tests | v2 suite untouched (pure-refactor requirement); new v1 harness + router tests (§8) |

## 7. Intentional non-adoptions (carry over from the v2 port — do not "fix")

These v2 surfaces are deliberately unused by our agent in both versions;
extend rather than reinstate them unless asked:

- `session/set_title`, `session/delete`, `additionalDirectories`,
  `systemPrompt`, tool-call/terminal `capabilities.cancel`, agent-owned
  terminal updates, `session_message` / `session_message_chunk`, background
  work reporting, `auth/*` methods.
- v1 counterparts of the same features were likewise never implemented
  (`session/load`, `session/set_mode`, fs/terminal client methods).

## 8. Risks (in order of blast radius)

1. **v1 prompt completion semantics** — resolving at completion instead of
   insertion. Getting this wrong breaks Zed/Air silently. Test it first.
2. **The six v1 capability gates** (configOptions/boolean, notices,
   compaction, plan, subagents, elicitation.form). v2 made them baseline;
   missing one sends updates a stock v1 client doesn't understand.
3. **v1 `request_permission` needs the full `ToolCallUpdate`** — identity
   plumbing, including `requires_action`-led turns where nothing was
   announced yet.
4. **Router lifecycle edges** — no `close()` on routed connections, session
   teardown on version switch, fabricated downgrade capabilities.
5. **Closed v1 unions** — shared code must not depend on v2's `_${string}`
   unknown-variant arms or the boundary casts they forced.

## 9. Test strategy

- The existing harness (`acp.test.ts` `makeHarness` + `connectOverPipe`) is
  v2-shaped but `connectOverPipe` is entry-agnostic; share it.
- New v1 harness: `client()` from the root entry, initialize with
  `{ protocolVersion: 1, clientInfo, clientCapabilities: { … } }` plus
  gate-omitting variants; assertions on `{ stopReason }` completion; config
  option round-trip with `id`; boolean gate on/off; notice/plan/subagent
  gating.
- `serve.test.ts`: add v1-initialize twin (raw ndjson), `-32022` case
  (`protocolVersion: 0` → `supported: [1,2]`), and if cheap a
  repeat-initialize downgrade case.
- Keep every existing v2 test passing untouched; that is the regression bar
  for the engine extraction.

## 10. Suggested execution order (independently verifiable chunks)

1. Engine extraction (pure refactor; v2 tests green; `check:types` +
   `check:circular` clean).
2. v1 adapter, request side: `initialize`, `session/new`,
   `session/set_config_option`, `session/cancel`, `session/list`, capability
   capture, prompt completion semantics.
3. v1 update-emission fidelity via the v1 `UpdateSink` (tool-call split, v1
   diffs, plan/notice/compaction/subagent gating, commands without `type`).
4. Router + serve integration (two apps, shutdown path, version-selection
   tests).
5. v1 permission payload + polish + docs (fold `V2_MIGRATION_NOTES.md` into
   the final dual-stack notes; update this file's status section).

## 11. Live verification against Air (after the work lands)

1. `pnpm build` (rebuilds `packages/acp/dist/acp.js`; the npm-linked
   `eca-acp` bin points there).
2. Reconnect the agent in Air (fresh process required; a stale process serves
   the old bundle).
3. `tail -f "~/Library/Application Support/Eccentric Agent/eccentric-agent.log"`
   — the `initialize client=air-plugin:webstorm configOptionsCapability=…`
   line is the key diagnostic. If Air's v1 client advertises
   `session.configOptions.boolean: {}`, the Auto-approve boolean renders in
   Air with no further work; if it does not, the v1 select fallback
   (`off`/`on`) is the answer and the remaining gap is Air-side rendering of
   uncategorized boolean options.
4. Old Air threads keep their `acp.v1.…` launch target — they should start
   reconnecting again once the v1 app exists. New sessions behave per Air's
   offer logic (currently v1 for manual agents).
