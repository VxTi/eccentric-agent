import {
  findFile,
  findInFile,
  grep,
  readFile,
} from './tool-registry/file-system';
import {
  callMcpTool,
  discoverMcpTool,
  listMcpTools,
} from './tool-registry/mcp';
import { createTaskList, updateTaskList } from './tool-registry/tasks';
import { getUserLocation } from './tool-registry/get-user-location';
import { getUserTime } from './tool-registry/get-user-time';
import { useSkill } from './tool-registry/skill';
import { webFetch } from './tool-registry/web-fetch';
import { webSearch } from './tool-registry/web-search';

export const subAgentTools = [
  findFile,
  findInFile,
  grep,
  readFile,
  webSearch,
  webFetch,
  getUserTime,
  getUserLocation,
  createTaskList,
  updateTaskList,
  discoverMcpTool,
  listMcpTools,
  callMcpTool,
  useSkill,
];
