import chalk from 'chalk';
import { Box, Text } from 'ink';

import { useMinSize } from '../hooks';

// Widest visible line of the large banner.
const WIDE_BANNER_MIN_WIDTH_COLS = 83;

export function WelcomingText() {
  const { width: fitsWideBanner } = useMinSize({
    width: WIDE_BANNER_MIN_WIDTH_COLS,
  });
  return fitsWideBanner ? <WelcomingTextLarge /> : <WelcomingTextSmall />;
}

function WelcomingTextLarge() {
  const b = chalk.blueBright;
  const c = chalk.cyan;
  return (
    <Box paddingTop={1} paddingBottom={8} justifyContent="center" width="100%">
      <Text color="blue" bold>{`
                                                  ${b('█████')}             ${b('█████')}
 ${b('▄▄█▀███▄')}  ${b('▄▄▄▄████')}  ${b('▄▄▄▄████')}  ${b('▄▄█▀███▄')} ${b('█')}${c('█')}${b('██▀███▄')} ${b('█')}${c('█')}${b('███▀▀')}  ${b('▄▄█')} ${b('▄██▄')} ${b('█')}${c('█')}${b('███')}  ${b('▄▄▄▄████')}
${b('█')}${c('█')}${b('██')} ${b('████')} ${b('█')}${c('█')}${b('██')} ${b('▀▀▀▀')} ${b('█')}${c('█')}${b('██')} ${b('▀▀▀▀')} ${b('█')}${c('█')}${b('██')} ${b('████')} ${b('█')}${c('█')}${b('██')} ${b('████')} ${b('█')}${c('█')}${b('███')}   ${b('█')}${c('█')}${b('██')} ${b('████')} ${b('█')}${c('█')}${b('███')} ${b('█')}${c('█')}${b('██')} ${b('▀▀▀▀')}
${b('█')}${c('█')}${b('██▀▀▀▀')}  ${b('█')}${c('█')}${b('██')}      ${b('█')}${c('█')}${b('██')}      ${b('█')}${c('█')}${b('██▀▀▀▀')}  ${b('█')}${c('█')}${b('██')} ${b('████')} ${b('█████')}   ${b('█')}${c('█')}${b('██▀███▀')} ${b('▀▀▀▀▀')} ${b('█')}${c('█')}${b('██')}
${b('▀███▄████')} ${b('████▄████')} ${b('████▄████')} ${b('▀███▄████')} ${b('████')} ${b('████')} ${b('▀████▄█')} ${b('████')}      ${b('█████')} ${b('████▄████')}
`}</Text>
    </Box>
  );
}

function WelcomingTextSmall() {
  const b = chalk.blueBright;
  const c = chalk.cyan;
  return (
    <Box paddingTop={1} paddingBottom={4} justifyContent="center" width="100%">
      <Text color="blue" bold>{`
 ${b('▄▄▄')}  ${b('▄▄▄▄')} ${b('▄▄▄▄')}  ${b('▄▄▄')}  ${b('▄▄▄▄')}  ${b('█')}${c('█')}${b('▄▄')} ${b('▄▄ ▄')} ${b('█')}${c('█')} ${b('▄▄▄▄')}
${b('█')}${c('█')}${b('▄▄█')} ${b('█')}${c('█')}   ${b('█')}${c('█')}   ${b('█')}${c('█')}${b('▄▄█')} ${b('█')}${c('█')} ${b('██')} ${b('█')}${c('█')}   ${b('█')}${c('█')}${b('▀▀')} ${b('█')}${c('█')} ${b('█')}${c('█')}
${b('▀█▄▄▄')} ${b('██▄▄')} ${b('██▄▄')} ${b('▀█▄▄▄')} ${b('██ ██')} ${b('▀█▄▄')} ${b('██')}   ${b('▄▄')} ${b('██▄▄')}
`}</Text>
    </Box>
  );
}
