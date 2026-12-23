import chalk from 'chalk';

export type Color = string & { readonly __tag: unique symbol };

function makeColor(input: string): Color {
  return input as Color;
}

export const Color = {
  BG: makeColor('#000000'),
  FG: makeColor('white'),
  DANGER_FG: makeColor('#FFA500'),
  SUCCESS_FG: makeColor('green'),
  ERROR_FG: makeColor('red'),
  HOVER_BG: makeColor('#222222'),
  PRIMARY_FG: makeColor('#A5D6FF'),
  PRIMARY_BG: makeColor('#102A43'),
  DISABLED_FG: makeColor('gray'),
  PLACEHOLDER_FG: makeColor('gray'),
  BORDER_FG: makeColor('gray'),
} as const satisfies Record<string, Color>;

export const DiffSummaryColors = {
  GIT_DIFF_ADDED: chalk.bgRgb(24, 50, 37).rgb(63, 185, 80),
  GIT_DIFF_REMOVED: chalk.bgRgb(50, 24, 24).rgb(255, 0, 0),
};
