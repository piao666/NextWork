import { spawn, spawnSync } from 'child_process';
import { randomUUID } from 'crypto';
import { app, BrowserWindow } from 'electron';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

import { loadAuthUrlWithPlaceholder } from './authWindowPlaceholder';
import { coworkLog } from './coworkLogger';
import {
  ensureElectronNodeShim,
  ensureWindowsHideScript,
  getElectronNodeRuntimePath,
} from './coworkUtil';
import {
  attachDingtalkAuthCloseButton,
  dingtalkAuthWebPreferences,
  registerDingtalkAuthCloseChannel,
} from './dingtalkAuthWindow';
import { removeDirTreeSafelyAsync } from './removeDirTreeSafely';

// ── dws（钉钉工作台 CLI）按需安装 ────────────────────────────────────────
//
// B 轨 dingtalk-* 技能（calendar/minutes/todo/chat/…）的运行时是 dws CLI
// （npm 包 dingtalk-workspace-cli）。客户机不一定预装，A 轨 mcp-gw 网关不依赖它，
// 但 B 轨全员挂载。产品在校验委任：用户在 MCP 市场点「连接钉钉」时在这里检查，
// 没有就自动用内置 Electron Node + npm 装进 userData/dws-tools，绝不要求用户在终端手动装。
//
// 安装目录是确定路径（userData/dws-tools/node_modules/.bin），引擎环境构造
// （applyPackagedEnvOverrides）会把该目录前置进 PATH，网关重启后 B 轨技能即可用。
// 相关背景见记忆 [[dingtalk-mcp-layer-split]]。

const DWS_PACKAGE = 'dingtalk-workspace-cli';
// 锁定实测过的版本；后续升级在此 bump（技能契约要求 cli_version >= 0.2.14）。
const DWS_PACKAGE_VERSION = '1.0.61';
// dws 自该版本起走系统 keychain（macOS）/DPAPI（Windows），取代旧的 ~/.dws/.data 文件式令牌。
// 低于它的旧版会去读「~/.dws/.data」，从而与新版存储分叉（见 getPathDwsVersion 注释）。
const DWS_KEYCHAIN_MIN_VERSION = '1.0.53';
// 面向国内安装源；比默认 registry.npmjs.org 可靠（npmmirror 加速）。
const NPM_REGISTRY = 'https://registry.npmmirror.com';
const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;

export { DWS_KEYCHAIN_MIN_VERSION, DWS_PACKAGE_VERSION, NPM_REGISTRY };

export interface DingtalkDwsCheckResult {
  /** dws 是否可用（已装好或已在 PATH 上） */
  present: boolean;
  /** 本次是否新安装 */
  installed: boolean;
  message: string;
}

export function getDwsToolsDir(): string {
  return join(app.getPath('userData'), 'dws-tools');
}

export function getDwsBinDir(): string {
  return join(getDwsToolsDir(), 'node_modules', '.bin');
}

export function getDwsBinaryPath(): string {
  return process.platform === 'win32'
    ? join(getDwsBinDir(), 'dws.cmd')
    : join(getDwsBinDir(), 'dws');
}

/** PATH 上本来就有 dws（用户自己装过全局/系统版）。 */
function dwsFoundOnPath(): boolean {
  try {
    const whichCmd = process.platform === 'win32' ? 'where' : 'which';
    const result = spawnSync(whichCmd, ['dws'], {
      encoding: 'utf-8',
      timeout: 5000,
      windowsHide: true,
    });
    return result.status === 0 && !!result.stdout?.trim();
  } catch {
    return false;
  }
}

// ── dws 版本探测 ────────────────────────────────────────────────────
//
// B 轨技能契约要求 cli_version >= 1.0.6（SKILL.md），但 PATH 上存在的不一定是
// 想要的版本：MCP 市场的 dingtalk-connector 插件自带 dingtalk-workspace-cli
// @1.0.30（远早于 1.0.53 的 keychain 迁移），会往 PATH 全局装一份旧版。旧版 dws
// 读「~/.dws/.data」文件式存储、新版走 macOS keychain——同一台机器上出现「新对话
// 查得到日历、旧对话报 .data 不存在」的裂痕，根因就是两个会话解析到了不同的 dws。
// 这里比对 PATH 版与产品锁定的版本：偏旧就一定要装足产品内置版（getDwsBinaryPath），
// 并让 applyPackagedEnvOverrides 把它前置进 PATH，全会话统一。

function parseDwsVersion(versionOutput: string): string | null {
  const match = versionOutput.trim().match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) {
    return null;
  }
  return match.slice(1, 4).map(Number).join('.');
}

function compareDwsVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) {
      return (pa[i] || 0) - (pb[i] || 0);
    }
  }
  return 0;
}

const DWS_PATH_PROBE_TTL_MS = 60_000;
let dwsPathProbeCache: { at: number; version: string | null } | null = null;
// 并发防重：多条 spawn 链同时触发补装时共享同一次安装，避免对同一 prefix 并发跑 npm。
let dwsInstallInFlight: Promise<DingtalkDwsCheckResult> | null = null;

/** 读 PATH 上 dws 的版本号；解析不出返回 null。带 60s 缓存（环境构造会高频调）。 */
export function getPathDwsVersion(): string | null {
  const now = Date.now();
  if (dwsPathProbeCache && now - dwsPathProbeCache.at < DWS_PATH_PROBE_TTL_MS) {
    return dwsPathProbeCache.version;
  }
  // 这里刻意**不**走 resolveDwsInvocation：本函数探测的就是「PATH 上的那一个 dws」
  // （用来判断要不要补装内置版），换成内置版 js 入口等于把问题问没了。代价是 PATH
  // 上若真有 npm 全局装的 dws.cmd，仍是一次 shell 嵌套；但它只在「内置版尚未装好」
  // 时才会被调用（见 applyPackagedEnvOverrides 的前置 return），且带 60s 缓存，
  // 不在连接器卡片的 15s 轮询路径上，不是「每 30 秒黑窗」的来源。
  const command = dwsFoundOnPath() ? 'dws' : null;
  let version: string | null = null;
  if (command) {
    try {
      const result = spawnSync(command, ['--version'], {
        encoding: 'utf-8',
        timeout: 8000,
        windowsHide: true,
        shell: process.platform === 'win32',
        // dws 是 node 脚本，缺 node 时版本探测同样会 127 秒退（误判为「无版本」）。
        env: buildDwsRuntimeEnv(),
      });
      version = parseDwsVersion(result.stdout || result.stderr || '');
    } catch {
      version = null;
    }
  }
  dwsPathProbeCache = { at: now, version };
  return version;
}

/**
 * 把本机安装版 dws 的 bin 目录前置进 env.PATH。
 * - 内置版已装 → 无条件前置（产品锁定版，keychain 存储），全会话/技能统一用它。
 * - 内置版未装、PATH 上是旧版 → 触发一次后台补装，下个进程的 PATH 生效。
 * 在 applyPackagedEnvOverrides 里调用，覆盖引擎/网关上各条 spawn 链。
 */
export function injectDwsBinDirToPath(env: Record<string, string | undefined>): void {
  const binDir = getDwsBinDir();
  if (existsSync(binDir)) {
    const currentPath = env.PATH || env.Path || '';
    if (!currentPath.split(process.platform === 'win32' ? ';' : ':').includes(binDir)) {
      env.PATH = [binDir, currentPath].filter(Boolean).join(process.platform === 'win32' ? ';' : ':');
    }
    coworkLog(
      'INFO',
      'dingtalk-dws',
      `环境 PATH 已前置内置 dws ${DWS_PACKAGE_VERSION}（${binDir}）：B 轨技能/会话统一走新版（keychain/DPAPI 存储），不再落到 PATH 旧版`,
    );
    return;
  }
  // 内置版还没装：PATH 上若是旧版（<1.0.53），整个链路交给它就会去读 ~/.dws/.data。
  // 后台补装，等网关/会话下个进程起来 PATH 就带上内置版目录了。
  const pathVersion = getPathDwsVersion();
  if (pathVersion !== null && compareDwsVersions(pathVersion, DWS_KEYCHAIN_MIN_VERSION) < 0) {
    coworkLog(
      'WARN',
      'dingtalk-dws',
      `环境构造时发现 PATH 上是旧版 dws ${pathVersion}（< ${DWS_KEYCHAIN_MIN_VERSION}）。` +
        `已在后台补装内置版 ${DWS_PACKAGE_VERSION}，下次网关/会话重启后全会话统一走新版（keychain）`,
    );
    // 后台补装；失败不影响当前进程（下个连接动作会重试并透出错误）。
    void ensureDingtalkDws().catch(() => {});
  }
}

// ── dws CLI 认证探测 ──────────────────────────────────────────────
//
// 客户可能不走应用内扫码，而是自己装 dws 并 `dws auth login`（浏览器 OAuth 授权）。
// dws 自己的令牌存在它的独立存储（keychain/加密文件）里，我们的 dingtalk-token.enc
// 完全看不到 → MCP 市场卡片会误判为「未链接」。这里用 `dws auth status`（JSON 输出）
// 探测 CLI 侧是否已认证，作为链接状态的第二信号源。相关背景见记忆
// [[dingtalk-mcp-layer-split]] 与 [[dingtalk-sender-is-token-owner]]。

export interface DingtalkDwsAuthInfo {
  authenticated: boolean;
  corpId?: string;
  corpName?: string;
  userId?: string;
  userName?: string;
  /** ISO 字符串（dws 返回本地时区字符串，直接透传不换算）。 */
  expiresAt?: string;
}

let dwsAuthCache: { at: number; info: DingtalkDwsAuthInfo } | null = null;
// `dws auth status` 每次都是 spawn + node 冷启动 + 可能触发 token 刷新，
// 卡片挂载/配置变更都会调，加个短 TTL 缓存避免反复生起进程。
const DWS_AUTH_CACHE_MS = 30_000;

