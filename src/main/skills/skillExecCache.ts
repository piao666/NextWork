/**
 * 11-17 全文件加密:exec 执行缓存目录(app 侧定位与启动清扫)。
 *
 * 缓存根与 runtime 侧 skill-exec-cache.ts 同公式(必须一致):
 *   win32: %LOCALAPPDATA%/<userData 目录名>/skill-exec-cache/
 *   darwin: ~/Library/Caches/<userData 目录名>/skill-exec-cache/
 *   linux: $XDG_CACHE_HOME 或 ~/.cache/<...>/skill-exec-cache/
 * runtime 用 OPENCLAW_HOME 的 dirname 推目录名,app 用 userData basename——
 * 同一目录(NextWorkDev/NextWorkTest/...含 profile 区分)。
 *
 * 清扫时机:引擎 spawn 前(此时上一进程必已退出、无文件占用,删净必然成功);
 * 运行期的懒清扫与 Windows 占用顺延由 runtime 侧自理。
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

const SKILL_EXEC_CACHE_DIR_NAME = 'skill-exec-cache';

export function getSkillExecCacheRoot(userDataPath: string): string {
  const appName = path.basename(path.resolve(userDataPath)) || 'NextWork';
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) return path.join(localAppData, appName, SKILL_EXEC_CACHE_DIR_NAME);
  } else if (process.platform === 'darwin') {
    const home = os.homedir();
    if (home) return path.join(home, 'Library', 'Caches', appName, SKILL_EXEC_CACHE_DIR_NAME);
  }
  const xdg = process.env.XDG_CACHE_HOME;
  const base = xdg || path.join(os.homedir(), '.cache');
  return path.join(base, appName, SKILL_EXEC_CACHE_DIR_NAME);
}

/** 引擎 spawn 前清扫执行缓存(明文物化树;派生数据,可安全全删)。 */
export function sweepSkillExecCache(userDataPath: string): void {
  try {
    const root = getSkillExecCacheRoot(userDataPath);
    fs.rmSync(root, { recursive: true, force: true });
  } catch (error) {
    console.warn('[skill-exec-cache] startup sweep failed (retry next launch):', error);
  }
}
