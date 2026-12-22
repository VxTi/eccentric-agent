export interface GlideOptions {
  approachFraction: number;
  snapDistance: number;
}

export interface Glider {
  readonly current: number;
  readonly target: number;
  glideTo(next: number): void;
  snapTo(next: number): void;
  advance(): void;
  hasArrived(): boolean;
}

export function createGlider(options: GlideOptions): Glider {
  let current = 0;
  let target = 0;

  return {
    get current(): number {
      return current;
    },
    get target(): number {
      return target;
    },
    glideTo(next: number): void {
      target = next;
    },
    snapTo(next: number): void {
      current = next;
      target = next;
    },
    advance(): void {
      const remaining = target - current;
      if (Math.abs(remaining) <= options.snapDistance) {
        current = target;
        return;
      }
      current += remaining * options.approachFraction;
    },
    hasArrived(): boolean {
      return current === target;
    },
  };
}
