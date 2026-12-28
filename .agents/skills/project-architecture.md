---
name: project-architecture
description: Architecture and conventions of the eccentric-agent project. Use when writing, reviewing, or refactoring code in this repository, when adding tests, or when deciding where new modules belong. Covers project layout, core patterns (Optional, Result, config discovery, session identity and management), test conventions (template-literal it.each tables, no logic in tests), and @vxti/typed utility usage.
allowed-tools: Read, Grep, Glob, Edit
inclusion: always
---

# Project Architecture: eccentric-agent

A terminal AI coding agent built with TypeScript, React 19, and Ink 8. State is
managed with react-redux. Tests run on Vitest. Package manager is pnpm.

## Layout

```
packages/
  core/                    Agent core — no rendering
    src/
      agent.ts, agent-base.ts, sub-agent.ts
      session.ts           SessionRef — identity handle ({ sessionId }) threaded instead of bare ids
      session-manager.ts   Session registry: Session (turn chain, interruptTurns) + SessionManager
      tools/               Tool registry (core.ts, delegate-task, file-system/, mcp/, lsp.ts, ...)
      mcp/                 MCP client, discovery, oauth-provider
      lsp/                 LSP server registry and discovery
      skills/              Skill discovery, parser, activation
      models/              Model catalogue and providers (tensorx, local)
      rag/                 Retrieval-augmented generation (file-retrieval)
      config/              Config discovery
      memory, context-store, context-compaction, system-prompt, inference
      events/              Event bus, notifiers and emitters
      screen-capture/      Screen capturers (darwin, linux, windows)
      constants.ts         System prompts and core constants
      index.ts             Public barrel (@eccentric-agent/core)
    __testutils__/         Core test fixtures (agent-fixtures, message-fixtures, ...)
  tui/                     Ink UI layer (@eccentric-agent/tui)
    src/
      main.tsx             Entry point
      components/primitives/ button, text-input, scroll-list, ...
      views/               diff, mcp, lsp, message-list, option-dialog
      hooks/               use-git-diff, use-git-info, use-wheel-scroll, ...
      context/             React contexts (agent, user-input, input-event, git-info)
      input/               Keyboard input handling (handle-input.ts), suggestions
      state/               Redux store and slices (app.ts, message-history-slice.ts)
      terminal-markdown-renderer/
      diff-renderer.ts
      constants.ts         UI symbols and key combos
      __testutils__/       Rendering fixtures, mouse helpers
  acp/                     ACP v1 agent side (@eccentric-agent/acp) — IDE transport
    src/
      acp.ts               ACP class: protocol wiring only (app.onRequest / onNotification)
      prompt-turn.ts, update-mapper.ts, input-requests.ts, content-blocks.ts
      serve.ts             Runnable entry, excluded from the barrel; serve-agent.ts, logger.ts
  utils/                   Pure helpers (@eccentric-agent/utils)
    src/
      fs, git, diff-utils, unified-diff, string-utils, bitset, message-utils,
      async-util, editor-utils, optional.ts, result.ts, env.ts, colors.ts
      types/               Shared types (messages.ts, status-codes.ts, common.ts)
      __testutils__/       Shared test utilities (fake-fs.ts, numbered-text.ts)
```

Rule of thumb: anything that thinks lives in `packages/core`, anything that
renders lives in `packages/tui`, pure helpers live in `packages/utils`.
Dependencies only flow `tui → core → utils`, never in reverse. Cross-package
imports go through the `@eccentric-agent/<pkg>` package exports.

## Core Patterns

**Optional over undefined sentinels.** When a function's natural result is
"value or nothing", use `Optional<T>` from `packages/utils/src/optional.ts`
(`optional(value)`, checked via `.hasValue()` and `.value()`) instead of
returning `undefined`/`null` that callers must guard with `isNil`.

**Result for fallible operations.** Use `packages/utils/src/result.ts` instead of
throwing across module boundaries where the failure is an expected outcome.

**Config discovery is level-based.** `packages/core/src/config/discovery.ts` (and the
mcp/lsp/skills variants) resolve configuration per level: user (homedir) and
project (cwd), each preferring `.agents` over `.claude`. Consumers merge both
levels with project-level overriding user-level on name conflicts.

**Sessions are core-owned.** Session identity and session management both live
in core:

- *Identity*: `AgentBase` requires a `sessionId` (public getter) and is itself a
  `SessionRef` (`{ readonly sessionId: SessionId }`, from `session.ts`). Every global
  (process-wide `eventTarget`) event emitted on an agent's behalf carries the id —
  `REQUEST_VIEW` is the exception (UI-global). `NotifierChannel` carries the owning
  `session: SessionRef` (`Notifier(session)` stamps subscribed channels); emitter
  helpers take a `SessionRef` explicitly, never read it from a global — call sites
  pass `this` (agents) or `channel.session` (tool code). `INPUT_RESPONSE`
  is matched by `channelId` AND `sessionId`, so one session never answers
  another session's prompt. `SubAgent` mints its own fresh id and records
  `parentSessionId`.
