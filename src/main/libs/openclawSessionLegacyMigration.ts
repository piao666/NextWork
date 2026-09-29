import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { stripVTControlCharacters } from 'util';

import { inspectOpenClawPath, logOpenClawConfigLockDiagnostics } from './openclawConfigDiagnostics';

const LEGACY_SESSION_DOCTOR_TIMEOUT_MS = 300_000;
const LOG_TAIL_LIMIT = 4_000;

export type LegacySessionMigrationRunResult = {
  code: number | null;
  stdout: string;
  stderr: string;
};

export type LegacySessionMigrationRunner = (
  command: string,
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeoutMs: number;
  },
) => Promise<LegacySessionMigrationRunResult>;

export type LegacySessionMigrationResult =
  | { status: 'skipped'; reason: 'no-legacy-session-files' | 'missing-openclaw-cli' }
  | { status: 'migrated'; code: number | null; migratedPaths: string[] }
  | { status: 'failed'; code: number | null; error: string };

function fileExists(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function listLegacySessionStorePaths(stateDir: string): string[] {
  const candidates = [path.join(stateDir, 'sessions', 'sessions.json')];
  const agentsDir = path.join(stateDir, 'agents');

  try {
    const agentEntries = fs.readdirSync(agentsDir, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of agentEntries) {
      if (!entry.isDirectory()) {
        continue;
      }
      candidates.push(path.join(agentsDir, entry.name, 'sessions', 'sessions.json'));
    }
  } catch {
    // A missing or unreadable agents directory has no discoverable default stores.
  }

  return candidates.filter(fileExists);
}

function tailLog(text: string): string {
  return text.length <= LOG_TAIL_LIMIT ? text : text.slice(-LOG_TAIL_LIMIT);
}

// The bundled doctor CLI reports migration problems in English only, and the
// string returned here goes straight into the user-facing engine failure
// overlay. Translate the shapes we recognise, keeping machine-readable parts
// (agent ids, file names, config keys) verbatim, and return undefined for
// anything else: the overlay drops non-Chinese lines, so an unrecognised
// message leaves the Chinese summary standing alone instead of leaking English.
// The untranslated diagnostic still reaches the log via the callers above.
function localizeDoctorCause(rawLine: string): string | undefined {
  const line = rawLine.trim();

  const transcriptMissing = /^Transcript file is missing:\s*(.+)$/i.exec(line);
  if (transcriptMissing) {
    return `会话转录文件缺失：${path.basename(transcriptMissing[1].trim())}`;
  }
  if (/^Transcript validation failed\b/i.test(line)) {
    return '会话转录文件校验失败。';
  }
  if (/^SQLite transcript has\b|^SQLite entry is missing for\b|^SQLite sessionId\b/i.test(line)) {
    return '会话数据库内容与转录文件不一致，数据可能不完整。';
  }
  if (/^file lock timeout\b/i.test(line)) {
    return '配置文件被其他进程占用，等待锁定超时。';
  }
  if (/^Cannot find package\b/i.test(line)) {
    return '运行组件不完整，缺少依赖包。';
  }
  if (/^Config validation failed\b|^Doctor could not apply config fixes\b/i.test(line)) {
    return '引擎配置校验未通过，配置修改未写入。';
  }
  // Boxed doctor output looks like
  // `channels.qqbot.allowFrom: invalid config for plugin qqbot: must have ...`.
  // Keep the offending config key, drop the English explanation after it.
  const invalidConfig = /^-?\s*([\w.[\]-]+):\s*invalid config\b/i.exec(line);
  if (invalidConfig) {
    return `引擎配置项无效：${invalidConfig[1]}。`;
  }
  return undefined;
}

function summarizeDoctorFailure(stderr: string, stdout: string): string | undefined {
  const cleanLines = (text: string) => stripVTControlCharacters(text).split(/\r?\n/)
    .map(line => line.trim().replace(/^[│┃|]\s*/, '').replace(/\s*[│┃|]$/, '').trim());
  const stderrLines = cleanLines(stderr);
  const lines = [...stderrLines, ...cleanLines(stdout)];
  // Doctor writes boxed, wrapped validation errors to stdout. Prefer those
  // and actual exceptions over stderr warnings such as snapshot rotation.
  const exception = lines.find(line => /^(?:\w*Error\b|Cannot\b|Failed\b|Fatal\b|ERR_|file lock timeout|Config validation failed)/i.test(line));
  if (exception) return localizeDoctorCause(exception);
  try {
    const report = JSON.parse(stdout) as { targets?: Array<{ agentId?: string; issues?: Array<{ message?: string }> }> };
    const target = report.targets?.find(target => target.issues?.some(issue => typeof issue.message === 'string'));
    const issue = target?.issues?.find(issue => typeof issue.message === 'string');
    if (issue?.message) {
      const localized = localizeDoctorCause(issue.message);
      if (localized) return `${target?.agentId ?? '会话'}: ${localized}`.slice(0, 1_000);
    }
  } catch {
    // Generic doctor failures can still use boxed text instead of JSON.
  }
  const issueIndex = lines.findIndex(line => /^-?\s*[\w.[\]-]+:\s*invalid config\b/i.test(line));
  if (issueIndex >= 0) {
    const issue = [lines[issueIndex].replace(/^-\s*/, '')];
    for (const line of lines.slice(issueIndex + 1)) {
      if (!line || /^[-├╰╭╮╯└◇]|^No config changes|^Doctor\b/.test(line)) break;
      issue.push(line);
    }
    return localizeDoctorCause(issue.join(' '));
  }
  const generic = lines.find(line => /^Doctor could not apply config fixes|^Doctor finished, but config fixes were not applied/i.test(line))
    ?? stderrLines.find(line => line && !/^(?:\[config\] warnings:|Config clobber snapshot cap reached|at\s)/.test(line));
  return generic ? localizeDoctorCause(generic) : undefined;
}

export function runLegacySessionMigrationProcess(
  command: string,
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeoutMs: number;
  },
): Promise<LegacySessionMigrationRunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    console.log(`[OpenClaw] Legacy session doctor process started: pid=${child.pid ?? 'unknown'} parentPid=${process.pid}`);

    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });

    const timer = setTimeout(() => {
      console.error(`[OpenClaw] Legacy session doctor timed out: pid=${child.pid ?? 'unknown'} timeoutMs=${options.timeoutMs}`
        + `\nstderr tail:\n${tailLog(stderr)}\nstdout tail:\n${tailLog(stdout)}`);
      child.kill();
      reject(new Error(`旧版会话数据迁移超时（${options.timeoutMs} 毫秒）。`));
    }, options.timeoutMs);

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

