import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { isNonEmptyString } from '@vxti/typed';

export enum EditorType {
  VSCODE = 'vscode',
  CURSOR = 'cursor',
  WEBSTORM = 'webstorm',
  INTELLIJ = 'intellij',
  PYCHARM = 'pycharm',
  GOLAND = 'goland',
  ANDROID_STUDIO = 'android-studio',
}

interface HostEditorSignature {
  editor: EditorType;
  detect: (env: NodeJS.ProcessEnv) => boolean;
}

const JETBRAINS_TERMINAL_MARKER = 'JetBrains';

type BundlePrefix = readonly [prefix: string, editor: EditorType];

const JETBRAINS_BUNDLE_PREFIXES: readonly BundlePrefix[] = [
  ['com.jetbrains.webstorm', EditorType.WEBSTORM],
  ['com.jetbrains.intellij', EditorType.INTELLIJ],
  ['com.jetbrains.pycharm', EditorType.PYCHARM],
  ['com.jetbrains.goland', EditorType.GOLAND],
  ['com.google.android.studio', EditorType.ANDROID_STUDIO],
];

const HOST_SIGNATURES: readonly HostEditorSignature[] = [
  {
    editor: EditorType.CURSOR,
    detect: env => isNonEmptyString(env.CURSOR_CLI),
  },
  { editor: EditorType.VSCODE, detect: env => env.TERM_PROGRAM === 'vscode' },
  ...JETBRAINS_BUNDLE_PREFIXES.map(([prefix, editor]) => ({
    editor,
    detect: (env: NodeJS.ProcessEnv) =>
      env.__CFBundleIdentifier?.startsWith(prefix) === true,
  })),
  {
    editor: EditorType.INTELLIJ,
    detect: env =>
      isNonEmptyString(env.INTELLIJ) ||
      (isNonEmptyString(env.TERMINAL_EMULATOR) &&
        env.TERMINAL_EMULATOR.startsWith(JETBRAINS_TERMINAL_MARKER)),
  },
];

type EditorSignature<T> = readonly [editor: EditorType, signature: T];

const MACOS_COMMAND_FRAGMENTS: readonly EditorSignature<string>[] = [
  [EditorType.VSCODE, 'Visual Studio Code.app'],
  [EditorType.CURSOR, 'Cursor.app'],
  [EditorType.WEBSTORM, 'WebStorm.app'],
  [EditorType.INTELLIJ, 'IntelliJ IDEA.app'],
  [EditorType.PYCHARM, 'PyCharm.app'],
  [EditorType.GOLAND, 'GoLand.app'],
  [EditorType.ANDROID_STUDIO, 'Android Studio.app'],
];

const LINUX_PROCESS_NAMES: readonly EditorSignature<string[]>[] = [
  [EditorType.VSCODE, ['code']],
  [EditorType.CURSOR, ['cursor']],
  [EditorType.WEBSTORM, ['webstorm']],
  [EditorType.INTELLIJ, ['idea']],
  [EditorType.PYCHARM, ['pycharm']],
  [EditorType.GOLAND, ['goland']],
  [EditorType.ANDROID_STUDIO, ['studio']],
];

const WINDOWS_IMAGE_NAMES: readonly EditorSignature<string[]>[] = [
  [EditorType.VSCODE, ['code.exe']],
  [EditorType.CURSOR, ['cursor.exe']],
  [EditorType.WEBSTORM, ['webstorm64.exe']],
  [EditorType.INTELLIJ, ['idea64.exe']],
  [EditorType.PYCHARM, ['pycharm64.exe']],
  [EditorType.GOLAND, ['goland64.exe']],
  [EditorType.ANDROID_STUDIO, ['studio64.exe']],
];

const PROCESS_LIST_COMMANDS: Readonly<
  Partial<Record<NodeJS.Platform, string>>
> = {
  darwin: 'ps -axo command=',
  linux: 'ps -eo comm=',
  win32: 'tasklist /FO CSV /NH',
};

const execAsync = promisify(exec);

const EDITOR_ORDER: readonly EditorType[] = Object.values(EditorType);

const JETBRAINS_EDITORS: ReadonlySet<EditorType> = new Set([
  EditorType.WEBSTORM,
  EditorType.INTELLIJ,
  EditorType.PYCHARM,
  EditorType.GOLAND,
  EditorType.ANDROID_STUDIO,
]);

interface EditorMatcher {
  editor: EditorType;
  matches: (line: string) => boolean;
}

/** The editor whose integrated terminal this process runs in, if any. */
export function getHostEditor(
  env: NodeJS.ProcessEnv = process.env
): EditorType | null {
  return HOST_SIGNATURES.find(({ detect }) => detect(env))?.editor ?? null;
}

export function isHostEditor(
  editor: EditorType,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return getHostEditor(env) === editor;
}

/** Whether this process runs inside a terminal hosted by any JetBrains IDE. */
export function isJetbrainsHostEditor(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const editor = getHostEditor(env);
  return editor !== null && JETBRAINS_EDITORS.has(editor);
}

/** Editors with at least one running process on this machine. */
export async function getOpenEditors(
  platform: NodeJS.Platform = process.platform
): Promise<EditorType[]> {
  const command = PROCESS_LIST_COMMANDS[platform];
  if (command === undefined) {
    throw new Error(
      `Editor detection is not supported on platform '${platform}'`
    );
  }

  const { stdout } = await execAsync(command);
  const matchers = processMatchersFor(platform);
  const matched = new Set<EditorType>();

  for (const line of stdout.split(/\r?\n/)) {
    const editor = matchers.find(({ matches }) => matches(line))?.editor;
    if (editor !== undefined) {
      matched.add(editor);
    }
  }

  return EDITOR_ORDER.filter(editor => matched.has(editor));
}

export async function isEditorOpen(
  editor: EditorType,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  return (await getOpenEditors(platform)).includes(editor);
}

function processMatchersFor(
  platform: NodeJS.Platform
): ReadonlyArray<EditorMatcher> {
  switch (platform) {
    case 'darwin':
      return MACOS_COMMAND_FRAGMENTS.map(([editor, fragment]) => ({
        editor,
        matches: (line: string) => line.includes(fragment),
      }));
    case 'linux':
      return LINUX_PROCESS_NAMES.map(([editor, processNames]) => ({
        editor,
        matches: (line: string) => processNames.includes(line.trim()),
      }));
    case 'win32':
      return WINDOWS_IMAGE_NAMES.map(([editor, imageNames]) => ({
        editor,
        matches: (line: string) => imageNames.includes(extractImageName(line)),
      }));
    default:
      return [];
  }
}

function extractImageName(csvLine: string): string {
  return csvLine.split(',')[0]?.replaceAll('"', '').toLowerCase() ?? '';
}