- *Management*: `session-manager.ts` exports `Session` — `agent`, a `sessionId`
  getter, the lifetime controller (`lifetimeController`, aborted only on terminateSession,
  never by a turn cancel), `enqueueTurn(work)` (turns serialize; a rejected turn
  never breaks the chain), `interruptTurns()` — and `SessionManager` (injectable
  `AgentInstanceFactory` defaulting to `props => new Agent(props)`; `create({ cwd })`
  registers under the agent's `sessionId`; `get(id)` returns `Optional<Session>`;
  `teardownAll()` is connection terminateSession). `packages/acp` passes the `Session`
  object (not bare ids) through its turn plumbing; the TUI may adopt it
  later. There is deliberately no process-wide registry: never auto-register
  agents globally.
- *Reasoning*: `AgentEvents.REASONING_DELTA` carries accumulated reasoning
  text as `{ id, content }` with a stable id per reasoning block (the same
  accumulated pattern as MESSAGE); reasoning is never persisted to the
  transcript/context store or resent to the model.

**Type-safety utilities come from `@vxti/typed`.** Never hand-roll these checks:

- Nil checks: `isNotNil`, `isNil`, `isFalsey`, `isNotFalsey` (all narrow types)
- Arrays: `isNonEmptyArray`, `isEmptyArray`, `hasArrayLength`,
  `hasArrayLengthAtLeast`, `compact`, `filterConstArray`, `mapConstantArray`
- Objects: `entries`, `keys`, `fromEntries`, `omitNullishValues`
- Strings: `isNonEmptyString`, `isEmptyString`, `toNonEmptyString`, `split`

Example — instead of `if (x !== undefined)`, write `if (isNotNil(x))`.

## Test Conventions

Tests are colocated with sources as `*.test.ts` (or `.tsx` for components).

**Prefer template-literal `it.each` tables.** Parameterised tests use vitest's
tagged-template form with a header row and readable column names — never the
array-of-objects or tuple-array form:

```typescript
// Good
it.each`
  modifier  | combo               | char
  ${'ctrl'} | ${{ ctrl: true }}   | ${'c'}
  ${'meta'} | ${{ meta: true }}   | ${'x'}
`('does not edit for an unhandled $modifier combo', ({ combo, char }) => {
  expect(handleInput(char, 'ab', 1, key({ ...combo })).hasValue()).toBe(false);
});

// Bad — array form, positional tuple names, printf placeholders
it.each([
  { modifier: 'ctrl', combo: { ctrl: true }, char: 'c' },
])('does not edit for an unhandled $modifier combo', ({ combo }) => {});

it.each([['INTELLIJ', '1']])('prefers JetBrains tools when %s is detected', (envVar, value) => {});
```

**No logic in tests.** A test body contains setup, a call, and assertions.
Nothing else:

- No branching (`if`, ternaries, switch), no loops, no computed expectations
- No derivation of expected values — hard-code them in the table or assertion
- Variation between cases goes into the `it.each` table, not the body
- Shared multi-case behaviour that needs arrangement logic does not belong in a
  parameterised test; split it into explicit `it` blocks

```typescript
// Bad — logic in the test body
it.each`
  input       | expected
  ${'a'}      | ${1}
  ${'abc'}    | ${3}
`('counts characters of $input', ({ input, expected }) => {
  const result = input.length > 1 ? input.length : 1; // logic
  expect(result).toBe(expected);
});

// Good — data in, assertion out
it.each`
  input    | expected
  ${'a'}   | ${1}
  ${'abc'} | ${3}
`('counts characters of $input', ({ input, expected }) => {
  expect(countCharacters(input)).toBe(expected);
});
```

**Always use the fake filesystem.** Tests that touch the fs use
`src/__testutils__/fake-fs.ts` (`fakeFs`, `resetFakeFs`,
`fakeNodeFsPromisesModule` / `fakeNodeFsModule` with `vi.mock`) — never real
temp directories. `fakeNodeFsModule` also maps `writeFileSync`.

## Commands

- `pnpm run test` — Vitest suite
- `pnpm run lint` / `lint:ci` — ESLint (`--max-warnings 0`)
- `pnpm run check:types` — `tsc --noEmit`
- `pnpm run check:circular` — madge circular-import check
- `pnpm run sanity` — lint + types + circular + tests; run before committing
