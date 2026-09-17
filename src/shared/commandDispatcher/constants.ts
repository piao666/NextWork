export const CommandDispatcherIpcChannel = {
  AckRendererReady: 'commandDispatcher:ackRendererReady',
  ConfirmForceExit: 'commandDispatcher:confirmForceExit',
  ForceExitDialog: 'commandDispatcher:forceExitDialog',
  HandleCommand: 'commandDispatcher:handleCommand',
  KickOffline: 'commandDispatcher:kickOffline',
} as const;

export type CommandDispatcherIpcChannel =
  typeof CommandDispatcherIpcChannel[keyof typeof CommandDispatcherIpcChannel];

export const CommandAction = {
  ForceExit: 'FORCE_EXIT',
  KickOffline: 'KICK_OFFLINE',
  RemediationScript: 'REMEDIATION_SCRIPT',
} as const;

export type CommandAction = typeof CommandAction[keyof typeof CommandAction];

export const CommandPlatform = {
  All: 'all',
  Mac: 'mac',
  Windows: 'windows',
} as const;

export type CommandPlatform = typeof CommandPlatform[keyof typeof CommandPlatform];

export const KickOfflineReason = {
  AdminAction: 'ADMIN_ACTION',
  ComplianceViolation: 'COMPLIANCE_VIOLATION',
  LicenseExpired: 'LICENSE_EXPIRED',
  NewDeviceLogin: 'NEW_DEVICE_LOGIN',
} as const;

export type KickOfflineReason = typeof KickOfflineReason[keyof typeof KickOfflineReason];

export interface CommandPayload<T = unknown> {
  commandId: string;
  action: CommandAction;
  params: T;
  signature: string;
  expiresAt: number;
  issuedBy: string;
  mustAck: boolean;
}

export interface RemediationScriptParams {
  scriptId?: number;
  code: string;
  platform: CommandPlatform;
  fromVersion?: string;
  toVersion?: string;
  scriptBody: string;
  signature: string;
  timeoutSec: number;
}

export interface ForceExitParams {
  delaySec: number;
  userMessage?: string;
  /** Deprecated by the backend: CommandPayload.mustAck is the single source of truth. */
  requireAck?: boolean;
}

export interface KickOfflineParams {
  reason: KickOfflineReason;
  userMessage?: string;
}

export interface CommandReceipt {
  dispatchId: string;
  action: CommandAction;
  scriptCode?: string;
  uuid?: string;
  clientVersion?: string;
  platform?: string;
  tenantId?: string;
  userId?: string;
  success: boolean;
  exitCode?: number;
  costMs?: number;
  stdout?: string;
  stderr?: string;
  errorMessage?: string;
}

export interface ForceExitDialogEvent {
  commandId: string;
  message: string;
  delaySec: number;
}

export interface KickOfflineEvent {
  commandId: string;
  reason: KickOfflineReason;
  userMessage?: string;
}
