import type { McpServerCommandConfig, McpServerUrlConfig } from './models';

export declare namespace mcp {
  type CommandConfig = McpServerCommandConfig;
  type UrlConfig = McpServerUrlConfig;

  type Config = CommandConfig | UrlConfig;
}
