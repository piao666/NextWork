import {
  CommandAction,
  type CommandPayload,
  type CommandPlatform,
  CommandPlatform as CommandPlatformValues,
  type CommandReceipt,
  type ForceExitDialogEvent,
  type KickOfflineEvent,
  type KickOfflineReason,
  type RemediationScriptParams,
} from '../../../shared/commandDispatcher/constants';
import { verifyLinkSignature, verifyScriptBodySignature } from './crypto';
import { isProcessedCommand } from './idempotency';
import { reportCommandReceipt, truncateForReceipt } from './receipt';
import { runInSandbox, type SandboxRunResult } from './sandbox';

export const CommandHandleStatus = {
  Ok: 'OK',
  Duplicate: 'DUPLICATE',
  Expired: 'EXPIRED',
  BadSignature: 'BAD_SIGNATURE',
  BadScriptSignature: 'BAD_SCRIPT_SIGNATURE',
  InvalidParams: 'INVALID_PARAMS',
  SkippedPlatform: 'SKIPPED_PLATFORM',
  SkippedVersion: 'SKIPPED_VERSION',
  DialogShown: 'DIALOG_SHOWN',
  Kicked: 'KICKED',
  UnknownAction: 'UNKNOWN_ACTION',
  InternalError: 'INTERNAL_ERROR',
} as const;

export type CommandHandleStatus = typeof CommandHandleStatus[keyof typeof CommandHandleStatus];

export type CommandHandleResult = {
  status: CommandHandleStatus;
  exitCode?: number;
  costMs?: number;
};

export interface CommandDispatcherDeps {
  fetchImpl: (url: string, init: RequestInit) => Promise<Response>;
  getCommandReportUrl: () => string;
  getInstallationUuid: () => string | undefined;
  getClientVersion: () => string;
  getAuthUserId: () => string | undefined;
  getTenantId: () => string;
  getPlatformParam: () => CommandPlatform | 'linux';
  sendForceExitDialog: (event: ForceExitDialogEvent) => void;
  sendKickOffline: (event: KickOfflineEvent) => void;
  requestLogoutAndExit: () => Promise<void> | void;
  runScript?: (scriptBody: string, opts: { timeoutMs: number }) => Promise<SandboxRunResult>;
  now?: () => number;
}

/** Backend confirmed 2026-09-17: tolerate clock skew of up to 60s. */
const EXPIRY_TOLERANCE_MS = 60_000;
const MIN_TIMEOUT_SEC = 5;
const MAX_TIMEOUT_SEC = 600;
const MIN_DELAY_SEC = 5;
const MAX_DELAY_SEC = 60;
const DEFAULT_FORCE_EXIT_DELAY_SEC = 30;
const RECEIPT_ERROR_LIMIT = 512;
const COMMAND_ID_LIMIT = 128;

/**
 * v3.3/v3.4: paramsJson is the authoritative, signed param source — the
 * backend no longer sends a typed `params` field at all (@JsonIgnore). A
 * `params` key that still shows up on the wire is attacker-supplied and must
 * never reach execution; always use the parsed paramsJson value.
 */
const authoritativeParamsOf = (payload: CommandPayload): unknown =>
  JSON.parse(payload.paramsJson);

