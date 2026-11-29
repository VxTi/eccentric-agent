import * as z from 'zod';
import type { FilePath } from './types/types';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { isNil, isNotNil } from '@vxti/typed';

interface EnvFileCandidate {
  name: string | RegExp;
  type: 'env' | 'json';
}

// Candidates are checked in order; the first existing file is the only one read.
const envFileCandidates: EnvFileCandidate[] = [
  { name: '.env', type: 'env' },
  { name: '.env.json', type: 'json' },
  { name: /^\.env\.\w+\.json$/, type: 'json' },
  { name: /^\.env\.\w+$/, type: 'env' },
  { name: '.secrets.json', type: 'json' },
];

const jsonEnvSchema = z.record(z.string(), z.string()).catch({});

export function requiredEnv(key: keyof NodeJS.ProcessEnv): string {
  const val = process.env[key];

  if (isNil(val)) throw new Error(`Env key '${key}' does not exist`);

  return val;
}

export function loadEnv(rootDirPath: FilePath): void {
  const parsed = getEnvFile(rootDirPath);
  Object.entries(parsed).forEach(([k, v]) => {
    if (isNotNil(v) && isNil(process.env[k])) process.env[k] = v;
  });
}

function getEnvFile(rootDirPath: FilePath): Record<string, string | undefined> {
  for (const { name, type } of envFileCandidates) {
    const fileNames =
      name instanceof RegExp
        ? readdirSync(rootDirPath)
            .filter(file => name.test(file))
            .sort()
        : [name];

    for (const fileName of fileNames) {
      const filePath = join(rootDirPath, fileName);
      if (!existsSync(filePath)) continue;

      return parseEnvFile(filePath, type);
    }
  }

  return {};
}

function parseEnvFile(
  filePath: string,
  type: EnvFileCandidate['type']
): Record<string, string | undefined> {
  const contents = readFileSync(filePath, 'utf8');

  if (type === 'env') return parseEnv(contents);

  const json: unknown = JSON.parse(contents);
  return jsonEnvSchema.parse(json);
}
