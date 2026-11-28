import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const skillsRootRef: { current?: string } = {};

vi.mock('../config-discovery', () => ({
  getSkillsRootDirPath: () => skillsRootRef.current,
}));

import { discoverSkillFiles } from './discovery';

function frontmatterOf(name: string, description: string): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n`;
}

let skillsRoot: string;

beforeEach(async () => {
  skillsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'eccentric-skills-'));
  skillsRootRef.current = skillsRoot;
});

afterEach(async () => {
  skillsRootRef.current = undefined;
  await fs.rm(skillsRoot, { recursive: true, force: true });
});

describe('discoverSkillFiles', () => {
  it('discovers flat file-format skills', async () => {
    await fs.writeFile(
      path.join(skillsRoot, 'flat-skill.md'),
      `${frontmatterOf('flat-skill', 'A flat skill')}Flat body.`
    );

    const skills = await discoverSkillFiles();

    expect(skills).toHaveLength(1);
    expect(skills[0]?.name).toBe('flat-skill');
  });

  it('discovers directory-format skills via their SKILL.md', async () => {
    const skillDir = path.join(skillsRoot, 'dir-skill');
    await fs.mkdir(skillDir);
    await fs.writeFile(
      path.join(skillDir, 'SKILL.md'),
      `${frontmatterOf('dir-skill', 'A directory skill')}Directory body.`
    );

    const skills = await discoverSkillFiles();

    expect(skills).toHaveLength(1);
    expect(skills[0]?.name).toBe('dir-skill');
    expect(skills[0]?.path).toBe(path.join(skillDir, 'SKILL.md'));
    expect(skills[0]?.content).toBe('Directory body.');
  });

  it('exposes the root path and bundled files of directory-format skills', async () => {
    const skillDir = path.join(skillsRoot, 'dir-skill');
    await fs.mkdir(path.join(skillDir, 'scripts'), { recursive: true });
    await fs.mkdir(path.join(skillDir, 'references'), { recursive: true });
    await fs.writeFile(
      path.join(skillDir, 'SKILL.md'),
      `${frontmatterOf('dir-skill', 'A directory skill')}Directory body.`
    );
    await fs.writeFile(path.join(skillDir, 'scripts', 'run.sh'), 'run');
    await fs.writeFile(path.join(skillDir, 'references', 'guide.md'), 'Guide.');

    const [skill] = await discoverSkillFiles();

    expect(skill?.rootPath).toBe(skillDir);
    expect(skill?.bundledFiles).toEqual([
      'references/guide.md',
      'scripts/run.sh',
    ]);
  });

  it('exposes no root path or bundled files for flat file-format skills', async () => {
    await fs.writeFile(
      path.join(skillsRoot, 'flat-skill.md'),
      `${frontmatterOf('flat-skill', 'A flat skill')}Flat body.`
    );

    const [skill] = await discoverSkillFiles();

    expect(skill?.rootPath).toBeUndefined();
    expect(skill?.bundledFiles).toBeUndefined();
  });

  it('discovers flat and directory-format skills side by side', async () => {
    await fs.writeFile(
      path.join(skillsRoot, 'flat-skill.md'),
      `${frontmatterOf('flat-skill', 'A flat skill')}Flat body.`
    );
    const skillDir = path.join(skillsRoot, 'dir-skill');
    await fs.mkdir(skillDir);
    await fs.writeFile(
      path.join(skillDir, 'SKILL.md'),
      `${frontmatterOf('dir-skill', 'A directory skill')}Directory body.`
    );

    const skills = await discoverSkillFiles();

    expect(skills.map(skill => skill.name).sort()).toEqual([
      'dir-skill',
      'flat-skill',
    ]);
  });

  it('ignores directories without a SKILL.md', async () => {
    const skillDir = path.join(skillsRoot, 'not-a-skill');
    await fs.mkdir(skillDir);
    await fs.writeFile(path.join(skillDir, 'README.md'), 'Not a skill.');

    const skills = await discoverSkillFiles();

    expect(skills).toEqual([]);
  });

  it('ignores directory skills whose name does not match their directory', async () => {
    const skillDir = path.join(skillsRoot, 'wrong-dir');
    await fs.mkdir(skillDir);
    await fs.writeFile(
      path.join(skillDir, 'SKILL.md'),
      `${frontmatterOf('other-name', 'A mismatched skill')}Body.`
    );

    const skills = await discoverSkillFiles();

    expect(skills).toEqual([]);
  });

  it('returns no skills when the skills root does not exist', async () => {
    skillsRootRef.current = path.join(skillsRoot, 'missing');

    const skills = await discoverSkillFiles();

    expect(skills).toEqual([]);
  });
});
