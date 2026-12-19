import {
  isAlwaysIncluded,
  type AgentSkill,
  type SkillName,
  type StatefulAgentSkill,
} from './skills/model';
import type { MCP } from './mcp/mcp';
import type { Memory } from './agent-memory';
import {
  type Nullable,
  isNil,
  isNonEmptyString,
  isEmptyArray,
} from '@vxti/typed';
import { compact } from 'lodash-es';
import fs from 'node:fs';
import { basename, resolve } from 'node:path';
import { CONSTANT_SYSTEM_PROMPT, DEFAULT_SYSTEM_PROMPT } from './constants';
import { isJetbrainsHostEditor } from '@eccentric-agent/utils';

const OPERATING_GUIDE = `# Working efficiently

Spend a tool call only when it yields information you do not already have.

- Reuse context first. If a file's content, a path, or a search result already appears in this
  conversation, do NOT read, find, or search for it again — answer from what is in front of you.
- Batch independent calls. When several reads, searches, or fetches do not depend on one
  another, issue them together in a single step instead of one at a time.
- Pick the narrowest tool for the job:
    • \`find_file\` — locate files by name, extension, or path via a glob. Not for file contents.
    • \`grep\` — search text across many files. Prefer it over running \`grep\`/\`rg\` through \`shell\`.
    • \`find_in_file\` — search within one file you have already identified.
    • \`read_file\` — read the full body of one file you already know you need.
  Never read a whole file just to locate one symbol; \`grep\` or \`find_in_file\` instead.
- Editing workflow: to change existing lines, pass the exact current text as \`oldString\`,
  copied verbatim from any file content already in context — \`read_file\` output or
  attached excerpt blocks, which number lines identically as \`<n>\t\` — without the
  prefixes and including its indentation; use \`create_file\` for new files.
  \`replace_in_file\` re-reads the file itself, so when the excerpts already show the
  lines you need, edit directly and only call \`read_file\` for content they do not
  cover. \`oldString\` must match the file exactly once: if it matches more than once,
  widen it with surrounding lines; if it matches nothing, the file may have changed —
  re-read the affected region only.
- Prefer dedicated tools over \`shell\`. \`shell\` is restricted to an allow-list and needs user
  approval; reach for it only when no dedicated tool fits.
- Delegate only substantial, independent work to \`delegate_task\`: it runs independent tasks in
  parallel, takes a \`dependsOn\` chain for tasks that build on each other, and a per-task
  \`complexity\` tier so simple work runs on a cheaper model. For a couple of files, read them
  yourself — spinning up an agent costs more than it saves.`;

const ATTACHED_EXCERPTS_GUIDE = `# Attached file excerpts

Messages that reference files may carry an \`<attached-file-context>\` block appended after
the user's written message: excerpts selected by keyword relevance, with files that match
nothing contributing their opening lines instead. The block is not part of the user's
written message. Every excerpt line carries a \`<n>\\t\` prefix with its 1-based file line
number, numbered exactly like \`read_file\` output, so excerpt lines are equally valid
\`replace_in_file\` \`oldString\` sources: copy them verbatim, minus the prefixes. Excerpts
are a point-in-time snapshot: rely on them for what they show — a change falling entirely
inside a shown span needs no re-read — and re-read the file only when you need content
they do not cover or you have reason to believe it changed since.`;

const JETBRAINS_TOOL_PREFERENCE = `# Tool preference

Running inside a JetBrains IDE. For refactoring and symbol search, prefer the JetBrains MCP tools over regular tools: use \`call_mcp_tool\` on the \`jetbrains\` server with \`rename_refactoring\` for renames, \`search_symbol\` for locating symbols, and \`apply_patch\` for applying patches (unified git diff format). If a tool's input schema is not yet known, use \`discover_mcp_tool\` for schema discovery first — but only once per tool per session; for a tool whose schema this conversation already shows, call \`call_mcp_tool\` directly. Fall back to regular tools only when a JetBrains tool is unavailable or fails.`;

const JETBRAINS_MCP_SERVER_NAME = 'jetbrains';

const REGULAR_TOOL_PREFERENCE = `# Tool preference

For refactoring and searching, prefer the regular tools (\`grep\`, \`find_file\`, \`find_in_file\`, \`replace_in_file\`) over MCP tools.`;

