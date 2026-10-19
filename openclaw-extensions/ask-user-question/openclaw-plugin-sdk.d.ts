// Type declarations for openclaw/plugin-sdk
declare module 'openclaw/plugin-sdk' {
  export interface ToolContext {
    sessionKey?: string;
  }

  export interface OpenClawPluginApi {
    pluginConfig: unknown;
    logger: {
      info: (...args: unknown[]) => void;
      warn: (...args: unknown[]) => void;
      error: (...args: unknown[]) => void;
    };
    registerTool: (tool: unknown) => void;
  }
}
