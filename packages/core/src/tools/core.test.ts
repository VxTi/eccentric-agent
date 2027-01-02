import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IAgent } from '../agent-base';
import type {
  InputRequest,
  ToolContext,
  ToolExecutionResult,
  ToolHostContext,
  ToolInputOptions,
} from './common';
import { Modality } from '../models/types';
import {
  mockModelDefinition,
  executeTool,
  makeTestTool,
  mockToolContext,
  type TestToolOverrides,
  mockAgent,
} from '../__testutils__';
import { type ToolSet } from 'ai';
import { Result } from '@eccentric-agent/utils';
import { MessageType, type ToolCallMessage } from '@eccentric-agent/utils';
import type { SelectedInputOption } from '../events/events';
import type { NonEmptyArray } from '@vxti/typed';
import { EventName, eventOn, type AgentMessagePayload } from '../events';
import { makeToolSet, supportsRequiredModalities } from './core';
import { type SomeTool, ToolSelectionOption } from './tool-definition';

const { emitted, requestUserInputMock } = vi.hoisted(() => ({
  emitted: [] as AgentMessagePayload[],
  requestUserInputMock: vi.fn(),
}));

// Tool channels emit on the process-wide bus through the session emitter, so
// the tests observe them with a bus listener instead of a module mock.
let detachEmissions: () => void;

beforeEach(() => {
  emitted.length = 0;
  detachEmissions = eventOn(EventName.AGENT_MESSAGE, event =>
    emitted.push(event.detail)
  );
});

afterEach(() => {
  detachEmissions();
});

vi.mock('../events/emitters/user-input', () => ({
  requestUserInput: requestUserInputMock,
}));

const agent = mockAgent({
  model: mockModelDefinition({ modalities: [(Modality.TEXT, Modality.IMAGE)] }),
});

const textOnlyAgent = mockAgent({
  model: mockModelDefinition({ modalities: [Modality.TEXT] }),
});

const loudTool = makeTestTool({
  internalName: 'loud_tool',
  name: 'Loud Tool',
  description: 'A tool that notifies',
  inputToString: () => 'loud input notice',
  outputToString: () => 'loud output notice',
});

const quietTool = makeTestTool({
  internalName: 'quiet_tool',
  name: 'Quiet Tool',
  description: 'A quiet tool',
  quiet: true,
  inputToString: () => 'quiet input notice',
  outputToString: () => 'quiet output notice',
});

const quietFailingTool = makeTestTool({
  internalName: 'quiet_failing_tool',
  name: 'Quiet Failing Tool',
  description: 'A quiet tool that fails',
  quiet: true,
  handle: () => Result.Error('boom'),
  inputToString: () => 'quiet failing input notice',
  outputToString: () => 'quiet failing output notice',
});

const approvalOverrides = {
  name: 'Approval Tool',
  description: 'A tool that requires approval',
  requiresApproval: () => true,
  onOptionSelect: ({ option }) => option,
  inputToString: () => 'approval input notice',
  outputToString: () => 'approval output notice',
} satisfies TestToolOverrides;

const approvalTool = makeTestTool({
  ...approvalOverrides,
  internalName: 'approval_tool',
});

const imageToolHandle = vi.fn(() => Result.Ok({ data: { ok: true } }));

const imageTool = makeTestTool({
  internalName: 'image_tool',
  name: 'Image Tool',
  description: 'A tool that requires image support',
  requiresModality: [Modality.IMAGE],
  handle: imageToolHandle,
  inputToString: () => 'image input notice',
  outputToString: () => 'image output notice',
});

