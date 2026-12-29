import {
  createAgentInstance,
  createSessionId,
  type SessionId,
  SessionManager,
} from '@eccentric-agent/core';
import { loadEnv, getGitInfo, getProjectRoot } from '@eccentric-agent/utils';
import { marked } from 'marked';
import { stdin, stdout } from 'node:process';
import { render } from 'ink';
import { Provider } from 'react-redux';
import { appLifetimeController, store } from './state';
import { AgentProvider } from './context/agent-context';
import { GitInfoProvider } from './context/git-info-context';
import { ViewProvider } from './context/app-view-context';
import { EventWrapperProvider } from './context/input-event-context';
import { App } from './components/app';
import { terminalRenderer } from './terminal-markdown-renderer/markdown-renderer';
import { createInkStdin } from './utils/mouse-input';
import chalk from 'chalk';

const workingDirectory = getProjectRoot();

loadEnv(workingDirectory);

// Ink never asks the terminal to report mouse events, so we opt in ourselves:
// decset 1003 selects any-event tracking (motion, press and release), decset
// 1006 requests the SGR encoding (`ESC[<32;x;yM`). Ink then drops these
// sequences before `useInput` (it discards any control sequence it can't map
// to a key), so `createInkStdin` taps stdin directly to deliver mouse events.
const ENABLE_MOUSE_REPORTING = '\u001b[?1003h\u001b[?1006h';
const DISABLE_MOUSE_REPORTING = '\u001b[?1006l\u001b[?1003l\u001b[?1000l';

marked.setOptions({ renderer: terminalRenderer });

async function main(): Promise<void> {
  if (!stdin.isTTY) {
    throw new Error('stdin not a TTY. CLI need interactive terminal.\n');
  }

  // TODO: Add session resuming if ECA_SESSION_ID was set, or if
  //       CLI flag `--session=<id>` was set.
  const sessionId = (process.env.ECA_SESSION_ID ??
    createSessionId()) as SessionId;

  const { ignored: gitIgnore } = await getGitInfo(workingDirectory);

  const sessionManager = new SessionManager(createAgentInstance);
  const instance = sessionManager.create({
    lifetimeController: appLifetimeController,
    cwd: workingDirectory,
    sessionId,
    gitIgnore,
  });

  appLifetimeController.signal.addEventListener('abort', () => {
    void exitGracefully(sessionManager);
  });

  const { waitUntilExit } = render(
    <Provider store={store}>
      <EventWrapperProvider>
        <AgentProvider activeInstance={instance}>
          <GitInfoProvider cwd={workingDirectory}>
            <ViewProvider>
              <App />
            </ViewProvider>
          </GitInfoProvider>
        </AgentProvider>
      </EventWrapperProvider>
    </Provider>,
    {
      kittyKeyboard: { mode: 'enabled' },
      stdout,
      stdin: createInkStdin(stdin),
      // Ctrl+C is handled in the app: it first interrupts an in-flight agent
      // turn and only exits once the agent is idle (see UserInputProvider).
      exitOnCtrlC: false,
      patchConsole: true,
      maxFps: 60,
      incrementalRendering: true,
      concurrent: true,
      alternateScreen: true,
    }
  );

  // Render first, bring the instance up in the background: initialize() awaits
  // skills, memories, LSP and MCP loading (MCP connect timeout is 30s) and
  // would otherwise hold back the first paint. The agent's LOADING_* status
  // flags, set as each load starts, drive the UI's loading indicators instead.
  // initialize() reports load failures itself; the catch only logs unexpected
  // rejections so the fire-and-forget call cannot turn them into unhandled
  // promise rejections.
  void instance.initialize().catch(err => {
    console.trace(`Startup failed: \n${chalk.red(String(err))}\n`);
  });

  // Written after `render()` so it lands behind Ink's own setup escapes
  // (alternate-screen entry and the kitty keyboard push), keeping this mode
  // active for the whole session rather than being reset by them.
  stdout.write(ENABLE_MOUSE_REPORTING);

  await waitUntilExit();
  stdout.write(DISABLE_MOUSE_REPORTING);
}

process.on('SIGINT', () => {
  appLifetimeController.abort();
});
process.on('SIGTERM', () => {
  appLifetimeController.abort();
});

main()
  .then(() => {
    process.exit(0);
  })
  .catch(err => {
    if (err instanceof Error && err.name === 'ExitPromptError') {
      stdout.write(chalk.yellow('Goodbye.'));
    } else {
      console.trace(`Failure: \n${chalk.red(String(err))}\n`);
    }

    process.exit(1);
  });

// Every quit path (Ctrl+C, `/exit`, SIGINT/SIGTERM) aborts the shared app
// controller, so this is the single shutdown point. It must close the MCP
// connections before `process.exit`, which does not wait for pending async
// work — a stdio server would otherwise be left running.
const SHUTDOWN_TIMEOUT_MS = 5_000;

async function exitGracefully(sessionManager: SessionManager): Promise<void> {
  // Signal-driven exits skip the post-`waitUntilExit()` reset above.
  stdout.write(DISABLE_MOUSE_REPORTING);

  const timeout = new Promise<void>(resolve => {
    setTimeout(resolve, SHUTDOWN_TIMEOUT_MS).unref();
  });

  await Promise.race([sessionManager.terminateAllSessions(), timeout]);
  process.exit(0);
}
