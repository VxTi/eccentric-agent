import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeSkill, skillMarkdown } from '../__testutils__';
import {
  fakeFs,
  resetFakeFs,
} from '@eccentric-agent/utils/__testutils__/fake-fs';

const skillsRootPathsRef: { current?: { user?: string; project?: string } } =
  {};

const testCwd = '/project';
const skillsRoot = '/skills-test';
const userSkillsRoot = '/user-skills-test';

vi.mock('../config/discovery', () => ({
  getSkillsRootDirPaths: (cwd: string) =>
    cwd === testCwd ? (skillsRootPathsRef.current ?? {}) : {},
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

import { discoverSkillFiles } from './discovery';

beforeEach(() => {
  resetFakeFs();
  fakeFs.directories.add(skillsRoot);
  skillsRootPathsRef.current = { project: skillsRoot };
});

describe('discoverSkillFiles', () => {
  it('discovers skills from both the user and the project root', async () => {
    skillsRootPathsRef.current = { user: userSkillsRoot, project: skillsRoot };
    fakeFs.directories.add(userSkillsRoot);
    fakeFs.files.set(
      path.join(userSkillsRoot, 'user-skill.md'),
      skillMarkdown(makeSkill({ name: 'user-skill', content: 'User body.' }))
    );
    fakeFs.files.set(
      path.join(skillsRoot, 'project-skill.md'),
      skillMarkdown(
        makeSkill({ name: 'project-skill', content: 'Project body.' })
      )
    );

    const skills = await discoverSkillFiles(testCwd, {
      sessionId: 'test-session',
    });

    expect(skills.map(skill => skill.name).sort()).toEqual([
      'project-skill',
      'user-skill',
    ]);
  });

  it('a project skill replaces a user skill with the same name', async () => {
    skillsRootPathsRef.current = { user: userSkillsRoot, project: skillsRoot };
    fakeFs.directories.add(userSkillsRoot);
    fakeFs.files.set(
      path.join(userSkillsRoot, 'shared.md'),
      skillMarkdown(makeSkill({ name: 'shared', description: 'User version' }))
    );
    fakeFs.files.set(
      path.join(skillsRoot, 'shared.md'),
      skillMarkdown(
        makeSkill({ name: 'shared', description: 'Project version' })
      )
    );

    const skills = await discoverSkillFiles(testCwd, {
      sessionId: 'test-session',
    });

    expect(skills).toHaveLength(1);
    expect(skills[0]?.description).toBe('Project version');
  });

  it('discovers flat file-format skills', async () => {
    fakeFs.files.set(
      path.join(skillsRoot, 'flat-skill.md'),
      skillMarkdown(
        makeSkill({
          name: 'flat-skill',
          description: 'A flat skill',
          content: 'Flat body.',
        })
      )
    );

    const skills = await discoverSkillFiles(testCwd, {
      sessionId: 'test-session',
    });

    expect(skills).toHaveLength(1);
    expect(skills[0]?.name).toBe('flat-skill');
  });

  it('discovers directory-format skills via their SKILL.md', async () => {
    const skillDir = path.join(skillsRoot, 'dir-skill');
    await fakeFs.mkdir(skillDir);
    fakeFs.files.set(
      path.join(skillDir, 'SKILL.md'),
      skillMarkdown(
        makeSkill({
          name: 'dir-skill',
          description: 'A directory skill',
          content: 'Directory body.',
        })
      )
    );

    const skills = await discoverSkillFiles(testCwd, {
      sessionId: 'test-session',
    });

    expect(skills).toHaveLength(1);
    expect(skills[0]?.name).toBe('dir-skill');
    expect(skills[0]?.path).toBe(path.join(skillDir, 'SKILL.md'));
    expect(skills[0]?.content).toBe('Directory body.');
  });

  it('exposes the root path and bundled files of directory-format skills', async () => {
    const skillDir = path.join(skillsRoot, 'dir-skill');
    await fakeFs.mkdir(path.join(skillDir, 'scripts'));
    await fakeFs.mkdir(path.join(skillDir, 'references'));
    fakeFs.files.set(
      path.join(skillDir, 'SKILL.md'),
      skillMarkdown(
        makeSkill({
          name: 'dir-skill',
          description: 'A directory skill',
          content: 'Directory body.',
        })
      )
    );
    fakeFs.files.set(path.join(skillDir, 'scripts', 'run.sh'), 'run');
    fakeFs.files.set(path.join(skillDir, 'references', 'guide.md'), 'Guide.');

    const [skill] = await discoverSkillFiles(testCwd, {
      sessionId: 'test-session',
    });

    expect(skill?.rootPath).toBe(skillDir);
    expect(skill?.bundledFiles).toEqual([
      'references/guide.md',
      'scripts/run.sh',
    ]);
  });

  it('exposes no root path or bundled files for flat file-format skills', async () => {
    fakeFs.files.set(
      path.join(skillsRoot, 'flat-skill.md'),
      skillMarkdown(
        makeSkill({
          name: 'flat-skill',
          description: 'A flat skill',
          content: 'Flat body.',
        })
      )
    );

    const [skill] = await discoverSkillFiles(testCwd, {
      sessionId: 'test-session',
    });

    expect(skill?.rootPath).toBeUndefined();
    expect(skill?.bundledFiles).toBeUndefined();
  });

  it('discovers flat and directory-format skills side by side', async () => {
    fakeFs.files.set(
      path.join(skillsRoot, 'flat-skill.md'),
      skillMarkdown(
        makeSkill({
          name: 'flat-skill',
          description: 'A flat skill',
          content: 'Flat body.',
        })
      )
    );
    const skillDir = path.join(skillsRoot, 'dir-skill');
    await fakeFs.mkdir(skillDir);
    fakeFs.files.set(
      path.join(skillDir, 'SKILL.md'),
      skillMarkdown(
        makeSkill({
          name: 'dir-skill',
          description: 'A directory skill',
          content: 'Directory body.',
        })
      )
    );

    const skills = await discoverSkillFiles(testCwd, {
      sessionId: 'test-session',
    });

    expect(skills.map(skill => skill.name).sort()).toEqual([
      'dir-skill',
      'flat-skill',
    ]);
  });

  it('ignores directories without a SKILL.md', async () => {
    const skillDir = path.join(skillsRoot, 'not-a-skill');
    await fakeFs.mkdir(skillDir);
    fakeFs.files.set(path.join(skillDir, 'README.md'), 'Not a skill.');

    const skills = await discoverSkillFiles(testCwd, {
      sessionId: 'test-session',
    });

    expect(skills).toEqual([]);
  });

  it('ignores directory skills whose name does not match their directory', async () => {
    const skillDir = path.join(skillsRoot, 'wrong-dir');
    await fakeFs.mkdir(skillDir);
    fakeFs.files.set(
      path.join(skillDir, 'SKILL.md'),
      skillMarkdown(
        makeSkill({
          name: 'other-name',
          description: 'A mismatched skill',
          content: 'Body.',
        })
      )
    );

    const skills = await discoverSkillFiles(testCwd, {
      sessionId: 'test-session',
    });

    expect(skills).toEqual([]);
  });

  it('returns no skills when the skills root does not exist', async () => {
    skillsRootPathsRef.current = { project: path.join(skillsRoot, 'missing') };

    const skills = await discoverSkillFiles(testCwd, {
      sessionId: 'test-session',
    });

    expect(skills).toEqual([]);
  });
});
