import type { AgentBase } from '../../agent-base';
import type { NotifierChannel } from '../../events';
import { isEmptyArray, isNotNil } from '@vxti/typed';
import * as z from 'zod';
import {
  type DeferredTask,
  DeferredTaskStatus,
  MessageType,
  Result,
} from '@eccentric-agent/utils';
import { TaskComplexity } from '../../inference';
import { SubAgent } from '../../sub-agent';
import {
  createTool,
  type SomeTool,
  type ToolChannelParams,
} from '../tool-definition';
import {
  createFile,
  findFile,
  findInFile,
  grep,
  readFile,
  replaceInFile,
} from './file-system';
import { lsp } from './lsp';
import { callMcpTool, discoverMcpTool, listMcpTools } from './mcp';
import { shell } from './shell';
import { useSkill } from './skill';
import { reportTaskStatus } from './report-task-status';
import { createTaskList, updateTaskList } from './tasks';
import { webFetch } from './web-fetch';
import { webSearch } from './web-search';

export const delegateTask = createTool({
  internalName: 'delegate_task',
  name: 'Delegate Task',
  // ACP `think`: the tool orchestrates sub-agents that reason and plan rather
  // than being a single mechanical operation.
  acpKind: 'think',
  description:
    'Delegates concrete, self-contained units of work — above all any work that WRITES — to sub-agents' +
    ' that can read, search, edit files and run shell commands. THIS IS THE DEFAULT TOOL FOR ALL' +
    ' WRITE AND EXECUTE WORK: whenever a request involves editing, creating, or verifying files, or' +
    ' running commands, dispatch it here as one or more separate tasks instead of doing it in your' +
    ' own loop. Reach for it proactively, not as a last resort — even for a single edit, a one-file' +
    ' rename, or a lone command run. Typical jobs: refactors spanning several files, adding a feature' +
    ' across layers, renaming a symbol and updating its callers, scaffolding a module and wiring it' +
    ' into an index, migrating a set of call sites, or running a build or test suite and repairing' +
    ' what it reports. Boundary with the other tools: for purely read-only work that stays cheap' +
    ' (a few lookups, summarizing, comparing, auditing), search and read inline with `grep`,' +
    ' `find_in_file`, or `read_file` instead — those are cheaper than a sub-agent; but if the' +
    ' read-only work would require running commands or consuming many file reads, delegate it after' +
    ' all. Use `create_task_list` only to PLAN large ordered work for yourself — it executes nothing;' +
    ' execution always happens here. Each task agent receives ONLY the goal you provide, with no' +
    ' access to your conversation history, so make every goal fully self-contained: exact file paths,' +
    ' constraints, and the shape of the expected result. Keep each task small enough for one agent to' +
    ' finish — a batch of three tight tasks beats one vague task. Independent tasks run CONCURRENTLY' +
    ' to save time and tokens; when one task builds on another’s edits or would touch the same files,' +
    ' chain them with `dependsOn` so they run in order. INPUT SHAPE: pass a single object' +
    ' `{ tasks: [...] }` whose `tasks` value is an array of task objects — never the bare array,' +
    ' never bare task objects at the top level. Each task object carries the required `name` and' +
    ' `goal` strings plus optional `dependsOn`, `skills`, and `complexity`.' +
    ' Goals must carry verified facts: a value you would pass into a task goal' +
    ' (an API, a specification, a version) that came from memory rather than a' +
    ' source is a guess — verify it with `web_search` first, because a task' +
    ' agent has no access to your context and cannot detect that it is acting' +
    ' on one.',

  get inputSchema() {
    return inputSchema;
  },
  get outputSchema() {
    return outputSchema;
  },

  // Quiet: the delegated-task list itself is the live surface for this tool's
  // progress (this handler emits the DEFERRED_TASK record directly), so
  // core.ts's loading-input and output notices would only render an
  // ever-changing tool-call row above it.
  quiet: true,

  async handle({ input: { tasks }, channel, signal, agent }) {
    const deps = resolveDependencies(tasks);
    const status: TaskStatus[] = tasks.map(() => 'pending');
    const results: (TaskResult | undefined)[] = tasks.map(() => undefined);

    const dependencyFailedSkip = 'Skipped: a task it depends on failed.';
    const cyclicSkip = 'Skipped: cyclic or unresolved dependency.';

    const recordStateChange = (
      index: number,
      name: string,
      success: boolean,
      taskResult: string
    ) => {
      status[index] = success ? 'success' : 'failed';
      results[index] = { taskName: name, success, taskResult };
    };

    // Same-named tasks must not share a deferred-task row (their status
    // updates would overwrite each other), so key every row by the unique
    // keys computed once up front. Results keep the original task names.
    const taskKeys = makeUniqueTaskKeys(tasks);
    const deferredTasks: Record<string, DeferredTask> = Object.fromEntries(
      tasks.map((task, index) => [
        taskKeys[index]!,
        { goal: task.goal, status: DeferredTaskStatus.PENDING },
      ])
    );
    // `channel.channelId` is the execution's uuid stamped by core.ts, so
    // deriving the row id here keeps every emission of this execution on one
    // Redux row while keeping core.ts generic.
    const deferredTasksId = `${channel.channelId}-deferred`;

    const emitDeferredTasks = (): void =>
      channel.session.eventEmitter.emitMessage({
        type: MessageType.DEFERRED_TASK,
        id: deferredTasksId,
        deferredTasks: { ...deferredTasks },
      });

    const updateTask = (
      task: string,
      update: { status?: DeferredTaskStatus; report?: string }
    ): void => {
      deferredTasks[task] = {
        ...deferredTasks[task]!,
        status: update.status ?? deferredTasks[task]!.status,
        report: update.report,
      };
      emitDeferredTasks();
    };

    // Surface the batch once before anything runs: every task starts pending.
    // Afterwards the record is advanced only through per-task updates.
    emitDeferredTasks();

    // Schedule in dependency waves: every pending task whose dependencies have
    // all succeeded is independent of the others in its wave, so the wave runs
    // concurrently. A task whose dependency failed is skipped (its prerequisite
    // edits never happened); a wave that can neither run nor skip anything means
    // the remaining tasks form a cycle.
    while (status.includes('pending')) {
      const ready: number[] = [];
      let skippedAny = false;

      for (const [index, task] of tasks.entries()) {
        if (status[index] !== 'pending') continue;
        const taskDeps = deps[index] ?? [];
        if (taskDeps.some(dep => status[dep] === 'failed')) {
          recordStateChange(index, task.name, false, dependencyFailedSkip);
          updateTask(taskKeys[index]!, {
            status: DeferredTaskStatus.FAILED,
            report: dependencyFailedSkip,
          });
          skippedAny = true;
        } else if (taskDeps.every(dep => status[dep] === 'success')) {
          ready.push(index);
        }
      }

      if (isEmptyArray(ready)) {
        if (skippedAny) continue;
        // Nothing can advance and nothing was skipped: the leftovers depend on
        // one another cyclically. Fail them rather than loop forever.
        for (const [index, task] of tasks.entries()) {
          if (status[index] === 'pending') {
            recordStateChange(index, task.name, false, cyclicSkip);
            updateTask(taskKeys[index]!, {
              status: DeferredTaskStatus.FAILED,
              report: cyclicSkip,
            });
          }
        }
        break;
      }

      // Tasks in this wave are about to run: reflect it in the record.
      for (const index of ready) {
        updateTask(taskKeys[index]!, { status: DeferredTaskStatus.RUNNING });
      }

      await Promise.all(
        ready.map(async index => {
          const task = tasks[index];
          if (!task) return;
          const result = await runTaskAgent({
            goal: task.goal,
            title: task.name,
            channel,
            signal,
            complexity: task.complexity,
            skills: task.skills,
            cwd: agent.cwd,
            primaryAgent: agent,
            onStatusChange: report => updateTask(taskKeys[index]!, { report }),
          });
          recordStateChange(
            index,
            task.name,
            result.ok,
            result.ok ? result.data : result.error.message
          );

          updateTask(taskKeys[index]!, {
            status: result.ok
              ? DeferredTaskStatus.SUCCEEDED
              : DeferredTaskStatus.FAILED,
            report: result.error?.message,
          });
        })
      );
    }

    return Result.Ok({
      data: {
        results: results.filter((result): result is TaskResult =>
          isNotNil(result)
        ),
      },
      context: {},
    });
  },

  inputToString({ input: { tasks } }): string {
    return `Delegating ${tasks.length} task${tasks.length === 1 ? '' : 's'}`;
  },

  outputToString({ output: { results } }) {
    if (isEmptyArray(results)) return `No tasks were performed`;

    const failedTasks = results.filter(res => !res.success);

    if (isEmptyArray(failedTasks)) {
      return `All delegated tasks finished`;
    }

    return `\`${results.length - failedTasks.length}\` out of \`${results.length}\` tasks succeeded`;
  },
});

