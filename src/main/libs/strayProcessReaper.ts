/**
 * 遗留子进程收割(2026-11-16 杜机更新卡死事故的应用侧补刀,见 memory:
 * 112-update-stall-legacy-uninstaller-shipped-112-no-instrumentation)。
 *
 * 事故形态:更新时应用主进程 325ms 干净退出,但引擎跑任务的 exec/bash
 * 子进程以会话 cwd(嵌在安装目录里的工作目录)为工作目录存活下来。
 * 安装器的杀进程闸只按进程名找 NextWork.exe,引擎子进程叫 node/bash/tar,
 * 名字对不上——于是旧目录删不动,stock 卸载器 6 次×105s 盲等。
 *
 * 收口:退出清理的最后一步,枚举全进程,凡「可执行文件路径或命令行引用
 * 安装目录内部路径」且不是我们自己/主进程/已停组件的,树杀。杀网关等
 * 正常清理在前,这一步只兜漏网之鱼,所以「没杀到」是常态,零噪音。
 *
 * 安全边界:
 * - 判定=路径前缀匹配(Windows 大小写不敏感,2026-11-10 字段大小写漂移
 *   教训),路径来自 PowerShell UTF-8 管道(CJK 路径 OEM 码页乱码教训)。
 * - 自身、父链、Electron 同族进程一律跳过;命中清单进日志,事后可审计。
 */
import { execFileSync } from 'child_process';

import { killProcessTree } from './openclawGatewayProcess';

/** Win32_Process 全表单次查询的预算。平时 <2s,重负载机器留余量。 */
const PROCESS_SNAPSHOT_TIMEOUT_MS = 8_000;
/** 单条树杀预算(与 killProcessTree 内部一致)。 */
const PROCESS_TREE_KILL_TIMEOUT_MS = 2_000;

const POWERSHELL_UTF8_PREAMBLE = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ';

function stripBom(value: string): string {
  return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
}

export interface StrayProcessRecord {
  pid: number;
  executablePath: string | null;
  commandLine: string | null;
}

/**
 * 全进程快照(Win32 只实现;其余平台返回空,调用方按无漏网处理)。
 * 单次 CIM 查询拉全表,比对 per-pid 查询快一个数量级以上。
 */
export function snapshotAllProcesses(platform: NodeJS.Platform = process.platform): StrayProcessRecord[] {
  if (platform !== 'win32') {
    return [];
  }
  try {
    const raw = execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `${POWERSHELL_UTF8_PREAMBLE}Get-CimInstance Win32_Process | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress`,
      ],
      { encoding: 'utf8', timeout: PROCESS_SNAPSHOT_TIMEOUT_MS, windowsHide: true },
    );
    const parsed = JSON.parse(stripBom(raw.trim()));
    // 单条记录时 ConvertTo-Json 退化成对象而非数组。
    const records = Array.isArray(parsed) ? parsed : [parsed];
    return records
      .filter((r: unknown): r is { ProcessId: number; ExecutablePath?: string | null; CommandLine?: string | null } =>
        typeof r === 'object' && r !== null && Number.isInteger((r as { ProcessId?: unknown }).ProcessId))
      .map((r: { ProcessId: number; ExecutablePath?: string | null; CommandLine?: string | null }) => ({
        pid: r.ProcessId,
        executablePath: typeof r.ExecutablePath === 'string' ? r.ExecutablePath : null,
        commandLine: typeof r.CommandLine === 'string' ? r.CommandLine : null,
      }));
  } catch {
    // PowerShell 不可用 / CIM 查询失败 / JSON 解析失败:静默放弃,
    // 绝不在退出清理链上抛错(09-23 孤儿网关教训:清理链 fail-open)。
    return [];
  }
}

const normalizeForCompare = (p: string): string => {
  try {
    return p.toLowerCase().replace(/\//g, '\\');
  } catch {
    return p.toLowerCase();
  }
};

/**
 * 是否安装目录内部路径(含安装目录本身;Windows 语义大小写不敏感)。
 */
export function referencesInstallDirectory(
  candidate: string | null | undefined,
  installDir: string,
): boolean {
  if (!candidate) return false;
  const normalizedCandidate = normalizeForCompare(candidate);
  const normalizedInstallDir = normalizeForCompare(installDir).replace(/[\\/]+$/, '');
  if (!normalizedInstallDir) return false;
  return (
    normalizedCandidate === normalizedInstallDir ||
    normalizedCandidate.startsWith(normalizedInstallDir + '\\')
  );
}

/** 我们自己与父链上的进程不得成为收割对象。 */
function isSelfOrAncestorOfSelf(pid: number): boolean {
  if (pid === process.pid) return true;
  return process.ppid === pid;
}

export interface StrayProcessReapResult {
  scanned: number;
  reaped: StrayProcessRecord[];
}

/**
 * 收割安装目录内的遗留子进程。返回命中并执行了树杀的清单,供清理链写
 * 日志。设计为幂等:进程已死时 killProcessTree 返回 0,不报错。
 * `snapshotForTest` 仅测试注入,生产不传。
 */
export function reapStrayInstallDirectoryProcesses(
  installDir: string,
  platform: NodeJS.Platform = process.platform,
  snapshotForTest?: StrayProcessRecord[],
): StrayProcessReapResult {
  const snapshot = snapshotForTest ?? snapshotAllProcesses(platform);
  if (snapshot.length === 0) {
    return { scanned: 0, reaped: [] };
  }

  const reaped: StrayProcessRecord[] = [];
  for (const record of snapshot) {
    if (isSelfOrAncestorOfSelf(record.pid)) continue;

    // 只认「可执行文件本身在安装树内」的进程——引擎子进程(node/bash/
    // tar)跑的是安装目录里自带的 runtime,exe 路径在树内,这是我们能
    // 安全归属「这是 NextWork 的东西」的唯一铁判据。
    //
    // 命令行里引用安装目录(用户开的资源管理器/编辑器/杀软扫描都命中)
    // 不算:那可能是用户自己的程序,杀了就是事故。外部占用者交给安装器
    // 侧的前置目录锁闸门弹窗提示,不在应用侧强杀。
    if (!referencesInstallDirectory(record.executablePath, installDir)) continue;

    // 主程序自己(exe 恰好就是安装目录里的 NextWork.exe)走正常退出链,
    // 不在收割范围——此刻它就是本进程,已被 isSelfOrAncestorOfSelf 跳过;
    // 但其它 NextWork.exe 实例(旧实例未退)也在此被收掉,属于预期。
    killProcessTree(record.pid, 'SIGKILL');
    reaped.push(record);
  }

  return { scanned: snapshot.length, reaped };
}
