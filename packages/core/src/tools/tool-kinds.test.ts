import { describe, expect, it } from 'vitest';
import { toolRegistry } from './registry';
import { delegateTask } from './tool-registry/delegate-task';

describe('built-in tool ACP kinds', () => {
  it('every built-in tool declares an explicit ACP kind', () => {
    const unnamed = toolRegistry.filter(tool => tool.acpKind === undefined);

    expect(unnamed.map(tool => tool.internalName)).toEqual([]);
  });

  it('delegate_task maps to the documented think kind', () => {
    expect(delegateTask.acpKind).toBe('think');
  });
});
