export const MemoryErrorCode = {
  Conflict: 'MEMORY_CONFLICT',
  LockBusy: 'MEMORY_LOCK_BUSY',
  Disabled: 'MEMORY_DISABLED',
  Unauthorized: 'MEMORY_UNAUTHORIZED',
  InvalidInput: 'MEMORY_INVALID_INPUT',
  UnsafePath: 'MEMORY_UNSAFE_PATH',
  TooLarge: 'MEMORY_TOO_LARGE',
  NotFound: 'MEMORY_NOT_FOUND',
  Unavailable: 'MEMORY_UNAVAILABLE',
  Io: 'MEMORY_IO_ERROR',
} as const;

export type MemoryErrorCode = typeof MemoryErrorCode[keyof typeof MemoryErrorCode];

export const MemorySupersessionSource = {
  Agent: 'agent',
  Settings: 'settings',
} as const;

export type MemorySupersessionSource = typeof MemorySupersessionSource[keyof typeof MemorySupersessionSource];

export const MemoryWrite = {
  PluginId: 'memory-write',
  ToolName: 'memory_write',
  BridgePath: '/memory/write',
  FileName: 'MEMORY.md',
  HistoryDirectoryName: 'memory-history',
  MaxTextBytes: 16_384,
  MaxFileBytes: 4_194_304,
  LockTimeoutMs: 60_000,
} as const;

export interface MemoryWriteRequest {
  text: string;
  supersedes?: string;
  agentId: string;
  sessionKey: string;
}

export interface MemoryWriteResponse {
  success: boolean;
  entry?: {
    id: string;
    text: string;
    duplicate?: boolean;
    matchScore?: number;
    replaced?: boolean;
    replacedId?: string;
  };
  code?: MemoryErrorCode;
  error?: string;
}

export interface MemoryFailure {
  success: false;
  code: MemoryErrorCode;
  error: string;
}

export interface MemoryEditVersion {
  revision: string;
  entryRef?: number;
}
