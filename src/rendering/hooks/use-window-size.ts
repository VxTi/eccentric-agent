import { useWindowSize as __useWindowSize } from 'ink';

interface Dimensions {
  width: number;
  height: number;
}

type DimensionConformity = Record<keyof Dimensions, boolean>;

export function useWindowSize(): Dimensions {
  const { rows, columns } = __useWindowSize();

  return { width: rows, height: columns };
}

/**
 * Whether the terminal is large enough for a given minimum size. `columns`
 * bounds the width and `rows` the height; an omitted bound is always met.
 */
export function useMinSize({
  width,
  height,
}: Partial<Dimensions>): DimensionConformity {
  const { width: windowColumns, height: windowRows } = useWindowSize();

  return {
    width: windowColumns >= (width ?? 0),
    height: windowRows >= (height ?? 0),
  };
}

export function useMaxSize(params: Partial<Dimensions>): DimensionConformity {
  const conforms = useMinSize(params);

  return {
    width: !conforms.width,
    height: !conforms.height,
  };
}
