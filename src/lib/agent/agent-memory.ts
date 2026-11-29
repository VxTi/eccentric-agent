import { isNil } from '@vxti/typed';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { getMemoryFilePath, getMemorySaveFilePath } from './config-discovery';

export interface Memory {
  title: string;
  summary: string;
}

const MEMORY_LINE_PATTERN = /^- (.+): (.*)$/;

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

function serializeMemories(memories: readonly Memory[]): string {
  const lines = memories.map(memory => `- ${memory.title}: ${memory.summary}`);
  return `# Memory\n\n${lines.join('\n')}\n`;
}

export class AgentMemory {
  private readonly _memories: Memory[] = [];
  private _filePath?: string;

  constructor(private readonly _cwd: string) {}

  public async load(filePath?: string): Promise<void> {
    const resolvedPath = filePath ?? getMemoryFilePath(this._cwd);
    if (isNil(resolvedPath)) return;

    this._filePath = resolvedPath;
    if (!existsSync(resolvedPath)) return;

    const content = await readFile(resolvedPath, 'utf-8');
    this._memories.length = 0;
    this._memories.push(...parseMemoryFile(content));
  }

  public async save(memory: Memory): Promise<Memory> {
    this._memories.push(memory);
    const filePath = this._filePath ?? getMemorySaveFilePath(this._cwd);
    this._filePath = filePath;
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, serializeMemories(this._memories), 'utf-8');
    return memory;
  }

  public get memories(): readonly Memory[] {
    return this._memories;
  }

  public get isEmpty(): boolean {
    return this._memories.length === 0;
  }
}
