import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  type LegacySessionMigrationRunner,
  listLegacySessionStorePaths,
  migrateLegacySessionStorageWithDoctor,
} from './openclawSessionLegacyMigration';

let tempDir = '';
let stateDir = '';
let runtimeRoot = '';
let configPath = '';

function writeFile(filePath: string, content = '{}\n'): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

describe('openclawSessionLegacyMigration', () => {
  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-openclaw-session-migration-'));
    stateDir = path.join(tempDir, 'openclaw', 'state');
    runtimeRoot = path.join(tempDir, 'runtime');
    configPath = path.join(stateDir, 'openclaw.json');
    writeFile(path.join(runtimeRoot, 'openclaw.mjs'), 'console.log("openclaw");\n');
    writeFile(configPath);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('skips when no legacy session stores exist', async () => {
    const runner = vi.fn<LegacySessionMigrationRunner>();

    const result = await migrateLegacySessionStorageWithDoctor({
      stateDir,
      configPath,
      runtimeRoot,
      electronNodeRuntimePath: process.execPath,
      env: {},
      runner,
    });

    expect(result).toEqual({ status: 'skipped', reason: 'no-legacy-session-files' });
    expect(runner).not.toHaveBeenCalled();
  });

  test('discovers shared and per-agent default legacy stores', () => {
    const sharedPath = path.join(stateDir, 'sessions', 'sessions.json');
    const mainPath = path.join(stateDir, 'agents', 'main', 'sessions', 'sessions.json');
    const workerPath = path.join(stateDir, 'agents', 'worker', 'sessions', 'sessions.json');
    writeFile(sharedPath);
    writeFile(mainPath);
    writeFile(workerPath);

    expect(listLegacySessionStorePaths(stateDir)).toEqual([sharedPath, mainPath, workerPath]);
  });

  test('runs official doctor with the same state and config then verifies migration', async () => {
    const legacyPath = path.join(stateDir, 'agents', 'main', 'sessions', 'sessions.json');
    writeFile(legacyPath, '{"agent:main:main":{"sessionId":"existing"}}\n');
    const runner = vi.fn<LegacySessionMigrationRunner>().mockImplementation(async () => {
      fs.renameSync(legacyPath, `${legacyPath}.migrated`);
      return { code: 0, stdout: 'migrated', stderr: '' };
    });

    const result = await migrateLegacySessionStorageWithDoctor({
      stateDir,
      configPath,
      runtimeRoot,
      electronNodeRuntimePath: process.execPath,
      env: { EXISTING: '1' },
      runner,
    });

    expect(result).toEqual({ status: 'migrated', code: 0, migratedPaths: [legacyPath] });
    expect(runner).toHaveBeenCalledTimes(1);
    const [command, args, options] = runner.mock.calls[0];
    expect(command).toBe(process.execPath);
    expect(args).toEqual([
      path.join(runtimeRoot, 'openclaw.mjs'),
      'doctor',
      '--session-sqlite',
      'import',
      '--session-sqlite-all-agents',
      '--json',
    ]);
    expect(options.cwd).toBe(runtimeRoot);
    expect(options.env.EXISTING).toBe('1');
    expect(options.env.OPENCLAW_HOME).toBe(path.dirname(stateDir));
    expect(options.env.OPENCLAW_STATE_DIR).toBe(stateDir);
    expect(options.env.OPENCLAW_CONFIG_PATH).toBe(configPath);
    expect(options.env.OPENCLAW_SERVICE_REPAIR_POLICY).toBe('external');
    expect(options.env.ELECTRON_RUN_AS_NODE).toBe('1');
  });

  test('surfaces the doctor cause before long config warnings without hiding diagnostic logs', async () => {
    writeFile(path.join(stateDir, 'agents', 'main', 'sessions', 'sessions.json'));
    const warning = `[config] warnings: ${'duplicate plugin id; '.repeat(300)}`;
    const cause = "Cannot find package 'openclaw' imported from /runtime/discord/dist/owner-access.js";
    const logError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const runner = vi.fn<LegacySessionMigrationRunner>().mockResolvedValue({
      code: 1,
      stdout: 'Earlier memory migration completed.',
      stderr: `${warning}\n${cause}\n    at packageResolve (node:internal/modules/esm/resolve:762:9)\n`,
    });

    const result = await migrateLegacySessionStorageWithDoctor({
      stateDir, configPath, runtimeRoot, electronNodeRuntimePath: process.execPath, env: {}, runner,
    });

    expect(result).toMatchObject({ code: 1, error: expect.stringContaining('运行组件不完整，缺少依赖包。') });
    if (!('error' in result)) throw new Error('Expected migration failure');
    expect(result.error).not.toContain(cause);
    expect(result.error).not.toContain('duplicate plugin id');
    expect(logError).toHaveBeenCalledWith(expect.stringContaining('duplicate plugin id'));
    expect(logError).toHaveBeenCalledWith(expect.stringContaining('Earlier memory migration completed.'));
  });

  test('keeps a useful failure when doctor emits only warnings', async () => {
    writeFile(path.join(stateDir, 'agents', 'main', 'sessions', 'sessions.json'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const runner = vi.fn<LegacySessionMigrationRunner>().mockResolvedValue({
      code: 1, stdout: '', stderr: '[config] warnings: duplicate plugin id\n',
    });

    const result = await migrateLegacySessionStorageWithDoctor({
      stateDir, configPath, runtimeRoot, electronNodeRuntimePath: process.execPath, env: {}, runner,
    });

    expect(result).toMatchObject({
      code: 1,
      error: '旧版会话数据迁移失败（退出码 1）。',
    });
  });

  test.each(['│', '|'])('reports wrapped stdout validation errors with %s borders', async (border) => {
    writeFile(path.join(stateDir, 'agents', 'main', 'sessions', 'sessions.json'));
    const logError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const runner = vi.fn<LegacySessionMigrationRunner>().mockResolvedValue({
      code: 1,
      stderr: 'Config clobber snapshot cap reached: rotating oldest snapshots.\n',
      stdout: [
        '│ Doctor could not apply config fixes: the repaired config still fails │',
        '│ validation. │',
        "│ - channels.qqbot.allowFrom: invalid config for plugin qqbot: must have │",
        "│   required property 'allowFrom' │",
        '│ - channels.qqbot.accounts: invalid config for plugin qqbot: must not │',
        '│   be valid │',
        '│ No config changes were written. │',
      ].join('\n').replaceAll('│', border),
    });
    const result = await migrateLegacySessionStorageWithDoctor({
      stateDir, configPath, runtimeRoot, electronNodeRuntimePath: process.execPath, env: {}, runner,
    });
    expect(result).toMatchObject({
      status: 'failed', code: 1,
      error: expect.stringContaining('引擎配置项无效：channels.qqbot.allowFrom。'),
    });
    if (!('error' in result)) throw new Error('Expected migration failure');
    expect(result.error).not.toContain('snapshot');
    expect(logError).toHaveBeenCalledWith(expect.stringContaining('rotating oldest snapshots'));
  });

  test('surfaces structured session import issues', async () => {
    writeFile(path.join(stateDir, 'agents', 'main', 'sessions', 'sessions.json'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const runner = vi.fn<LegacySessionMigrationRunner>().mockResolvedValue({
      code: 1, stderr: '',
      stdout: JSON.stringify({ targets: [{ agentId: 'main', issues: [{ message: 'Transcript validation failed' }] }] }),
    });
    const result = await migrateLegacySessionStorageWithDoctor({
      stateDir, configPath, runtimeRoot, electronNodeRuntimePath: process.execPath, env: {}, runner,
    });
    expect(result).toMatchObject({
      status: 'failed', error: expect.stringContaining('main: 会话转录文件校验失败。'),
    });
  });

  test('fails closed when doctor exits successfully but leaves the legacy store', async () => {
    const legacyPath = path.join(stateDir, 'agents', 'main', 'sessions', 'sessions.json');
    writeFile(legacyPath);
    const logError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const runner = vi.fn<LegacySessionMigrationRunner>().mockResolvedValue({
      code: 0,
      stdout: 'A legacy store was retained by doctor.',
      stderr: '',
    });

    const result = await migrateLegacySessionStorageWithDoctor({
      stateDir,
      configPath,
      runtimeRoot,
      electronNodeRuntimePath: process.execPath,
      env: {},
      runner,
    });

    expect(result).toEqual({
      status: 'failed',
      code: 0,
      error: '旧版会话数据迁移未完成，仍有 1 个旧版会话文件未被迁移。',
    });
    expect(fs.existsSync(legacyPath)).toBe(true);
    expect(logError).toHaveBeenCalledWith(expect.stringContaining(JSON.stringify(legacyPath)));
    expect(logError).toHaveBeenCalledWith(expect.stringContaining('modifiedAt'));
    expect(logError).toHaveBeenCalledWith(expect.stringContaining('A legacy store was retained by doctor.'));
  });

  test('treats the import as migrated when doctor exits non-zero after archiving every store', async () => {
    // Real shape from 2026-09-29: v2026.8.1 runs a gateway health check AFTER the
    // import, and on a first launch the gateway has not been forked yet (it is
    // forked after this call returns), so the doctor always exits 1 with
    // ECONNREFUSED while the import itself succeeded and archived the store.
    // That exit code used to block gateway startup and showed
    // "旧版会话数据迁移失败（退出码 1）。" on every upgraded mac.
    const legacyPath = path.join(stateDir, 'agents', 'main', 'sessions', 'sessions.json');
    writeFile(legacyPath);
    const logError = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const runner = vi.fn<LegacySessionMigrationRunner>().mockImplementation(async () => {
      fs.renameSync(legacyPath, `${legacyPath}.migrated`);
      return {
        code: 1,
        stdout: '',
        stderr: 'Health check failed: GatewayTransportError: Gateway not reachable at ws://127.0.0.1:18790 (ECONNREFUSED).\n',
      };
    });

    const result = await migrateLegacySessionStorageWithDoctor({
      stateDir, configPath, runtimeRoot, electronNodeRuntimePath: process.execPath, env: {}, runner,
    });

    expect(result).toEqual({ status: 'migrated', code: 1, migratedPaths: [legacyPath] });
    expect(fs.existsSync(legacyPath)).toBe(false);
    // The doctor output must still reach the log: the exit code no longer fails
    // closed, so this line is the only remaining evidence of what it complained
    // about. tailLog() used to drop it.
    expect(logError).toHaveBeenCalledWith(expect.stringContaining('Health check failed'));
    expect(logError).toHaveBeenCalledWith(expect.stringContaining('ECONNREFUSED'));
  });

  test('records lock owner and residual stores when doctor reports contention', async () => {
    const legacyPath = path.join(stateDir, 'agents', 'main', 'sessions', 'sessions.json');
    writeFile(legacyPath);
    const lockPayload = JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() });
    writeFile(`${configPath}.lock`, lockPayload);
    const logWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const runner = vi.fn<LegacySessionMigrationRunner>().mockResolvedValue({
      code: 1, stdout: '', stderr: `file lock timeout for ${configPath}`,
    });
    const result = await migrateLegacySessionStorageWithDoctor({
      stateDir, configPath, runtimeRoot, electronNodeRuntimePath: process.execPath, env: {}, runner,
    });
    expect(result).toMatchObject({ status: 'failed', error: expect.stringContaining('配置文件被其他进程占用，等待锁定超时。') });
    expect(logWarn).toHaveBeenCalledWith(expect.stringContaining(`"ownerPid":${process.pid}`));
    expect(logWarn).toHaveBeenCalledWith(expect.stringContaining('"ownerAlive":true'));
    expect(fs.readFileSync(`${configPath}.lock`, 'utf8')).toBe(lockPayload);
    expect(fs.existsSync(legacyPath)).toBe(true);
  });

  test('does not run when the bundled OpenClaw CLI is missing', async () => {
    fs.rmSync(path.join(runtimeRoot, 'openclaw.mjs'));
    writeFile(path.join(stateDir, 'agents', 'main', 'sessions', 'sessions.json'));
    const runner = vi.fn<LegacySessionMigrationRunner>();

    const result = await migrateLegacySessionStorageWithDoctor({
      stateDir,
      configPath,
      runtimeRoot,
      electronNodeRuntimePath: process.execPath,
      env: {},
      runner,
    });

    expect(result).toEqual({ status: 'skipped', reason: 'missing-openclaw-cli' });
    expect(runner).not.toHaveBeenCalled();
  });
});
