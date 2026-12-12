import { isNonEmptyString } from '@vxti/typed';
import { Box, Text } from 'ink';
import type { ReactNode } from 'react';
import { Color } from '@eccentric-agent/common';

export enum McpView {
  SERVER_LIST = 'server-list',
  TOOL_DETAILS = 'tool-details',
}

export const VIEW_CHROME_ROWS = 5;

export interface ScreenProps {
  rows: number;
  columns: number;
  title: string;
  subtitle?: string;
  children: ReactNode;
}

export function McpScreenWrapper({
  rows,
  columns,
  title,
  subtitle,
  children,
}: ScreenProps): ReactNode {
  return (
    <Box
      flexShrink={0}
      flexDirection="column"
      height={rows}
      width={columns}
      paddingX={2}
      paddingTop={1}
      backgroundColor={Color.BG}
    >
      <Box flexDirection="column" flexShrink={0}>
        <Text bold color={Color.FG}>
          {title}
        </Text>
        {isNonEmptyString(subtitle) && (
          <Text color={Color.DISABLED_FG}>{subtitle}</Text>
        )}
      </Box>
      {children}
    </Box>
  );
}