/**
 * 最近一次探测到的已登录账号身份（userId / userName），进程级、不过期。
 *
 * 给钉钉考勤闸门用（openclaw-extensions/nextwork-dingtalk-guard）：闸门要判断
 * 「这条 dws attendance 命令查的是不是本人」，需要当前账号的 userId。身份经网关
 * 进程 env 交给插件，而 env 在网关启动时就固定了——所以这里留一份快照，供
 * injectDwsGuardIdentityToEnv **只读不探测**地取用。
 *
 * 为什么不直接在网关启动时探测：`dws auth status` 实测约 1s（spawn + node 冷启动），
 * 同步跑在网关启动路径上不可接受。快照由本来就在跑的探测链路顺手喂
 * （连接器卡片轮询、扫码登录回调都走 getDingtalkDwsAuth）。
 *
 * 失败方向：快照缺失 / 过期（换了账号还没被探测到）时闸门按「从严」处理——
 * 指定的 userId 与快照对不上就拦，而不是放行。宁可误拦，不能把本人数据安到别人头上。
 */
let lastKnownDwsIdentity: { userId: string; userName?: string } | null = null;

/**
 * 把钉钉考勤闸门要用的本人身份写进网关进程 env。**只读快照、不触发探测**，
 * 没有快照就不写（闸门随之进入从严模式）。与 injectDwsBinDirToPath 同处调用：
 * 同一次网关启动里 dws 用哪个身份，闸门就拿哪个身份。
 */
export function injectDwsGuardIdentityToEnv(env: Record<string, string | undefined>): void {
  const identity = lastKnownDwsIdentity;
  if (!identity) {
    // 显式清掉：env 可能继承自带旧值的环境（开发态 / 重启复用）。
    delete env.NEXTWORK_DINGTALK_SELF_USER_ID;
    delete env.NEXTWORK_DINGTALK_SELF_USER_NAME;
    return;
  }
  env.NEXTWORK_DINGTALK_SELF_USER_ID = identity.userId;
  if (identity.userName) {
    env.NEXTWORK_DINGTALK_SELF_USER_NAME = identity.userName;
  } else {
    delete env.NEXTWORK_DINGTALK_SELF_USER_NAME;
  }
}

/** 找到可调用的 dws（userData 安装版优先，其次 PATH 上的全局版）。 */
function resolveDwsCommand(): string | null {
  const installed = getDwsBinaryPath();
  if (existsSync(installed)) {
    return process.platform === 'win32' ? `"${installed}"` : installed;
  }
  return dwsFoundOnPath() ? 'dws' : null;
}

/**
 * 定位内置版 dws 的 **node 脚本入口**（`node_modules/dingtalk-workspace-cli/<bin>`）。
 *
 * 为什么要绕开 `.bin/dws.cmd`：win32 上那是 npm 生成的批处理 shim，用 `shell: true`
 * 起它，链路是 `cmd.exe → dws.cmd → node → dws.exe`，其中 cmd.exe 与 dws.exe 都是
 * 控制台程序，Windows 各给它们分配一个新控制台窗口 —— 客户机实测的「每 30 秒黑窗
 * 一闪」正是这两个 conhost（父进程的 windowsHide 只按住直接被 spawn 的那一个）。
 *
 * dws 的 bin 本身就是 node 脚本，用 Electron 的 node（ELECTRON_RUN_AS_NODE）直接跑，
 * 链路上一个控制台程序都没有。入口路径以包内 package.json 的 `bin` 字段为准，
 * 不硬编码相对路径（包结构升级时不会静默失效）。
 */
function resolveDwsJsEntry(): string | null {
  const pkgDir = join(getDwsToolsDir(), 'node_modules', DWS_PACKAGE);
  try {
    const pkgJsonPath = join(pkgDir, 'package.json');
    if (!existsSync(pkgJsonPath)) return null;
    const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf-8')) as {
      bin?: string | Record<string, string>;
    };
    const bin = pkg.bin;
    const rel =
      typeof bin === 'string'
        ? bin
        : bin && typeof bin === 'object'
          ? (bin.dws ?? Object.values(bin)[0])
          : undefined;
    if (!rel) return null;
    const entry = join(pkgDir, rel);
    return existsSync(entry) ? entry : null;
  } catch {
    return null;
  }
}

/** 一次 dws 调用的完整描述（命令 + 固定参数 + 环境 + 是否需要 shell）。 */
interface DwsInvocation {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  shell: boolean;
  /** 日志用：本次实际定位到的 dws（js 入口路径或 .cmd 路径）。 */
  label: string;
}

/**
 * 解析这次的 dws 该怎么起。**三处调用（auth status / auth logout / auth login）
 * 必须统一走这里** —— 历史上探测与授权两条运行时路径各写各的 spawn 参数，漏改
 * 一处就会单独复发黑窗或单独复发 127 秒退（见 buildDwsRuntimeEnv 的注释）。
 *
 * 优先直跑 js（无控制台窗口）；拿不到 js 入口（包结构变了 / 只有 PATH 上的旧版）
 * 才退回 `.cmd` + shell 的老路径，保证功能不退化。
 */
function resolveDwsInvocation(): DwsInvocation | null {
  const env = buildDwsRuntimeEnv();
  const jsEntry = resolveDwsJsEntry();
  if (jsEntry) {
    const args: string[] = [];
    // dws 自己还会 spawn 它的原生 dws.exe —— 那也是控制台程序，光让最外层不带
    // 窗口不够。用 --require 把 windowsHide 补丁注入 dws 进程，让它的后代链继承。
    // （用命令行参数而非 NODE_OPTIONS：路径含空格时后者会被拆成两段。）
    const hideScript = ensureWindowsHideScript();
    if (hideScript) {
      args.push('--require', hideScript);
    }
    args.push(jsEntry);
    return {
      command: getElectronNodeRuntimePath(),
      args,
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
      shell: false,
      label: jsEntry,
    };
  }
  const command = resolveDwsCommand();
  if (!command) return null;
  return { command, args: [], env, shell: process.platform === 'win32', label: command };
}

// node shim 目录只解析一次（建 shim 是文件写 + 日志追加，探测路径 15s 轮询会反复调）。
let dwsNodeShimDirCache: string | null | undefined;

function dwsNodeShimDir(): string | null {
  if (dwsNodeShimDirCache === undefined) {
    dwsNodeShimDirCache = ensureElectronNodeShim(getElectronNodeRuntimePath());
  }
  return dwsNodeShimDirCache;
}

/**
 * 运行 dws 时的 env：必须把 Electron 的 node shim 前置进 PATH，并带上 shim 脚本
 * 依赖的 LOBSTERAI_ELECTRON_PATH。
 *
 * dws 的 bin 是 `#!/usr/bin/env node` 脚本，而 GUI 启动的 app 在 macOS 上 PATH
 * 只有 /usr/bin:/bin:/usr/sbin:/sbin —— 没有 node，直接 spawn 会在 127 上秒退。
 * 安装路径（installBundledDws）早已前置 shim，但探测（auth status）与授权
 * （auth login）这两条运行时路径漏了：表现为 B 轨恒 authed=false，且点「连接」
 * 时 dws 进程启动即退、授权链接从未输出、**授权窗永远不弹**（客户机 2026-09-16
 * 报的「点钉钉没有授权弹窗」即此），与 9-11 修的 npm 127 是同一根因。
 */
function buildDwsRuntimeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LOBSTERAI_ELECTRON_PATH: getElectronNodeRuntimePath(),
  };
  const shimDir = dwsNodeShimDir();
  if (shimDir) {
    const pathSep = process.platform === 'win32' ? ';' : ':';
    env.PATH = [shimDir, process.env.PATH || ''].filter(Boolean).join(pathSep);
  }
  return env;
}

/**
 * B 轨探测结论的去重日志。
 *
 * getDingtalkDwsAuth 挂在「连接器卡片」的 15s 轮询上，失败原因不变时若每次都记，
 * 一天就能把 cowork.log 刷满。所以按「失败签名」去重：同样的 exit/stdout/stderr
 * 只记第一次，原因变了（比如装上 dws 后换了种失败方式）才再记一条。
 */
let lastDwsProbeLogKey = '';

function logDwsProbeOnce(key: string, message: string): void {
  if (key === lastDwsProbeLogKey) return;
  lastDwsProbeLogKey = key;
  coworkLog('WARN', 'dingtalk-dws', message);
}

/**
 * 探测 dws CLI 是否已认证。解析 `dws auth status` 的 JSON 输出
 * （{"success":true,"authenticated":true,"token_valid":true,...}）。
 * dws 缺失 / 未认证 / 不可解析一律按未认证处理，不抛异常。
 */
