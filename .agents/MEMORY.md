# Memory

- Always use src/__testutils__/fake-fs.ts in tests: Standing instruction: all tests must use the in-repo fake filesystem at src/__testutils__/fake-fs.ts (fakeFs + resetFakeFs + fakeNodeFsPromisesModule/fakeNodeFsModule with vi.mock) instead of real temp dirs/mkdtemp.
- Always use JetBrains MCP for refactors: Standing instruction: whenever the user asks for a refactoring (e.g. renames), always use the JetBrains MCP tools (e.g. rename_refactoring) instead of manual text edits.
