import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotifierChannel } from '../../../events';
import { type ToolChannelParams } from '../../tool-definition';
import { ConfigKey, type AgentBase } from '../../../agent-base';
import { createAgent, mockSession } from '../../../__testutils__';
import {
  mockFs,
  resetMockFs,
} from '@eccentric-agent/utils/__testutils__/mock-fs';
import { createFile } from './create-file';

vi.mock('fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  const { mockNodeFsPromisesModule } =
    await import('@eccentric-agent/utils/__testutils__/mock-fs');
  return mockNodeFsPromisesModule(actual);
});

const channel = new NotifierChannel<ToolChannelParams>(
  'test',
  mockSession({ sessionId: 'test-session' }),
  () => {}
);
const signal = new AbortController().signal;

const fixtureDir = '/create-file-test';
const filePath = `${fixtureDir}/fixture.txt`;
const EXISTING_CONTENT = 'existing';
const NEW_CONTENT = 'replacement';

const agent: AgentBase = createAgent(fixtureDir);

beforeEach(() => {
  resetMockFs();
  mockFs.files.set(filePath, EXISTING_CONTENT);
});

describe('create_file', () => {
  it.each([
    {
      overwrite: true,
      autoApprove: false,
      expectedContent: NEW_CONTENT,
    },
    {
      overwrite: true,
      autoApprove: true,
      expectedContent: NEW_CONTENT,
    },
    {
      overwrite: undefined,
      autoApprove: true,
      expectedContent: NEW_CONTENT,
    },
    {
      overwrite: undefined,
      autoApprove: false,
      expectedContent: EXISTING_CONTENT,
    },
  ])(
    'writes an existing file with overwrite $overwrite and auto-approve $autoApprove',
    async ({ overwrite, autoApprove, expectedContent }) => {
      agent.setConfigValue(ConfigKey.AUTO_APPROVE, autoApprove);

      const result = await createFile.handle({
        input: { path: filePath, content: NEW_CONTENT, overwrite },
        channel,
        signal,
        agent,
      });

      const rejected = overwrite !== true && !autoApprove;
      expect(result.ok).toBe(!rejected);
      expect(await mockFs.readFile(filePath)).toBe(expectedContent);
    }
  );

  it('creates a missing file regardless of overwrite and auto-approve', async () => {
    mockFs.files.delete(filePath);
    agent.setConfigValue(ConfigKey.AUTO_APPROVE, false);

    const result = await createFile.handle({
      input: { path: filePath, content: NEW_CONTENT },
      channel,
      signal,
      agent,
    });

    expect(result.ok).toBe(true);
    expect(await mockFs.readFile(filePath)).toBe(NEW_CONTENT);
  });

  it.each([
    { autoApprove: true, requiresApproval: false },
    { autoApprove: false, requiresApproval: true },
  ])(
    'with auto-approve $autoApprove the approval request is $requiresApproval',
    ({ autoApprove, requiresApproval }) => {
      agent.setConfigValue(ConfigKey.AUTO_APPROVE, autoApprove);

      expect(
        createFile.requiresApproval({
          input: { path: filePath, content: NEW_CONTENT },
          agent,
          channel: {} as never,
        })
      ).toBe(requiresApproval);
    }
  );
});
