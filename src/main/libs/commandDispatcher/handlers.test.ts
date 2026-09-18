import { beforeEach, describe, expect, test, vi } from 'vitest';

import {
  CommandAction,
  type CommandPayload,
  CommandPlatform,
  type ForceExitDialogEvent,
  type KickOfflineEvent,
  type RemediationScriptParams,
} from '../../../shared/commandDispatcher/constants';
import { computeLinkSignature, computeScriptBodySignature } from './crypto';
import { type CommandDispatcherDeps,createCommandDispatcher, versionInRange } from './handlers';
import { clearProcessedCommands } from './idempotency';

const NOW = 1_700_000_000_000;

const buildDeps = (): {
  deps: CommandDispatcherDeps;
  fetchImpl: ReturnType<typeof vi.fn>;
  sendForceExitDialog: ReturnType<typeof vi.fn>;
  sendKickOffline: ReturnType<typeof vi.fn>;
  requestLogoutAndExit: ReturnType<typeof vi.fn>;
  runScript: ReturnType<typeof vi.fn>;
} => {
  const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
  const sendForceExitDialog = vi.fn();
  const sendKickOffline = vi.fn();
  const requestLogoutAndExit = vi.fn(async () => {});
  const runScript = vi.fn(async () => ({
    exitCode: 0,
    stdout: 'ok',
    stderr: '',
    timedOut: false,
  }));

  const deps: CommandDispatcherDeps = {
    fetchImpl,
    getCommandReportUrl: () => 'https://example.test/api/command/report',
    getInstallationUuid: () => 'uuid-1',
    getClientVersion: () => '0.3.1',
    getAuthUserId: () => 'user-1',
    getTenantId: () => '1',
    getPlatformParam: () => CommandPlatform.Windows,
    sendForceExitDialog,
    sendKickOffline,
    requestLogoutAndExit,
    runScript,
    now: () => NOW,
  };
  return { deps, fetchImpl, sendForceExitDialog, sendKickOffline, requestLogoutAndExit, runScript };
};

const buildSignedPayload = (
  overrides: { params: Record<string, unknown> } & Partial<CommandPayload>,
): CommandPayload => {
  const { params: paramsRecord, ...rest } = overrides;
  const payload: CommandPayload = {
    commandId: 'cmd-1',
    action: CommandAction.RemediationScript,
    signature: '',
    expiresAt: NOW + 600_000,
    issuedBy: 'admin',
    mustAck: true,
    ...rest,
    // v3.3/v3.4: simulate the server-side authoritative serialization the
    // signature is computed over. The wire payload itself carries no `params`
    // field (v3.4 @JsonIgnore).
    paramsJson: JSON.stringify(paramsRecord),
  };
  payload.signature = computeLinkSignature(payload);
  return payload;
};

const buildSignedScriptParams = (
  overrides: Partial<RemediationScriptParams> = {},
): RemediationScriptParams => {
  const params: RemediationScriptParams = {
    code: 'FIX-001',
    platform: CommandPlatform.Windows,
    scriptBody: 'Write-Output ok',
    scriptBodySignature: '',
    timeoutSec: 30,
    ...overrides,
  };
  params.scriptBodySignature = computeScriptBodySignature(params);
  return params;
};

const receiptBodies = (fetchImpl: ReturnType<typeof vi.fn>): Record<string, unknown>[] =>
  fetchImpl.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string));

beforeEach(() => {
  clearProcessedCommands();
});

describe('versionInRange', () => {
  test('compares dotted numeric segments, not lexicographically', () => {
    expect(versionInRange('0.10.0', '0.3.1')).toBe(true);
    expect(versionInRange('0.3.1', '0.10.0')).toBe(false);
  });

  test('open bounds mean unlimited', () => {
    expect(versionInRange('0.3.1', undefined, undefined)).toBe(true);
    expect(versionInRange('0.3.1', '0.3.0', '0.4.0')).toBe(true);
    expect(versionInRange('0.4.1', '0.3.0', '0.4.0')).toBe(false);
  });
});

