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

export const MemoryWrite = {
  PluginId: 'memory-write',
  ToolName: 'memory_write',
  BridgePath: '/memory/write',
  FileName: 'MEMORY.md',
  CronTrigger: 'cron',
  MaxTextCharacters: 500,
  MaxRequestBodyBytes: 16_384,
  MaxFileBytes: 4_194_304,
  LockTimeoutMs: 60_000,
} as const;

export interface MemoryWriteRequest {
  text: string;
  agentId: string;
  sessionKey: string;
  trigger?: string;
}

export interface MemoryWriteResponse {
  success: boolean;
  entry?: { id: string; text: string; duplicate?: boolean; matchScore?: number };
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