export function getDingtalkDwsAuth(): DingtalkDwsAuthInfo {
  const now = Date.now();
  if (dwsAuthCache && now - dwsAuthCache.at < DWS_AUTH_CACHE_MS) {
    return dwsAuthCache.info;
  }
  const info: DingtalkDwsAuthInfo = { authenticated: false };
  const invocation = resolveDwsInvocation();
  if (!invocation) {
    logDwsProbeOnce(
      'no-command',
      'B轨探测：未能定位 dws（内置版未安装，PATH 上也没有）→ 按未认证处理',
    );
  } else {
    try {
      const result = spawnSync(invocation.command, [...invocation.args, 'auth', 'status'], {
        encoding: 'utf-8',
        timeout: 8000,
        windowsHide: true,
        shell: invocation.shell,
        // 缺 node shim 时 dws 在 127 上秒退，探测恒为未认证（B 轨永远 authed=false）。
        env: invocation.env,
      });
      const stdout = (result.stdout || '').trim();
      let json: Record<string, unknown> | null = null;
      try {
        json = JSON.parse(stdout) as Record<string, unknown>;
      } catch {
        json = null;
      }
      if (json && json.authenticated === true) {
        info.authenticated = true;
        info.corpId = typeof json.corp_id === 'string' ? json.corp_id : undefined;
        info.corpName = typeof json.corp_name === 'string' ? json.corp_name : undefined;
        info.userId = typeof json.user_id === 'string' ? json.user_id : undefined;
        info.userName = typeof json.user_name === 'string' ? json.user_name : undefined;
        info.expiresAt = typeof json.expires_at === 'string' ? json.expires_at : undefined;
        // 考勤闸门的身份快照：只有拿到 userId 才更新（见 lastKnownDwsIdentity 注释）。
        if (info.userId) {
          lastKnownDwsIdentity = { userId: info.userId, ...(info.userName ? { userName: info.userName } : {}) };
        }
      } else {
        // dws 明确回答「未登录」才是真登出，这时清掉闸门身份快照。探测本身失败
        // （dws 跑不起来 / 输出不可解析）不清：那种情况 info.authenticated 也是 false，
        // 但账号其实没变，清掉只会让闸门误拦本人的查询。
        if (json && json.authenticated === false) {
          lastKnownDwsIdentity = null;
        }
        // 未认证的**原因**必须落盘：dws 秒退（缺 node / 架构不符）时 stdout 是空的，
        // 只知道「未认证」根本分不清是「没授权」还是「dws 压根跑不起来」。
        const stderr = String(result.stderr || '').trim();
        logDwsProbeOnce(
          `${result.status ?? '?'}|${stdout.slice(0, 300)}|${stderr.slice(0, 300)}|${result.error?.message ?? ''}`,
          `B轨探测：dws auth status 未认证 · command=${invocation.label} · exit=${result.status ?? '?'} · stdout=${stdout || '(空)'} · stderr=${stderr.slice(0, 300) || '(空)'} · error=${result.error ? result.error.message : '(无)'}`,
        );
      }
    } catch (error) {
      logDwsProbeOnce(
        `throw:${error instanceof Error ? error.message : String(error)}`,
        `B轨探测异常：${error instanceof Error ? error.message : String(error)} · command=${invocation.label}`,
      );
    }
  }
  dwsAuthCache = { at: now, info };
  return info;
}

/** 清掉认证缓存，让下一次 getDingtalkDwsAuth 重新探测（CLI 登录轮询用）。 */
export function clearDingtalkDwsAuthCache(): void {
  dwsAuthCache = null;
}

export interface DingtalkDwsResetResult {
  /** `dws auth logout` 是否成功（dws 没有该子命令 / 未安装时为 false） */
  loggedOut: boolean;
  /** 是否清掉了旧版 dws 遗留的 ~/.dws/.data 令牌 */
  removedLegacyToken: boolean;
  message: string;
}

/** `dws auth logout` 的输出，只用于日志（成败都要留下证据）。 */
interface DwsLogoutOutput {
  stdout: string;
  stderr: string;
  /** 非正常退出时的说明（超时 / 调用异常 / exit code），拼进日志。 */
  note?: string;
}

function logDwsLogoutResult(loggedOut: boolean, output: DwsLogoutOutput): void {
  // 成败都记账：dws 若不支持 auth logout（旧版 / 子命令改名），这行是唯一能
  // 看出「B 轨其实没清掉」的地方——否则界面显示重置成功、实际还连着。
  coworkLog(
    loggedOut ? 'INFO' : 'WARN',
    'dingtalk-dws',
    loggedOut
      ? `重置 B 轨：dws auth logout 成功${output.note ? `（${output.note}）` : ''}`
      : `重置 B 轨：dws auth logout 未成功（${output.note ? `${output.note} · ` : ''}stdout=${output.stdout.trim().slice(0, 200) || '(空)'} · stderr=${output.stderr.trim().slice(0, 200) || '(空)'}）`,
  );
}

/**
 * 收尾：兜底删旧版令牌 + 清探测缓存 + 组装结果。同步/异步两条路共用这一份，
 * 避免「改了同步版忘了异步版」的逻辑漂移。
 */
