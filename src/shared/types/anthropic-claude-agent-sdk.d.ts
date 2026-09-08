declare module '@anthropic-ai/claude-agent-sdk' {
  export type PermissionResult =
    | {
        behavior: 'allow';
        updatedInput?: Record<string, unknown>;
        updatedPermissions?: Record<string, unknown>[];
        toolUseID?: string;
      }
    | {
        behavior: 'deny';
        message: string;
        interrupt?: boolean;
        toolUseID?: string;
      };

  export type ClaudeToolResult = {
    content?: Array<{
      type?: string;
      text?: string;
      [key: string]: unknown;
    }>;
    isError?: boolean;
    [key: string]: unknown;
  };

  export type ClaudeToolHandler<TArgs = Record<string, unknown>> = (
    args: TArgs,
  ) => Promise<ClaudeToolResult> | ClaudeToolResult;

  export function tool<TArgs = Record<string, unknown>>(
    name: string,
    description: string,
    inputSchema: unknown,
    handler: ClaudeToolHandler<TArgs>,
  ): unknown;

  export function createSdkMcpServer(options: {
    name: string;
    tools: unknown[];
    [key: string]: unknown;
  }): unknown;

  export function query(input: {
    prompt: string | AsyncIterable<unknown>;
    options?: Record<string, unknown>;
    [key: string]: unknown;
  }): Promise<AsyncIterable<unknown>>;
}
