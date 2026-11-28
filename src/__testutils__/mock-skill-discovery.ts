import { vi, type Mock } from 'vitest';

export const discoverSkillFilesMock: Mock = vi.fn();

/** The module shape handed to `vi.mock('.../skills/discovery', ...)`. */
export function mockSkillDiscoveryModule() {
  return { discoverSkillFiles: discoverSkillFilesMock };
}
