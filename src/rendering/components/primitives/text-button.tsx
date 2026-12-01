import { Text } from 'ink';
import { Color } from '../../../lib/constants';
import { Button, useButtonState } from './button';

interface TextButtonProps {
  label: string;
  onPress: () => void;
}

export function TextButton({ label, onPress }: TextButtonProps) {
  const { ref, hovering } = useButtonState();
  return (
    <Button
      ref={ref}
      backgroundColor={hovering ? Color.HOVER_BG : Color.BG}
      onMousePress={onPress}
      paddingX={1}
    >
      <Text color={Color.DISABLED_FG}>{label}</Text>
    </Button>
  );
}
