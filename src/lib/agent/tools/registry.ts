import {
  createFile,
  delegateTask,
  promptUserOptions,
  replaceInFile,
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
  ...subAgentTools,
];

export type ToolIdentifier = (typeof toolRegistry)[number]['internalName'];
