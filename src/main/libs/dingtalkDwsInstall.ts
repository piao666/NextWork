import { spawn, spawnSync } from 'child_process';
import { app } from 'electron';
import { existsSync } from 'fs';
import { join } from 'path';
import { coworkLog } from './coworkLogger';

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
// 面向国内安装源；比默认 registry.npmjs.org 可靠（npmmirror 加速）。
const NPM_REGISTRY = 'https://registry.npmmirror.com';
const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;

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

function getDwsBinDir(): string {
  return join(getDwsToolsDir(), 'node_modules', '.bin');
}

function getDwsBinaryPath(): string {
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

/**
 * 把本机安装版 dws 的 bin 目录前置进 env.PATH（存在才注入）。
 * 在 applyPackagedEnvOverrides 里调用，覆盖引擎/网关上各条 spawn 链。
 */
export function injectDwsBinDirToPath(env: Record<string, string | undefined>): void {
  const binDir = getDwsBinDir();
  if (!existsSync(binDir)) {
    return;
  }
  const currentPath = env.PATH || env.Path || '';
  if (currentPath.split(process.platform === 'win32' ? ';' : ':').includes(binDir)) {
    return;
  }
  env.PATH = [binDir, currentPath].filter(Boolean).join(process.platform === 'win32' ? ';' : ':');
  coworkLog('INFO', 'dingtalk-dws', `Injected dws bin dir into PATH: ${binDir}`);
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
 */
export async function ensureDingtalkDws(
  onMessage?: (message: string) => void,
): Promise<DingtalkDwsCheckResult> {
  if (existsSync(getDwsBinaryPath()) || dwsFoundOnPath()) {
    coworkLog('INFO', 'dingtalk-dws', 'dws already available, skip install');
    return { present: true, installed: false, message: 'dws 已就绪' };
  }

  const npmCliJs = resolveNpmCliJs();
  if (!npmCliJs) {
    const msg = `无法定位内置 npm（${app.isPackaged ? 'app.asar.unpacked' : '项目 node_modules'} 缺失 npm-cli.js）`;
    coworkLog('ERROR', 'dingtalk-dws', msg);
    return { present: false, installed: false, message: msg };
  }

  const prefixDir = getDwsToolsDir();
  coworkLog('INFO', 'dingtalk-dws', `Installing ${DWS_PACKAGE}@${DWS_PACKAGE_VERSION} -> ${prefixDir}`);
  onMessage?.(`未检测到钉钉工作台 CLI，正在自动下载（首次约几十秒）…`);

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
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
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
    const msg = `dws 下载失败：${(result.output || '').trim().slice(0, 300) || '未知错误'}`;
    coworkLog('ERROR', 'dingtalk-dws', msg);
    return { present: false, installed: false, message: msg };
  }

  if (!existsSync(getDwsBinaryPath())) {
    const msg = 'dws 下载完成但未生成可执行文件';
    coworkLog('ERROR', 'dingtalk-dws', msg);
    return { present: false, installed: false, message: msg };
  }

  coworkLog('INFO', 'dingtalk-dws', `dws installed to ${getDwsBinaryPath()}`);
  onMessage?.('钉钉工作台 CLI 就绪');
  return { present: true, installed: true, message: `dws ${DWS_PACKAGE_VERSION} 已就绪（B 轨技能可用）` };
}