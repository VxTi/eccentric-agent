import type { StatefulLspServer } from '@eccentric-agent/core';
import { isNil, isNonEmptyArray } from '@vxti/typed';
import { Box, Text, useWindowSize } from 'ink';
import { type ReactNode, useState } from 'react';
import { KeyCombination, LIST_ITEM_SELECTED_SYMBOL } from '../../constants';
import { exitApp } from '../../state';
import { Color } from '@eccentric-agent/utils';
import {
  Button,
  useButtonState,
  TextButton,
} from '../../components/primitives';
import { useAppView } from '../../context/app-view-context';
import { useAgent, useKeyPress } from '../../hooks';
import { McpScreenWrapper } from '../mcp/mcp-screen-wrapper';
import { useLspEntries } from './hooks';
import {
  canActivate,
  LSP_STATUS_COLORS,
  LSP_STATUS_MARKERS,
} from './lsp-entry-status';

export function LspScreen(): ReactNode {
  const { rows, columns } = useWindowSize();
  const { instance } = useAgent();
  const { entries, loading } = useLspEntries();
  const { closeView } = useAppView();

  const [selected, setSelected] = useState<number>(0);

  const selectedIndex = clampIndex(selected, entries.length);
  const selectedEntry = entries[selectedIndex];

  const activateLanguageServer = (
    server: StatefulLspServer | undefined
  ): void => {
    if (isNil(server) || !canActivate(server)) return;
    // Swallowing is safe: the registry records the failure and emits
    // LSP_SERVER_STATE_CHANGE, so the refetched entry renders as failed with
    // its reason.
    void instance.activateLspServer(server.name).catch(() => undefined);
  };

  const activateSelected = (): void => {
    activateLanguageServer(selectedEntry);
  };

  useKeyPress(event => {
    // The chat input's Ctrl+C handling is inactive while this screen is open,
    // so the interrupt has to be raised here.
    if (event.isKeyCombinationPressed(KeyCombination.EXIT)) {
      event.stopPropagating();
      exitApp();
      return;
    }

    if (event.isKeyCombinationPressed(KeyCombination.CLOSE_SCREEN)) {
      event.stopPropagating();
      closeView();
      return;
    }

    if (entries.length === 0) return;

    if (event.key.upArrow) {
      event.stopPropagating();
      setSelected((selectedIndex - 1 + entries.length) % entries.length);
      return;
    }

    if (event.key.downArrow) {
      event.stopPropagating();
      setSelected((selectedIndex + 1) % entries.length);
      return;
    }

    if (event.isKeyCombinationPressed(KeyCombination.PICK_SELECTION)) {
      event.stopPropagating();
      activateSelected();
    }
  });

  return (
    <McpScreenWrapper
      rows={rows}
      columns={columns}
      title="Language Servers"
      subtitle="Active and available language servers. Select one to activate it."
    >
      <Box
        flexDirection="column"
        flexGrow={1}
        minHeight={0}
        marginTop={1}
        overflow="hidden"
      >
        {isNonEmptyArray(entries) ? (
          entries.map((server, index) => (
            <LspServerRow
              key={server.name}
              server={server}
              highlighted={index === selectedIndex}
              onPress={() => {
                setSelected(index);
                activateLanguageServer(server);
              }}
            />
          ))
        ) : (
          <EmptyLspList loading={loading} />
        )}
      </Box>

      <Box gap={2} flexShrink={0}>
        <Text color={Color.DISABLED_FG}>{'↑/↓ navigate'}</Text>
        <TextButton label="enter activate" onPress={activateSelected} />
        <TextButton label="esc close" onPress={closeView} />
      </Box>
    </McpScreenWrapper>
  );
}

interface LspServerRowProps {
  server: StatefulLspServer;
  highlighted: boolean;
  onPress: () => void;
}

function summarizeFailure(failure: string): string {
  const firstLine = (failure.split('\n')[0] ?? failure).trim();
  if (firstLine.length <= 120) return firstLine;
  return `${firstLine.slice(0, 117)}…`;
}

function LspServerRow({
  server,
  highlighted,
  onPress,
}: LspServerRowProps): ReactNode {
  const { ref, hovering } = useButtonState();
  const { status, name, failure } = server;

  return (
    <Button
      ref={ref}
      backgroundColor={hovering ? Color.HOVER_BG : Color.BG}
      onMousePress={onPress}
      gap={1}
      flexShrink={0}
    >
      <Text color={highlighted ? Color.PRIMARY_FG : Color.DISABLED_FG}>
        {highlighted ? LIST_ITEM_SELECTED_SYMBOL : ' '}
      </Text>
      <Text color={LSP_STATUS_COLORS[status]}>
        {LSP_STATUS_MARKERS[status]}
      </Text>
      <Text color={highlighted ? Color.PRIMARY_FG : Color.FG}>{name}</Text>
      {!isNil(failure) ? (
        <Text color={Color.DISABLED_FG}>{summarizeFailure(failure)}</Text>
      ) : null}
    </Button>
  );
}

interface EmptyLspListProps {
  loading: boolean;
}

function EmptyLspList({ loading }: EmptyLspListProps): ReactNode {
  if (loading) {
    return <Text color={Color.DISABLED_FG}>Loading language servers…</Text>;
  }
  return (
    <Text color={Color.DISABLED_FG}>No language servers are available.</Text>
  );
}

function clampIndex(index: number, length: number): number {
  if (length === 0) return 0;
  return Math.min(Math.max(0, index), length - 1);
}
