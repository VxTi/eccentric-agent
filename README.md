# Eccentric Agent TUI

A coding assistant that lives in your terminal. You open it inside a project
folder, type what you want, and it does the work: it reads and edits files, runs
commands, searches the web, and can split a big job across several helper agents
that work in parallel.

Think of it as a capable colleague sitting next to you with access to your shell
— one that asks before it touches anything, and that you can interrupt at any
moment with `Ctrl+C`.

---

## What it is, in plain terms

`Eccentric Agent` is a full-screen terminal application. There is no website and
no browser: everything happens in the window you launched it from.

It behaves like a conversation, not like a list of commands:

- You describe an outcome ("the date formatting is wrong in the invoice screen —
  fix it and add a test").
- The agent looks at your project, works out what to change, and shows each step
  as it goes.
- File edits and shell commands ask for approval first, and edits appear in the
  transcript as diffs. Turn on Auto mode (`Ctrl+A`) when you want it to stop
  asking.
- It remembers the conversation, and when that conversation outgrows the model's
  context window it summarises the earlier parts instead of failing.

It works on *whatever folder you launch it in*. That folder is the agent's world:
the files it can see, the `git` branch it reports, and the project instructions
it follows.

---

## What it can do

| Capability                  | In practice                                                                                                                                                                                                                                                    |
|-----------------------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **Work with files**         | Read, create, and edit files; find files by name or glob; search content across the project or inside one file. Edits are rendered as diffs and require approval unless Auto mode is on.                                                                       |
| **Run commands**            | Executes shell commands on request. Each is previewed and needs approval — in Auto mode a classifier decides whether a command is safe enough to skip the prompt.                                                                                              |
| **Research the web**        | Searches the web and fetches individual pages when the answer isn't in your codebase or the model's knowledge.                                                                                                                                                 |
| **Delegate work**           | Splits a job into independent tasks, each handled by its own sub-agent. Independent tasks run concurrently, dependent ones are chained, and each task is routed to a cheap or strong model based on how hard it is.                                            |
| **Use MCP servers**         | Connects to [Model Context Protocol](https://modelcontextprotocol.io) servers over stdio or HTTP, turning external systems (issue trackers, IDEs, internal APIs) into tools the agent can call. OAuth login is handled interactively when a server demands it. |
| **Follow skills**           | Loads reusable instruction sets that teach it project-specific recipes, then switches them on automatically or on demand.                                                                                                                                      |
| **Ask instead of guessing** | When a request is genuinely ambiguous it can pop up a multiple-choice question rather than invent an answer.                                                                                                                                                   |
| **Track long jobs**         | Keeps a visible task list for multi-step work, and queues messages you send while it is still busy.                                                                                                                                                            |

It also knows the current time, your approximate location (derived from your IP),
and the git branch you are on — details that make answers less generic.

---

## Getting started

You need **Node.js 22+** and **pnpm** (`12.23.0`+), an AI Gateway API key, and a
terminal.

Copy the bundled `.env.example` to `.env` and fill in the necessary keys.

```bash
git clone https://github.com/VxTi/eccentric-agent.git
cd eccentric-agent
pnpm install
cp .env.example .env            # then add your keys
pnpm start                      # run inside the project you want it to work on
```

Then just type what you want done, e.g. *"find all uses of the deprecated
`fetch` wrapper and migrate them"*. The agent works on the folder it was
launched in (or the one `ECA_CWD` points at — see Configuration), shows each
step as it goes, and asks before editing files or running commands — `Ctrl+A`
switches to Auto mode if you'd rather it didn't ask.

Prefer a single-file bundle instead of running from source? `pnpm run build`
produces `packages/tui/dist/index.js` (the `eca` CLI) and
`packages/acp/dist/acp.js` (the ACP stdio server) — both ESM, Node, and run
with `node packages/tui/dist/index.js` and `node packages/acp/dist/acp.js`.
Or install the published CLI globally: `npm install -g eccentric-agent` provides
the `eca`, `eccentric-agent`, and `eca-acp` commands.

---

## Configuration

Configuration lives in a `.env` file, read from `<cwd>/.env` first and falling
back to `~/.agent/.env`. Variables already set in the environment win over the
file.

| Variable             | Required      | Purpose                                                                                                                              |
|----------------------|---------------|--------------------------------------------------------------------------------------------------------------------------------------|
| `AI_GATEWAY_API_KEY` | yes           | Model IDs such as `deepseek/deepseek-v4.1-flash-1017` are provider-prefixed strings that the AI SDK resolves through the AI Gateway. |
| `TAVILY_API_KEY`     | for web tools | Backs `web_search`. Without it, every search fails.                                                                                  |

The working directory defaults to `process.cwd()`. Override it with `ECA_CWD`
(or `CWD`) to point the agent at another project while keeping your shell where
it is.

---

## Using it

### Keyboard

| Keys            | Action                                                                               |
|-----------------|--------------------------------------------------------------------------------------|
| `Enter`         | Send the message                                                                     |
| `Shift+Enter`   | Insert a newline                                                                     |
| `↑` / `↓`       | Recall previous messages (single-line input); move within the message list otherwise |
| `Ctrl+C`        | Interrupt the current turn; press again while idle to quit                           |
| `Ctrl+A`        | Toggle **Auto** mode                                                                 |
| `Ctrl+E`        | Expand/collapse the error badges in the top bar                                      |
| `Tab` / `Enter` | Accept the highlighted suggestion                                                    |
| `Esc`           | Dismiss the suggestion list or cancel a question dialog                              |

### Inline suggestions

- Type `@` to fuzzy-search project files (`@src/lib` keeps narrowing). Picking a
  file inserts its path into your message; the agent then reads it.
- Type `/` to pick a command from the list below.

### Commands

| Command          | Effect                                           |
|------------------|--------------------------------------------------|
| `/model`         | Choose the model used for subsequent turns       |
| `/effort`        | Set the reasoning effort (`none` … `max`)        |
| `/clear`         | Wipe the context window and reset token counters |
| `/system-prompt` | Print the exact system prompt currently in force |
| `/quit`          | Exit                                             |
| `/<skill-name>`  | Toggle a loaded skill on or off                  |

Every skill discovered under `.agents/skills` also appears in the `/` list.

### The status bars

The top bar shows queued messages, expandable error badges, the git repo and
branch, the active model, and the reasoning effort. The bottom bar shows context
window occupancy as a percentage (grey, yellow at 75%, red at 90%), input tokens
sent, response tokens produced, and whether Auto mode is on.

### Agent tools

The model can call any of these; most are self-explanatory.

`read_file` · `create_file` · `replace_in_file` · `find_file` · `find_in_file` ·
`grep` · `shell` · `web_search` · `web_fetch` · `delegate_task` ·
`create_task_list` · `update_task_list` · `use_skill` · `prompt_user_options` ·
`get_user_time` · `get_user_location` · `list_mcp_tools` ·
`discover_mcp_tool` · `call_mcp_tool`

Sub-agents spawned by `delegate_task` get the same toolset minus delegation and
user-facing tools: they cannot fan out recursively or block on a question.

---

## Teaching it about your project

All of the following are looked up **in the project first, then in your home
directory**.

### `AGENTS.md` — standing instructions

Any of `AGENTS.md`, `AGENT.md`, `SKILL.md`, `CLAUDE.md`, `claude.md`, or
`copilot-instructions.md` found under the working directory becomes the agent's
system prompt. Conventions, persona, and hard rules belong in that file. The app
appends its own operating guide after it — tool selection, efficiency rules, and
the anti-assumption rules for tool arguments.

### `.agents/mcp.json` — external tools

```json
{
    "mcpServers": {
        "local-tool": {
            "command": "npx",
            "args": [
                "-y",
                "some-mcp-server"
            ],
            "env": {
                "TOKEN": "$SOME_TOKEN"
            }
        },
        "remote-tool": {
            "httpUrl": "https://example.com/mcp",
            "headers": {
                "Authorization": "Bearer $GITHUB_PAT"
            },
            "autoApprove": [
                "list_issues"
            ]
        }
    }
}
```

- Use either `command` + `args` (stdio) **or** `httpUrl` (streamable HTTP).
- `$VAR` inside `headers`, `env`, and `oauth` values is expanded from the
  environment; a missing variable is a hard error.
- `disabled: true` skips a server without deleting its config.
- `autoApprove` lists remote tool names that run without a prompt. Every other
  tool call asks for approval.
- `oauth: { enabled, clientId, clientSecret?, scopes? }` enables the interactive
  browser login flow for servers that require it.

### `.agents/skills/` — reusable recipes

A skill is markdown with YAML front matter:

```markdown
---
name: release-notes
description: How we write release notes for this repo.
inclusion: auto      # or "always"
---

Step-by-step instructions the agent should follow...
```

- **Flat form:** `.agents/skills/release-notes.md`
- **Directory form:** `.agents/skills/release-notes/SKILL.md`, where the
  directory name must match the `name` field. Extra files in that directory are
  enumerated as bundled resources.
- `inclusion: always` lists the skill in every prompt with a note telling the
  agent to pull it in proactively; `auto` (the default) lists it and lets the
  model pull it in when relevant. In both cases only the name and description
  sit in the prompt — the body is loaded on demand via the `use_skill` tool.

---

## Developing

```bash
pnpm run sanity         # lint + types + tests
pnpm run lint           # eslint, auto-fixes
pnpm run check:types    # tsc --noEmit
pnpm run test           # vitest, single run (updates snapshots)
pnpm run check:circular # madge, circular import check
```

### Layout

```
packages/
  core/                    Agent core — no rendering
    src/
      agent.ts, agent-base.ts, sub-agent.ts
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
  utils/                   Pure helpers (@eccentric-agent/utils)
    src/
      fs, git, diff-utils, unified-diff, string-utils, bitset, message-utils,
      async-util, editor-utils, optional.ts, result.ts, env.ts, colors.ts
      types/               Shared types (messages.ts, status-codes.ts, common.ts)
      __testutils__/       Shared test utilities (fake-fs.ts, numbered-text.ts)
```

Dependencies only flow `tui → core → utils`, never in reverse. Cross-package
imports go through the `@eccentric-agent/<pkg>` package exports.

The UI is React rendered to the terminal by [Ink](https://github.com/vadimdemedes/ink), and inference runs through the
[AI SDK](https://ai-sdk.dev) with streaming, tool calls, and reasoning tokens.

---

## Notes and limits

- One working directory per session; the agent does not span projects.
- Nothing is persisted between runs — conversation history and trusted commands
  live in memory only.
- Web search requires `TAVILY_API_KEY`, and the context-window sizes in the model
  catalog are best-effort figures, so the occupancy percentage is indicative
  rather than exact.

## License

No license file is present in this repository yet.
