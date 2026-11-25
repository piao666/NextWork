// Type declarations for openclaw/plugin-sdk
declare module 'openclaw/plugin-sdk' {
  export interface OpenClawPluginToolContext {
    config?: unknown;
    runtimeConfig?: unknown;
    getRuntimeConfig?: () => unknown;
    workspaceDir?: string;
    agentId?: string;
    sessionKey?: string;
  }

  export interface OpenClawPluginApi {
    pluginConfig: unknown;
    /** 启动时快照；长期存活的工具应优先用 runtime.config.current()。 */
    config?: unknown;
    runtime: {
      config: {
        current: () => unknown;
      };
    };
    logger: {
      info: (...args: unknown[]) => void;
      warn: (...args: unknown[]) => void;
      error: (...args: unknown[]) => void;
    };
    registerTool: (tool: unknown) => void;
    /** 注册 typed hook（before_tool_call 等由 typed hook runner 调度）。 */
    on: (hookName: string, handler: unknown, opts?: unknown) => void;
  }
}

declare module 'openclaw/plugin-sdk/agent-scope-runtime' {
  export function resolveSessionAgentIdsStrict(params: {
    sessionKey?: string;
    config?: unknown;
    agentId?: string;
  }): { defaultAgentId: string; sessionAgentId: string };
  export function resolveAgentWorkspaceDir(cfg: unknown, agentId: string): string;
}
