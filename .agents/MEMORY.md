# Memory

- Prefer src/lib/optional.ts Optional over undefined sentinels: When a function's natural result is "value or nothing", prefer the Optional<T> pattern from src/lib/optional.ts (optional(value) / wrapOptional, checked via .hasValue and .value()) instead of returning undefined/null sentinels that callers must guard with isNil.
- Always use src/__testutils__/fake-fs.ts in tests: Standing instruction: all tests must use the in-repo fake filesystem at src/__testutils__/fake-fs.ts (fakeFs + resetFakeFs + fakeNodeFsPromisesModule/fakeNodeFsModule with vi.mock) instead of real temp dirs/mkdtemp. fakeNodeFsModule now also maps writeFileSync (with mutationTimestamps bookkeeping), so never hand-roll inline node:fs mocks.
