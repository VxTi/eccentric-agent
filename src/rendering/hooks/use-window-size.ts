import { useWindowSize } from 'ink';

interface Dimensions {
  width: number;
  height: number;
}

type DimensionConformity = Record<keyof Dimensions, boolean>;

/**
 * Whether the terminal is large enough for a given minimum size. `columns`
 * bounds the width and `rows` the height; an omitted bound is always met.
 */
export function useMinSize({
  width,
  height,
}: Partial<Dimensions>): DimensionConformity {
  const { columns: windowColumns, rows: windowRows } = useWindowSize();

  return {
    width: windowColumns >= (width ?? 0),
    height: windowRows >= (height ?? 0),
  };
}