export async function migrateLegacySessionStorageWithDoctor(params: {
  stateDir: string;
  configPath: string;
  runtimeRoot: string;
  electronNodeRuntimePath: string;
  env: NodeJS.ProcessEnv;
  runner?: LegacySessionMigrationRunner;
}): Promise<LegacySessionMigrationResult> {
  const legacyPaths = listLegacySessionStorePaths(params.stateDir);
  if (legacyPaths.length === 0) {
    return { status: 'skipped', reason: 'no-legacy-session-files' };
  }

  const openclawCliPath = path.join(params.runtimeRoot, 'openclaw.mjs');
  if (!fileExists(openclawCliPath)) {
    const error = `OpenClaw CLI is missing while legacy session storage still needs migration: ${openclawCliPath}`;
    console.warn(`[OpenClaw] ${error}`);
    return { status: 'skipped', reason: 'missing-openclaw-cli' };
  }

  const env: NodeJS.ProcessEnv = {
    ...params.env,
    OPENCLAW_HOME: path.dirname(params.stateDir),
    OPENCLAW_STATE_DIR: params.stateDir,
    OPENCLAW_CONFIG_PATH: params.configPath,
    // Electron owns the gateway lifecycle; doctor must not install/start a
    // separate system service while migrating the app's data.
    OPENCLAW_SERVICE_REPAIR_POLICY: 'external',
    ELECTRON_RUN_AS_NODE: '1',
  };
  // Session import validates and archives legacy data itself. Generic
  // `doctor --fix` also rewrites IM config; in v2026.8.1 its generic QQ
  // repairs conflict with the official QQ 2.0 schema and abort migration.
  const args = [openclawCliPath, 'doctor', '--session-sqlite', 'import', '--session-sqlite-all-agents', '--json'];
  const runner = params.runner ?? runLegacySessionMigrationProcess;

  console.log(
    `[OpenClaw] Legacy session storage detected; running official doctor migration for ${legacyPaths.length} store(s).`,
  );
  const startedAt = Date.now();
  const storesBefore = legacyPaths.map(inspectOpenClawPath);
  console.log(`[OpenClaw] Legacy session migration input: ${JSON.stringify({
    appPid: process.pid, configPath: params.configPath, stores: storesBefore,
  })}`);
  logOpenClawConfigLockDiagnostics(params.configPath, 'legacy-session-migration:before', true);
  const logFailureDiagnostics = (): void => {
    logOpenClawConfigLockDiagnostics(params.configPath, 'legacy-session-migration:failed');
    console.error(`[OpenClaw] Legacy session migration stores: ${JSON.stringify({
      elapsedMs: Date.now() - startedAt,
      before: storesBefore,
      after: legacyPaths.map(inspectOpenClawPath),
    })}`);
  };

  try {
    const result = await runner(params.electronNodeRuntimePath, args, {
      cwd: params.runtimeRoot,
      env,
      timeoutMs: LEGACY_SESSION_DOCTOR_TIMEOUT_MS,
    });
    console.log(`[OpenClaw] Legacy session doctor exited: code=${result.code} elapsedMs=${Date.now() - startedAt}`);

    if (result.code !== 0) {
      // The doctor exits non-zero whenever *any* of its checks fail, not only
      // when the import does. In v2026.8.1 it runs a gateway health check after
      // the import, and on a first launch the gateway has not been forked yet
      // (doStartGateway forks it only after this call returns), so that check
      // always reports ECONNREFUSED. The import itself can still have completed:
      // a legacy store is archived only after every one of its records was
      // imported and validated. If all legacy stores are gone, the data did
      // move — treat it as migrated so a trailing check cannot block startup.
      // 2026-09-29: without this, every upgraded mac showed
      // "旧版会话数据迁移失败（退出码 1）。" and refused to boot, then worked on
      // the next launch (by then the stores had already been archived).
      const unmigratedPaths = legacyPaths.filter(fileExists);
      if (unmigratedPaths.length === 0) {
        console.warn(
          `[OpenClaw] Legacy session doctor exited with code ${result.code}, but all`
          + ` ${legacyPaths.length} legacy store(s) were already migrated and archived;`
          + ' continuing gateway startup.',
        );
        console.error(`[OpenClaw] Legacy session doctor output with exit code ${result.code}:`
          + `\nstderr tail:\n${tailLog(result.stderr)}\nstdout tail:\n${tailLog(result.stdout)}`);
        return { status: 'migrated', code: result.code, migratedPaths: legacyPaths };
      }

      const failure = `旧版会话数据迁移失败（退出码 ${result.code}）。`;
      // The log keeps the English phrasing so it can be matched against the
      // doctor's own output; only the user-facing summary is translated.
      const details = [
        `OpenClaw legacy session migration failed with exit code ${result.code}.`,
        result.stderr ? `stderr tail:\n${tailLog(result.stderr)}` : '',
        result.stdout ? `stdout tail:\n${tailLog(result.stdout)}` : '',
      ].filter(Boolean).join('\n');
      console.error(`[OpenClaw] ${details}`);
      logFailureDiagnostics();
      const cause = summarizeDoctorFailure(result.stderr, result.stdout);
      return { status: 'failed', code: result.code, error: cause ? `${cause}\n${failure}` : failure };
    }

    const remainingPaths = legacyPaths.filter(fileExists);
    if (remainingPaths.length > 0) {
      const error = `旧版会话数据迁移未完成，仍有 ${remainingPaths.length} 个旧版会话文件未被迁移。`;
      console.warn(`[OpenClaw] ${error}`);
      logFailureDiagnostics();
      console.error(`[OpenClaw] Legacy session doctor output with remaining stores:`
        + `\nstderr tail:\n${tailLog(result.stderr)}\nstdout tail:\n${tailLog(result.stdout)}`);
      return { status: 'failed', code: result.code, error };
    }

    console.log(
      `[OpenClaw] Legacy session doctor migration completed for ${legacyPaths.length} store(s).`,
    );
    return { status: 'migrated', code: result.code, migratedPaths: legacyPaths };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logFailureDiagnostics();
    console.error('[OpenClaw] Legacy session doctor migration failed before gateway startup:', error);
    return { status: 'failed', code: null, error: message };
  }
}
