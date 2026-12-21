import { Color } from '@eccentric-agent/utils';
import chalk from 'chalk';
import { Box, Text } from 'ink';

import { useMinSize } from '../hooks';

// Widest visible line of the large banner.
const WIDE_BANNER_MIN_WIDTH_COLS = 83;

const blue = chalk.blueBright;
const cyan = chalk.hex(Color.PRIMARY_FG);

export function WelcomingText() {
  const { width: fitsWideBanner } = useMinSize({
    width: WIDE_BANNER_MIN_WIDTH_COLS,
  });
  return fitsWideBanner ? <WelcomingTextLarge /> : <WelcomingTextSmall />;
}

function WelcomingTextLarge() {
  return (
    <Box paddingTop={1} paddingBottom={8} justifyContent="center" width="100%">
      <Text color="blue" bold>{`
                                                  ${blue('█████')}             ${blue('█████')}
 ${blue('▄▄█▀███▄')}  ${blue('▄▄▄▄████')}  ${blue('▄▄▄▄████')}  ${blue('▄▄█▀███▄')} ${blue('█')}${cyan('█')}${blue('██▀███▄')} ${blue('█')}${cyan('█')}${blue('███▀▀')}  ${blue('▄▄█')} ${blue('▄██▄')} ${blue('█')}${cyan('█')}${blue('███')}  ${blue('▄▄▄▄████')}
${blue('█')}${cyan('█')}${blue('██')} ${blue('████')} ${blue('█')}${cyan('█')}${blue('██')} ${blue('▀▀▀▀')} ${blue('█')}${cyan('█')}${blue('██')} ${blue('▀▀▀▀')} ${blue('█')}${cyan('█')}${blue('██')} ${blue('████')} ${blue('█')}${cyan('█')}${blue('██')} ${blue('████')} ${blue('█')}${cyan('█')}${blue('███')}   ${blue('█')}${cyan('█')}${blue('██')} ${blue('████')} ${blue('█')}${cyan('█')}${blue('███')} ${blue('█')}${cyan('█')}${blue('██')} ${blue('▀▀▀▀')}
${blue('█')}${cyan('█')}${blue('██▀▀▀▀')}  ${blue('█')}${cyan('█')}${blue('██')}      ${blue('█')}${cyan('█')}${blue('██')}      ${blue('█')}${cyan('█')}${blue('██▀▀▀▀')}  ${blue('█')}${cyan('█')}${blue('██')} ${blue('████')} ${blue('█████')}   ${blue('█')}${cyan('█')}${blue('██▀███▀')} ${blue('▀▀▀▀▀')} ${blue('█')}${cyan('█')}${blue('██')}
${blue('▀███▄████')} ${blue('████▄████')} ${blue('████▄████')} ${blue('▀███▄████')} ${blue('████')} ${blue('████')} ${blue('▀████▄█')} ${blue('████')}      ${blue('█████')} ${blue('████▄████')}
`}</Text>
    </Box>
  );
}

function WelcomingTextSmall() {
  return (
    <Box paddingTop={1} paddingBottom={4} justifyContent="center" width="100%">
      <Text color="blue" bold>{`
 ${blue('▄▄▄')}  ${blue('▄▄▄▄')} ${blue('▄▄▄▄')}  ${blue('▄▄▄')}  ${blue('▄▄▄▄')}  ${blue('█')}${cyan('█')}${blue('▄▄')} ${blue('▄▄ ▄')} ${blue('█')}${cyan('█')} ${blue('▄▄▄▄')}
${blue('█')}${cyan('█')}${blue('▄▄█')} ${blue('█')}${cyan('█')}   ${blue('█')}${cyan('█')}   ${blue('█')}${cyan('█')}${blue('▄▄█')} ${blue('█')}${cyan('█')} ${blue('██')} ${blue('█')}${cyan('█')}   ${blue('█')}${cyan('█')}${blue('▀▀')} ${blue('█')}${cyan('█')} ${blue('█')}${cyan('█')}
${blue('▀█▄▄▄')} ${blue('██▄▄')} ${blue('██▄▄')} ${blue('▀█▄▄▄')} ${blue('██ ██')} ${blue('▀█▄▄')} ${blue('██')}   ${blue('▄▄')} ${blue('██▄▄')}
`}</Text>
    </Box>
  );
}
