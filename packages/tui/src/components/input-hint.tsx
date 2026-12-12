import { Box, Text } from 'ink';
import { Color } from '@eccentric-agent/common';
import { Button, useButtonState } from './primitives/button';

interface InputHintProps {
  shortcut: string;
  shortcutColor?: string;
  actionText: string;
  actionColor?: string;
  onClick: () => void;
}

export function InputHint({
  shortcut,
  actionText,
  onClick,
  shortcutColor,
  actionColor,
}: InputHintProps) {
  const { ref, hovering } = useButtonState();
  return (
    <Button ref={ref} onMousePress={onClick}>
      <Box gap={1}>
        <Text dimColor={!hovering} color={shortcutColor ?? 'whiteBright'}>
          {shortcut}
        </Text>
        <Text color={actionColor ?? Color.DISABLED_FG} dimColor={!hovering}>
          {actionText}
        </Text>
      </Box>
    </Button>
  );
}
