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
  DISABLED_FG: makeColor('gray'),
  PLACEHOLDER_FG: makeColor('gray'),
  BORDER_FG: makeColor('gray'),
} as const satisfies Record<string, Color>;
