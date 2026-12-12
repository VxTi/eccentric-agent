---
name: project-architecture
description: Architecture and conventions of the eccentric-agent project. Use when writing, reviewing, or refactoring code in this repository, when adding tests, or when deciding where new modules belong. Covers project layout, core patterns (Optional, Result, config discovery), test conventions (template-literal it.each tables, no logic in tests), and @vxti/typed utility usage.
allowed-tools: Read, Grep, Glob, Edit
inclusion: always
---

# Project Architecture: eccentric-agent

A terminal AI coding agent built with TypeScript, React 19, and Ink 8. State is
managed with react-redux. Tests run on Vitest. Package manager is pnpm.

## Layout

```
src/
  main.tsx                 Entry point
  lib/                     Core logic — no rendering
    agent/                 Agent core and extensions
      agent.ts, agent-base.ts, sub-agent.ts
      tools/               Tool registry (core.ts, delegate-task, file-system/, mcp/, lsp.ts, ...)
      mcp/                 MCP client, discovery, oauth-provider
      lsp/                 LSP server registry and discovery
      skills/              Skill discovery, parser, activation
      models/              Model catalogue and providers (tensorx, local)
      rag/                 Retrieval-augmented generation (file-retrieval)
      config/              Config discovery
      memory, context-store, context-compaction, system-prompt, inference
    events/                Event emitters and types (key-combination, user-input)
    input/                 Keyboard input handling (handle-input.ts), suggestions
    state/                 Redux store and slices (app.ts, message-history-slice.ts)
    ui/                    Screen capture (screen-capture/, ui/ screen-capturer)
    utils/                 Pure helpers: fs, git, diff-utils, unified-diff, string-utils,
                           bitset, frame-coalescer, message-utils, async-util, editor-utils
    types/                 Shared types (messages.ts, ui.ts, status-codes.ts)
    constants/             Key combinations and other constants
    optional.ts            Optional<T> pattern
  rendering/               Ink UI layer
    components/primitives/ button, text-input, scroll-list, ...
    views/                 diff, mcp, lsp, message-list, option-dialog
    hooks/                 use-git-diff, use-git-info, use-wheel-scroll, ...
    context/               React contexts (agent, user-input, input-event, git-info)
    terminal-markdown-renderer/
  __testutils__/           Shared test utilities (fake-fs.ts, rendering fixtures)
```

Rule of thumb: anything that thinks lives in `src/lib`, anything that renders
lives in `src/rendering`. Rendering modules import from `lib`; `lib` never
imports from `rendering`.

## Core Patterns

**Optional over undefined sentinels.** When a function's natural result is
"value or nothing", use `Optional<T>` from `src/lib/optional.ts`
(`optional(value)`, checked via `.hasValue()` and `.value()`) instead of
returning `undefined`/`null` that callers must guard with `isNil`.

**Result for fallible operations.** Use `src/lib/utils/result.ts` instead of
throwing across module boundaries where the failure is an expected outcome.

**Config discovery is level-based.** `src/lib/agent/config/discovery.ts` (and the
mcp/lsp/skills variants) resolve configuration per level: user (homedir) and
project (cwd), each preferring `.agents` over `.claude`. Consumers merge both
levels with project-level overriding user-level on name conflicts.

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
