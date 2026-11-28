import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { NotifierChannel } from '../lib/events/notifier';
import { type AgentBase } from '../lib/agent/agent-base';
import { type ToolChannelParams } from '../lib/agent/tools/tool-definition';
import { numberedFile } from './numbered-text';
import { readFile } from '../lib/agent/tools/tool-registry/file-system/read-file';

const channel = new NotifierChannel<ToolChannelParams>('test', () => {});
const signal = new AbortController().signal;

/**
 * Ten numbered lines, terminated by a newline — the shape every fixture in
 * this family starts from.
 */
const FIXTURE_CONTENT = numberedFile(10);

let counter = 0;

/** A file name unique within the run, so parallel tests cannot collide. */
export function nextFixturePath(directoryPath: string): string {
  return path.join(directoryPath, `fixture-${++counter}.txt`);
}

/** Fresh fixture per test; a read is required first so the file cache is warm. */
export async function prepareFixture(
  agent: AgentBase,
  directoryPath: string
): Promise<string> {
  const filePath = nextFixturePath(directoryPath);
  await fs.writeFile(filePath, FIXTURE_CONTENT, 'utf-8');
  expectOk(
    await readFile.handle({ input: { filePath }, channel, signal, agent })
  );
  return filePath;
}

/**
 * Same as {@link prepareFixture}, but with a stable file name: tests that feed
 * `basename(filePath)` into a snapshot must not churn when other tests are
 * added and the shared counter shifts.
 */
export async function prepareNamedFixture(
  agent: AgentBase,
  directoryPath: string,
  fileName: string
): Promise<string> {
  const filePath = path.join(directoryPath, fileName);
  await fs.writeFile(filePath, FIXTURE_CONTENT, 'utf-8');
  expectOk(
    await readFile.handle({ input: { filePath }, channel, signal, agent })
  );
  return filePath;
}

/**
 * Fixture with an explicit line list, so a test can repeat line content.
 * Written exactly as joined: a trailing `''` element produces the file's
 * trailing newline, so tests control that state explicitly.
 */
export async function prepareLines(
  directoryPath: string,
  ...lines: string[]
): Promise<string> {
  const filePath = nextFixturePath(directoryPath);
  await fs.writeFile(filePath, lines.join('\n'), 'utf-8');
  return filePath;
}

export async function readLines(filePath: string): Promise<string[]> {
  const content = await fs.readFile(filePath, 'utf-8');
  return content.split('\n');
}

/** The temp directory differs per run, so it never belongs in a snapshot. */
export function snapshotable<T extends { filePath: string }>(data: T): T {
  return { ...data, filePath: path.basename(data.filePath) };
}
