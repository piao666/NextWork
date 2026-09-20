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

/**
 * v3.4: the backend stopped sending the typed `params` field (@JsonIgnore).
 * The wire payload carries params only as `paramsJson`; never read (or send)
 * a `params` field — treat one as attacker-supplied garbage.
 */
export interface CommandPayload {
  commandId: string;
  action: CommandAction;
  /**
   * Server-authoritative serialized params (CLIENT_GUIDE.md v3.3 §4.2, v3.4
   * pass-through of admin input): the link signature is computed over this
   * exact string. Clients must never re-serialize params themselves; a
   * missing value is tampering or protocol downgrade and must be dropped.
   */
  paramsJson: string;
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
  /**
   * Script-content signature (CLIENT_GUIDE v3.4 round 4): written into
   * paramsJson by the server directly — read this field and compare, no
   * extra API call. Guards against scriptBody tampering in the DB.
   */
  scriptBodySignature: string;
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
  /** v3.3 §5.6/§10 Q10: null (never false) marks UNDELIVERED — the server
   * classifies PLATFORM_MISMATCH / VERSION_MISMATCH receipts as undelivered,
   * not failed. */
  success: boolean | null;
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
