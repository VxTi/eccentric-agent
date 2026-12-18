import type { FilePath } from '@eccentric-agent/utils';
import type { AgentSkill, SkillName } from './model';
import { emitMessage } from '../events/emitters/messaging';
import { MessageType } from '@eccentric-agent/utils';
import { compact, isNil, isNotNil, type Nullable } from '@vxti/typed';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import type { SessionRef } from '../session';
import {
  getSkillsRootDirPaths,
  type ScopedConfigPaths,
} from '../config/discovery';
import { readSkillFile } from './parser';

const SKILL_FILE_NAME = 'SKILL.md';

export async function discoverSkillFiles(
  cwd: string,
  session: SessionRef
): Promise<AgentSkill[]> {
  const rootDirPaths = getScopedRootDirs(getSkillsRootDirPaths(cwd));
  if (rootDirPaths.length === 0) return [];

  const skillsPerRoot = await Promise.all(
    rootDirPaths.map(dirPath => readSkillsFromPath(dirPath, session))
  );

  return overrideByName(skillsPerRoot);
}

// User-level skills first, project-level last, so a skill name defined in
// both levels resolves to the project definition.
function getScopedRootDirs(paths: ScopedConfigPaths): string[] {
  return [paths.user, paths.project].filter(
    (directoryPath): directoryPath is string =>
      isNotNil(directoryPath) && existsSync(directoryPath)
  );
}

function overrideByName(skillGroups: AgentSkill[][]): AgentSkill[] {
  const byName = new Map<SkillName, AgentSkill>();
  skillGroups.forEach(group =>
    group.forEach(skill => byName.set(skill.name, skill))
  );
  return [...byName.values()];
}

async function readSkillsFromPath(
  directoryPath: FilePath,
  session: SessionRef
): Promise<AgentSkill[]> {
  const entries = await readdir(directoryPath, { withFileTypes: true });

  const skillFilePaths: FilePath[] = [];
  const skillDirPaths: FilePath[] = [];

  entries.forEach(entry => {
    if (entry.isFile() && entry.name.endsWith('.md')) {
      skillFilePaths.push(path.join(directoryPath, entry.name));
    } else if (entry.isDirectory()) {
      skillDirPaths.push(path.join(directoryPath, entry.name));
    }
  });

  const skills = await Promise.all([
    ...skillFilePaths.map(async filePath => await readSkillFile(filePath)),
    ...skillDirPaths.map(
      async dirPath => await readDirectorySkill(dirPath, session)
    ),
  ]);

  return compact(skills);
}

async function readDirectorySkill(
  dirPath: FilePath,
  session: SessionRef
): Promise<Nullable<AgentSkill>> {
  const skillFilePath: FilePath = path.join(dirPath, SKILL_FILE_NAME);
  if (!existsSync(skillFilePath)) return;

  const skill = await readSkillFile(skillFilePath);
  if (isNil(skill)) return;

  if (skill.name !== path.basename(dirPath)) {
    emitMessage(session, {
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
