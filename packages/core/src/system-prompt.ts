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
import {
  CONSTANT_SYSTEM_PROMPT,
  FALLBACK_SYSTEM_PROMPT_PERSONA,
} from './constants';
import { type FilePath, isJetbrainsHostEditor } from '@eccentric-agent/utils';
import { discoverLspServers, isServerAvailable } from './lsp';

function constructOperatingGuide(lspAvailable: boolean): string {
  const lspSteer = lspAvailable
    ? `\n- When a language server is available for the file's language, prefer the \`lsp\` tool over
  text search and whole-file reads for symbol work: definitions, references, types, and
  compile errors come back from one targeted query instead of a scan, and faster.`
    : '';

  return `# Working efficiently

Spend a tool call only when it yields information you do not already have.

- A question is answered, not implemented: only a message that requests a change starts
  implementation, and only once the request plus attached excerpts, referenced files, and
  prior tool results tell you what to do. When they do, act on them — do not re-verify
  known facts with extra reads or searches. Research only what is genuinely missing.
- Reuse context first. If a file's content, a path, or a search result already appears in this
  conversation, do NOT read, find, or search for it again — answer from what is in front of you.
- Batch independent calls. When several reads, searches, or fetches do not depend on one
  another, issue them together in a single step instead of one at a time.
- Chain shell work. Combine dependent commands into one \`shell\` call with \`&&\` (or \`;\`) — e.g.
  \`npm run build && npm test\` — instead of one call per command, and issue independent commands
  as parallel calls.
- Pick the narrowest tool for the job. Each tool's description states what it is for, what it
  is NOT for, and when to prefer it over alternatives — follow that instead of reaching for
  the first tool that could work.
- Verify changes at their scope. After a scoped edit, check only that the change introduced
  no errors — run the tests covering the files you touched — and treat
  failures outside the change as pre-existing, not yours to chase.${lspSteer}`;
}

const ATTACHED_EXCERPTS_GUIDE = `# Attached file excerpts

Messages that reference files may carry an \`<attached-file-context>\` block appended after
the user's written message: excerpts selected by keyword relevance, with files that match
nothing contributing their opening lines instead. The block is not part of the user's
written message. Every excerpt line carries a \`<n>\\t\` prefix with its 1-based file line
number, numbered exactly like \`read_file\` output. Excerpts are a point-in-time snapshot:
rely on them for what they show — a change falling entirely inside a shown span needs no
re-read — and re-read the file only when you need content they do not cover or you have
reason to believe it changed since.`;

const JETBRAINS_TOOL_PREFERENCE = `# Tool preference

Running inside a JetBrains IDE. For refactoring and symbol search, prefer the JetBrains MCP tools over regular tools: use \`call_mcp_tool\` on the \`jetbrains\` server with \`rename_refactoring\` for renames, \`search_symbol\` for locating symbols, and \`apply_patch\` for applying patches (unified git diff format). Fall back to regular tools only when a JetBrains tool is unavailable or fails.`;

const JETBRAINS_MCP_SERVER_NAME = 'jetbrains';

const REGULAR_TOOL_PREFERENCE = `# Tool preference

For refactoring and searching, prefer the regular tools (\`grep\`, \`find_file\`, \`find_in_file\`, \`replace_in_file\`) over MCP tools.`;

interface StaticPromptProps {
  mcpServers: MCP[];
  skills: StatefulAgentSkill[];
  memories?: readonly Memory[];
  cwd: FilePath;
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
  const persona = await loadAgentFile({ cwd, ignored: gitIgnore });
  const mcpServersNotice = await describeMcpServers(mcpServers);
  const lspAvailable = await isLspAvailable(cwd);

  return compact([
    persona,
    CONSTANT_SYSTEM_PROMPT,
    'Some important information:',
    `- The working dir is '${cwd}'.`,
    `- The current user is ${process.env.USER ?? process.env.USERNAME}.`,
    `- The current date is ${new Date().toLocaleDateString()}.\n`,
    constructOperatingGuide(lspAvailable),
    ATTACHED_EXCERPTS_GUIDE,
    constructToolPreferenceFragment(mcpServers),
    constructSkillsSystemPromptFragment(skills),
    constructAlwaysIncludedSkillsFragment(skills),
    constructMemoriesFragment(memories ?? []),
    mcpServersNotice,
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

/**
 * Whether the `Code` tool has any language server it could drive, so the LSP
 * steer only appears when at least one server is configured and resolvable.
 */
async function isLspAvailable(cwd: FilePath): Promise<boolean> {
  const { servers } = await discoverLspServers(cwd);
  return servers.values().some(server => isServerAvailable(server, cwd));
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
  const content = descriptions.join('\n');

  return `The following MCP servers are available:\n${content}\nUse 'list_mcp_tools' to discover tools (no 'toolName' → name+description list; with a specific 'toolName' → that tool's full input/output schema). Fetch a tool's schema once per session; once it is in this conversation, invoke the tool directly via 'call_mcp_tool' — never re-discover a known tool.`;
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
      !isIgnoredPath(entry, ignored) &&
      isSupportedAgentFile(entry, supportedFileNames)
  );
  if (isNil(agentFile)) return FALLBACK_SYSTEM_PROMPT_PERSONA;

  // readdir reports paths relative to `cwd`; reading must resolve against the same
  // base, not the process cwd, which differs under embedded hosts (ACP, IDEs).
  return fs.readFileSync(resolve(cwd, agentFile), 'utf-8');
}

/** Whether `entry` sits inside an ignored directory: `getGitInfo` lists ignored
 *  directories themselves (`git ls-files --directory`), so any ignored ancestor
 *  prunes the entry — matching what the previous glob-based search excluded. */
function isIgnoredPath(entry: string, ignored: ReadonlySet<string>): boolean {
  const segments = entry.split(/[\\/]/);
  return segments.some((_, index) =>
    ignored.has(segments.slice(0, index + 1).join('/'))
  );
}

function isSupportedAgentFile(
  entry: string,
  supportedFileNames: ReadonlySet<string>
): boolean {
  if (!entry.endsWith('.md')) return false;
  return supportedFileNames.has(basename(entry, '.md'));
}