const artifactTool = makeTestTool({
  internalName: 'artifact_tool',
  name: 'Artifact Tool',
  description: 'A tool that returns image artifacts',
  handle: () =>
    Result.Ok({
      data: { ok: true },
      context: { internal: 'detail' },
      artifacts: [{ type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' }],
    }),
  inputToString: () => 'artifact input notice',
  outputToString: () => 'artifact output notice',
});

/** Mirrors the production wiring in `agent-instance.ts`: the host serves the
 *  agent's session and input requests route through the session's input
 *  emitter, which the module mock replaces. */
function makeHostContext(
  agent: IAgent,
  overrides: Partial<ToolHostContext> = {}
): ToolHostContext {
  return {
    ...mockToolContext().host,
    sessionId: agent.session.id,
    lifetimeSignal: agent.session.lifetimeController.signal,
    requestInput: <T>(request: InputRequest<T>, options: ToolInputOptions) =>
      requestUserInputMock({
        ...request,
        sessionId: agent.session.id,
        signal: options.signal,
        timeoutMs: options.timeoutMs,
      }) as Promise<NonEmptyArray<SelectedInputOption<T>>>,
    ...overrides,
  };
}

function takeToolCalls(): ToolCallMessage[] {
  return emitted
    .filter(({ message }) => message.type === MessageType.TOOL_CALL)
    .map(({ message }) => message as ToolCallMessage);
}

function buildToolSet(
  tools: SomeTool[],
  agent: IAgent,
  host: ToolHostContext = makeHostContext(agent)
): ToolSet {
  return makeToolSet(tools, agent, host);
}

describe('makeToolSet quiet flag', () => {
  it('a loud tool notifies its input and output messages', async () => {
    const toolSet = buildToolSet([loudTool], agent);

    await executeTool(toolSet, 'loud_tool');

    const toolCalls = takeToolCalls();
    expect(toolCalls).toHaveLength(3);
    expect(toolCalls[0]).toMatchObject({
      loading: true,
      content: 'loud input notice',
    });
    // The queued notice is repeated when execution starts so consumers can
    // tell a pending call from a running one.
    expect(toolCalls[1]).toMatchObject({
      loading: true,
      content: 'loud input notice',
    });
    expect(toolCalls[2]).toMatchObject({
      loading: false,
      content: expect.stringContaining('loud output notice'),
    });
  });

  it('a quiet tool notifies nothing', async () => {
    const toolSet = buildToolSet([quietTool], agent);

    await executeTool(toolSet, 'quiet_tool');

    expect(takeToolCalls()).toHaveLength(0);
  });

  it('a quiet tool that fails still notifies', async () => {
    const toolSet = buildToolSet([quietFailingTool], agent);

    await executeTool(toolSet, 'quiet_failing_tool');

    expect(takeToolCalls()).toHaveLength(1);
    expect(takeToolCalls()[0]).toMatchObject({ failure: true });
  });
});

describe('makeToolSet message routing', () => {
  it('ordinary input and output notifications emit TOOL_CALL rows stamped with the internal tool name', async () => {
    const toolSet = buildToolSet([loudTool], agent);

    await executeTool(toolSet, 'loud_tool');

    const toolCalls = takeToolCalls();

    expect(toolCalls).toHaveLength(3);
    expect(toolCalls[0]).toMatchObject({
      toolCallId: 'loud_tool',
      content: 'loud input notice',
      loading: true,
    });
    expect(toolCalls[1]).toMatchObject({
      toolCallId: 'loud_tool',
      content: 'loud input notice',
      loading: true,
    });
    expect(toolCalls[2]).toMatchObject({
      toolCallId: 'loud_tool',
      loading: false,
    });
    expect(toolCalls[2]!.content).toContain('loud output notice');
  });

  it('emits tool channel messages under the owning agent session id', async () => {
    // Production wires the agent's own notifier and stamps every emission
    // with the agent's session id; mirror that wiring here.
    const toolSet = buildToolSet([loudTool], agent);

    await executeTool(toolSet, 'loud_tool');

    expect(emitted.map(({ sessionId }) => sessionId)).toEqual([
      agent.session.id,
      agent.session.id,
      agent.session.id,
    ]);
  });
});

describe('makeToolSet approval denial', () => {
  beforeEach(() => {
    requestUserInputMock.mockReset();
  });

  it('a denied tool emits a terminal loading:false notification', async () => {
    requestUserInputMock.mockResolvedValue([
      { value: ToolSelectionOption.DENY },
    ]);
    const toolSet = buildToolSet([approvalTool], agent);

    const result = await executeTool(toolSet, 'approval_tool');

    expect(result.ok).toBe(false);
    expect(takeToolCalls().at(-1)).toMatchObject({
      loading: false,
      content: expect.stringContaining('denied'),
    });
  });

  it('a cancelled approval emits a terminal loading:false notification', async () => {
    requestUserInputMock.mockResolvedValue([
      { value: ToolSelectionOption.ALLOW, cancelled: true },
    ]);
    const toolSet = buildToolSet([approvalTool], agent);

    const result = await executeTool(toolSet, 'approval_tool');

    expect(result.ok).toBe(false);
    expect(takeToolCalls().at(-1)).toMatchObject({
      loading: false,
      content: expect.stringContaining('cancelled'),
    });
  });
});

describe('makeToolSet abort propagation', () => {
  it('aborts tool.handle with the per-call signal the AI SDK forwards', async () => {
    const controller = new AbortController();
    const handle = vi.fn(
      (_props: { input: unknown; toolContext: ToolContext }) =>
        Result.Ok({ data: { ok: true } })
    );
    const signalTool = makeTestTool({
      internalName: 'signal_tool',
      name: 'Signal Tool',
      handle,
    });
    const toolSet = buildToolSet([signalTool], agent);

    const pending = executeTool(toolSet, 'signal_tool', {
      abortSignal: controller.signal,
    });
    controller.abort();
    await pending;

    expect(handle.mock.calls[0]![0].toolContext.signal.aborted).toBe(true);
  });

  it('cancels a pending approval prompt with the per-call signal', async () => {
    requestUserInputMock.mockReset();
    requestUserInputMock.mockImplementation(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('Aborted')), {
            once: true,
          });
        })
    );
    const controller = new AbortController();
    const toolSet = buildToolSet([approvalTool], agent);

    const pending = executeTool(toolSet, 'approval_tool', {
      abortSignal: controller.signal,
    });
    await vi.waitFor(() =>
      expect(requestUserInputMock).toHaveBeenCalledTimes(1)
    );
    controller.abort();

    const result = await pending;

    expect(result.ok).toBe(false);
    expect(result.error).toBe(
      'Approval request was cancelled because the agent stream was aborted.'
    );
  });

  it('falls back to the host lifetime signal when the call carries none', async () => {
    const handle = vi.fn(
      (_props: { input: unknown; toolContext: ToolContext }) =>
        Result.Ok({ data: { ok: true } })
    );
    const signalTool = makeTestTool({
      internalName: 'signal_tool',
      name: 'Signal Tool',
      handle,
    });
    const lifetimeController = new AbortController();
    const toolSet = buildToolSet(
      [signalTool],
      agent,
      makeHostContext(agent, { lifetimeSignal: lifetimeController.signal })
    );

    await executeTool(toolSet, 'signal_tool');

    // The per-call signal is a combined signal, so the fallback shows as the
    // call's signal following the host lifetime signal.
    const { toolContext } = handle.mock.calls[0]![0];
    lifetimeController.abort();
    expect(toolContext.signal.aborted).toBe(true);
  });
});