const taskAgentTools: SomeTool[] = [
  findFile,
  findInFile,
  readFile,
  webSearch,
  webFetch,
  createTaskList,
  updateTaskList,
  discoverMcpTool,
  listMcpTools,
  callMcpTool,
  useSkill,
  shell,
  replaceInFile,
  createFile,
  grep,
  reportTaskStatus,
  lsp,
] as const;

const taskSpecSchema = z.object({
  name: z
    .string()
    .describe(
      'A short, unique label for this task (e.g. `Some research task`,' +
        ' `Looking for this and that`). Used to identify its result and to let other tasks' +
        ' declare a dependency on it, so it must be unique within the batch.'
    ),
  goal: z
    .string()
    .describe(
      'The complete, self-contained instruction for this task. The task agent has NO access to your' +
        ' conversation history, so include every piece of context, constraint, and success criterion it' +
        ' needs. State explicitly what the final result should contain and which files or commands are' +
        ' involved. If a skill applies to this task, name it under `skills` instead of paraphrasing' +
        ' its instructions here.'
    ),
  dependsOn: z
    .array(z.string())
    .optional()
    .describe(
      'Names of other tasks in this batch that must finish successfully before this one starts.' +
        ' Declare a dependency ONLY when this task reads or builds on another task’s file edits, or' +
        ' would otherwise touch the same files concurrently. Tasks with no dependency between them run' +
        ' in parallel, so leaving this empty asserts the task is independent of every other unlisted task.' +
        ' If any dependency fails, this task is skipped.'
    ),
  skills: z
    .array(z.string())
    .optional()
    .describe(
      'Names of skills (from your own skill catalog) the task agent must follow. The named skills are' +
        ' injected into the task agent verbatim and in full, so NEVER restate or summarize a skill' +
        ' inside the goal — listing it here is cheaper and exact. Only list skills that are genuinely' +
        ' relevant to the task.'
    ),
  complexity: z
    .enum(TaskComplexity)
    .optional()
    .describe(
      'How demanding this task is, used to pick the cheapest capable model:' +
        ' `simple` for trivial lookups or single-file edits, `medium` for ordinary' +
        ' multi-file work, `complex` (the default) for genuinely hard, multi-step reasoning.' +
        ' Prefer the lowest tier that will get the job done.'
    ),
});

