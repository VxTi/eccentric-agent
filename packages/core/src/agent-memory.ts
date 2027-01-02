import type { FilePath } from '@eccentric-agent/utils';
import { isNil, isNotNil } from '@vxti/typed';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { getMemoryFilePaths, getMemorySaveFilePath } from './config/discovery';
import { ConfigScope } from './config/types';

export interface Memory {
  title: string;
  summary: string;
}

export interface SaveMemoryOptions {
  scope?: ConfigScope;
}

interface ScopedMemory {
  scope: ConfigScope;
  memory: Memory;
}

const MEMORY_LINE_PATTERN = /^- (.+?): (.*)$/;

function parseMemoryFile(content: string): Memory[] {
  const memories: Memory[] = [];
  for (const line of content.split('\n')) {
    const match = MEMORY_LINE_PATTERN.exec(line);
    if (match === null) continue;
    const [, title, summary] = match;
    if (title === undefined || summary === undefined) continue;
    memories.push({ title, summary });
  }
  return memories;
}

function serializeMemories(memories: Memory[]): string {
  const lines = memories.map(memory => `- ${memory.title}: ${memory.summary}`);
  return `# Memory\n\n${lines.join('\n')}\n`;
}

export class AgentMemory {
  private readonly _scopedMemories: ScopedMemory[] = [];
  private readonly _filePathByScope = new Map<ConfigScope, string>();

  constructor(private readonly _cwd: FilePath) {}

  /**
   * Loads both config levels, user first and project last, so a project
   * memory replaces a user memory of the same title. An explicit path loads
   * only that file, treated as project-level.
   */
  public async load(filePath?: FilePath): Promise<void> {
    const scopedPaths = isNotNil(filePath)
      ? { project: filePath }
      : getMemoryFilePaths(this._cwd);

    await Promise.all(
      Object.values(ConfigScope).map(async scope => {
        const resolvedPath = scopedPaths[scope];
        if (isNil(resolvedPath)) return;

        this._filePathByScope.set(scope, resolvedPath);
        if (!existsSync(resolvedPath)) return;

        const content = await readFile(resolvedPath, 'utf-8');
        this.addMemories(scope, parseMemoryFile(content));
      })
    );
  }

  // Memories are written per scope: the file for the target scope only ever
  // receives memories belonging to that scope, so a user memory loaded for
  // context is never duplicated into the project file. When a save replaces a
  // memory that lived in another scope, that scope's file is rewritten too, so
  // the stale copy cannot win the next load (project overrides user).
  public async save(
    memory: Memory,
    { scope = ConfigScope.PROJECT }: SaveMemoryOptions = {}
  ): Promise<Memory> {
    const previousScope = this.findMemoryScope(memory.title);
    this.addMemories(scope, [memory]);
    await this.writeScope(scope);
    if (isNotNil(previousScope) && previousScope !== scope) {
      await this.writeScope(previousScope);
    }
    return memory;
  }

  public get memories(): readonly Memory[] {
    return this._scopedMemories.map(entry => entry.memory);
  }

  public get isEmpty(): boolean {
    return this._scopedMemories.length === 0;
  }

  private addMemories(scope: ConfigScope, memories: Memory[]): void {
    memories.forEach(memory => {
      const existingIndex = this._scopedMemories.findIndex(
        entry => entry.memory.title === memory.title
      );
      if (existingIndex >= 0) this._scopedMemories.splice(existingIndex, 1);
      this._scopedMemories.push({ scope, memory });
    });
  }

  private findMemoryScope(title: string): ConfigScope | undefined {
    const entry = this._scopedMemories.find(
      scoped => scoped.memory.title === title
    );
    return entry?.scope;
  }

  private async writeScope(scope: ConfigScope): Promise<void> {
    const filePath =
      this._filePathByScope.get(scope) ??
      getMemorySaveFilePath(this._cwd, scope);
    this._filePathByScope.set(scope, filePath);

    const scopedMemories = this.getMemoriesInScope(scope);
    const content = serializeMemories(scopedMemories);

    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, content, 'utf-8');
  }

  private getMemoriesInScope(scope: ConfigScope): Memory[] {
    return this._scopedMemories
      .filter(entry => entry.scope === scope)
      .map(entry => entry.memory);
  }
}
