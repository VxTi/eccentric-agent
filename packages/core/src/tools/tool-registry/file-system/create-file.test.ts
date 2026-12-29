import { beforeEach, describe, expect, it } from 'vitest';
import { ConfigKey } from '../../../agent-base';
import { createAgent } from '../../../__testutils__';
import { mockToolContext } from '../../../__testutils__/tool-fixtures';
import {
  mockFs,
  resetMockFs,
} from '@eccentric-agent/utils/__testutils__/mock-fs';
import { createFile } from './create-file';

const fixtureDir = '/create-file-test';
const filePath = `${fixtureDir}/fixture.txt`;
const EXISTING_CONTENT = 'existing';
const NEW_CONTENT = 'replacement';

const agent = createAgent(fixtureDir);
const toolContext = mockToolContext({ agent });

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
        toolContext,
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
      toolContext,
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
          toolContext,
        })
      ).toBe(requiresApproval);
    }
  );
});
