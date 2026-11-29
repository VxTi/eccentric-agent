import { Box, Text } from 'ink';
import { useState } from 'react';
import { Button } from './primitives/button';

interface InputHintProps {
  shortcut: string;
  actionText: string;
  onClick: () => void;
}

export function InputHint({ shortcut, actionText, onClick }: InputHintProps) {
  const [hovering, setHovering] = useState(false);
  return (
    <Button
      onMousePress={onClick}
      onPointerEnter={() => setHovering(true)}
      onPointerLeave={() => setHovering(false)}
    >
      <Box gap={1}>
        <Text color={hovering ? 'whiteBright' : 'white'}>{shortcut}</Text>
        <Text color="gray" dimColor={!hovering}>
          {actionText}
        </Text>
      </Box>
    </Button>
  );
}