const inputSchema = z.object({
  tasks: z
    .array(taskSpecSchema)
    .describe(
      'An array of task objects, wrapped in the input object as `{ tasks: [...] }`. Each task is' +
        ' handled by its own capable agent that can read, search, write files and run shell commands.' +
        ' Every task object requires the `name` and `goal` strings; `dependsOn`, `skills`, and' +
        ' `complexity` are optional. Independent tasks run concurrently; use `dependsOn` to order' +
        ' tasks that share files or build on each other’s edits. Keep each task tight and route it' +
        ' to the cheapest `complexity` tier that suffices.'
    ),
});

const taskResultSchema = z.object({
  taskName: z.string(),
  taskResult: z.string(),
  success: z.boolean(),
});
type TaskResult = z.infer<typeof taskResultSchema>;

const outputSchema = z.object({
  results: z.array(taskResultSchema),
});

interface TaskAgentRun {
  goal: string;
  channel: NotifierChannel<ToolChannelParams>;
  signal: AbortSignal;
  complexity: TaskComplexity | undefined;
  skills: string[] | undefined;
  cwd: string;
  primaryAgent: AgentBase;
  onStatusChange: (status: string) => void;
  title: string;
}

async function runTaskAgent({
  goal,
  channel,
  signal,
  complexity,
  skills,
  cwd,
  primaryAgent,
  onStatusChange,
  title,
}: TaskAgentRun): Promise<Result<string, Error>> {
  return new Promise(resolve => {
    const controller = new AbortController();
    const abort = (): void => controller.abort();

    // The `abort` event has already fired on an aborted signal, so the
    // listener would never run and the sub-agent would keep executing.
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener('abort', abort, { once: true });
    }

    new SubAgent({
      goal,
      title,
      onStatusChange,
      callback: result => {
        signal.removeEventListener('abort', abort);
        resolve(result);
      },
      signal: controller.signal,
      channel,
      tools: taskAgentTools,
      complexity,
      skills,
      cwd,
      primaryAgent,
    }).start();
  });
}

type TaskStatus = 'pending' | 'success' | 'failed';
type TaskSpec = z.infer<typeof taskSpecSchema>;

/**
 * Resolves each task's `dependsOn` names to indices into `tasks`. Names that
 * match no task, and self-references, are dropped: an unresolved name must not
 * deadlock the batch, and the scheduler's cycle guard catches real cycles.
 */
function resolveDependencies(tasks: TaskSpec[]): number[][] {
  const indicesByName = new Map<string, number[]>();
  tasks.forEach((task, index) => {
    const existing = indicesByName.get(task.name) ?? [];
    existing.push(index);
    indicesByName.set(task.name, existing);
  });

  return tasks.map((task, index) => {
    const resolved = (task.dependsOn ?? [])
      .flatMap(name => indicesByName.get(name) ?? [])
      .filter(dep => dep !== index);
    return Array.from(new Set(resolved));
  });
}

/**
 * Derives one unique deferred-record key per task. The record is keyed by task
 * name, but duplicate names are possible — without disambiguation, same-named
 * tasks would share a single deferred-task row and overwrite each other's
 * status. The first occurrence of a name keeps the plain name; later ones get
 * `<name> #2`, `<name> #3`, …, skipping any suffix an earlier task (possibly
 * one literally named like that) has already claimed.
 */
function makeUniqueTaskKeys(tasks: TaskSpec[]): string[] {
  const used = new Set<string>();
  const nextSuffix = new Map<string, number>();
  return tasks.map(task => {
    let key = task.name;
    while (used.has(key)) {
      const suffix = (nextSuffix.get(task.name) ?? 1) + 1;
      nextSuffix.set(task.name, suffix);
      key = `${task.name} #${suffix}`;
    }
    used.add(key);
    return key;
  });
}
