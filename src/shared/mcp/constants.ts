export const McpIpcChannel = {
  List: 'mcp:list',
  Create: 'mcp:create',
  Update: 'mcp:update',
  Delete: 'mcp:delete',
  DeleteByRegistryId: 'mcp:deleteByRegistryId',
  SetEnabled: 'mcp:setEnabled',
  SetEnabledByRegistryId: 'mcp:setEnabledByRegistryId',
  RetryLaunchResolution: 'mcp:retryLaunchResolution',
  FetchMarketplace: 'mcp:fetchMarketplace',
  ConnectQichacha: 'mcp:qichachaConnect',
  InstallDingtalk: 'mcp:dingtalkInstall',
  ConnectDingtalk: 'mcp:dingtalkConnect',
  DingtalkAuthStatus: 'mcp:dingtalkAuthStatus',
  DingtalkConnectCli: 'mcp:dingtalkConnectCli',
  ResetDingtalkAuth: 'mcp:dingtalkResetAuth',
  Changed: 'mcp:changed',
} as const;
export type McpIpcChannel = typeof McpIpcChannel[keyof typeof McpIpcChannel];

/**
 * 钉钉连接器在 MCP store 里的 registryId。
 *
 * 钉钉的「安装」只落一条**标记记录**（让它在「已安装」tab 里像普通 MCP 一样存在、
 * 可在这里连接/卸载），它真正的 MCP server 由主进程按 A 轨扫码令牌在配置同步时
 * 现算注入（resolveDingtalkMcpGatewayServer）——所以这条记录在引擎配置里必须被
 * 跳过（见 mcpRuntime.getResolvedServers），否则会多注入一条打不通的占位 server。
 */
export const DINGTALK_REGISTRY_ID = 'dingtalk';
