---
name: architecture
description: >
  Terse map of the codebase architecture: layers, key modules, data flow,
  and conventions. Included in every session.
inclusion: always
---

# Architecture

Terminal AI coding assistant ("Eccentric Agent"): Ink/React TUI, Redux Toolkit state, Vercel AI SDK (`ai`) streaming agent loop, MCP client. One session = one cwd. Pure ESM, TS strict, pnpm.

## Entry — src/main.tsx
- `cwd = ECA_CWD ?? CWD ?? process.cwd()` → `loadEnv(cwd)` (src/lib/env.ts: first existing of `.env`, `.env.json`, `.env.*.json`, `.env.*`, `.secrets.json`; never overrides set vars).
- `marked.setOptions({ renderer: terminalRenderer })` before render.
- `new Agent(defaultController.signal, cwd)`; `render(<Provider store>` → MouseProvider → AgentProvider → GitInfoProvider → `<App/>`).
- Ink opts: kitty keyboard, `alternateScreen`, `incrementalRendering`, `maxFps 60`, `exitOnCtrlC: false` (Ctrl+C interrupts a turn first), stdin = `createInkStdin` (src/lib/mouse-input.ts taps stdin for SGR mouse; DECSET 1003/1006 written after render).
- SIGINT/SIGTERM → `defaultController.abort()` → exit handler restores mouse modes, `process.exit`.

## src/lib/agent — the loop
- `agent-base.ts`: abstract base — `ConfigKey` (model / reasoningEffort / autoApprove / ignoredFiles), `BitSet<StatusFlag>` status, skill map + activation, `McpRegistry`, `AgentMemory`, `TaskList`, `ContextStore`, `ContextCompactor`, `Notifier`, cached system prompt behind `HookType.SYSTEM_PROMPT_INITIALIZATION`, `loadSkills`/`loadMcpServers`/`loadMemories`, `updateSkillsInContext`.
- `agent.ts`: one turn. `submitMessage` → queue if streaming → emit USER → `_context.appendUserMessage` → `store.dispatch(pushEntry)` → `processRequest` → `streamText({ model, tools, stopWhen: isLoopFinished(), prepareStep: ctx.materialize, onStepEnd: emitPrimaryStepUsage })` → `handleResponseStream` (text-delta → MESSAGE_DELTA, reasoning → AGENT_REASONING) → commit step messages → `compactContextIfOverloaded`. `cancelStreaming()` aborts the per-turn controller; partial turn is discarded.
- `context-store.ts`: model-facing history; `materialize()` elides superseded/stale `read_file` bodies, copy-on-write, raw history untouched.
- `context-compaction.ts`: 0.8 × model `contextWindow`; LLM summary replaces history.
- `system-prompt.ts`: static prompt = persona file (first `fs.glob` of AGENTS/AGENT/SKILL/CLAUDE/claude/copilot-instructions.md, else `DEFAULT_SYSTEM_PROMPT`) + `CONSTANT_SYSTEM_PROMPT` + cwd/user/date + OPERATING_GUIDE + on-demand skill catalog + always-skill bodies + memories + MCP server/tool list. `constructSkillStateReminder` for activations mid-conversation.
- `sub-agent.ts`: `SubAgent extends AgentBase`; stops on `complete_goal` tool call, capped loops, retry backoff, mirrors parent config.
- `inference.ts`: `MODEL_CATALOG`, `DEFAULT_MODEL`, `TaskComplexity` tiers → `getAppropriateModel`, `generateText` (zod structured output), `decide`. `tasks.ts`: `TaskList` + progress nudge. `tavily.ts`: web-search client (`TAVILY_API_KEY`).
- `config-discovery.ts`: config root = first existing of `<cwd>/.agents`, `<cwd>/.claude`, `~/.agents`, `~/.claude` → `mcp.json`, `skills/`, `MEMORY.md`.

