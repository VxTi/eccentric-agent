import type { Fn } from '../../../lib/types/types';
import { isNonEmptyArray } from '@vxti/typed';
import { Box, type DOMElement, Text, useBoxMetrics, useWindowSize } from 'ink';
import { type ReactNode, useCallback, useRef, useState } from 'react';
import { KeyCombination } from '../../../lib/constants';
import { exitApp } from '../../../lib/state';
import { Color } from '../../../lib/ui/colors';
import { useAppView } from '../../context/app-view-context';
import { useGitDiff, useKeyPress } from '../../hooks';
import { DiffPane, entryLines } from './diff-pane';
import { DiffFileSidebar } from './diff-file-sidebar';
import { TextButton } from '../../components/primitives/text-button';

const MIN_SIDEBAR_WIDTH = 20;
const MAX_SIDEBAR_WIDTH = 50;
const PADDING_WIDTH = 4;
const HEADING_ROWS = 1;
const DIFF_SCROLL_DELTA = 5;

export function DiffScreen(): ReactNode {
  const { rows, columns } = useWindowSize();
  const { closeView } = useAppView();
  const paneRef = useRef<DOMElement>(null);
  const paneMetrics = useBoxMetrics(paneRef);
  const { files, loading, failed } = useGitDiff();
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [diffScrollTop, setDiffScrollTop] = useState(0);

  const activeIndex = Math.max(0, Math.min(selectedIndex, files.length - 1));
  const selected = files[activeIndex];

  const sidebarWidth = Math.min(
    MAX_SIDEBAR_WIDTH,
    Math.max(MIN_SIDEBAR_WIDTH, Math.floor(columns / 4))
  );
  const paneWidth = Math.max(1, columns - PADDING_WIDTH - sidebarWidth);
  const lineCapacity = Math.max(0, paneMetrics.clientHeight - HEADING_ROWS);
  const totalLines = selected ? entryLines(selected, paneWidth).length : 0;

  const maxScrollTop =
    lineCapacity > 0 ? Math.max(0, totalLines - lineCapacity) : 0;

  const selectFile = useCallback((index: number) => {
    setSelectedIndex(index);
    setDiffScrollTop(0);
  }, []);

  const scrollDiffBy = useCallback(
    (delta: number) =>
      setDiffScrollTop(prev =>
        Math.min(Math.max(prev + delta, 0), maxScrollTop)
      ),
    [maxScrollTop]
  );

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

    if (!isNonEmptyArray(files)) return;

    if (event.key.upArrow) {
      event.stopPropagating();
      selectFile((activeIndex - 1 + files.length) % files.length);
      return;
    }

    if (event.key.downArrow) {
      event.stopPropagating();
      selectFile((activeIndex + 1) % files.length);
      return;
    }

    if (event.char === 'j') {
      event.stopPropagating();
      scrollDiffBy(DIFF_SCROLL_DELTA);
      return;
    }

    if (event.char === 'k') {
      event.stopPropagating();
      scrollDiffBy(-DIFF_SCROLL_DELTA);
    }
  });

  return (
    <Box
      flexDirection="column"
      height={rows}
      width={columns}
      paddingX={2}
      paddingTop={1}
      backgroundColor={Color.BG}
    >
      <Header />
      <Box flexDirection="row" flexGrow={1} minHeight={0} overflow="hidden">
        <DiffFileSidebar
          files={files}
          loading={loading}
          failed={failed}
          width={sidebarWidth}
          selectedIndex={activeIndex}
          onSelect={selectFile}
        />
        <DiffPane
          entry={selected}
          scrollTop={diffScrollTop}
          lineCapacity={lineCapacity}
          width={paneWidth}
          paneRef={paneRef}
          onWheelDelta={scrollDiffBy}
        />
      </Box>
      <Footer closeView={closeView} />
    </Box>
  );
}

function Header() {
  return (
    <Box
      flexShrink={0}
      flexDirection="column"
      borderLeft={false}
      borderRight={false}
      borderTop={false}
      borderBottomBackgroundColor={Color.BG}
      borderBottomColor={Color.BORDER_FG}
      borderStyle="single"
    >
      <Text bold color={Color.FG}>
        Diff
      </Text>
      <Text color={Color.DISABLED_FG}>
        Uncommitted changes in the repository. Scroll to review, close to
        return.
      </Text>
    </Box>
  );
}

function Footer({ closeView }: { closeView: Fn }) {
  return (
    <Box flexShrink={0} flexDirection="row">
      <TextButton
        label={`${KeyCombination.CLOSE_SCREEN.join(' or ')} close`}
        onPress={closeView}
      />
      <Text color={Color.DISABLED_FG}> ↑↓ file </Text>
      <Text color={Color.DISABLED_FG}>j/k scroll</Text>
    </Box>
  );
}
