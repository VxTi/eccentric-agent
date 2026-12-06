import { describe, expect, it } from 'vitest';
import { lspConfigSchema, lspServerConfigSchema } from './models';

describe('lspConfigSchema', () => {
  it('parses a config with language servers', () => {
    const parsed = lspConfigSchema.parse({
      languageServers: {
        typescript: {
          command: 'typescript-language-server',
          args: ['--stdio'],
        },
      },
    });

    expect(parsed.languageServers).toEqual({
      typescript: {
        command: 'typescript-language-server',
        args: ['--stdio'],
      },
    });
  });

  it('parses an empty config', () => {
    expect(lspConfigSchema.parse({}).languageServers).toBeUndefined();
  });

  it('rejects a non-object languageServers value', () => {
    expect(
      lspConfigSchema.safeParse({ languageServers: 'typescript' }).success
    ).toBe(false);
  });
});

describe('lspServerConfigSchema', () => {
  it('parses a server entry with args and a disabled flag', () => {
    const parsed = lspServerConfigSchema.parse({
      command: 'gopls',
      args: ['serve'],
      disabled: true,
    });

    expect(parsed).toEqual({
      command: 'gopls',
      args: ['serve'],
      disabled: true,
    });
  });

  it('rejects a server entry without a command', () => {
    expect(lspServerConfigSchema.safeParse({ args: ['--stdio'] }).success).toBe(
      false
    );
  });

  it('rejects a non-object server entry', () => {
    expect(lspServerConfigSchema.safeParse('gopls').success).toBe(false);
  });
});
