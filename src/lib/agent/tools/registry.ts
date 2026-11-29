import {
  createFile,
  delegateTask,
  promptUserOptions,
  replaceInFile,
  saveMemory,
  shell,
} from './tool-registry';
import { subAgentTools } from './sub-agent-tools';

export { subAgentTools };

export const toolRegistry = [
  delegateTask,
  promptUserOptions,
  shell,
  replaceInFile,
  createFile,
  saveMemory,
  ...subAgentTools,
];

export type ToolIdentifier = (typeof toolRegistry)[number]['internalName'];
