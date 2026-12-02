# Memory

- Always use src/__testutils__/fake-fs.ts in tests: Standing instruction: all tests must use the in-repo fake filesystem at src/__testutils__/fake-fs.ts (fakeFs + resetFakeFs + fakeNodeFsPromisesModule/fakeNodeFsModule with vi.mock) instead of real temp dirs/mkdtemp.
- Config discovery aggregates user and project levels; project wins: In eccentric-agent, src/lib/agent/discovery.ts resolves config (MCP, skills, memory) per level: user (homedir) and project (cwd), each preferring .agents over .claude. Consumers merge both levels with project-level overriding user-level on name conflicts. Memories save to project level by default; the save_memory tool accepts scope 'user' for global saves.