describe('supportsRequiredModalities', () => {
  it('accepts a tool without a modality requirement', () => {
    expect(supportsRequiredModalities(loudTool, [Modality.TEXT])).toBe(true);
  });

  it('accepts a tool whose required modalities are all supported', () => {
    const modalities = [Modality.TEXT, Modality.IMAGE];
    expect(supportsRequiredModalities(imageTool, modalities)).toBe(true);
  });

  it('rejects a tool with any unsupported required modality', () => {
    expect(supportsRequiredModalities(imageTool, [Modality.TEXT])).toBe(false);
  });

  it('accepts a tool with an empty requirement list', () => {
    const noRequirements = { ...imageTool, requiresModality: [] };
    expect(supportsRequiredModalities(noRequirements, [])).toBe(true);
  });
});

describe('makeToolSet modality gating', () => {
  it('includes an image-requiring tool when the model supports images', () => {
    const toolSet = buildToolSet([imageTool], agent);

    expect(Object.keys(toolSet)).toContain('image_tool');
  });

  it('excludes an image-requiring tool when the model is text-only', () => {
    const toolSet = buildToolSet([imageTool], textOnlyAgent);

    expect(Object.keys(toolSet)).not.toContain('image_tool');
  });

  it('still includes modality-free tools for a text-only model', () => {
    const toolSet = buildToolSet([loudTool], textOnlyAgent);

    expect(Object.keys(toolSet)).toContain('loud_tool');
  });
});

describe('makeToolSet modality safety guard', () => {
  it('refuses to run an unmet tool that survived in a stale toolset', async () => {
    const staleAgent = mockAgent({
      model: mockModelDefinition({
        modalities: [(Modality.TEXT, Modality.IMAGE)],
      }),
    });
    const toolSet = buildToolSet([imageTool], staleAgent);
    // The model switches to a text-only model after the toolset was built.
    staleAgent.model = mockModelDefinition({ modalities: [Modality.TEXT] });

    const result = await executeTool(toolSet, 'image_tool');

    expect(imageToolHandle).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    expect(takeToolCalls().at(-1)).toMatchObject({
      failure: true,
      loading: false,
      content: expect.stringContaining('image'),
    });
  });

  it('blocks an unmet tool before prompting for approval', async () => {
    requestUserInputMock.mockReset();
    const staleAgent = mockAgent({
      model: mockModelDefinition({
        modalities: [(Modality.TEXT, Modality.IMAGE)],
      }),
    });
    const guardedApprovalTool = makeTestTool({
      ...approvalOverrides,
      internalName: 'guarded_approval_tool',
      requiresModality: [Modality.IMAGE],
    });
    const toolSet = buildToolSet([guardedApprovalTool], staleAgent);
    staleAgent.model = mockModelDefinition({ modalities: [Modality.TEXT] });

    const result = await executeTool(toolSet, 'guarded_approval_tool');

    expect(result.ok).toBe(false);
    expect(requestUserInputMock).not.toHaveBeenCalled();
  });
});

