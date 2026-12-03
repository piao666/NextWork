// Type declarations for openclaw/plugin-sdk（仅本插件用到的面）。
declare module 'openclaw/plugin-sdk' {
  export interface PluginHookBeforeToolCallEvent {
    toolName: string;
    params: Record<string, unknown>;
    toolCallId?: string;
    runId?: string;
  }

  export interface PluginHookBeforeToolCallResult {
    params?: Record<string, unknown>;
    block?: boolean;
    blockReason?: string;
  }

  export interface OpenClawPluginApi {
    pluginConfig: unknown;
    logger: {
      info: (...args: unknown[]) => void;
      warn: (...args: unknown[]) => void;
      error: (...args: unknown[]) => void;
    };
    on(
      hookName: 'before_tool_call',
      handler: (event: PluginHookBeforeToolCallEvent) => PluginHookBeforeToolCallResult | undefined | void,
    ): unknown;
  }
}
