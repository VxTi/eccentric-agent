import { compact, isNil } from '@vxti/typed';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { getSkillsRootDirPath } from '../config-discovery';
import type { AgentSkill } from './model';
import { readSkillFile } from './parser';

const SKILL_FILE_NAME = 'SKILL.md';

export async function discoverSkillFiles(): Promise<AgentSkill[]> {
  const directoryPath = getSkillsRootDirPath();
  if (isNil(directoryPath) || !existsSync(directoryPath)) {
    return [];
  }

  const entries = await readdir(directoryPath, { withFileTypes: true });

  const skillFilePaths: string[] = [];
  const skillDirPaths: string[] = [];

  entries.forEach(entry => {
    if (entry.isFile() && entry.name.endsWith('.md')) {
      skillFilePaths.push(path.join(directoryPath, entry.name));
    } else if (entry.isDirectory()) {
      skillDirPaths.push(path.join(directoryPath, entry.name));
    }
  });

  const skills = await Promise.all([
    ...skillFilePaths.map(async filePath => await readSkillFile(filePath)),
    ...skillDirPaths.map(async dirPath => await readDirectorySkill(dirPath)),
  ]);

  return compact(skills);
}

async function readDirectorySkill(
  dirPath: string
): Promise<AgentSkill | undefined> {
  const skillFilePath = path.join(dirPath, SKILL_FILE_NAME);
  if (!existsSync(skillFilePath)) return;

  const skill = await readSkillFile(skillFilePath);
  if (skill && skill.name !== path.basename(dirPath)) {
    console.log(
      `Skipping skill directory ${dirPath}: directory name does not match skill name '${skill.name}'`
    );
    return;
  }

  return skill;
}