interface StaticPromptProps {
  mcpServers: MCP[];
  skills: StatefulAgentSkill[];
  memories?: readonly Memory[];
  cwd: string;
  gitIgnore: Set<string>;
}

interface SkillStateChanges {
  activated: StatefulAgentSkill[];
  deactivated: SkillName[];
}

/**
 * Everything that is stable for the lifetime of a session. Built once so
 * providers can cache the prefix; anything that changes during a conversation
 * belongs in the dynamic fragment instead.
 */
export async function constructSystemPrompt({
  mcpServers,
  cwd,
  gitIgnore,
  skills,
  memories,
}: StaticPromptProps): Promise<string> {
  const systemPrompt = await loadAgentFile({ cwd, ignored: gitIgnore });
  const mcpServerNames = await describeMcpServers(mcpServers);

  return compact([
    systemPrompt,
    CONSTANT_SYSTEM_PROMPT,
    'Some important information:',
    `- The working dir is '${cwd}'.`,
    `- The current user is ${process.env.USER ?? process.env.USERNAME}.`,
    `- The current date is ${new Date().toLocaleDateString()}.\n`,
    OPERATING_GUIDE,
    ATTACHED_EXCERPTS_GUIDE,
    constructToolPreferenceFragment(mcpServers),
    constructSkillsSystemPromptFragment(skills),
    constructAlwaysIncludedSkillsFragment(skills),
    constructMemoriesFragment(memories ?? []),
    `The following MCP servers are available:\n${mcpServerNames}\nUse 'list_mcp_tools' to discover tools (no 'toolName' → name+description list; with a specific 'toolName' → that tool's full input/output schema). Fetch a tool's schema once per session; once it is in this conversation, invoke the tool directly via 'call_mcp_tool' — never re-discover a known tool.`,
  ]).join('\n\n');
}

/**
 * Skill state changes the model has not yet seen in the conversation —
 * activations and deactivations made outside its own `use_skill` calls.
 * Appended to the history once per change, so each skill body is present
 * exactly once instead of being repeated with every state update.
 */
export function constructSkillStateReminder({
  activated,
  deactivated,
}: SkillStateChanges): Nullable<string> {
  const body = compact([
    isEmptyArray(activated) ? undefined : renderSkillBodies(activated),
    ...deactivated.map(
      name =>
        `The skill \`${name}\` has been deactivated; disregard its instructions from here on.`
    ),
  ]).join('\n\n');

  if (!isNonEmptyString(body)) return null;
  return ['<system-reminder>', body, '</system-reminder>'].join('\n');
}

/** Hidden user message delivering the body of a skill the model just
 *  activated via `use_skill`: a tool result alone is too weak a channel for
 *  the instructions to be reliably applied. */
export function constructSkillActivationMessage(skill: AgentSkill): string {
  return [
    '<system-reminder>',
    `The skill \`${skill.name}\` was activated via the use_skill tool. Its instructions follow and apply from now on:`,
    renderSkillBodies([skill]),
    '</system-reminder>',
  ].join('\n');
}

function constructToolPreferenceFragment(mcpServers: MCP[]): string {
  return isJetbrainsHostEditor() &&
    hasMcpServer(mcpServers, JETBRAINS_MCP_SERVER_NAME)
    ? JETBRAINS_TOOL_PREFERENCE
    : REGULAR_TOOL_PREFERENCE;
}

function hasMcpServer(mcpServers: MCP[], name: string): boolean {
  return mcpServers.some(server => server.params.name === name);
}

async function describeMcpServers(mcpServers: MCP[]): Promise<string> {
  const descriptions = await Promise.all(
    mcpServers.map(async mcp => {
      const { tools } = await mcp.withAuth(() => mcp.params.client.listTools());
      return `- ${mcp.params.name}:\n${tools
        .map(t => `   - ${t.name}`)
        .join('\n')}`;
    })
  );
  return descriptions.join('\n');
}

