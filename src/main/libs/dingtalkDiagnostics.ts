/**
 * 钉钉 dws 一键诊断采集器（主进程）。
 *
 * 目标：用户点输入框旁的诊断按钮时，「一次性拿到所有数据」——不需要反复问
 * 「是哪个 dws / 证书在哪 / 日志说了啥」。本文件把 dws 真相链路拆成四段：
 *   1. pathState   环境里到底能解析到哪个 dws（内置版 vs PATH 旧版 vs 都没有）
 *   2. storage     A 轨 dingtalk-token.enc 与 B 轨 ~/.dws 文件式托盘的现状
 *   3. auth        A/B 两轨各自认的「已认证」状态 + 绕过缓存的裸探测
 *   4. logs        相关 cowork.log 条目（连接动作/环境构造/安装）
 * 全部用 spawnSync（主进程内同步秒回，不加缓存；快照当下真相）。
 */

import { spawnSync } from 'child_process';
import { app } from 'electron';
import { existsSync, openSync, readFileSync, readSync, realpathSync, closeSync, statSync, readdirSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

import {
  DingtalkDiagnosticsIpcChannel,
  type DingtalkDiagnosticsResult,
} from '../../shared/diagnostics/constants';
import {
  DWS_KEYCHAIN_MIN_VERSION,
  DWS_PACKAGE_VERSION,
  getDingtalkDwsAuth,
  getDwsBinDir,
  getDwsBinaryPath,
  getDwsToolsDir,
  getPathDwsVersion,
  NPM_REGISTRY,
} from './dingtalkDwsInstall';
import { getCoworkLogPath } from './coworkLogger';
import { getDingtalkAuthStatus } from '../mcp/dingtalkMcpAuth';
import { loadDingtalkToken } from '../mcp/dingtalkTokenStore';

const DWS_LOG_TAGS = new Set([
  'dingtalk-dws',
  'dingtalk-connect',
  'applyPackagedEnvOverrides',
  'verifyNodeEnv',
]);

const TRUNCATED_RAW_LEN = 800;

function firstLineOrNull(stdout: string | null): string | null {
  const line = (stdout ?? '').trim().split(/\r?\n/)[0];
  return line ? line : null;
}

/** 运行命令并返回 stdout/stderr（有截断），不抛。 */
function runProbe(
  command: string,
  args: string[],
  opts: { shell?: boolean; cwd?: string } = {},
): { ok: boolean; stdout: string; stderr: string; error?: string } {
  try {
    const result = spawnSync(command, args, {
      encoding: 'utf-8',
      timeout: 8000,
      windowsHide: true,
      shell: opts.shell ?? process.platform === 'win32',
      cwd: opts.cwd,
    });
    if (result.error) {
      return { ok: false, stdout: '', stderr: '', error: String(result.error) };
    }
    return {
      ok: result.status === 0,
      stdout: String(result.stdout ?? ''),
      stderr: String(result.stderr ?? ''),
    };
  } catch (error) {
    return { ok: false, stdout: '', stderr: '', error: error instanceof Error ? error.message : String(error) };
  }
}

function readVersionFromPackageJson(dwsToolsDir: string): string | null {
  try {
    const pkgPath = join(dwsToolsDir, 'node_modules', 'dingtalk-workspace-cli', 'package.json');
    if (!existsSync(pkgPath)) {
      return null;
    }
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
    return typeof parsed.version === 'string' && parsed.version.trim() ? parsed.version.trim() : null;
  } catch {
    return null;
  }
}

function listDirSafe(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** 解析 vendor/openclaw-runtime/current 的真实根目录（symlink 解开）。 */
function resolveRuntimeRoot(): string | null {
  const candidates = [
    join(app.getAppPath(), 'vendor', 'openclaw-runtime', 'current'),
    join(process.cwd(), 'vendor', 'openclaw-runtime', 'current'),
  ];
  for (const candidate of candidates) {
    if (!existsSync(candidate)) {
      continue;
    }
    try {
      return realpathSync(candidate);
    } catch {
      return candidate;
    }
  }
  return null;
}

/** 读 dingtalk-connector 钉死的 dws npm 包常量（PATH 污染源）。 */
function readConnectorPin(): {
  runtimeRoot: string | null;
  connectorPath: string | null;
  pinnedDwsPackage: string | null;
} {
  const runtimeRoot = resolveRuntimeRoot();
  if (!runtimeRoot) {
    return { runtimeRoot: null, connectorPath: null, pinnedDwsPackage: null };
  }
  const connectorPath = join(
    runtimeRoot,
    'third-party-extensions',
    'dingtalk-connector',
    'bin',
    'dingtalk-connector.js',
  );
  if (!existsSync(connectorPath)) {
    return { runtimeRoot, connectorPath: null, pinnedDwsPackage: null };
  }
  try {
    const source = readFileSync(connectorPath, 'utf8');
    const match = source.match(/DWS_NPM_PACKAGE\s*=\s*['"]([^'"]+)['"]/);
    return {
      runtimeRoot,
      connectorPath,
      pinnedDwsPackage: match ? match[1] : null,
    };
  } catch {
    return { runtimeRoot, connectorPath, pinnedDwsPackage: null };
  }
}

/** 解析「当前会话实际会调用哪个 dws」——以 getDingtalkDwsAuth 同款优先序。 */
function resolveCurrentDws(): { command: string | null; resolvedBin: string | null } {
  const bundled = getDwsBinaryPath();
  if (existsSync(bundled)) {
    return {
      command: bundled,
      resolvedBin: bundled,
    };
  }
  const probe = runProbe(process.platform === 'win32' ? 'where' : 'which', ['dws']);
  const first = firstLineOrNull(probe.stdout);
  return {
    command: first ? 'dws' : null,
    resolvedBin: first ?? null,
  };
}

/** 过滤 cowork.log 里的相关条目（只留最近 N 条）。 */
function collectRelevantLogs(): {
  filteredEntries: DingtalkDiagnosticsResult['logs']['filteredEntries'];
  logPath: string;
  logFileExists: boolean;
} {
  const logPath = getCoworkLogPath();
  if (!existsSync(logPath)) {
    return { filteredEntries: [], logPath, logFileExists: false };
  }
  try {
    const stat = statSync(logPath);
    const start = Math.max(0, stat.size - 256 * 1024);
    const fd = openSync(logPath, 'r');
    const buffer = Buffer.alloc(stat.size - start);
    readSync(fd, buffer, 0, buffer.length, start);
    closeSync(fd);
    const text = buffer.toString('utf8');
    const entries = text.split(/\r?\n/).filter(line => {
      const tagMatch = line.match(/\[([A-Z]+)\] \[([^\]]+)\]/);
      return tagMatch ? DWS_LOG_TAGS.has(tagMatch[2]) : false;
    });
    const tail = entries.slice(-60);
    const filteredEntries = tail.map(line => {
      let level = '';
      let tag = '';
      let message = line;
      const match = line.match(/^\[[^\]]+\] \[([A-Z]+)\] \[([^\]]+)\] (.*)$/s);
      if (match) {
        level = match[1];
        tag = match[2];
        message = match[3];
      }
      return { line: line.slice(0, 1000), tag, level, message: message.slice(0, 800) };
    });
    return { filteredEntries, logPath, logFileExists: true };
  } catch {
    return { filteredEntries: [], logPath, logFileExists: true };
  }
}