### tools/
- `tool-definition.ts`: `IToolDefinition` — internalName, name, description, zod input/output schemas, `requiresApproval`, `approvalOptions`, `onOptionSelect`, `handle` (returns `Result`), `inputToString`/`outputToString`/`outputToParts`; `createTool` fills defaults. Rendering-only data travels in `context` → `parts`, never to the model.
- `core.ts`: `makeToolSet(tools, notifier, signal, agent)` → ai-SDK `tool()`; per call opens a `NotifierChannel`, re-emits progress as GENERIC messages tagged `toolCallId` (UI collapses them); `approveToolUse` → `requestUserInput`, shared with sub-agents.
- `registry.ts` (primary agent): delegate_task, prompt_user_options, shell, replace_in_file, create_file, save_memory + `sub-agent-tools.ts` (find_file, find_in_file, grep, read_file, web_search, web_fetch, get_user_time/location, create/update_task_list, discover/list/call MCP, use_skill).
- `tool-registry/file-system/`: create-file, find-file (glob), find-in-file (one file), grep (tree), read-file (line-numbered), replace-in-file (exact → whitespace → fuzzy fallbacks).
- `tool-registry/mcp/`: mcp-list-tools, mcp-tool-discovery (`discover_mcp_tool`), mcp-tool-call. `tool-registry/tasks/`: create-task-list, update-task-list.
- Loose tools in `tool-registry/`: delegate-task (dependency waves, parallel within a wave, per-task `complexity`), shell (allow-list + `experimental_decide` safety model), web-fetch, web-search, memory (`save_memory`), prompt-user-options, skill (`use_skill`), get-user-time, get-user-location.

### skills/
- `model.ts`: zod `FrontMatterSchema` — name `/^[a-z0-9][a-z-]*[a-z0-9]$/` ≤64, description ≤1024, `inclusion: always|auto` (default auto), optional license/compatibility/metadata → `AgentSkill` (+content, path, rootPath, bundledFiles).
- `parser.ts`: YAML front matter via mdast `frontmatter` extension; must be the first node; body = text after the block.
- `discovery.ts`: reads `<root>/skills` — flat `*.md` files and/or `<name>/SKILL.md` directories; directory basename MUST equal the frontmatter `name` (else skipped with a GENERIC message); other dir files become `bundledFiles`.
- `activated-skills.ts`: scans tool-result messages for `use_skill` to know which bodies are already in context.
- Runtime: `always` → body in every system prompt; `auto` → description only, body delivered by `use_skill` (or `/skillname`) and appended once.

### mcp/ and rag/
- `mcp.ts`: `MCP` client (`@modelcontextprotocol/client`, protocol `2025-11-25`, 30s connect) over stdio / streamable-HTTP / SSE; `loadMcpConfig`. `discovery.ts`: `mcp.json` → zod (`models.ts`), `$VAR` env expansion (missing = hard error), `disabled`, per-server failure list. `registry.ts`: server Set + failures + disabled. `oauth-provider.ts`: local-file OAuth store. `viewer.ts`: MCP inspector screen driven by `/mcp`.
- `rag/file-retrieval.ts`: `@`-mentioned files → MiniSearch over 40-line chunks (10 overlap), top 5, ≤8 KB, mtime-keyed cache; excerpts decorate the outgoing request only, never history.

## src/lib/state — Redux
`store.ts`: `agent` + `app` + `chatHistory` reducers, serializableCheck off, `useAppDispatch`/`useAppSelector`. `message-history-slice.ts`: messages, `collapseCompletedToolCalls`. `app.ts`: `defaultController`, stdio handles, `exit`. `chat-history-slice.ts`: submitted prompts (↑/↓ recall).

## src/lib/events — bus
`events.ts`: singleton `EventTarget` + `EventName` (REQUEST_INPUT, INPUT_RESPONSE, REQUEST_UI, AGENT_MESSAGE, AGENT_REASONING, RESPONSE_TOKENS, CONTEXT_USAGE) with typed `emitEvent`/`eventOn`. `messaging.ts`: `emitMessage`/`debug`. `user-input.ts`: `requestUserInput` promise (channel id, timeout, abort). `notifier.ts`: per-call channels + interceptors. `token-usage.ts`, `reasoning.ts`, `pub-sub.ts`.

## src/lib/input, ui, types, utils
- `input/suggestions/`: `@path` (glob walk, 2 s TTL cache, dedupe) and `/command` (SUPPORTED_COMMANDS + skills); `commands.ts` `processCommand`: clear, compact, effort, quit, model, mcp, system-prompt, else skill toggle.
- `ui/ui-kind.ts`: `Chat | Mcp` screen selector. `types/messages.ts`: Message union (USER / ASSISTANT / GENERIC / DELEGATED_TASK, `parts`, `toolCallId`, `collapsed`). `types/types.d.ts`: FilePath, MakeOptional, PromiseResult.
- `utils/`: git.ts (branch + ignored set), message-utils.ts, diff-utils.ts (side-by-side rows), string-utils.ts, bitset.ts (status flags), queue.ts (message queue), fs.ts, async-util.ts. Misc at `src/lib/`: constants.ts, env.ts, result.ts, mouse-input.ts, cursor-position.ts, optional.ts, text-formatting.ts, feaures.ts (sic — `Features.MCP`).