function finishDingtalkDwsReset(loggedOut: boolean): DingtalkDwsResetResult {
  // 兜底：旧版 dws（<1.0.53）的 ~/.dws/.data 文件式令牌。**只删这一个令牌路径，
  // 不删整个 ~/.dws 目录**——同目录下还可能放 dws 自己的配置，删宽了会连带毁掉。
  const dwsLegacyToken = join(homedir(), '.dws', '.data');
  let removedLegacyToken = false;
  if (existsSync(dwsLegacyToken)) {
    try {
      rmSync(dwsLegacyToken, { recursive: true, force: true });
      removedLegacyToken = true;
    } catch (error) {
      coworkLog(
        'WARN',
        'dingtalk-dws',
        `重置 B 轨：删除 ~/.dws/.data 失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  clearDingtalkDwsAuthCache();
  // 用户主动断开 B 轨：闸门身份快照立即作废，不等下一次探测。
  // 即便 dws auth logout 未生效（loggedOut=false），此时用户意图明确是「断开」，
  // 下一次探测若仍是已登录会重新把身份喂回来，所以这里清掉是安全的。
  lastKnownDwsIdentity = null;
  return {
    loggedOut,
    removedLegacyToken,
    message: [
      loggedOut ? 'dws 已登出' : 'dws 登出未生效',
      removedLegacyToken ? '已清理旧版 .data 令牌' : '无旧版令牌残留',
    ].join('、'),
  };
}

const DWS_LOGOUT_TIMEOUT_MS = 15_000;

/**
 * 重置 B 轨 dws 授权（连接器卡片「重置」按钮 + 登出链共用）。
 *
 * dws 的令牌存在它自己的存储里：新版（>=1.0.53）走 macOS keychain / Windows DPAPI，
 * 旧版走 `~/.dws/.data` 文件。这里优先让 CLI 自己登出（它最清楚该清哪条 keychain），
 * 再兜底删 `~/.dws` 覆盖混装过旧版的机器。
 * 不碰 dws 的安装目录（dws-tools）——重置的是授权，不是把 CLI 卸了重装。
 *
 * 实现是异步的（`spawn` + Promise，不是 `spawnSync`）：`spawnSync` 会阻塞主进程
 * 事件循环最长 DWS_LOGOUT_TIMEOUT_MS，而这条链有两个调用方——「重置」按钮（用户
 * 在等结果，卡一下尚可忍）和登出（用户点完「退出登录」就该回登录页，卡 15 秒就是
 * 界面假死）。与其维护同步/异步两份实现，不如统一异步：调用方 `await` 一下即可。
 */
export function resetDingtalkDwsAuth(): Promise<DingtalkDwsResetResult> {
  const invocation = resolveDwsInvocation();
  if (!invocation) {
    coworkLog('WARN', 'dingtalk-dws', '重置 B 轨：未定位到 dws，仅做 ~/.dws 兜底清理');
    return Promise.resolve(finishDingtalkDwsReset(false));
  }

  return new Promise<DingtalkDwsResetResult>(resolve => {
    let settled = false;
    const settle = (loggedOut: boolean): void => {
      if (settled) return;
      settled = true;
      resolve(finishDingtalkDwsReset(loggedOut));
    };

    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const collectedOutput = (note?: string): DwsLogoutOutput => ({
      stdout: stdoutChunks.join(''),
      stderr: stderrChunks.join(''),
      note,
    });

    try {
      const child = spawn(invocation.command, [...invocation.args, 'auth', 'logout'], {
        windowsHide: true,
        shell: invocation.shell,
        env: invocation.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stdout?.on('data', chunk => stdoutChunks.push(String(chunk)));
      child.stderr?.on('data', chunk => stderrChunks.push(String(chunk)));

      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // 进程可能已经自己退出了，忽略。
        }
        logDwsLogoutResult(false, collectedOutput('超时'));
        settle(false);
      }, DWS_LOGOUT_TIMEOUT_MS);

      child.on('error', error => {
        clearTimeout(timer);
        coworkLog(
          'WARN',
          'dingtalk-dws',
          `重置 B 轨：dws auth logout 调用异常：${error.message}`,
        );
        settle(false);
      });

      child.on('close', code => {
        clearTimeout(timer);
        const loggedOut = code === 0;
        logDwsLogoutResult(loggedOut, collectedOutput(`exit=${code ?? '?'}`));
        settle(loggedOut);
      });
    } catch (error) {
      coworkLog(
        'WARN',
        'dingtalk-dws',
        `重置 B 轨：dws auth logout 调用异常：${error instanceof Error ? error.message : String(error)}`,
      );
      settle(false);
    }
  });
}

export const DINGTALK_CLI_LOGIN_TIMEOUT_MS = 6 * 60 * 1000;

export type DingtalkCliLoginResult =
  | { success: true; authenticated: boolean }
  | { success: false; code: 'no_dws' | 'timeout' | 'error'; message: string };

/**
 * 备选授权方案：跑 `dws auth login` 走 CLI/浏览器 OAuth（应用内扫码被组织
 * 策略卡住、或客户更愿意在浏览器里授权时的路径）。dws 自己会拉起系统浏览器，
 * 完成后令牌写进 dws 自己的存储；这里轮询 `dws auth status` 直到认证成功。
 */
export async function runDingtalkCliLogin(): Promise<DingtalkCliLoginResult> {
  const dws = await ensureDingtalkDws();
  if (!dws.present) {
    return { success: false, code: 'no_dws', message: dws.message };
  }
  const invocation = resolveDwsInvocation();
  if (!invocation) {
    return { success: false, code: 'no_dws', message: '未能定位 dws 可执行文件' };
  }
  try {
    const child = spawn(invocation.command, [...invocation.args, 'auth', 'login', '--recommend'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      shell: invocation.shell,
      // 与 in-app 授权同一根因：缺 node shim 时 dws 秒退，浏览器授权页开不出来。
      env: invocation.env,
    });
    child.unref?.();
    coworkLog('INFO', 'dingtalk-dws', 'dws auth login launched, polling auth status');
    // 浏览器授权这条路 dws 同样可能弹原生授权确认窗（同样被前台锁压底），照抬。
    const raiser = startDwsAuthWindowRaiser(DINGTALK_CLI_LOGIN_TIMEOUT_MS);
    try {
      const deadline = Date.now() + DINGTALK_CLI_LOGIN_TIMEOUT_MS;
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        clearDingtalkDwsAuthCache();
        if (getDingtalkDwsAuth().authenticated) {
          coworkLog('INFO', 'dingtalk-dws', 'dws auth login completed');
          return { success: true, authenticated: true };
        }
      }
      return { success: false, code: 'timeout', message: 'CLI 授权超时，请关闭浏览器窗口后重试' };
    } finally {
      raiser?.stop();
    }
  } catch (error) {
    return { success: false, code: 'error', message: error instanceof Error ? error.message : '启动 dws 授权失败' };
  }
}

/** 定位内置 npm-cli.js：包内 app.asar.unpacked/node_modules/npm 或开发态项目 node_modules。 */
function resolveNpmCliJs(): string | null {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'npm', 'bin', 'npm-cli.js')]
    : [join(app.getAppPath(), 'node_modules', 'npm', 'bin', 'npm-cli.js')];
  for (const c of candidates) {
    if (existsSync(c)) {
      return c;
    }
  }
  return null;
}

/**
 * 检查 dws，缺失则自动安装。
 * - 已可用（userData 已装 / PATH 已有）→ 秒回 present:true。
 * - 缺失 → 用 ELECTRON_RUN_AS_NODE=1 跑内置 npm-cli.js install --prefix 进 userData。
 * 失败不抛异常，以 present:false 返回（A 轨不依赖 dws，连接流程应继续）。
 *
 * presence 判据必须是「.bin 启动器存在 **且** 包内 js 入口存在」双层校验，
 * 不能只看 .bin/dws.cmd（2026-11-03 线上事故）：npm EPERM 半途而废会留下
 * 「.cmd 在、bin/dws.js 缺」的半残包，单查 .cmd 就 skip install，残包永远
 * 不会被重装，B 轨授权从此每次 MODULE_NOT_FOUND（dws already available 这条
 * 日志在那种现场是假阳性，不是健康证据）。
 */
export async function ensureDingtalkDws(
  onMessage?: (message: string) => void,
): Promise<DingtalkDwsCheckResult> {
  // 内置锁定版已装 → 直接可用（无需探测 PATH）。但 .bin 只是 npm 的启动器 shim，
  // 真正的运行入口是包内 js——两者都在才算装好；只有 .cmd 的半残包走清场重装。
  if (existsSync(getDwsBinaryPath())) {
    const jsEntry = resolveDwsJsEntry();
    if (jsEntry) {
      coworkLog('INFO', 'dingtalk-dws', 'dws already available, skip install');
      return { present: true, installed: false, message: 'dws 已就绪' };
    }
    // 2026-11-03 线上（客户机 12315）：npm EPERM 留下半残包 + 旧判据只查 .cmd
    // → 永不重装 → B 轨授权死循环。入口缺失绝不能当 present 放行。
    coworkLog(
      'WARN',
      'dingtalk-dws',
      `dws 安装不完整（${getDwsBinaryPath()} 存在但包内 js 入口缺失），清理后重装 · dir=${getDwsToolsDir()}`,
    );
    onMessage?.('检测到钉钉工作台 CLI 安装损坏，正在自动修复…');
    // 残包要清干净再装：npm install --prefix 对既有残树只做增量修补，修不齐
    // 缺文件。走 removeDirTreeSafely（lstat 只 unlink 不进入，杜绝 junction 逃逸）。
    await removeDwsToolsDir();
    if (existsSync(getDwsToolsDir())) {
      // 清不干净（文件被占用）就直接重装大概率复发 EPERM，先明说，别让用户
      // 在「修复中」的无声死循环里等。
      const msg = 'dws 修复失败：安装目录被占用无法清理，请关闭其他程序后重试（必要时重启应用）';
      coworkLog('ERROR', 'dingtalk-dws', `残包清理失败（EPERM/占用），放弃本次重装 · dir=${getDwsToolsDir()}`);
      return { present: false, installed: false, message: msg };
    }
  }
  // PATH 上有 dws：仅当它是新版（>=1.0.53，keychain/DPAPI 存储）才当「可用」跳过；
  // 旧版（<1.0.53，读 ~/.dws/.data 文件式令牌）不能省——继续装内置锁定版，
  // 让全会话统一走新版存储，杜绝「新对话查得到日历、旧对话报 .data 不存在」的分叉。
  if (dwsFoundOnPath()) {
    const pathVersion = getPathDwsVersion();
    if (pathVersion === null || compareDwsVersions(pathVersion, DWS_KEYCHAIN_MIN_VERSION) >= 0) {
      coworkLog('INFO', 'dingtalk-dws', `dws 已在 PATH（v${pathVersion ?? '?'}），跳过安装`);
      return { present: true, installed: false, message: `dws 已就绪（v${pathVersion ?? '?'}）` };
    }
    coworkLog(
      'WARN',
      'dingtalk-dws',
      `PATH 上是旧版 dws ${pathVersion}（<${DWS_KEYCHAIN_MIN_VERSION}，读 ~/.dws/.data 文件式令牌）。` +
        `继续安装内置锁定版 ${DWS_PACKAGE_VERSION}，全会话统一走新版存储`,
    );
  }

  // 有人在装（多条 spawn 链并发触发）→ 共享同一次安装结果。
  if (dwsInstallInFlight) {
    return dwsInstallInFlight;
  }
  dwsInstallInFlight = installBundledDws(onMessage).finally(() => {
    dwsInstallInFlight = null;
  });
  return dwsInstallInFlight;
}

/**
 * 清掉 dws-tools 安装目录（重装前清场）。
 * 必须走 removeDirTreeSafely：rmSync(recursive) 会跟着 junction 走进目标，
 * 万一树里出现指回别处的链接就是第二个 2026-09-26「删插件变成删引擎」事故。
 */
async function removeDwsToolsDir(): Promise<void> {
  await removeDirTreeSafelyAsync(getDwsToolsDir());
}

/** 用内置 Electron Node + npm 把锁定版 dws 装进 userData/dws-tools 的实际安装体。 */
async function installBundledDws(
  onMessage?: (message: string) => void,
): Promise<DingtalkDwsCheckResult> {
  const npmCliJs = resolveNpmCliJs();
  if (!npmCliJs) {
    const msg = `无法定位内置 npm（${app.isPackaged ? 'app.asar.unpacked' : '项目 node_modules'} 缺失 npm-cli.js）`;
    coworkLog('ERROR', 'dingtalk-dws', msg);
    return { present: false, installed: false, message: msg };
  }

  const prefixDir = getDwsToolsDir();
  // 安装前置清场：把上一轮（可能半残的）安装树先删掉，保证 npm 面对的是干净
  // prefix——增量修补修不齐缺文件。清不干净（EPERM/占用）别硬跑 npm：多半复发
  // 同样的半残，先给用户可读的失败提示，排查线索在日志。
  await removeDwsToolsDir();
  if (existsSync(prefixDir)) {
    const msg = 'dws 安装失败：安装目录被占用，请关闭其他程序后重试（必要时重启应用）';
    coworkLog('ERROR', 'dingtalk-dws', `安装前清场失败（EPERM/占用），放弃 npm install · dir=${prefixDir}`);
    return { present: false, installed: false, message: msg };
  }
  coworkLog('INFO', 'dingtalk-dws', `Installing ${DWS_PACKAGE}@${DWS_PACKAGE_VERSION} -> ${prefixDir}`);
  onMessage?.(`未检测到钉钉工作台 CLI，正在自动下载（首次约几十秒）…`);

  // dws 包带 postinstall（node install.js），npm 跑生命周期脚本时按 PATH 找
  // `node`。GUI 启动的 app 在 macOS 上 PATH 只有 /usr/bin:/bin:/usr/sbin:/sbin
  // ——没有 node，postinstall 直接 127「command not found」（2026-09-11 用户
  // Intel Mac 实测：npm error code 127，2.7s 死，与网络/代理无关）。解法复用
  // ensureElectronNodeShim：在 userData/cowork/bin 造 node/npm/npx shim（转发到
  // Electron 内置 node），前置进本次 spawn 的 PATH。
  const electronNodePath = getElectronNodeRuntimePath();
  const shimDir = ensureElectronNodeShim(electronNodePath);
  const installEnv: Record<string, string> = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    LOBSTERAI_ELECTRON_PATH: electronNodePath,
  };
  if (shimDir) {
    const pathSep = process.platform === 'win32' ? ';' : ':';
    installEnv.PATH = [shimDir, process.env.PATH || ''].filter(Boolean).join(pathSep);
    coworkLog('INFO', 'dingtalk-dws', `Install PATH 前置 node shim 目录（postinstall 需要 node）：${shimDir}`);
  }

  const result = await new Promise<{ ok: boolean; output: string }>((resolve) => {
    const child = spawn(
      process.execPath,
      [
        npmCliJs,
        'install',
        '--prefix', prefixDir,
        '--no-audit', '--no-fund',
        '--registry', NPM_REGISTRY,
        `${DWS_PACKAGE}@${DWS_PACKAGE_VERSION}`,
      ],
      {
        cwd: app.getPath('temp'),
        env: installEnv,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let output = '';
    child.stdout?.on('data', (buf: Buffer) => { output += buf.toString(); });
    child.stderr?.on('data', (buf: Buffer) => { output += buf.toString(); });
    const timer = setTimeout(() => {
      child.kill();
      resolve({ ok: false, output: `${output}\n[安装超时 ${Math.floor(INSTALL_TIMEOUT_MS / 1000)}s]` });
    }, INSTALL_TIMEOUT_MS);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, output: String(err) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, output });
    });
  });

  if (!result.ok) {
    // npm 的原始输出（EACCES 权限、registry 不通、postinstall 缺 node…）只进日志：
    // 它是英文堆栈、还带用户主目录绝对路径（如 /Users/<name>/.npm/_cacache/tmp），
    // 拼进 message 就会被界面整段贴给用户。message 是给用户看的一句话，排查现场
    // 在日志里。
    const detail = (result.output || '').trim().slice(0, 300) || '未知错误';
    coworkLog('ERROR', 'dingtalk-dws', `dws 下载失败：${detail}`);
    return { present: false, installed: false, message: '工作台 CLI 下载失败' };
  }

  // 安装成功的校验也必须双层：.bin 启动器 + 包内 js 入口，缺一不可。npm 的
  // cleanup 阶段可能在 install 报错前就 unlink 掉部分文件（2026-11-03 现场：
  // .cmd 留着、bin/dws.js 没了），只查 .cmd 会把残包当成功交付。
  if (!existsSync(getDwsBinaryPath())) {
    const msg = 'dws 下载完成但未生成可执行文件';
    coworkLog('ERROR', 'dingtalk-dws', msg);
    return { present: false, installed: false, message: msg };
  }
  const jsEntry = resolveDwsJsEntry();
  if (!jsEntry) {
    const msg = 'dws 下载完成但包体不完整（入口文件缺失），请重试连接';
    coworkLog(
      'ERROR',
      'dingtalk-dws',
      `安装后校验失败：.bin 存在但 js 入口缺失 · dir=${getDwsToolsDir()} · tail=${(result.output || '').trim().slice(-300)}`,
    );
    return { present: false, installed: false, message: msg };
  }

  coworkLog('INFO', 'dingtalk-dws', `dws installed to ${getDwsBinaryPath()} (entry=${jsEntry})`);
  onMessage?.('钉钉工作台 CLI 就绪');
  return { present: true, installed: true, message: `dws ${DWS_PACKAGE_VERSION} 已就绪（B 轨技能可用）` };
}

// ── dws 原生授权确认窗层级抬升（win32）───────────────────────────────
//
// 现象（ARM 客户机 2026-11-03 实测）：dws auth login 运行期间，dws.exe（Go +
// lxn/walk 原生 Win32 GUI）会自己弹一个「DingTalk-Workspace」授权确认小窗（含
// 「取消登录」按钮）。dws 是我们用 windowsHide 拉起的后台进程，拿不到 Windows
// 前台激活权（前台锁），这个窗一建出来就落在 Z 序最底部——压在 NextWork 主窗
// 等一切应用之下，客户看到的就是「点授权/点头像没反应」。二进制里没有能抑制
// 该原生窗的旗标（只有 no-browser / recommend），只能反着来：login 运行期间用
// PowerShell 轮询枚举顶层窗口，凡标题含 DingTalk-Workspace 的一律抬到前台。
//
// 细节约束：
// - 每个窗口句柄只抬一次，不跟用户抢焦点：用户主动把它切到后面后不再掀回来；
//   弹窗重新出现（新句柄）会再抬。
// - 直接 SetForegroundWindow 可能被前台锁拒（调用方是后台拉起的进程树），失败时
//   先合成一次 Alt 键事件再试（Windows 前台锁的标准绕法）。
// - 抬升事件追加到脚本同目录的 raise_dws_auth_window.log，联调时对时间线用。
// - 只匹配 DingTalk-Workspace（客户机实测的窗体标题）。我们自己的授权窗标题是
//   「钉钉工作台授权」，不会误抬。
const DWS_WINDOW_RAISE_TITLE = 'DingTalk-Workspace';

// PowerShell 脚本体。刻意纯 ASCII：避免任何编码坑（无 BOM / UTF-16 往返）。
// C# 侧用 C#2 匿名委托（不用 lambda）：Add-Type 走 .NET Framework 的 csc，按旧
// 语言版本编译最稳。
const DWS_WINDOW_RAISE_PS1 = String.raw`param([int]$TimeoutSec = 300, [string]$ExcludePids = '', [string]$DingTalkPids = '')
$ErrorActionPreference = 'SilentlyContinue'
if (-not ('WinRaise' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;
public class WinRaise {
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lp);
  public delegate bool EnumProc(IntPtr h, IntPtr lp);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  // CharSet.Unicode is required: GetClassNameW is the UTF-16 entry point. Without it .NET
  // marshals the StringBuilder as ANSI and the class name is cut to its first character
  // ("Q" instead of "Qt51511QWindowToolSaveBits"), which silently broke confirm-window
  // matching (2026-12-02).
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int n);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L; public int T; public int R; public int B; }
  // HWND_TOPMOST=-1 / HWND_NOTOPMOST=-2. SWP_NOSIZE|SWP_NOMOVE|SWP_NOACTIVATE = 0x0001|0x0002|0x0010
  public static readonly IntPtr TOPMOST = new IntPtr(-1);
  public static readonly IntPtr NOTOPMOST = new IntPtr(-2);
  public const uint SWP_NOACTIVATE_KEEP_BOUNDS = 0x0013;
  public static bool SetTopmost(IntPtr h, bool topmost) {
    if (!IsWindow(h)) return false;
    return SetWindowPos(h, topmost ? TOPMOST : NOTOPMOST, 0, 0, 0, 0, SWP_NOACTIVATE_KEEP_BOUNDS);
  }
  public static bool IsTopmost(IntPtr h) {
    return (GetWindowLong(h, -20) & 0x00000008) != 0;
  }
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int idx);
  // Full window state for diagnostics. Every field answers one "why can't I see it" question:
  // rect (off-screen? zero size?), exstyle bits (topmost / noactivate / toolwindow), style
  // (disabled / visible), iconic (minimized), owner (owned windows stay above their owner),
  // and the process it belongs to (is it the DingTalk client or something else?).
  public static string Describe(IntPtr h) {
    if (!IsWindow(h)) return "hwnd=" + h + " (destroyed)";
    StringBuilder t = new StringBuilder(256); GetWindowText(h, t, 256);
    StringBuilder c = new StringBuilder(256); GetClassNameW(h, c, 256);
    RECT r; GetWindowRect(h, out r);
    int ex = GetWindowLong(h, -20);
    int st = GetWindowLong(h, -16);
    uint pid; GetWindowThreadProcessId(h, out pid);
    return "hwnd=" + h + " pid=" + pid + " class=" + c.ToString()
      + " rect=" + r.L + "," + r.T + "," + (r.R - r.L) + "x" + (r.B - r.T)
      + " exstyle=0x" + ex.ToString("X8") + " style=0x" + st.ToString("X8")
      + " topmost=" + ((ex & 0x8) != 0) + " noactivate=" + ((ex & 0x08000000) != 0)
      + " tool=" + ((ex & 0x80) != 0) + " layered=" + ((ex & 0x80000) != 0)
      + " visible=" + IsWindowVisible(h) + " iconic=" + IsIconic(h)
      + " disabled=" + ((st & 0x08000000) != 0) + " owner=" + GetWindow(h, 4)
      + " fg=" + (GetForegroundWindow() == h);
  }
  // Z-order position of a window among visible top-level windows (0 = frontmost), and the
  // titles of the visible windows stacked above it. If the confirm window is at z=5 and
  // "NextWork" is above it, the topmost flag did not take effect.
  public static string ZOrder(IntPtr target) {
    int index = -1; int count = 0;
    List<string> above = new List<string>();
    EnumWindows(delegate(IntPtr h, IntPtr lp) {
      if (!IsWindowVisible(h)) return true;
      StringBuilder sb = new StringBuilder(256);
      GetWindowText(h, sb, 256);
      int ex = GetWindowLong(h, -20);
      bool topmost = (ex & 0x8) != 0;
      string title = sb.ToString();
      if (title.Length == 0 && !topmost && h != target) return true;
      if (h == target) index = count;
      else if (index < 0 && (title.Length > 0 || topmost)) {
        uint pid; GetWindowThreadProcessId(h, out pid);
        above.Add((topmost ? "[TOPMOST]" : "") + (title.Length > 0 ? title : "(no title)") + "(pid " + pid + ")");
      }
      count++;
      return true;
    }, IntPtr.Zero);
    string list = above.Count > 6 ? string.Join(" | ", above.GetRange(0, 6).ToArray()) + " | ..." : string.Join(" | ", above.ToArray());
    return "z=" + index + "/" + count + " above=[" + list + "]";
  }
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  // excludePids is a comma-separated string on purpose: passing a PowerShell array to a
  // UInt32[] parameter fails to convert under PowerShell 5.1 ("cannot convert value").
  static bool IsExcluded(uint pid, string excludePids) {
    if (string.IsNullOrEmpty(excludePids)) return false;
    foreach (string part in excludePids.Split(',')) {
      uint x;
      if (uint.TryParse(part.Trim(), out x) && x == pid) return true;
    }
    return false;
  }
  // Pids of the DingTalk client. The class+size match is only trusted for windows owned by
  // one of these, so a 400x500 Qt tool window of some other application is never raised.
  public static bool IsDingTalkProcess(uint pid, string dingtalkPids) {
    if (string.IsNullOrEmpty(dingtalkPids)) return false;
    foreach (string part in dingtalkPids.Split(',')) {
      uint x;
      if (uint.TryParse(part.Trim(), out x) && x == pid) return true;
    }
    return false;
  }
  public static bool IsConfirmWindow(IntPtr h, string part, uint pid, string dingtalkPids) {
    StringBuilder t = new StringBuilder(256); GetWindowText(h, t, 256);
    if (t.ToString().IndexOf(part, StringComparison.OrdinalIgnoreCase) >= 0) return true;
    if (!IsDingTalkProcess(pid, dingtalkPids)) return false;
    StringBuilder c = new StringBuilder(256); GetClassNameW(h, c, 256);
    if (!c.ToString().StartsWith("Qt")) return false;
    RECT r; GetWindowRect(h, out r);
    return (r.R - r.L == 400) && (r.B - r.T == 500);
  }
  public static List<IntPtr> Collect(string part, string excludePids, string dingtalkPids) {
    List<IntPtr> found = new List<IntPtr>();
    EnumWindows(delegate(IntPtr h, IntPtr lp) {
      if (!IsWindowVisible(h)) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (IsExcluded(pid, excludePids)) return true;
      if (IsConfirmWindow(h, part, pid, dingtalkPids)) found.Add(h);
      return true;
    }, IntPtr.Zero);
    return found;
  }
  // Windows whose title contains the keyword but belong to an excluded process. Logged so
  // the record shows what was skipped and why (this is how the wrong-window bug was found).
  public static List<string> Skipped(string part, string excludePids) {
    List<string> skipped = new List<string>();
    EnumWindows(delegate(IntPtr h, IntPtr lp) {
      if (!IsWindowVisible(h)) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (!IsExcluded(pid, excludePids)) return true;
      StringBuilder sb = new StringBuilder(256);
      GetWindowText(h, sb, 256);
      if (sb.ToString().IndexOf(part, StringComparison.OrdinalIgnoreCase) < 0) return true;
      skipped.Add(Describe(h) + " title=[" + sb.ToString() + "]");
      return true;
    }, IntPtr.Zero);
    return skipped;
  }
  public static bool TryForeground(IntPtr h) {
    if (SetForegroundWindow(h)) return true;
    keybd_event(0x12, 0, 0, UIntPtr.Zero);
    bool ok = SetForegroundWindow(h);
    keybd_event(0x12, 0, 2, UIntPtr.Zero);
    return ok;
  }
}
'@
}
$deadline = (Get-Date).AddSeconds($TimeoutSec)
$raised = New-Object 'System.Collections.Generic.HashSet[long]'
$logPath = Join-Path $PSScriptRoot 'raise_dws_auth_window.log'
function Write-RaiseLog([string]$text) {
  try { Add-Content -Path $logPath -Value ((Get-Date -Format 'HH:mm:ss.fff') + ' ' + $text) -Encoding UTF8 } catch {}
}
$processNames = @{}
function Get-ProcessName([uint32]$procId) {
  if ($processNames.ContainsKey($procId)) { return $processNames[$procId] }
  $name = '?'
  try { $name = (Get-Process -Id $procId -ErrorAction SilentlyContinue).ProcessName } catch {}
  if (-not $name) { $name = '?' }
  $processNames[$procId] = $name
  return $name
}
# Process ids whose windows must never be raised. Our own auth window loads the DingTalk
# login page, whose <title> replaces the window title with "DingTalk-Workspace - ...", so a
# title-only match hits OUR window. The real confirm window belongs to the DingTalk client.
# Exclude the app's process tree (passed by the main process) and this script's own process.
$excludeList = @([uint32]$PID)
foreach ($p in ($ExcludePids -split ',')) { $n = [uint32]0; if ([uint32]::TryParse($p.Trim(), [ref]$n) -and $n -gt 0) { $excludeList += $n } }
# Passed to the C# helpers as a string; see WinRaise.IsExcluded for why.
$excludePids = ($excludeList -join ',')
Write-RaiseLog ('raiser start pid=' + $PID + ' excludePids=' + ($excludePids -join ',') + ' dingtalkPids=' + $DingTalkPids + ' screen=' + [WinRaise]::GetSystemMetrics(0) + 'x' + [WinRaise]::GetSystemMetrics(1) + ' virtual=' + [WinRaise]::GetSystemMetrics(78) + 'x' + [WinRaise]::GetSystemMetrics(79) + ' timeoutSec=' + $TimeoutSec)
$skippedLogged = @{}
$scans = 0
# Handles already raised, with the time they were raised, so the follow-up tracking
# below can re-describe them a few times and show whether anything changed afterwards.
$raisedAt = @{}
try {
  while ((Get-Date) -lt $deadline) {
    $scans++
    foreach ($s in [WinRaise]::Skipped('DingTalk-Workspace', $excludePids)) {
      if (-not $skippedLogged.ContainsKey($s)) { $skippedLogged[$s] = 1; Write-RaiseLog ('SKIP (own window, not raised): ' + $s) }
    }
    foreach ($h in [WinRaise]::Collect('DingTalk-Workspace', $excludePids, $DingTalkPids)) {
      $key = [long]$h
      if ($raised.Contains($key)) { continue }
      $procId = [uint32]0
      [void][WinRaise]::GetWindowThreadProcessId($h, [ref]$procId)
      Write-RaiseLog ('FOUND hwnd=' + $h + ' process=' + (Get-ProcessName $procId) + ' scan#' + $scans + ' BEFORE: ' + [WinRaise]::Describe($h))
      Write-RaiseLog ('FOUND hwnd=' + $h + ' BEFORE z-order: ' + [WinRaise]::ZOrder($h))
      if ([WinRaise]::IsIconic($h)) {
        [void][WinRaise]::ShowWindow($h, 9)
        Write-RaiseLog ('hwnd=' + $h + ' was minimized, restored')
      }
      $fg = [WinRaise]::TryForeground($h)
      Write-RaiseLog ('hwnd=' + $h + ' TryForeground returned=' + $fg)
      # 2026-12-02: SetForegroundWindow alone is not enough. Our auth window is modal and
      # keeps covering other windows, so the confirm window drops behind it as soon as it
      # loses focus, and this loop handles each window handle only once. Also make it
      # TOPMOST so it stays above everything regardless of focus.
      # The topmost flag is cleared two ways: releaseDwsAuthConfirmWindows in the main
      # process when auth ends (primary), and the finally block below (fallback). stop()
      # kills this process, so finally is not guaranteed to run.
      # KEEP THIS SCRIPT PURE ASCII. Windows PowerShell 5.1 reads a BOM-less .ps1 in the
      # system ANSI code page; non-ASCII bytes garble the here-string and Add-Type fails.
      $topmost = [WinRaise]::SetTopmost($h, $true)
      [void]$raised.Add($key)
      $raisedAt[$key] = Get-Date
      Write-RaiseLog ('RAISED hwnd=' + $h + ' SetTopmost returned=' + $topmost + ' AFTER: ' + [WinRaise]::Describe($h))
      Write-RaiseLog ('RAISED hwnd=' + $h + ' AFTER z-order: ' + [WinRaise]::ZOrder($h))
    }
    # Follow-up: re-describe each raised window on later passes so the log shows whether it
    # was moved, hidden, un-topmost'd or destroyed, and what ended up stacked above it.
    foreach ($key in @($raisedAt.Keys)) {
      $age = ((Get-Date) - $raisedAt[$key]).TotalSeconds
      $due = ($age -ge 1 -and $age -lt 1.8) -or ($age -ge 3 -and $age -lt 3.8) -or ($age -ge 8 -and $age -lt 8.8)
      if (-not $due) { continue }
      $h = [IntPtr]$key
      Write-RaiseLog ('TRACK hwnd=' + $h + ' +' + [math]::Round($age, 1) + 's: ' + [WinRaise]::Describe($h))
      if ([WinRaise]::IsWindow($h)) { Write-RaiseLog ('TRACK hwnd=' + $h + ' +' + [math]::Round($age, 1) + 's z-order: ' + [WinRaise]::ZOrder($h)) }
    }
    Start-Sleep -Milliseconds 300
  }
} catch {
  Write-RaiseLog ('raiser error: ' + $_.Exception.Message)
} finally {
  foreach ($h in $raised) { [void][WinRaise]::SetTopmost([IntPtr]$h, $false) }
  Write-RaiseLog ('raiser exit scans=' + $scans)
}
`;

let dwsWindowRaiserScriptPath: string | null | undefined;

/**
 * 本机钉钉客户端的进程号。给抬升脚本识别确认窗用：新版钉钉的确认窗标题只叫
 * 「DingTalk」，和主窗口同名，只能靠「属于钉钉进程 + Qt 工具窗类名 + 400x500」认。
 * 取不到返回空串——那样脚本只按标题匹配（兼容旧版钉钉的 DingTalk-Workspace 标题）。
 */
function dingtalkClientPids(): string {
  if (process.platform !== 'win32') return '';
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const psCandidates = [
    join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    'powershell.exe',
  ];
  const psExe = psCandidates.find(c => c === 'powershell.exe' || existsSync(c)) ?? 'powershell.exe';
  const result = spawnSync(
    psExe,
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      "(Get-Process -Name DingTalk -ErrorAction SilentlyContinue).Id -join ','",
    ],
    { encoding: 'utf-8', timeout: 5000, windowsHide: true },
  );
  return (result.stdout || '').replace(/\s+/g, '');
}

/**
 * 应用主进程直接启动的子进程号（Electron 的渲染 / GPU / 工具进程）。
 * 给抬升脚本做「排除自家窗口」用：Electron 窗口可能挂在主进程名下，也可能挂在
 * 渲染子进程名下，两个都要排除。用 wmic/CIM 取「父进程 = 本进程」的进程。
 * 取不到就返回空数组——那时只排除主进程，脚本仍会工作。
 */
function ownChildProcessPids(): number[] {
  if (process.platform !== 'win32') return [];
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const psCandidates = [
    join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    'powershell.exe',
  ];
  const psExe = psCandidates.find(c => c === 'powershell.exe' || existsSync(c)) ?? 'powershell.exe';
  const result = spawnSync(
    psExe,
    // 纯 ASCII。按父进程号取子进程号，逗号分隔输出。
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${Number(process.pid)}").ProcessId -join ','`,
    ],
    { encoding: 'utf-8', timeout: 5000, windowsHide: true },
  );
  const out = (result.stdout || '').trim();
  if (!out) return [];
  return out
    .split(',')
    .map(s => Number(s.trim()))
    .filter(n => Number.isInteger(n) && n > 0);
}

