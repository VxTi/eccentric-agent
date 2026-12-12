import { LIST_ITEM_SELECTED_SYMBOL } from '../../constants';
import { Color } from '@eccentric-agent/common';
import { Text } from 'ink';

type TextParams = Omit<Parameters<typeof Text>[0], 'children'>;

interface PrefixSymbolProps extends TextParams {
  active?: boolean;
}

export function PrefixSymbol({ active = true, ...props }: PrefixSymbolProps) {
  const prefixSym = active ? LIST_ITEM_SELECTED_SYMBOL : ' ';

  return (
    <Text bold color={Color.FG} {...props}>
      {prefixSym}
    </Text>
  );
}
