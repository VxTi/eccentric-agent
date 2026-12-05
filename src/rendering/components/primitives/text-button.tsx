import type { Nullable } from '@vxti/typed';
import type { ReactNode } from 'react';
import type { Fn } from '../../../lib/types/types';
import { Text } from 'ink';
import { Color } from '../../../lib/ui/colors';
import { Button, useButtonState } from './button';

interface TextButtonProps {
  label: string;
  onPress?: Nullable<Fn>;
  active?: boolean;
  children?: ReactNode;
}

export function TextButton({
  label,
  onPress,
  active = false,
  children,
}: TextButtonProps) {
  const { ref, hovering } = useButtonState();
  return (
    <Button
      ref={ref}
      backgroundColor={hovering ? Color.HOVER_BG : Color.BG}
      onMousePress={onPress}
      paddingX={1}
    >
      {children ?? (
        <Text
          bold={active}
          color={active ? Color.PRIMARY_FG : Color.DISABLED_FG}
        >
          {label}
        </Text>
      )}
    </Button>
  );
}
