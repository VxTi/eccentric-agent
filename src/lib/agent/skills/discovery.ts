import type { AgentSkill } from './model';
import { emitMessage } from '../../events/emitters/messaging';
import { MessageType } from '../../types/messages';
import { compact, isNil } from '@vxti/typed';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { getSkillsRootDirPath } from '../config-discovery';
import { readSkillFile } from './parser';

const SKILL_FILE_NAME = 'SKILL.md';

export async function discoverSkillFiles(cwd: string): Promise<AgentSkill[]> {
  const directoryPath = getSkillsRootDirPath(cwd);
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
  if (isNil(skill)) return;

  if (skill.name !== path.basename(dirPath)) {
    emitMessage({
      type: MessageType.GENERIC,
      content: `Skipping skill directory ${dirPath}: directory name does not match skill name '${skill.name}'`,
    });
    return;
  }

  return {
    ...skill,
    rootPath: dirPath,
    bundledFiles: await listBundledFiles(dirPath, skillFilePath),
  };
}

async function listBundledFiles(
  dirPath: string,
  skillFilePath: string
): Promise<string[]> {
  const entries = await readdir(dirPath, {
    withFileTypes: true,
    recursive: true,
  });

  const filePaths = entries
    .filter(entry => entry.isFile())
    .map(entry => path.join(entry.parentPath, entry.name))
    .filter(filePath => filePath !== skillFilePath);

  return filePaths.map(filePath => path.relative(dirPath, filePath)).sort();
}
