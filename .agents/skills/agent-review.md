---
name: agent-review
description: >-
  Review an agent's work for code quality, naming clarity, utility function
  use, and excess comments. Use when reviewing a diff, a sub-agent's changes,
  or a changeset before merging.
inclusion: auto
---

# Agent Review

Review sub-agent work. Read the diff. Judge like a hostile reviewer.

## Code quality

- Logic correct? Edge cases handled? Errors swallowed (`try/catch` that hides bugs, ignored promises) = fail.
- Dead code, unused imports, speculative abstractions = fail.
- Magic numbers, implicit globals = fail.
- Nested ternaries and deep nesting → small named helpers.
- Functions do one thing. Long function = split.

## Naming

- Names say what the thing does. `data`, `result`, `tmp`, `handleStuff` = fail.
- Match repo conventions: `camelCase` for functions and variables, `PascalCase` for types. No invented abbreviations (`cfg`, `impl`, `fn`).
- Utility names short, plain and concise. Overcomplicated name = rename.
- Construction prefixed with verb, non-conformance = rename

## Utility use

- `undefined`/`null` sentinels where `Optional<T>` fits = fail. Use `packages/utils/src/optional.ts` (`optional()`, `.hasValue`, `.value()`).
- `isNil` guards where Optional belongs = fail.
- Helper reinvented when one exists in `packages/utils` = fail. Reuse.

## Comments

- Comment describing *what* the code does = fail. Delete comment or delete code.
- Comment allowed only for non-obvious *why*: workaround, spec citation, tradeoff.
- Doc block restating the signature = fail.

## Tests

- New behavior untested = fail. Red-first claimed without proof = suspect.
- Tests contain logic (loops, conditionals, computation) = fail. Tables and assertions only.
- Real fs used instead of the fake-fs fixtures = fail.
- Excessive redundant tests that test unimportant logic, e.g., nullish object access = fail

## Boundaries

- Package direction violated (tui → core → common only) = fail.
- New dependency without justification = fail.

## Verdict

- Each check: pass, or list violations with `file:line`. No praise padding.
- End with one line: merge, or fix first.