const compareVersionSegments = (a: string, b: string): number => {
  const parse = (value: string): number[] => value.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const left = parse(a);
  const right = parse(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
};

export const versionInRange = (
  currentVersion: string,
  fromVersion?: string,
  toVersion?: string,
): boolean => {
  if (fromVersion && compareVersionSegments(currentVersion, fromVersion) < 0) return false;
  if (toVersion && compareVersionSegments(currentVersion, toVersion) > 0) return false;
  return true;
};

export const platformMatches = (
  scriptPlatform: CommandPlatform,
  clientPlatform: CommandPlatform | 'linux',
): boolean =>
  scriptPlatform === CommandPlatformValues.All || scriptPlatform === clientPlatform;

const isValidCommandPayload = (payload: unknown): payload is CommandPayload => {
  if (!payload || typeof payload !== 'object') return false;
  const candidate = payload as Record<string, unknown>;
  return (
    typeof candidate.commandId === 'string' &&
    candidate.commandId.length > 0 &&
    candidate.commandId.length <= COMMAND_ID_LIMIT &&
    typeof candidate.action === 'string' &&
    typeof candidate.signature === 'string' &&
    // v3.3 §8.1 rule 2: a missing paramsJson is tampering or protocol
    // downgrade — drop the command entirely.
    typeof candidate.paramsJson === 'string' &&
    candidate.paramsJson.length > 0 &&
    typeof candidate.expiresAt === 'number' &&
    typeof candidate.issuedBy === 'string' &&
    typeof candidate.mustAck === 'boolean'
    // v3.4: no `params` requirement — the backend stopped sending it
    // (@JsonIgnore). Extra unknown keys (including a fake `params`) are
    // ignored: only the signed paramsJson is ever parsed.
  );
};

const isValidRemediationParams = (params: unknown): params is RemediationScriptParams => {
  if (!params || typeof params !== 'object') return false;
  const candidate = params as Record<string, unknown>;
  return (
    typeof candidate.code === 'string' &&
    candidate.code.length > 0 &&
    typeof candidate.scriptBody === 'string' &&
    typeof candidate.timeoutSec === 'number' &&
    candidate.timeoutSec >= MIN_TIMEOUT_SEC &&
    candidate.timeoutSec <= MAX_TIMEOUT_SEC
  );
};

export const createCommandDispatcher = (deps: CommandDispatcherDeps) => {
  const now = deps.now ?? Date.now;
  const runScript = deps.runScript ?? runInSandbox;
  let pendingForceExit: { commandId: string; mustAck: boolean } | null = null;

  const buildReceipt = (
    payload: CommandPayload,
    extra: Partial<CommandReceipt>,
  ): CommandReceipt => ({
    dispatchId: payload.commandId,
    action: payload.action,
    uuid: deps.getInstallationUuid(),
    clientVersion: deps.getClientVersion(),
    platform: deps.getPlatformParam(),
    tenantId: deps.getTenantId(),
    userId: deps.getAuthUserId(),
    success: false,
    ...extra,
  });

  const reportReceipt = async (
    payload: CommandPayload,
    extra: Partial<CommandReceipt>,
  ): Promise<void> => {
    if (!payload.mustAck) return;
    await reportCommandReceipt(buildReceipt(payload, extra), {
      fetchImpl: deps.fetchImpl,
      getCommandReportUrl: deps.getCommandReportUrl,
    });
  };

  const handleRemediationScript = async (
    payload: CommandPayload,
    params: RemediationScriptParams,
  ): Promise<CommandHandleResult> => {
    if (!platformMatches(params.platform, deps.getPlatformParam())) {
      // v3.3 §5.6: report UNDELIVERED (success: null, never false — false
      // would classify as FAILED server-side) instead of silently dropping.
      await reportReceipt(payload, {
        success: null,
        costMs: 0,
        scriptCode: params.code,
        errorMessage: `PLATFORM_MISMATCH: client=${deps.getPlatformParam()}, required=${params.platform}`,
      });
      return { status: CommandHandleStatus.SkippedPlatform };
    }

    if (!versionInRange(deps.getClientVersion(), params.fromVersion, params.toVersion)) {
      await reportReceipt(payload, {
        success: null,
        costMs: 0,
        scriptCode: params.code,
        errorMessage: `VERSION_MISMATCH: client=${deps.getClientVersion()}, range=${params.fromVersion ?? ''}~${params.toVersion ?? ''}`,
      });
      return { status: CommandHandleStatus.SkippedVersion };
    }

    if (!verifyScriptBodySignature(params)) {
      await reportReceipt(payload, {
        success: false,
        errorMessage: 'BAD_SCRIPT_SIGNATURE',
        scriptCode: params.code,
      });
      return { status: CommandHandleStatus.BadScriptSignature };
    }

    const start = now();
    const result = await runScript(params.scriptBody, {
      timeoutMs: params.timeoutSec * 1_000,
    });
    const costMs = now() - start;

    await reportReceipt(payload, {
      success: result.exitCode === 0,
      scriptCode: params.code,
      exitCode: result.exitCode,
      stdout: truncateForReceipt(result.stdout, 4_096),
      stderr: truncateForReceipt(result.stderr, 4_096),
      costMs,
      ...(result.exitCode === 0 ? {} : { errorMessage: truncateForReceipt(result.stderr || 'SCRIPT_FAILED', RECEIPT_ERROR_LIMIT) }),
    });

    return { status: CommandHandleStatus.Ok, exitCode: result.exitCode, costMs };
  };

  const handleForceExit = async (payload: CommandPayload): Promise<CommandHandleResult> => {
    const params = authoritativeParamsOf(payload) as Record<string, unknown>;
    const rawDelay = typeof params.delaySec === 'number' ? params.delaySec : DEFAULT_FORCE_EXIT_DELAY_SEC;
    const delaySec = Math.min(MAX_DELAY_SEC, Math.max(MIN_DELAY_SEC, Math.trunc(rawDelay)));
    const userMessage =
      typeof params.userMessage === 'string' && params.userMessage.trim()
        ? params.userMessage
        : '管理员已强制您退出登录';

    pendingForceExit = { commandId: payload.commandId, mustAck: payload.mustAck };
    deps.sendForceExitDialog({
      commandId: payload.commandId,
      message: userMessage,
      delaySec,
    });
    // Receipt is sent once, in confirmForceExit, after the user acknowledges
    // or the countdown ends — never before the dialog is shown.
    return { status: CommandHandleStatus.DialogShown };
  };

  const handleKickOffline = async (payload: CommandPayload): Promise<CommandHandleResult> => {
    const params = authoritativeParamsOf(payload) as Record<string, unknown>;
    const reason = (typeof params.reason === 'string' ? params.reason : '') as KickOfflineReason;
    const userMessage = typeof params.userMessage === 'string' ? params.userMessage : undefined;

    // Receipt first: once credentials are cleared the WebSocket drops, and the
    // receipt endpoint is unauthenticated so ordering is the only thing at risk.
    await reportReceipt(payload, { success: true });

    deps.sendKickOffline({
      commandId: payload.commandId,
      reason,
      ...(userMessage ? { userMessage } : {}),
    });
    return { status: CommandHandleStatus.Kicked };
  };

  const handleCommand = async (input: unknown): Promise<CommandHandleResult> => {
    if (!isValidCommandPayload(input)) {
      console.warn('[CommandDispatcher] dropped malformed command payload');
      return { status: CommandHandleStatus.InvalidParams };
    }
    const payload = input;

    if (isProcessedCommand(payload.commandId)) {
      console.debug(`[CommandDispatcher] duplicate command ignored: ${payload.commandId}`);
      return { status: CommandHandleStatus.Duplicate };
    }

    if (now() > payload.expiresAt + EXPIRY_TOLERANCE_MS) {
      await reportReceipt(payload, { success: false, errorMessage: 'EXPIRED' });
      return { status: CommandHandleStatus.Expired };
    }

    if (!verifyLinkSignature(payload)) {
      await reportReceipt(payload, { success: false, errorMessage: 'BAD_SIGNATURE' });
      return { status: CommandHandleStatus.BadSignature };
    }

    // v3.4: the wire payload carries no `params` field anymore; execution
    // reads exactly what the signed paramsJson says.
    let authoritativeParams: unknown;
    try {
      authoritativeParams = authoritativeParamsOf(payload);
    } catch {
      console.warn('[CommandDispatcher] dropped command with unparseable paramsJson');
      return { status: CommandHandleStatus.InvalidParams };
    }

    switch (payload.action) {
      case CommandAction.RemediationScript: {
        if (!isValidRemediationParams(authoritativeParams)) {
          await reportReceipt(payload, { success: false, errorMessage: 'INVALID_PARAMS' });
          return { status: CommandHandleStatus.InvalidParams };
        }
        return handleRemediationScript(payload, authoritativeParams);
      }
      case CommandAction.ForceExit:
        return handleForceExit(payload);
      case CommandAction.KickOffline:
        return handleKickOffline(payload);
      default:
        // Unknown actions are silently ignored so the server can add new ones
        // without forcing client releases (doc FAQ Q6).
        console.warn(`[CommandDispatcher] ignoring unknown action: ${String(payload.action)}`);
        return { status: CommandHandleStatus.UnknownAction };
    }
  };

  const confirmForceExit = async (commandId: unknown): Promise<{ success: boolean }> => {
    if (
      typeof commandId !== 'string' ||
      !pendingForceExit ||
      commandId !== pendingForceExit.commandId
    ) {
      console.warn('[CommandDispatcher] force-exit confirm ignored: no matching dialog');
      return { success: false };
    }

    // Exactly one success receipt per dispatch (backend confirmed); the
    // user-force-closed case is covered by the server's 30-minute timeout.
    // mustAck=false dispatches stay silent here too, matching every other path.
    if (pendingForceExit.mustAck) {
      const receipt: CommandReceipt = {
        dispatchId: commandId,
        action: CommandAction.ForceExit,
        uuid: deps.getInstallationUuid(),
        clientVersion: deps.getClientVersion(),
        platform: deps.getPlatformParam(),
        tenantId: deps.getTenantId(),
        userId: deps.getAuthUserId(),
        success: true,
      };
      await reportCommandReceipt(receipt, {
        fetchImpl: deps.fetchImpl,
        getCommandReportUrl: deps.getCommandReportUrl,
      });
    }

    pendingForceExit = null;
    await deps.requestLogoutAndExit();
    return { success: true };
  };

  return { handleCommand, confirmForceExit };
};
