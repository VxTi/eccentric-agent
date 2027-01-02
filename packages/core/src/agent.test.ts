import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type FilePath,
  MessageType,
  mockFilePath,
} from '@eccentric-agent/utils';
import {
  mockFs,
  resetMockFs,
} from '@eccentric-agent/utils/__testutils__/mock-fs';
import { Agent } from './agent';
import { EventName, eventOn, type AgentMessageEvent } from './events';
import { Session, createSessionId } from './session';
import { type SessionId } from './session/common';

const testCwds = [
  mockFilePath('/project-a'),
  mockFilePath('/project-b'),
] as const;

vi.mock('./config/discovery', () => ({
  getSkillsRootDirPaths: (cwd: string) => ({
    project: `/skills-for-${cwd}`,
  }),
}));

beforeEach(() => {
  resetMockFs();
  // A mismatched skill directory makes `loadSkills` emit on the global bus,
  // which is the emission under test.
  testCwds.forEach(cwd => {
    const skillsRoot = `/skills-for-${cwd}`;
    mockFs.directories.add(skillsRoot);
    const mismatchedDir = path.join(skillsRoot, 'wrong-dir');
    mockFs.directories.add(mismatchedDir);
    mockFs.files.set(
      path.join(mismatchedDir, 'SKILL.md'),
      '---\nname: other-name\ndescription: Mismatched\n---\nBody.'
    );
  });
});

function makeAgent(cwd: FilePath, sessionId?: SessionId): Agent {
  return new Agent({ session: new Session({ sessionId }), cwd });
}

describe('Agent session identity', () => {
  it('gives two agents in one process distinct session ids', () => {
    const agentA = makeAgent(testCwds[0]);
    const agentB = makeAgent(testCwds[1]);

    expect(agentA.session.id).not.toBe(agentB.session.id);
  });

  it('honours an explicit sessionId prop', () => {
    const sessionId = createSessionId();
    const agent = makeAgent(testCwds[0], sessionId);

    expect(agent.session.id).toBe(sessionId);
  });

  it('two agents in one process emit globally distinguishable sessionIds', async () => {
    const agentA = makeAgent(testCwds[0]);
    const agentB = makeAgent(testCwds[1]);
    const all: AgentMessageEvent['detail'][] = [];
    const onlyB: AgentMessageEvent['detail'][] = [];
    const offAll = eventOn(EventName.AGENT_MESSAGE, event => {
      all.push(event.detail);
      if (event.detail.sessionId === agentB.session.id) {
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
      agentA.session.id,
      agentB.session.id,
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
