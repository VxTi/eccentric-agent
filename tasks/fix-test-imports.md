# Task: Migrate test imports to the `packages/` monorepo layout

Date: 2026-12-12
Prereq reading: the `project-architecture` skill (test conventions, Optional/Result patterns).

## Context

The `src/**` → `packages/**` migration is **complete for all non-test sources**.
`pnpm run check:types:v2` (`tsc --project packages/tui/tsconfig.json --noEmit`)
compiles with **0 errors outside `*.test.*` files**. What remains:

1. All `*.test.ts(x)` files under `packages/**` still use old-layout import specifiers.
2. `src/__testutils__/` fixtures still import old-layout modules.
3. `vitest.setup.ts` contains stale global mocks pointing at the old layout.
4. `vitest` currently runs **both** trees (old `src/**` tests and new `packages/**` tests).

The old `src/**` tree is frozen and scheduled for deletion after this task. Do
not "fix" anything under `src/**` except `src/__testutils__/`.

## Ground truth — how to verify

- Types, all packages: `pnpm run check:types:packages` — checks common → core →
  tui sequentially (fail-fast in dependency order), **including each package's
  test files**. This is the gate this task must turn green.
- Types, tui only: `npx tsc --project packages/tui/tsconfig.json --noEmit`
  (aka `pnpm run check:types:v2`).
- Runtime: `pnpm test` (vitest; `vite.config.ts` has `resolve.tsconfigPaths: true`,
  so **runtime** alias resolution follows the ROOT `tsconfig.json` — this is how
  `@eccentric-agent/*` resolves in tests today).

**Blind spot to know about:** `check:types:v2`'s program only contains tui files
(its `include`) plus whatever they import — core/common test files are not
type-checked by it. Use `check:types:packages` (or run vitest) to see them.
Cross-package imports resolve via the per-package tsconfig `paths` mappings
(there are no `node_modules` workspace links installed), so a package's
tsconfig must map every `@eccentric-agent/*` specifier its sources use.

## Known-broken inventory

tui tests (type-checked, from tsc — ~48 errors, all TS2307 + cascading implicit-any):

| File | Errors |
|---|---|
| `tui/src/views/option-dialog/option-dialog.test.ts` | 12 |
| `tui/src/utils/mouse-input.test.ts` | 10 |
| `tui/src/terminal-markdown-renderer/markdown-renderer.test.ts` | 6 |
| `tui/src/views/option-dialog/handle-dialog-keypress.test.ts` | 4 |
| `tui/src/views/diff/diff-screen.test.tsx` | 4 |
| `tui/src/state/store.test.ts` | 3 |
| `tui/src/views/mcp/use-mcp-entries.test.ts` | 2 |
| `tui/src/terminal-markdown-renderer/terminal-markdown-renderer.test.ts` | 2 |
| `tui/src/hooks/use-git-diff.test.ts` | 2 |
| `tui/src/components/primitives/button.test.ts` | 2 |
| `tui/src/views/option-dialog/common.test.ts` | 1 |
| `tui/src/context/input-event-context.test.ts` | 1 |

Core/common tests are not surfaced by tsc but are broken too. Discover them with:

```sh
grep -rln "from '@/\|/lib/\|@__testutils__" packages/*/src --include='*.test.*'
```

Known affected: `core/src/tools/**` (core.test, delegate-task, screen-capture,
lsp, memory, skill, report-task-status, tasks/update-task-list,
file-system/{grep,read-file,replace-in-file}), plus `vi.mock()` specifiers in
`core/src/tools/core.test.ts`, `core/src/tools/tool-registry/delegate-task.test.ts`,
`core/src/mcp/{discovery,mcp}.test.ts`.

## Import mapping (authoritative — matches the migrated sources)