describe('handleCommand', () => {
  test('drops malformed payloads without a receipt', async () => {
    const { deps, fetchImpl } = buildDeps();
    const dispatcher = createCommandDispatcher(deps);

    expect(await dispatcher.handleCommand('not-an-object')).toMatchObject({ status: 'INVALID_PARAMS' });
    expect(await dispatcher.handleCommand({ commandId: 'x' })).toMatchObject({ status: 'INVALID_PARAMS' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('returns DUPLICATE for a repeated commandId and skips work', async () => {
    const { deps, fetchImpl, runScript } = buildDeps();
    const dispatcher = createCommandDispatcher(deps);
    const payload = buildSignedPayload({ params: { ...buildSignedScriptParams() } });

    await dispatcher.handleCommand(payload);
    runScript.mockClear();
    fetchImpl.mockClear();

    expect(await dispatcher.handleCommand(payload)).toMatchObject({ status: 'DUPLICATE' });
    expect(runScript).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('reports EXPIRED past the 60s tolerance window', async () => {
    const { deps, fetchImpl } = buildDeps();
    const dispatcher = createCommandDispatcher(deps);
    const payload = buildSignedPayload({
      params: { ...buildSignedScriptParams() },
      expiresAt: NOW - 60_001,
    });

    expect(await dispatcher.handleCommand(payload)).toMatchObject({ status: 'EXPIRED' });
    const [receipt] = receiptBodies(fetchImpl);
    expect(receipt.success).toBe(false);
    expect(receipt.errorMessage).toBe('EXPIRED');
  });

  test('reports BAD_SIGNATURE for a tampered link signature', async () => {
    const { deps, fetchImpl } = buildDeps();
    const dispatcher = createCommandDispatcher(deps);
    const payload = buildSignedPayload({ params: { ...buildSignedScriptParams() } });
    payload.issuedBy = 'attacker';

    expect(await dispatcher.handleCommand(payload)).toMatchObject({ status: 'BAD_SIGNATURE' });
    expect(receiptBodies(fetchImpl)[0]).toMatchObject({ success: false, errorMessage: 'BAD_SIGNATURE' });
  });

  test('reports UNDELIVERED (success:null) for platform mismatch (v3.3 §5.6)', async () => {
    const { deps, fetchImpl, runScript } = buildDeps();
    const dispatcher = createCommandDispatcher(deps);
    const payload = buildSignedPayload({
      params: { ...buildSignedScriptParams({ platform: CommandPlatform.Mac }) },
    });

    expect(await dispatcher.handleCommand(payload)).toMatchObject({ status: 'SKIPPED_PLATFORM' });
    expect(runScript).not.toHaveBeenCalled();
    const [receipt] = receiptBodies(fetchImpl);
    expect(receipt.success).toBe(null);
    expect(receipt.errorMessage).toBe('PLATFORM_MISMATCH: client=windows, required=mac');
    expect(receipt.scriptCode).toBe('FIX-001');
    expect(receipt.costMs).toBe(0);
  });

  test('reports UNDELIVERED (success:null) for version mismatch (v3.3 §5.6)', async () => {
    const { deps, fetchImpl, runScript } = buildDeps();
    const dispatcher = createCommandDispatcher(deps);
    const payload = buildSignedPayload({
      params: { ...buildSignedScriptParams({ toVersion: '0.3.0' }) },
    });

    expect(await dispatcher.handleCommand(payload)).toMatchObject({ status: 'SKIPPED_VERSION' });
    expect(runScript).not.toHaveBeenCalled();
    const [receipt] = receiptBodies(fetchImpl);
    expect(receipt.success).toBe(null);
    expect(receipt.errorMessage).toBe('VERSION_MISMATCH: client=0.3.1, range=~0.3.0');
  });

  test('reports BAD_SCRIPT_SIGNATURE for a tampered script body', async () => {
    const { deps, fetchImpl, runScript } = buildDeps();
    const dispatcher = createCommandDispatcher(deps);
    const params = buildSignedScriptParams();
    params.scriptBody = 'Remove-Item C:\\ -Recurse';
    const payload = buildSignedPayload({ params: { ...params } });

    expect(await dispatcher.handleCommand(payload)).toMatchObject({ status: 'BAD_SCRIPT_SIGNATURE' });
    expect(runScript).not.toHaveBeenCalled();
    expect(receiptBodies(fetchImpl)[0]).toMatchObject({
      success: false,
      errorMessage: 'BAD_SCRIPT_SIGNATURE',
      scriptCode: 'FIX-001',
    });
  });

  test('runs the script and reports a success receipt with outputs', async () => {
    const { deps, fetchImpl, runScript } = buildDeps();
    const dispatcher = createCommandDispatcher(deps);
    runScript.mockResolvedValueOnce({
      exitCode: 0,
      stdout: 'fixed',
      stderr: '',
      timedOut: false,
    });
    const payload = buildSignedPayload({ params: { ...buildSignedScriptParams() } });

    const result = await dispatcher.handleCommand(payload);

    expect(result).toMatchObject({ status: 'OK', exitCode: 0 });
    expect(runScript).toHaveBeenCalledWith('Write-Output ok', { timeoutMs: 30_000 });
    const [receipt] = receiptBodies(fetchImpl);
    expect(receipt).toMatchObject({
      dispatchId: 'cmd-1',
      success: true,
      scriptCode: 'FIX-001',
      exitCode: 0,
      stdout: 'fixed',
      uuid: 'uuid-1',
      clientVersion: '0.3.1',
      userId: 'user-1',
      tenantId: '1',
      platform: 'windows',
    });
  });

  test('reports a failure receipt when the script exits non-zero', async () => {
    const { deps, fetchImpl, runScript } = buildDeps();
    const dispatcher = createCommandDispatcher(deps);
    runScript.mockResolvedValueOnce({
      exitCode: 1,
      stdout: '',
      stderr: 'boom',
      timedOut: false,
    });
    const payload = buildSignedPayload({ params: { ...buildSignedScriptParams() } });

    const result = await dispatcher.handleCommand(payload);

    expect(result).toMatchObject({ status: 'OK', exitCode: 1 });
    const [receipt] = receiptBodies(fetchImpl);
    expect(receipt.success).toBe(false);
    expect(receipt.stderr).toBe('boom');
    expect(receipt.errorMessage).toBe('boom');
  });

  test('reports INVALID_PARAMS for out-of-range timeoutSec', async () => {
    const { deps, fetchImpl, runScript } = buildDeps();
    const dispatcher = createCommandDispatcher(deps);
    const params = buildSignedScriptParams({ timeoutSec: 601 });
    const payload = buildSignedPayload({ params: { ...params } });

    expect(await dispatcher.handleCommand(payload)).toMatchObject({ status: 'INVALID_PARAMS' });
    expect(runScript).not.toHaveBeenCalled();
    expect(receiptBodies(fetchImpl)[0]).toMatchObject({ errorMessage: 'INVALID_PARAMS' });
  });

  test('mustAck=false suppresses every receipt but still executes', async () => {
    const { deps, fetchImpl, runScript } = buildDeps();
    const dispatcher = createCommandDispatcher(deps);
    const payload = buildSignedPayload({
      params: { ...buildSignedScriptParams() },
      mustAck: false,
    });

    const result = await dispatcher.handleCommand(payload);

    expect(result.status).toBe('OK');
    expect(runScript).toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('ignores an injected params field; execution follows paramsJson (v3.4 authoritative source)', async () => {
    const { deps, runScript } = buildDeps();
    const dispatcher = createCommandDispatcher(deps);
    const payload = buildSignedPayload({ params: { ...buildSignedScriptParams() } });

    // v3.4 no longer issues `params` (@JsonIgnore). A forged extra key with a
    // malicious script body must not reach execution — only the signed
    // paramsJson does.
    const tampered = {
      ...payload,
      params: { ...JSON.parse(payload.paramsJson), scriptBody: 'Write-Output evil' },
    } as CommandPayload;
    const result = await dispatcher.handleCommand(tampered);

    expect(result.status).toBe('OK');
    expect(runScript).toHaveBeenCalledWith('Write-Output ok', { timeoutMs: 30_000 });
  });

  test('drops a payload without paramsJson (v3.3 §8.1 rule 2: tampering or protocol downgrade)', async () => {
    const { deps, fetchImpl, runScript } = buildDeps();
    const dispatcher = createCommandDispatcher(deps);
    const payload = buildSignedPayload({ params: { ...buildSignedScriptParams() } });
    const { paramsJson: _dropped, ...withoutParamsJson } = payload;

    expect(await dispatcher.handleCommand(withoutParamsJson)).toMatchObject({ status: 'INVALID_PARAMS' });
    expect(runScript).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('ignores unknown actions after signature verification', async () => {
    const { deps, fetchImpl } = buildDeps();
    const dispatcher = createCommandDispatcher(deps);
    const payload = buildSignedPayload({
      action: 'SOME_FUTURE_ACTION' as CommandAction,
      params: { anything: true },
    });

    expect(await dispatcher.handleCommand(payload)).toMatchObject({ status: 'UNKNOWN_ACTION' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('FORCE_EXIT flow', () => {
  test('shows the dialog without an early receipt', async () => {
    const { deps, fetchImpl, sendForceExitDialog } = buildDeps();
    const dispatcher = createCommandDispatcher(deps);
    const payload = buildSignedPayload({
      action: CommandAction.ForceExit,
      params: { delaySec: 10, userMessage: '请立即退出' },
    });

    expect(await dispatcher.handleCommand(payload)).toMatchObject({ status: 'DIALOG_SHOWN' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(sendForceExitDialog).toHaveBeenCalledWith({
      commandId: 'cmd-1',
      message: '请立即退出',
      delaySec: 10,
    } satisfies ForceExitDialogEvent);
  });

  test('clamps the delay and defaults the message', async () => {
    const { deps, sendForceExitDialog } = buildDeps();
    const dispatcher = createCommandDispatcher(deps);
    const payload = buildSignedPayload({
      action: CommandAction.ForceExit,
      params: { delaySec: 999 },
    });

    await dispatcher.handleCommand(payload);

    expect(sendForceExitDialog).toHaveBeenCalledWith({
      commandId: 'cmd-1',
      message: '管理员已强制您退出登录',
      delaySec: 60,
    });
  });

  test('confirmForceExit sends exactly one success receipt then exits', async () => {
    const { deps, fetchImpl, requestLogoutAndExit } = buildDeps();
    const dispatcher = createCommandDispatcher(deps);
    const payload = buildSignedPayload({
      action: CommandAction.ForceExit,
      params: { delaySec: 10 },
    });

    await dispatcher.handleCommand(payload);
    const confirm = await dispatcher.confirmForceExit('cmd-1');

    expect(confirm).toEqual({ success: true });
    expect(requestLogoutAndExit).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(receiptBodies(fetchImpl)[0]).toMatchObject({
      dispatchId: 'cmd-1',
      action: 'FORCE_EXIT',
      success: true,
    });
  });

  test('confirmForceExit rejects unknown or stale commandIds without exiting', async () => {
    const { deps, fetchImpl, requestLogoutAndExit } = buildDeps();
    const dispatcher = createCommandDispatcher(deps);
    const payload = buildSignedPayload({
      action: CommandAction.ForceExit,
      params: { delaySec: 10 },
    });
    await dispatcher.handleCommand(payload);

    expect(await dispatcher.confirmForceExit('other-command')).toEqual({ success: false });
    expect(await dispatcher.confirmForceExit(123)).toEqual({ success: false });
    expect(requestLogoutAndExit).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('mustAck=false keeps the confirm silent but still exits', async () => {
    const { deps, fetchImpl, requestLogoutAndExit } = buildDeps();
    const dispatcher = createCommandDispatcher(deps);
    const payload = buildSignedPayload({
      action: CommandAction.ForceExit,
      params: { delaySec: 10 },
      mustAck: false,
    });

    await dispatcher.handleCommand(payload);
    const confirm = await dispatcher.confirmForceExit('cmd-1');

    expect(confirm).toEqual({ success: true });
    expect(requestLogoutAndExit).toHaveBeenCalledTimes(1);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('KICK_OFFLINE flow', () => {
  test('reports the receipt first, then notifies the renderer', async () => {
    const { deps, fetchImpl, sendKickOffline } = buildDeps();
    const dispatcher = createCommandDispatcher(deps);
    const payload = buildSignedPayload({
      action: CommandAction.KickOffline,
      params: { reason: 'ADMIN_ACTION' },
    });

    expect(await dispatcher.handleCommand(payload)).toMatchObject({ status: 'KICKED' });
    expect(sendKickOffline).toHaveBeenCalledWith({
      commandId: 'cmd-1',
      reason: 'ADMIN_ACTION',
    } satisfies KickOfflineEvent);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(receiptBodies(fetchImpl)[0]).toMatchObject({ success: true });
  });
});