## src/rendering — Ink UI
- `components/app.tsx`: full-screen column; `UserInputProvider`; switches on `UiKind` (Chat | Mcp). Chat = `ScrollList` (top) + `TopInfoBar` + `InputField` + `BottomInfoBar` (bottom).
- `components/messages/`: message-list → memoized-chat-message → chat-message dispatching by MessageType to user/assistant/generic/delegated-task; chat-message-content, collapsible-diff.
- `components/user-input/`: input-field (blinking cursor, placeholder), input-suggestions, user-input-request-dialog. `primitives/`: button, scroll-list, spinner. Plus top/bottom-info-bar (model, effort, status errors, queue, ↑ occupancy / ↓ tokens), queued-messages, reasoning-indicator, input-hint, welcome-text.
- `context/`: agent-context (bridges agent ↔ Redux/React: loads skills/memories/MCP, git ignore set, MESSAGE_DELTA + AGENT_MESSAGE → `setMessage`, exposes `submitMessage`), user-input-context (keystroke dispatcher, cursor, history, `@` extraction, submit), ui-context, mouse-context, git-info, scroll-offset-context.
- `hooks/`: use-agent, use-scroll, use-scroll-offset, use-mouse, use-mouse-context, use-pointer-focus, use-git-info.
- `terminal-markdown-renderer/`: `TerminalRenderer extends marked.Renderer` (chalk styling, `code-highlight-theme` githubDark), `parseMarkdown(text, width)`; `diff-renderer.ts` renders side-by-side diff grids.

## Data flow
keystrokes → `UserInputProvider` (rendering/context/user-input-context) → Enter → `useAgent().submitMessage(formattedText, { referencedFiles })` → `Agent.submitMessage` → Redux `pushEntry` + `ContextStore` → `streamText` → tool call → `makeToolSet` execute → approval via `requestUserInput` event → dialog → `tool.handle` → `Notifier` channel → `emitMessage` → `AGENT_MESSAGE` → AgentProvider dispatch → `agent-slice` → `MessageList` → Ink. Assistant text takes the shorter path `AgentEvents.MESSAGE_DELTA` → same dispatch. UI never drives the agent except through `useAgent`.

## Conventions
- Tests: co-located `*.test.ts(x)`; vitest (`pool: forks`, `isolate`, setup `vitest.setup.ts` mocking `ai.streamText`, `./src/lib/state`, `./skills/discovery`). `pnpm run test` = `vitest run -u` → updates `__snapshots__/*.snap`.
- No real disk in tests: `src/__testutils__/fake-fs.ts` (`fakeFs`, `resetFakeFs`, `fakeNodeFsModule`, `fakeNodeFsPromisesModule`) wired with `vi.mock('node:fs' | 'node:fs/promises' | 'fs/promises')`. Helpers: agent-fixtures (`createAgent`, `makeSkill`, `mockSuccessfulStream`), message-fixtures, numbered-text, mouse, rendering-fixtures. Alias `@__testutils__/*` (tsconfig paths + vitest alias).
- `.gen.ts` = generated files; `check:circular` excludes them (and `.test.ts`). None present in the tree today.
- Sanity: `pnpm run sanity` = lint → check:types → check:circular → test. Individually: `pnpm run lint` (eslint --fix), `pnpm run check:types` (`tsc --noEmit`), `pnpm run check:circular` (madge from `src/main.tsx`), `pnpm run test`. Run the app: `pnpm run start` (`vite-node src/main.tsx`).
- Build: `pnpm run build` → `tsx build.ts` → esbuild bundles `src/main.tsx` to minified ESM `dist/index.js` (platform node, `createRequire` banner for CJS deps, `react-devtools-core` stubbed).
- Style: prettier (single quotes, 80 cols, semicolons, es5 trailing commas) enforced as an eslint rule; strict TS (`@vxti/typed/tsconfig.strict`) plus rules: `strict-boolean-expressions` (no number/string truthiness), `consistent-type-imports`, no unused imports, `max-params: 4`, `react-hooks/exhaustive-deps` as error.
- Idioms: nullability via `@vxti/typed` (`isNil`/`isNotNil`/`compact`), failures via the `Result` union, `const enum` bitflags for status, no comments unless non-obvious (see AGENTS.md).
- Config lives in `.agents/`: `skills/`, `mcp.json`, `MEMORY.md`; persona in `AGENTS.md`.