/** 把抬升脚本落进 userData/bin（跟 skill_windows_hide.cjs 同目录），落盘一次后缓存。 */
function ensureDwsWindowRaiserScript(): string | null {
  if (process.platform !== 'win32') return null;
  if (dwsWindowRaiserScriptPath !== undefined) return dwsWindowRaiserScriptPath;
  try {
    const dir = join(app.getPath('userData'), 'bin');
    mkdirSync(dir, { recursive: true });
    const scriptPath = join(dir, 'raise_dws_auth_window.ps1');
    writeFileSync(scriptPath, DWS_WINDOW_RAISE_PS1, 'utf8');
    dwsWindowRaiserScriptPath = scriptPath;
    return scriptPath;
  } catch (error) {
    coworkLog(
      'WARN',
      'dingtalk-dws',
      `授权弹窗抬升脚本写入失败：${error instanceof Error ? error.message : String(error)}`,
    );
    dwsWindowRaiserScriptPath = null;
    return null;
  }
}

/** 一个运行中的抬升器；stop() 杀掉轮询进程（幂等）。 */
interface DwsAuthWindowRaiser {
  stop(): void;
}

/**
 * 启动窗口抬升轮询（win32 专属；其他平台直接返回 null）。
 * durationMs 内每 700ms 扫一遍顶层窗口；返回的 raiser 由调用方在授权结束时 stop。
 * 抬升失败不影响授权流程本身——最坏情况退回原状（窗仍压在下面）。
 *
 * 三条授权链路都要挂（缺一条，那条链路上确认窗就压在底下）：
 *  - B 轨应用内授权（ensureDingtalkDwsAuth）、B 轨浏览器 CLI 授权（runDingtalkCliLogin）：
 *    dws.exe 自己弹「DingTalk-Workspace」确认窗；
 *  - A 轨应用内授权窗（dingtalkMcpAuth.startDingtalkLogin）：窗口里是钉钉网页，用户点
 *    自己的头像后，网页去调**本机钉钉客户端**，由钉钉客户端弹出同一个标题的确认窗。
 *    这个窗同样拿不到前台权（2026-12-02 实测：Windows x64，点 13 次授权无一次成功，
 *    确认窗一直压在下面；钉钉页面轮询 local/login 持续返回 11021 直到用户关窗）。
 *    11-03 那轮只挂了前两条，文档里把 A 轨判为「自己的窗口、正常拿焦点、不在症状内」，
 *    漏掉的是「A 轨窗口会间接触发同一个原生确认窗」。
 */
