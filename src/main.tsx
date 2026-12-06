import { marked } from 'marked';
import { stdin, stdout } from 'node:process';
import { render } from 'ink';
import { Provider } from 'react-redux';
import { Agent } from './lib/agent/agent';
import { defaultController, store } from './lib/state';
import { AgentProvider } from './rendering/context/agent-context';
import { GitInfoProvider } from './rendering/context/git-info-context';
import { ViewProvider } from './rendering/context/app-view-context';
import { EventWrapperProvider } from './rendering/context/input-event-context';
import { App } from './rendering/components/app';
import { terminalRenderer } from './rendering/terminal-markdown-renderer/markdown-renderer';
import { createInkStdin } from './lib/mouse-input';
import { getGitInfo } from './lib/utils/git';
import { v7 as uuid } from 'uuid';
import { loadEnv } from './lib/env';
import chalk from 'chalk';

const workingDirectory =
  process.env.ECA_CWD ?? process.env.CWD ?? process.cwd();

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

  const sessionId = process.env.ECA_SESSION_ID ?? uuid();

  // `getGitInfo` never rejects (each inner promise has a `.catch`), so the
  // ignore set is always available before the agent is constructed.
  const { ignored } = await getGitInfo(workingDirectory);

  const agent = new Agent({
    signal: defaultController.signal,
    cwd: workingDirectory,
    sessionId,
    gitIgnore: ignored,
  });

  defaultController.signal.addEventListener('abort', () => {
    void exitGracefully(agent);
  });

  const { waitUntilExit } = render(
    <Provider store={store}>
      <EventWrapperProvider>
        <AgentProvider agent={agent}>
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

  // Written after `render()` so it lands behind Ink's own setup escapes
  // (alternate-screen entry and the kitty keyboard push), keeping this mode
  // active for the whole session rather than being reset by them.
  stdout.write(ENABLE_MOUSE_REPORTING);

  await waitUntilExit();
  stdout.write(DISABLE_MOUSE_REPORTING);
}

process.on('SIGINT', () => {
  defaultController.abort();
});
process.on('SIGTERM', () => {
  defaultController.abort();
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

async function exitGracefully(agent: Agent): Promise<void> {
  // Signal-driven exits skip the post-`waitUntilExit()` reset above.
  stdout.write(DISABLE_MOUSE_REPORTING);

  const closeAll = Promise.all([
    agent.mcpRegistry.close(),
    agent.lspRegistry.close(),
  ]);
  const timeout = new Promise<void>(resolve => {
    setTimeout(resolve, SHUTDOWN_TIMEOUT_MS).unref();
  });

  await Promise.race([closeAll, timeout]);
  process.exit(0);
}
