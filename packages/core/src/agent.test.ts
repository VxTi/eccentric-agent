import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MessageType } from '@eccentric-agent/utils';
import {
  fakeFs,
  resetFakeFs,
} from '@eccentric-agent/utils/__testutils__/fake-fs';
import { Agent } from './agent';
import { EventName, eventOn, type AgentMessageEvent } from './events';

const testCwds = ['/project-a', '/project-b'];

vi.mock('./config/discovery', () => ({
  getSkillsRootDirPaths: (cwd: string) => ({
    project: `/skills-for-${cwd}`,
  }),
}));

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { fakeNodeFsModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsModule(actual);
});

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { fakeNodeFsPromisesModule } =
    await import('@eccentric-agent/utils/__testutils__/fake-fs');
  return fakeNodeFsPromisesModule(actual);
});

beforeEach(() => {
  resetFakeFs();
  // A mismatched skill directory makes `loadSkills` emit on the global bus,
  // which is the emission under test.
  testCwds.forEach(cwd => {
    const skillsRoot = `/skills-for-${cwd}`;
    fakeFs.directories.add(skillsRoot);
    const mismatchedDir = path.join(skillsRoot, 'wrong-dir');
    fakeFs.directories.add(mismatchedDir);
    fakeFs.files.set(
      path.join(mismatchedDir, 'SKILL.md'),
      '---\nname: other-name\ndescription: Mismatched\n---\nBody.'
    );
  });
});

function makeAgent(cwd: string, sessionId?: string): Agent {
  return new Agent({ signal: new AbortController().signal, cwd, sessionId });
}

describe('Agent session identity', () => {
  it('gives two agents in one process distinct session ids', () => {
    const agentA = makeAgent(testCwds[0]!);
    const agentB = makeAgent(testCwds[1]!);

    expect(agentA.sessionId).not.toBe(agentB.sessionId);
  });

  it('honours an explicit sessionId prop', () => {
    const agent = makeAgent(testCwds[0]!, 'fixed-session');

    expect(agent.sessionId).toBe('fixed-session');
  });

  it('two agents in one process emit globally distinguishable sessionIds', async () => {
    const agentA = makeAgent(testCwds[0]!);
    const agentB = makeAgent(testCwds[1]!);
    const all: AgentMessageEvent['detail'][] = [];
    const onlyB: AgentMessageEvent['detail'][] = [];
    const offAll = eventOn(EventName.AGENT_MESSAGE, event => {
      all.push(event.detail);
      if (event.detail.sessionId === agentB.sessionId) {
        onlyB.push(event.detail);
      }
    });

    try {
      await agentA.loadSkills();
      await agentB.loadSkills();
    } finally {
      offAll();
    }

    expect(all.map(detail => detail.sessionId)).toEqual([
      agentA.sessionId,
      agentB.sessionId,
    ]);
    expect(onlyB.map(detail => detail.message)).toEqual([
      {
        type: MessageType.GENERIC,
        content: expect.stringContaining('wrong-dir'),
        id: expect.any(String),
      },
    ]);
  });
});