export async function collectDingtalkDiagnostics(): Promise<DingtalkDiagnosticsResult> {
  const issues: string[] = [];
  const bundledBinDir = getDwsBinDir();
  const bundledBinaryPath = getDwsBinaryPath();
  const bundledExists = existsSync(bundledBinaryPath);
  const bundledInstalledVersion = readVersionFromPackageJson(getDwsToolsDir());

  // PATH 版探测（which/where + 内置版目录里可能残留的 .cmd/.exe）
  const pathProbe = runProbe(process.platform === 'win32' ? 'where' : 'which', ['dws']);
  const pathResolvedBin = firstLineOrNull(pathProbe.stdout);
  const pathDwsVersion = getPathDwsVersion();
  const pathIsOldPreKeychain =
    pathDwsVersion === null
      ? null
      : (() => {
          const parts = pathDwsVersion.split('.').map(Number);
          const minParts = DWS_KEYCHAIN_MIN_VERSION.split('.').map(Number);
          for (let i = 0; i < 3; i++) {
            if ((parts[i] || 0) !== (minParts[i] || 0)) {
              return (parts[i] || 0) < (minParts[i] || 0);
            }
          }
          return false;
        })();

  // 当前会话实际调用的 dws（内置版优先）
  const current = resolveCurrentDws();
  if (bundledExists && pathResolvedBin && pathResolvedBin !== bundledBinaryPath) {
    issues.push(`内置版 dws（${bundledBinaryPath}）存在，但 PATH 上还解析到另一份：${pathResolvedBin}`);
  }
  if (!bundledExists && pathIsOldPreKeychain) {
    issues.push(`当前没有内置版 dws 兜底，PATH 上是旧版 ${pathDwsVersion}（<${DWS_KEYCHAIN_MIN_VERSION}）——B 轨技能会去读 ~/.dws/.data`);
  }

  // storage 段
  const dotDwsDir = join(homedir(), '.dws');
  const dotDataFile = join(dotDwsDir, '.data');
  const dotDataFileExists = existsSync(dotDataFile);
  let dotDataFileReadable = false;
  if (dotDataFileExists) {
    try {
      readFileSync(dotDataFile);
      dotDataFileReadable = true;
    } catch {
      dotDataFileReadable = false;
    }
  }
  const token = loadDingtalkToken();
  const appAuth = getDingtalkAuthStatus();
  const dwsAuth = getDingtalkDwsAuth();

  // 裸探测（绕过缓存看真实返回）
  const rawVersion = (() => {
    if (!current.command) {
      return { ok: false as const, value: null as string | null, error: 'dws 不在任何可解析路径' };
    }
    const args = ['--version'];
    const probe = runProbe(current.command, args, {});
    const versionMatch = (probe.stdout || probe.stderr).trim().match(/(\d+)\.(\d+)\.(\d+)/);
    return {
      ok: probe.ok,
      value: versionMatch ? versionMatch.slice(1).map(Number).join('.') : null,
      raw: (probe.stdout || probe.stderr).trim().slice(0, TRUNCATED_RAW_LEN) || undefined,
    };
  })();

  const rawAuthStatus = (() => {
    if (!current.command) {
      return { ok: false as const, value: null as unknown, error: 'dws 不在任何可解析路径' };
    }
    const probe = runProbe(current.command, ['auth', 'status'], {});
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(probe.stdout || '');
    } catch {
      parsed = null;
    }
    return {
      ok: probe.ok,
      value: parsed,
      raw: (probe.stdout || probe.stderr).trim().slice(0, TRUNCATED_RAW_LEN) || undefined,
      error: probe.error || (parsed === null && probe.ok ? '输出非 JSON' : undefined),
    };
  })();

  // 环境段
  const envPath = process.env.PATH || '';
  const delimiter = process.platform === 'win32' ? ';' : ':';
  const pathParts = envPath.split(delimiter).filter(Boolean);
  const bundledBinFirstInPath = pathParts[0] === bundledBinDir;
  const dwsEnvKeys = Object.keys(process.env)
    .filter(key => /^(DWS_|DINGTALK_|NPM_)/i.test(key))
    .sort();
  const nodeResult = runProbe(process.execPath, ['--version'], {});
  const nodeVersion = nodeResult.ok ? firstLineOrNull(nodeResult.stdout) : null;

  const connector = readConnectorPin();
  const { filteredEntries, logPath, logFileExists } = collectRelevantLogs();

  return {
    ok: true,
    error: issues.length > 0 ? issues.join('；') : undefined,
    collectedAt: Date.now(),
    environment: {
      platform: process.platform,
      arch: process.arch,
      appVersion: app.getVersion(),
      packaged: app.isPackaged,
      userDataDir: app.getPath('userData'),
      appPath: app.getAppPath(),
      dwsEnvKeys,
      bundledBinFirstInPath,
      nodeVersion,
    },
    pathState: {
      bundledBinDir,
      bundledBinDirExists: existsSync(bundledBinDir),
      bundledBinaryPath,
      bundledBinaryExists: bundledExists,
      bundledInstalledVersion,
      pathDwsVersion,
      pathResolvedBin,
      pathIsOldPreKeychain,
      lockedBundledVersion: DWS_PACKAGE_VERSION,
      keychainMinVersion: DWS_KEYCHAIN_MIN_VERSION,
      npmRegistry: NPM_REGISTRY,
      connector,
    },
    storage: {
      appTokenFileExists: existsSync(join(app.getPath('userData'), 'dingtalk-token.enc')),
      appToken: {
        hasToken: !!token,
        corpId: token?.corpId,
        corpName: token?.corpName,
        userId: token?.userId,
        userName: token?.userName,
        accessExpiresAt: token?.expiresAt,
        refreshExpiresAt: token?.refreshExpiresAt,
        refreshRemainingMs: token ? token.refreshExpiresAt - Date.now() : null,
        patGranted: token?.patGranted,
      },
      dwsStorage: {
        dotDwsDirExists: existsSync(dotDwsDir),
        dotDataFileExists,
        dotDataFileReadable,
        configDirOverride: process.env.DWS_CONFIG_DIR ?? null,
        disableKeychain: Boolean(process.env.DWS_DISABLE_KEYCHAIN),
      },
    },
    auth: {
      appAuth: {
        authenticated: appAuth.authenticated,
        corpId: appAuth.corpId,
        corpName: appAuth.corpName,
        userId: appAuth.userId,
        userName: appAuth.userName,
        expiresAt: appAuth.expiresAt,
        refreshExpiresAt: appAuth.refreshExpiresAt,
        patGranted: appAuth.patGranted,
      },
      dwsAuth: {
        authenticated: dwsAuth.authenticated,
        corpId: dwsAuth.corpId,
        corpName: dwsAuth.corpName,
        userId: dwsAuth.userId,
        userName: dwsAuth.userName,
        expiresAt: dwsAuth.expiresAt,
      },
      dwsAuthStatusRaw: rawAuthStatus,
      dwsVersionRaw: rawVersion,
    },
    logs: {
      filteredEntries,
      logPath,
      logFileExists,
    },
  };
}

export { DingtalkDiagnosticsIpcChannel };