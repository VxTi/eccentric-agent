---
name: coding-guidelines
description: >-
  Coding guidelines for this repo, always in force: naming conventions
  (casing, verb prefixes, no abbreviations), comment rules (why only),
  utility reuse (Optional, @vxti/typed), code quality, test conventions
  (fake-fs, table tests, no logic), and package boundaries. Lists the
  conditions agent-review treats as fail. Use for every write, edit,
  or review task.
allowed-tools: Read, Grep, Glob, Edit
inclusion: always
---

# Coding Guidelines

Rules in force for every change. Violations = fix before done.

## Naming

- Functions, variables: `camelCase`. Types, classes, interfaces, enums: `PascalCase` hump. Constants: `SCREAMING_SNAKE`.
- Never all-caps class names. Protocol acronym folds into hump: `Acp`, not `ACP` (same for `Mcp`).
- Name says what thing does. `data`, `result`, `tmp`, `handleStuff`, `doWork` = fail.
- No invented abbreviations: `cfg`, `impl`, `fn`, `effort` for `reasoningEffort` = rename.
- Construction prefixed with verb:
    - `is*` / `has*` — predicates, return `value is T` where narrowing helps.
    - `to*` — pure conversion, no side effects (`toElicitationRequest`, `toSessionMcpServers`).
    - `emit*` — fire event on agent event bus (`emitMessage`, `emitReasoningState`).
    - `notify*` — send update through notifier channel (`notifyChunk`, `notifyPlan`).
    - `on*` — event handlers.
    - `take*` / `get*` / `build*` / `apply*` — read-and-consume / read / construct / mutate target.
- Function that mutates its inputs or advances state gets verb name, not noun. `unseenSuffix` wrong, `takeUnseenSuffix`
  right.
- Spelling consistent repo-wide: British (`cancelled`), never mixed.
- Local helper same job as sibling = same name family. `applyReasoningEffort` next to `setEffort` = rename to
  `setReasoningEffort`.

## Comments

- Comment explains *why* only: workaround, spec citation, tradeoff. Comment restating what code does = delete comment or
  delete code.
- Doc block restating signature = fail.
- No narration, no changelog, no `// TODO` without ticket.

## Utility use

- "Value or nothing" result = `Optional<T>` from `packages/utils/src/optional.ts`: `optional(value)`, check
  `.hasValue()` (narrows to `ValidatedOptional<T>`), then `.value()`. Never `undefined`/`null` sentinels, never `isNil`
  guard where Optional fits.
- Absence at the type level = `Nullable<T>` from `@vxti/typed` (aliases `T | undefined | null`): optional fields and
  params carry `?` + `Nullable<T>`, checked with `isNil`/`isNotNil`. Bare `T | undefined` only where `null` must not
  leak through a public contract; don't widen a public getter/return past `T | undefined` when callers expect it.
- Reuse existing helpers, never reinvent: `@vxti/typed` (`isNonEmptyString`, `isNonEmptyArray`, `isNotNil`,
  `NonEmptyArray`), `packages/utils` (`isNil`, `isNotNil`, optional). Local guard duplicating an importable predicate =
  fail — import it, or keep local guard only when it widens the input type (e.g. `unknown` → `string`) and delegate in
  body.
- Dead code, unused imports, speculative abstractions = fail. Delete.

## Code quality

- Read before edit. No fix on assumption.
- Errors never swallowed: no `try/catch` hiding bugs, no ignored promises, no empty catch without a why-comment proving
  it is deliberate.
- No magic numbers, no implicit globals.
- Nested ternaries, deep nesting → small named helpers.
- Function does one thing. Long function = split.

## Tests

- New behavior untested = fail.
- Red-green: failing test first, change second.
- No logic in tests — no loops, conditionals, computation. Tables + assertions only. Template-literal `it.each` tables
  for cases.
- Filesystem in tests = fake-fs fixtures only: `@eccentric-agent/utils/__testutils__/fake-fs` with `vi.mock` + `fakeFs`/
  `resetFakeFs`/`fakeNodeFsPromisesModule`/`fakeNodeFsModule`. Never real temp dirs.
- Test utils import via `@eccentric-agent/<pkg>/__testutils__/*`. Inside `vi.mock` factories never import through the
  `__testutils__` index barrel — deep-import the module (barrel pulls `agent-fixtures → events → emitters` → TDZ crash).
- No redundant tests of unimportant logic (nullish property access etc.).

## Boundaries

- Package direction: `tui → core → utils|common`, never reverse. `packages/core` owns event bus, notifier, emitters —
  `tui` must not duplicate them.
- Agent class never touches redux store; UI side effects ride agent events, handled in tui's `AgentProvider`.
- New dependency without justification = fail. Standard library and existing deps first.

## Naming review pass

Before done, re-read own diff as hostile reviewer: every new name conform? Predicate is `is*`, converter `to*`, emitter
`emit*`, mutator verb-first? Sentinels replaced by Optional? What-comments gone? Say what verified, what not.
