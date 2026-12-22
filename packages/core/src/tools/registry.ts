import {
  createFile,
  delegateTask,
  lsp,
  promptUserOptions,
  replaceInFile,
  saveMemory,
  screenCapture,
  shell,
} from './tool-registry';
import { subAgentTools } from './sub-agent-tools';

export { subAgentTools };

export const toolRegistry = [
  delegateTask,
  lsp,
  promptUserOptions,
  shell,
  replaceInFile,
  createFile,
  saveMemory,
  screenCapture,
  ...subAgentTools,
];

export type InternalToolName = (typeof toolRegistry)[number]['internalName'];
