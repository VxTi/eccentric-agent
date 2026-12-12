import { isNonEmptyString } from '@vxti/typed';
import { Text } from 'ink';
import { type Optional } from '@eccentric-agent/common';

type BaseTextProps = Omit<Parameters<typeof Text>[0], 'children'>;

export interface OptionalTextProps extends BaseTextProps {
  children: Optional<string>;
}

export function OptionalText({ children, ...props }: OptionalTextProps) {
  if (!children.hasValue() || !isNonEmptyString(children.value())) return;

  return <Text {...props}>{children.value()}</Text>;
}
