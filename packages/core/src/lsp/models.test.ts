import { describe, expect, it } from 'vitest';
import {
  lspConfigSchema,
  lspServerConfigSchema,
  serverCapabilitiesSchema,
} from './models';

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

describe('serverCapabilitiesSchema', () => {
  it('accepts boolean providers', () => {
    const parsed = serverCapabilitiesSchema.parse({
      hoverProvider: true,
      referencesProvider: false,
    });

    expect(parsed.hoverProvider).toBe(true);
    expect(parsed.referencesProvider).toBe(false);
  });

  it('accepts object providers', () => {
    const parsed = serverCapabilitiesSchema.parse({
      completionProvider: { resolveProvider: true },
    });

    expect(parsed.completionProvider).toEqual({ resolveProvider: true });
  });

  it('accepts textDocumentSync as a number', () => {
    expect(
      serverCapabilitiesSchema.parse({ textDocumentSync: 2 }).textDocumentSync
    ).toBe(2);
  });

  it('accepts textDocumentSync as an object', () => {
    expect(
      serverCapabilitiesSchema.parse({ textDocumentSync: { openClose: true } })
        .textDocumentSync
    ).toEqual({ openClose: true });
  });

  it('keeps unknown extra keys', () => {
    const parsed = serverCapabilitiesSchema.parse({
      hoverProvider: true,
      experimentalProvider: { note: 'future spec' },
    });

    expect(parsed.experimentalProvider).toEqual({ note: 'future spec' });
  });
});