export function startDwsAuthWindowRaiser(durationMs: number): DwsAuthWindowRaiser | null {
  const script = ensureDwsWindowRaiserScript();
  if (!script) return null;
  const timeoutSec = Math.ceil(durationMs / 1000);
  // System32 下必有 Windows PowerShell（ARM64 Windows 也是原生件）；PATH 兜底。
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const psCandidates = [
    join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    'powershell.exe',
  ];
  const psExe = psCandidates.find(c => c === 'powershell.exe' || existsSync(c));
  // 我们自己的窗口绝不能抬：授权窗加载钉钉登录页后，网页标题会把窗口标题变成
  // 「DingTalk-Workspace - 钉钉统一身份认证」，只按标题匹配会命中它（2026-12-02 实测：
  // 被置顶的一直是我们自己的 976x728 授权窗，钉钉确认窗从没被碰到）。按进程排除：
  // 应用主进程 + 它直接启动的子进程（Electron 的渲染/GPU/工具进程都在这一层）。
  const excludePids = [process.pid, ...ownChildProcessPids()];
  try {
    const child = spawn(
      psExe ?? 'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        script,
        '-TimeoutSec',
        String(timeoutSec),
        '-ExcludePids',
        excludePids.join(','),
        '-DingTalkPids',
        dingtalkClientPids(),
      ],
      { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    // 脚本早死（Add-Type 失败等）必须留痕：否则「弹窗还是没抬起来」时无从排查。
    let stderrText = '';
    child.stderr?.on('data', (buf: Buffer) => { stderrText += buf.toString(); });
    child.on('close', (code) => {
      if (stderrText.trim()) {
        coworkLog('WARN', 'dingtalk-dws', `授权弹窗抬升脚本退出 exit=${code ?? '?'} · stderr=${stderrText.trim().slice(0, 300)}`);
      }
    });
    coworkLog(
      'INFO',
      'dingtalk-dws',
      `授权弹窗抬升已启动（${timeoutSec}s 内轮询把「${DWS_WINDOW_RAISE_TITLE}」原生授权窗抬到前台）· script=${script}`,
    );
    return {
      stop(): void {
        // 先取消置顶，再杀脚本：脚本是「每个句柄只处理一次」，被 kill 时 finally 不保证
        // 执行。顺序不能反——先 kill 就没人记得哪些窗口被置顶了。
        releaseDwsAuthConfirmWindows();
        try { child.kill(); } catch { /* already gone */ }
      },
    };
  } catch (error) {
    coworkLog(
      'WARN',
      'dingtalk-dws',
      `授权弹窗抬升启动失败：${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

/**
 * 取消所有「DingTalk-Workspace」确认窗的置顶（授权结束时调用）。
 *
 * 抬升脚本会把确认窗设成置顶（否则会被模态授权窗压到后面）。授权结束后必须撤掉：
 * 否则用户点了「取消登录」却没关掉那个小窗时，它会一直悬在所有应用最上面。
 * 不依赖脚本来做——stop() 是直接 kill 进程，脚本里的 finally 不保证执行。
 *
 * 同步执行（stop() 是同步函数），给 PowerShell 加硬超时；任何失败只记日志，
 * 不影响授权流程的收尾。非 win32 直接返回。
 */
function releaseDwsAuthConfirmWindows(): void {
  if (process.platform !== 'win32') return;
  try {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    const psCandidates = [
      join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      'powershell.exe',
    ];
    const psExe = psCandidates.find(c => c === 'powershell.exe' || existsSync(c)) ?? 'powershell.exe';
    // 纯 ASCII。枚举顶层窗口，确认窗就 SetWindowPos(HWND_NOTOPMOST)，不激活、不动位置。
    // 只处理带置顶标记的窗口，范围很小。确认窗的识别与抬升脚本一致：标题含关键字
    // （旧版钉钉），或属于钉钉进程的 Qt 工具窗且尺寸 400x500（新版钉钉，标题只叫 DingTalk）。
    // 只取消置顶、不关窗：关不关由用户（点「取消登录」）或钉钉客户端自己决定。
    const ps = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class WinUnTop {
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lp);
  public delegate bool EnumProc(IntPtr h, IntPtr lp);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int idx);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  public static readonly IntPtr NOTOPMOST = new IntPtr(-2);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L; public int T; public int R; public int B; }
  static bool InList(uint pid, string list) {
    if (string.IsNullOrEmpty(list)) return false;
    foreach (string part in list.Split(',')) {
      uint x;
      if (uint.TryParse(part.Trim(), out x) && x == pid) return true;
    }
    return false;
  }
  public static int Release(string part, string dingtalkPids) {
    int n = 0;
    EnumWindows(delegate(IntPtr h, IntPtr lp) {
      if (!IsWindowVisible(h)) return true;
      if ((GetWindowLong(h, -20) & 0x00000008) == 0) return true;
      StringBuilder sb = new StringBuilder(256);
      GetWindowText(h, sb, 256);
      bool byTitle = sb.ToString().IndexOf(part, StringComparison.OrdinalIgnoreCase) >= 0;
      if (!byTitle) {
        uint pid; GetWindowThreadProcessId(h, out pid);
        if (!InList(pid, dingtalkPids)) return true;
        StringBuilder c = new StringBuilder(256);
        GetClassNameW(h, c, 256);
        if (!c.ToString().StartsWith("Qt")) return true;
        RECT r; GetWindowRect(h, out r);
        if (!((r.R - r.L == 400) && (r.B - r.T == 500))) return true;
      }
      if (SetWindowPos(h, NOTOPMOST, 0, 0, 0, 0, 0x0013)) n++;
      return true;
    }, IntPtr.Zero);
    return n;
  }
}
'@
$r = [WinUnTop]::Release('${DWS_WINDOW_RAISE_TITLE}', '${dingtalkClientPids()}')
Write-Output ("untop=" + $r)
`;
    const result = spawnSync(
      psExe,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
      { encoding: 'utf-8', timeout: 8000, windowsHide: true },
    );
    const out = (result.stdout || '').trim();
    const err = (result.stderr || '').trim();
    coworkLog(
      'INFO',
      'dingtalk-dws',
      `授权结束，已取消确认窗置顶 · ${out || '(无输出)'}${err ? ` · stderr=${err.slice(0, 200)}` : ''}${result.error ? ` · error=${result.error.message}` : ''}`,
    );
  } catch (error) {
    coworkLog('WARN', 'dingtalk-dws', `取消确认窗置顶失败（不影响授权）：${error instanceof Error ? error.message : String(error)}`);
  }
}

// ── dws CLI 应用内授权 ─────────────────────────────────────────────
//
// 装完 dws 只是有了工具，B 轨技能跑任何查询都要 dws 先 `auth login`（与 A 轨
// mcp-gw 的扫码是两套独立的钉钉 OAuth 授权，身份都是"这台设备上扫码/授权的那个
// 钉钉账号"）。这里是用户点「连接钉钉」的第二步：dws 未认证时在应用内弹授权窗，
// 复用 loopback 流（dws 自己起 127.0.0.1 回调监听），用户扫码/授权后自动回写 ~/.dws
// 的令牌，无需去终端跑任何命令。

const DWS_AUTH_LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
// dws auth login 输出里的 authorize URL（loopback redirect 指向它自己起的端口）。
const DWS_AUTH_URL_RE = /https:\/\/login\.dingtalk\.com\/oauth2\/auth\?[^\s"'<>]+/;
// refresh token 服务端定死 30 天且不可配置（见记忆 [[dingtalk-mcp-layer-split]]）。
// 剩 5 天内时「已认证秒回」要继续生效的话，B 轨在 refresh 过期后就永久静默挂掉，
// 用户点连接又因为 authenticated 老被跳过 → 这里按到期窗口强制重走授权续期一次。
const DWS_AUTH_RENEW_MS = 5 * 24 * 60 * 60 * 1000;

/** dws auth status 吐的 expires_at 是 ISO 本地时区字符串，解析成毫秒；解析不了返回 null。 */
export function parseDwsRefreshExpiry(expiresAt?: string): number | null {
  if (!expiresAt) return null;
  const t = new Date(expiresAt).getTime();
  return Number.isFinite(t) ? t : null;
}

export interface DingtalkDwsAuthResult {
  authenticated: boolean;
  /** 本次是否真的走了授权流程（否则是探测到已认证秒回） */
  performed: boolean;
  cancelled?: boolean;
  message: string;
}

/**
 * 确保 dws 已认证；未认证时弹出应用内授权窗走 loopback login，等 auth status 转真。
 * - 已认证且 refresh 未临期 → 秒回 performed:false。
 * - 已认证但 refresh 剩 <5 天 → 不秒回，强制走一遍授权续期（30 天刷新周期服务端定死，
 *   不续 B 轨会在过期后静默挂掉，而卡片因 authenticated 恒跳过低）。
 * - 授权成功 → performed:true, authenticated:true。
 * - 用户关窗/超时/失败 → authenticated:false（续期失败时透出原状态，避免把好端端的认证降级）。
 */
export async function ensureDingtalkDwsAuth(
  parentWindow?: BrowserWindow | null,
  onMessage?: (message: string) => void,
): Promise<DingtalkDwsAuthResult> {
  const auth = getDingtalkDwsAuth();
  if (auth.authenticated) {
    const expiry = parseDwsRefreshExpiry(auth.expiresAt);
    const nearExpiry = expiry !== null && expiry - Date.now() < DWS_AUTH_RENEW_MS;
    if (!nearExpiry) {
      return { authenticated: true, performed: false, message: 'dws 已认证' };
    }
    coworkLog('INFO', 'dingtalk-dws', `dws refresh token 临期（${auth.expiresAt}），强制续期授权`);
    onMessage?.('钉钉工作台令牌即将到期，需再授权一次续期（听记/日历/待办等辅助能力）…');
  }
  const invocation = resolveDwsInvocation();
  if (!invocation) {
    // 装了但找不到可执行文件同样表现为「点连接没弹窗」，跟「dws 假装没装」要能分开。
    coworkLog(
      'WARN',
      'dingtalk-dws',
      `dws 不可用（未安装且 PATH 上没有）→ 跳过 B 轨授权 · installDir=${getDwsToolsDir()}`,
    );
    return { authenticated: false, performed: false, message: 'dws 不可用' };
  }

  coworkLog('INFO', 'dingtalk-dws', `dws not authenticated, starting in-app auth login · command=${invocation.label}`);
  onMessage?.('钉钉工作台需要授权一次（听记/日历/待办等辅助能力）…');

  return await new Promise<DingtalkDwsAuthResult>((resolve) => {
    let settled = false;
    let child: ReturnType<typeof spawn> | null = null;
    let authWindow: BrowserWindow | null = null;
    // dws 原生授权确认窗的抬升轮询：与 child 同生命周期（settle 时一起收）。
    let raiser: DwsAuthWindowRaiser | null = null;
    let output = '';

    const settle = (result: DingtalkDwsAuthResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // 收尾结果落盘：授权窗没能弹出（dws 进程启动即退）这类失败，上层只会把它
      // 压成 dwsInfo.authenticated=false，日志里若没有 message 就查不出原因。
      coworkLog(
        result.authenticated ? 'INFO' : 'WARN',
        'dingtalk-dws',
        `dws 授权结束：authenticated=${result.authenticated} performed=${result.performed} cancelled=${result.cancelled ?? false} · ${result.message}`,
      );
      if (authWindow && !authWindow.isDestroyed()) authWindow.close();
      if (child) {
        try { child.kill(); } catch { /* already gone */ }
      }
      raiser?.stop();
      resolve(result);
    };

    // 授权没走完（关窗/超时/进程出错）时先重新探测一次：
    // 这次可能是「refresh 临期强制续期」，旧令牌当下仍有效——不能把还活着的
    // 认证打成 false（ConnectDingtalk 里 eitherTrackAuthed 会因此误判整次失败）。
    const settleWithProbe = (cancelled: boolean, reason: string): void => {
      clearDingtalkDwsAuthCache();
      const info = getDingtalkDwsAuth();
      if (info.authenticated) {
        settle({
          authenticated: true,
          performed: true,
          cancelled,
          message: `dws 授权未完成（${reason}），已沿用原有令牌`,
        });
      } else {
        settle({ authenticated: false, performed: true, cancelled, message: `dws 授权未完成：${reason}` });
      }
    };

    const openAuthWindow = (url: string): void => {
      try {
        authWindow = new BrowserWindow({
          width: 960,
          height: 720,
          parent: parentWindow || undefined,
          modal: !!parentWindow,
          // 与 A 轨扫码窗一致：无边框，不显示系统标题栏/右上角系统按钮，
          // 关闭入口统一用应用内注入的 ✕（attachDingtalkAuthCloseButton 已挂牢右上角）
          frame: false,
          title: '钉钉工作台授权',
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            partition: `dingtalk-dws-auth-${randomUUID()}`,
            ...dingtalkAuthWebPreferences(),
          },
        });
        // 授权窗右上角挂 ✕ 关闭按钮（远端页面无 close 语义，走 preload 桥 IPC）。
        // 顶部盖说明横幅：这是第二次授权，得讲清楚"为什么还要再授权、为何还要
        // 再选企业与人员"，不然用户以为是重复第一步、懵着操作（选对同一账号即可）。
        registerDingtalkAuthCloseChannel();
        attachDingtalkAuthCloseButton(
          authWindow,
          '第二次授权说明：听记/日历/待办等工作台技能由独立的「钉钉工作台 CLI」提供，需再单独授权一次。请选择与刚才扫码同一家企业与账号，点确认即可——仅首次需要选择。',
        );
      } catch (error) {
        coworkLog(
          'ERROR',
          'dingtalk-dws',
          `dws 授权窗创建失败：${error instanceof Error ? error.message : String(error)} · url=${url.slice(0, 160)}`,
        );
        settle({ authenticated: false, performed: true, message: `dws 授权窗创建失败：${error instanceof Error ? error.message : String(error)}` });
        return;
      }
      // 「收到授权链接」与「窗口真建出来了」是两回事，必须分开记：客户机报
      // 「点连接没弹窗」时，配上 close 分支那条「未输出链接即退出」，一眼就能看出
      // 卡在 dws 没吐链接，还是卡在窗口创建/加载。
      coworkLog(
        'INFO',
        'dingtalk-dws',
        `dws 授权窗已创建（parent=${parentWindow ? '有' : '无'} modal=${!!parentWindow}）· url=${url.slice(0, 160)}`,
      );
      authWindow.on('closed', () => {
        authWindow = null;
        if (!settled) {
          settleWithProbe(true, '授权窗口已关闭');
        }
      });
      loadAuthUrlWithPlaceholder(authWindow, url, {
        text: '正在打开钉钉工作台授权页…',
        hint: '首次加载需要几秒',
      }).then(
        () => {
          coworkLog('INFO', 'dingtalk-dws', 'dws 授权页加载完成，等待用户在窗口内扫码/确认');
        },
        (error: unknown) => {
          coworkLog(
            'ERROR',
            'dingtalk-dws',
            `dws 授权页加载失败：${error instanceof Error ? error.message : String(error)} · url=${url.slice(0, 160)}`,
          );
          settle({ authenticated: false, performed: true, message: `dws 授权页加载失败：${error instanceof Error ? error.message : String(error)}` });
        },
      );
    };

    const timer = setTimeout(() => {
      settleWithProbe(true, '授权超时，请重新点连接');
    }, DWS_AUTH_LOGIN_TIMEOUT_MS);

    try {
      child = spawn(invocation.command, [...invocation.args, 'auth', 'login', '--no-browser', '--recommend'], {
        // 必须带 node shim：缺了 dws 秒退，授权链接不输出 → 授权窗永不创建。
        env: invocation.env,
        windowsHide: true,
        shell: invocation.shell,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      settle({ authenticated: false, performed: true, message: `dws 授权启动失败：${error instanceof Error ? error.message : String(error)}` });
      return;
    }
    // dws 进程已起：立刻开始轮询抬升它可能弹出的「DingTalk-Workspace」原生授权
    // 确认窗（win32 前台锁把它压在所有应用下面，客户机表现为「点授权没反应」）。
    raiser = startDwsAuthWindowRaiser(DWS_AUTH_LOGIN_TIMEOUT_MS);

    let urlOpened = false;
    const onData = (chunk: Buffer | string): void => {
      output += chunk.toString();
      const match = DWS_AUTH_URL_RE.exec(output);
      if (match && !urlOpened) {
        urlOpened = true;
        openAuthWindow(match[0]);
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('error', (error) => {
      coworkLog('ERROR', 'dingtalk-dws', `dws auth login 进程错误：${error.message} · command=${invocation.label}`);
      settleWithProbe(false, `dws 授权进程失败：${error.message}`);
    });
    child.on('close', (code) => {
      // dws login 完成会自行退出；关窗/超时分支已在上面的 settle 处理。
      clearDingtalkDwsAuthCache();
      const info = getDingtalkDwsAuth();
      if (info.authenticated) {
        settle({
          authenticated: true,
          performed: true,
          message: `dws 已认证（${info.userName ?? info.corpName ?? '钉钉账号'}）`,
        });
      } else {
        // 从没输出过 authorize URL 就退出 = 授权窗从未创建，用户那边看到的就是
        // 「点了连接什么都没发生」。把 dws 的原始输出记下来，才能区分是架构不符 /
        // 缺 node / 安装不完整（2026-09-16 客户机正是这个症状）。
        if (!urlOpened) {
          coworkLog(
            'WARN',
            'dingtalk-dws',
            `dws auth login 未输出授权链接即退出（exit=${code ?? '?'}）· command=${invocation.label} · 输出：${output.trim().slice(-500) || '(空)'}`,
          );
        }
        settleWithProbe(false, `dws 授权未完成（exit=${code ?? '?'}）`);
      }
    });
  });
}