function constructMemoriesFragment(
  memories: readonly Memory[]
): string | undefined {
  if (memories.length === 0) return undefined;

  return [
    'You have the following memories from previous conversations. Use them as background context when relevant:',
    ...memories.map(memory => `- ${memory.title}: ${memory.summary}`),
  ].join('\n');
}

function constructAlwaysIncludedSkillsFragment(
  skills: StatefulAgentSkill[]
): string | undefined {
  const alwaysIncludedSkills = skills.filter(isAlwaysIncluded);
  if (isEmptyArray(alwaysIncludedSkills)) return undefined;

  return [
    'The following skills apply whenever the current work matches their description.' +
      ' Invoke \\`use_skill\\` to load one proactively — before doing the work it covers —' +
      ' without waiting for the user to ask for it:',
    describeSkills(alwaysIncludedSkills),
  ].join('\n\n');
}

function constructSkillsSystemPromptFragment(
  skills: StatefulAgentSkill[]
): string | undefined {
  // Lists every on-demand skill regardless of activation state: the
  // catalog must stay stable for prompt caching, while activation is
  // recorded in the conversation history.
  const onDemandSkills = skills.filter(skill => !isAlwaysIncluded(skill));
  if (isEmptyArray(onDemandSkills)) return undefined;

  return [
    'You have access to the following skills, which are described by `name` and `description`. Use the \\`use_skill\\`' +
      ' tool to invoke them if the current context relates to the description, or when the user asks to use it:',
    describeSkills(onDemandSkills),
  ].join('\n\n');
}

function describeSkills(skills: StatefulAgentSkill[]): string {
  return skills
    .map(skill => `- Name: ${skill.name}.\nDescription:\n${skill.description}`)
    .join('\n---\n');
}

function renderSkillBodies(skills: StatefulAgentSkill[]): string {
  return skills
    .map(skill => `# ${skill.name}\n\n${skill.content}`)
    .join('\n\n---\n\n');
}

/**
 * Full bodies of the skills a delegating agent attached to a delegated task.
 * Letting the delegator name skills instead of summarizing them keeps the
 * goal terse and the instructions verbatim. Names that resolve to nothing
 * are called out: the delegating model may hallucinate one, and the task
 * agent should know rather than work from a missing instruction silently.
 */
export function constructDelegatedSkillsFragment(
  requestedSkills: readonly SkillName[],
  findSkill: (name: string) => Nullable<StatefulAgentSkill>
): string | undefined {
  if (requestedSkills.length === 0) return undefined;

  const resolved = requestedSkills.map(name => ({
    name,
    skill: findSkill(name),
  }));
  const found = compact(resolved.map(entry => entry.skill));
  const missing = resolved
    .filter(entry => isNil(entry.skill))
    .map(entry => `\`${entry.name}\``);

  const body = compact([
    isEmptyArray(found) ? undefined : renderSkillBodies(found),
    isEmptyArray(missing)
      ? undefined
      : `Requested skills that do not exist: ${missing.join(', ')}.`,
  ]).join('\n\n');

  return [
    'The delegating agent attached the following skills for this task. Treat their' +
      ' instructions as binding:',
    body,
  ].join('\n\n');
}

interface AgentFileSearchOptions {
  cwd: string;
  ignored: Set<string>;
}

async function loadAgentFile({
  cwd,
  ignored,
}: AgentFileSearchOptions): Promise<string> {
  const supportedFileNames = new Set([
    'AGENTS',
    'AGENT',
    'CLAUDE',
    'claude',
    'copilot-instructions',
  ]);
  const entries = await fs.promises.readdir(cwd, { recursive: true });
  const agentFile = entries.find(
    entry =>
      !ignored.has(entry) && isSupportedAgentFile(entry, supportedFileNames)
  );
  if (isNil(agentFile)) return DEFAULT_SYSTEM_PROMPT;

  // readdir reports paths relative to `cwd`; reading must resolve against the same
  // base, not the process cwd, which differs under embedded hosts (ACP, IDEs).
  return fs.readFileSync(resolve(cwd, agentFile), 'utf-8');
}

function isSupportedAgentFile(
  entry: string,
  supportedFileNames: ReadonlySet<string>
): boolean {
  if (!entry.endsWith('.md')) return false;
  return supportedFileNames.has(basename(entry, '.md'));
}