describe('makeTool toModelOutput', () => {
  function getModelOutput(
    toolSet: ToolSet,
    internalName: string,
    output: unknown
  ) {
    const { toModelOutput } = toolSet[internalName]!;
    return toModelOutput?.({ toolCallId: 'call_1', input: {}, output });
  }

  it('execute returns the full payload, artifacts and context included', async () => {
    const toolSet = buildToolSet([artifactTool], agent);

    const result = await executeTool(toolSet, 'artifact_tool');

    expect(result).toEqual({
      ok: true,
      data: {
        data: { ok: true },
        context: { internal: 'detail' },
        artifacts: [{ type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' }],
      },
    });
  });

  it('maps artifacts to a text part plus one file part per artifact', () => {
    const toolSet = buildToolSet([artifactTool], agent);
    const output = {
      ok: true,
      data: {
        data: { ok: true },
        context: { internal: 'detail' },
        artifacts: [{ type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' }],
      },
    } satisfies ToolExecutionResult;

    const modelOutput = getModelOutput(toolSet, 'artifact_tool', output);

    expect(modelOutput).toEqual({
      type: 'content',
      value: [
        { type: 'text', text: JSON.stringify({ ok: true }) },
        {
          type: 'file',
          data: { type: 'data', data: 'aGVsbG8=' },
          mediaType: 'image/png',
        },
      ],
    });
    expect(JSON.stringify(modelOutput)).not.toContain('detail');
  });

  it('maps artifact-free output to json and never leaks context', () => {
    const toolSet = buildToolSet([loudTool], agent);
    const output = {
      ok: true,
      data: { data: { ok: true }, context: { internal: 'detail' } },
    } satisfies ToolExecutionResult;

    const modelOutput = getModelOutput(toolSet, 'loud_tool', output);

    expect(modelOutput).toEqual({ type: 'json', value: { ok: true } });
    expect(JSON.stringify(modelOutput)).not.toContain('detail');
  });

  it('passes a handle failure through as json', async () => {
    const toolSet = buildToolSet([quietFailingTool], agent);

    const output = await executeTool(toolSet, 'quiet_failing_tool');
    const modelOutput = getModelOutput(toolSet, 'quiet_failing_tool', output);

    expect(modelOutput).toEqual({
      type: 'json',
      value: { ok: false, error: 'boom' },
    });
  });

  it('maps every failure shape the execute path can produce to json without throwing', async () => {
    const failingSet = buildToolSet([quietFailingTool], agent);
    const handleFailure = await executeTool(failingSet, 'quiet_failing_tool');

    requestUserInputMock.mockReset();
    requestUserInputMock.mockResolvedValue([
      { value: ToolSelectionOption.DENY },
    ]);
    const deniedSet = buildToolSet([approvalTool], agent);
    const approvalDenied = await executeTool(deniedSet, 'approval_tool');

    const staleAgent = mockAgent({
      model: mockModelDefinition({
        modalities: [(Modality.TEXT, Modality.IMAGE)],
      }),
    });
    const staleSet = buildToolSet([imageTool], staleAgent);
    staleAgent.model = mockModelDefinition({ modalities: [Modality.TEXT] });
    const staleGuard = await executeTool(staleSet, 'image_tool');

    expect(handleFailure).toEqual({ ok: false, error: 'boom' });
    expect(() =>
      getModelOutput(failingSet, 'quiet_failing_tool', handleFailure)
    ).not.toThrow();

    const failureCases = [
      {
        toolSet: deniedSet,
        internalName: 'approval_tool',
        output: approvalDenied,
      },
      { toolSet: staleSet, internalName: 'image_tool', output: staleGuard },
    ] as const;

    for (const { toolSet, internalName, output } of failureCases) {
      expect(getModelOutput(toolSet, internalName, output)).toEqual({
        type: 'json',
        value: { ok: false, error: expect.any(String) },
      });
    }
  });
});