| Old specifier | New |
|---|---|
| `@/utils` (barrel) and `@/utils/{fs,string-utils,diff-utils,git,unified-diff,bitset,async-util,editor-utils,queue,result,time-format}` | `@eccentric-agent/common` |
| `@/utils/message-utils` (`makeDiffMessagePart`, `makeDiffMessagePartFromRows`, `attachedFilesNote`, `formatReferencedFiles`, `collapseCompletedToolCalls`) | `@eccentric-agent/common` (moved to common) |
| `createCoalescer` (came from `@/utils`) | tui-local `../utils/frame-coalescer` |
| `createInkStdin` / `mouse-input` | tui-local `../utils/mouse-input` |
| `../../lib/optional`, `../../lib/env`, `../../lib/types/{messages,types,status-codes}` | `@eccentric-agent/common` |
| `../../lib/ui/colors` (`Color`, `DiffSummaryColors`) | `@eccentric-agent/common` (moved from tui) |
| `../../lib/types/ui` (`AppView`) | tui `../types/ui` (re-exports core) or `@eccentric-agent/core` |
| `../../lib/events/events`, `../../lib/events/emitters/*`, `../../lib/events/notifier` | `@eccentric-agent/core` (bus, emitters, notifier all live in core) |
| `../../lib/events/types` (KeyPressEvent, MouseEvent, WheelEvent…) | tui-local `../events/types` (input-event types are tui-only) |
| `../../lib/events/key-combination` | tui-local `../utils/key-combination` |
| `../../lib/state` | tui-local `../state` |
| `../../lib/constants` | tui-local `../constants` (UI symbols, key combos). System prompts live in core `'./constants'` |
| `../../lib/cursor-position` | tui-local `../utils/cursor-position` |
| `../../lib/input/handle-input`, `../../lib/input/suggestions` | tui-local `../input/…` |
| `../../lib/agent/**` (agent, agent-base, tools/**, mcp/**, lsp, rag, skills, models) | `@eccentric-agent/core` (flattened: `lib/agent/x.ts` → `core/src/x.ts`) |
| `../../lib/ui/screen-capture/*` | core-local `../../screen-capture/*` (moved out of tui) |
| `../../lib/utils/frame-coalescer`, `mouse-input`, `message-utils` | see rows above (frame-coalescer & mouse-input tui-local; message-utils → common) |
| `@__testutils__/*` | see "Shared fixtures" below |

Relative-depth note: files were flattened one level (`lib/agent/tools/core.ts` →
`core/src/tools/core.ts`), so old `../../events/…` from a `tools/` file is now
`../events/…`. Recompute depths from the new location instead of copy-pasting.

## vi.mock rules (the easy thing to get wrong)

A `vi.mock('<specifier>')` must resolve to **the same module file the source
imports** — rewrite mock specifiers with the same mapping as imports, not by
guessing:

```ts
// core/src/tools/core.test.ts — before / after
vi.mock('../../events/emitters/messaging', …)   // ✗ resolves to core/events/…
vi.mock('../events/emitters/messaging', …)      // ✓ matches the source import

// core/src/tools/tool-registry/delegate-task.test.ts
vi.mock('../../../../lib/events/emitters/messaging', …)  // ✗ old layout
vi.mock('../../events/emitters/messaging', …)            // ✓ (same depth as source)
```

- **Never** `vi.mock('@eccentric-agent/core')` — that mocks the entire barrel.
  Mock the concrete underlying file with a relative specifier.
- The event bus (`core/src/events/events.ts`) holds module-level state
  (`eventTarget`). Vitest isolates per file (`isolate: true`, forks pool), so
  there is no cross-file leakage — but clean up subscriptions inside each test
  as the existing tests do.

## Special cases

### 1. `vitest.setup.ts` — stale global mocks

```ts
vi.mock('./src/lib/state', …)      // dead: the Agent class no longer imports the store
vi.mock('./skills/discovery', …)   // dead: never resolved, even pre-migration
```

The store mock is obsolete by design — core's `Agent` is decoupled from the UI
store (see "Architecture changes tests must respect"). Delete both mocks, keep
the `ai` / `streamText` one. If any core test silently relied on the setup-level
`discoverSkillFiles` mock, add a per-file `vi.mock('../skills/discovery', …)`.

### 2. Shared fixtures — `src/__testutils__/`

Recommended end state: **split by package boundary** and import fixtures
relatively (drop the `@__testutils__` alias entirely):

- → `packages/core/src/__testutils__/`: `agent-fixtures.ts`, `message-fixtures.ts`,
  `tool-fixtures.ts`, `messaging-mock.ts` (they import core modules)
- → `packages/tui/src/__testutils__/`: `mouse.ts`, `rendering-fixtures.ts`
- Shared, domain-free (used by tests in several packages) →
  `../packages/utils`: `fake-fs.ts`, `numbered-text.ts`
  (no imports). Core/tui tests import these relatively (e.g. from tui:
  `../../../common/src/__testutils__/fake-fs`). Keep using
  `fakeNodeFsPromisesModule` / `fakeNodeFsModule` + `resetFakeFs` — never real
  temp dirs.

Low-risk alternative (if the split snowballs): keep `src/__testutils__/` in
place, add `"@__testutils__/*": ["../../src/__testutils__/*"]` paths to
`packages/*/tsconfig.json`, and only rewrite the fixtures' internal imports to
new specifiers (`@eccentric-agent/core`, `@eccentric-agent/common`,
`../../packages/tui/src/utils/mouse-input`). This works for both tsc and vitest
but keeps `src/` alive — the split should happen before `src/` is deleted.

### 3. Deleted modules — do not resurrect

These tui files were duplicates of core's and were deleted; their tests go with
them: `tui/src/events/events.ts` (+ `events.test.ts` — the bus test lives in
`core/src/events/events.test.ts`), `tui/src/events/emitters/*`,
`tui/src/colors.ts`, `tui/src/utils/screen-capture/*`. If a tui behaviour needs
bus coverage, test against core's bus.

### 4. Scope of `pnpm test`

By default vitest globs the whole repo, so the frozen `src/**` tests run too
(double execution against stale code). Restrict the run to the new tree:

```ts
// vite.config.ts → test
include: ['packages/**/*.{test,spec}.?(c|m)[jt]s?(x)'],
```

## Architecture changes tests must respect

- **The agent no longer touches the redux store.** Any expectation that
  `Agent` dispatches to the store is obsolete. The integration points are:
  - `AgentEvents.USER_MESSAGE_SUBMITTED` (payload: raw message string) — tui
    pushes input history.
  - `AgentEvents.TURN_INTERRUPTED` (no payload, emitted from
    `finishInterruptedTurn`) — tui clears stale `loading` flags.
  - Bus event `AGENT_MESSAGE` — tool-channel messages reach the store here.
  These are emitted on the **agent instance** (`agent.on(...)`), not the bus.
- `listMcpTools` was renamed: the tool is still `listMcpTools`
  (`tools/tool-registry/mcp/mcp-list-tools.ts`); the fetch function is now
  `listMcpServerTools` (`tools/tool-registry/mcp/mcp-tool-discovery.ts`).
- Colors moved to common; `basicHighlightFormatting` no longer exists as a core
  import (core uses `chalk.hex(Color.PRIMARY_FG)` inline).

## Suggested order

1. Restrict `vitest` include to `packages/**`; clean `vitest.setup.ts`.
2. Relocate/repair `src/__testutils__` per the decision above.
3. Fix tui test imports (12 files) — iterate with
   `npx tsc --project packages/tui/tsconfig.json --noEmit | grep test`.
4. Fix core/common test imports + `vi.mock` specifiers; verify with targeted
   runs (`npx vitest run packages/core/src/tools` etc.), not tsc (blind spot).
5. Full run: `pnpm run check:types:packages` (expect exit 0) and `pnpm test`
   (expect green). Current baseline: common passes standalone; core has ~95
   test-file errors; tui has ~48 test-file errors.

## Acceptance criteria

- `pnpm run check:types:packages` exits 0 (all three packages, test files
  included).
- `pnpm test` passes with the include restricted to `packages/**`; no test
  imports reference the old `src/**` layout.
- No new test files resurrect deleted modules; no `vi.mock('@eccentric-agent/core')`.
- Test conventions preserved: colocated `*.test.ts`, template-literal `it.each`
  tables (never array form), no logic in test bodies, fake-fs for fs access.

## Out of scope

- Deleting `src/**` (separate task, after this one lands).
- Lint coverage for `packages/**` (`pnpm lint` still targets `./src/**`).
