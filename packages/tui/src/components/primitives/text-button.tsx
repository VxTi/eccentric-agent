import type { Nullable } from '@vxti/typed';
import type { ReactNode } from 'react';
import { type Fn, Color } from '@eccentric-agent/utils';
import { Text } from 'ink';
import { Button, useButtonState } from './button';

interface TextButtonProps {
  label: string;
  onPress?: Nullable<Fn>;
  active?: boolean;
  backgroundColor?: Color;
  children?: ReactNode;
}

export function TextButton({
  label,
  onPress,
  active = false,
  backgroundColor,
  children,
}: TextButtonProps) {
  const { ref, hovering } = useButtonState();
  return (
    <Button
      ref={ref}
      backgroundColor={
        backgroundColor ?? (hovering ? Color.HOVER_BG : Color.BG)
      }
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
