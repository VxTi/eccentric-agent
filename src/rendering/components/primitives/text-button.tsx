import type { Nullable } from '@vxti/typed';
import type { ReactNode } from 'react';
import type { Fn } from '../../../lib/input/suggestions';
import { Text } from 'ink';
import { Color } from '../../../lib/ui/colors';
import { Button, useButtonState } from './button';

interface TextButtonProps {
  label: string;
  onPress?: Nullable<Fn>;
  children?: ReactNode;
}

export function TextButton({ label, onPress, children }: TextButtonProps) {
  const { ref, hovering } = useButtonState();
  return (
    <Button
      ref={ref}
      backgroundColor={hovering ? Color.HOVER_BG : Color.BG}
      onMousePress={onPress}
      paddingX={1}
    >
      {children ?? <Text color={Color.DISABLED_FG}>{label}</Text>}
    </Button>
  );
}
