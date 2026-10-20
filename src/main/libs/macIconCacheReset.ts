/**
 * macOS：应用 bundle 被替换之后，清掉 Dock 的图标缓存。
 *
 * 为什么需要（2026-10-14 首次修，2026-10-20 发现线上仍复现）：
 *
 * 升级会替换 /Applications 下的 .app bundle，而 Dock 把每个 app 的图标位图缓存进
 * `DARWIN_USER_CACHE_DIR/com.apple.dock.iconcache`。bundle 换了、这份缓存没换，
 * Dock 就把新版本画成一块空白白色占位 —— Finder 和 NSWorkspace 都能正常解析出图标，
 * 现场看起来完全像「打包把图标弄丢了」，会把人耗在 icns / Info.plist /
 * LaunchServices 上。`killall Dock` 单独不管用：缓存文件不随 Dock 进程退出而重建，
 * 必须先删文件。
 *
 * 那次的修法写在 appUpdateInstaller.ts 的 post-quit helper 里（替换 bundle 之后、
 * relaunch 之前）。**但它修不动线上**，原因在 helper 的生命周期上：
 *
 *   helper 脚本是「正在运行的那个版本」——也就是即将被替换掉的旧版本——拼接出来的。
 *   于是带清缓存的代码只在「从带修复的版本再往上升」时才被写进脚本。用户从上一个
 *   版本升到带修复的版本时，跑的还是上一个版本的 helper（不带清缓存），那一次升级
 *   本身照样把图标弄白。之后停在带修复的版本上不再升级，helper 就再也不会跑，
 *   白图标一直挂着 —— 修复永远慢一版。
 *
 *   helper 还只挂在「应用内自动更新」这一条路径上：手动拖 dmg、静默覆盖安装都不
 *   经过它。
 *
 * 所以这里把清缓存挪到**新版本的启动流程**里：无论升级走哪条路径，新版本自己启动
 * 时都会补一刀。门控照 mcpUpgradeReset.ts 的范式 —— 版本号变了才跑，跑完写 marker，
 * 失败留旧值下次重试。
 *
 * appUpdateInstaller.ts 里 helper 的那一段**保留**：它没有副作用，而且能赶在应用启动
 * 之前先清一次。
 */
import { execFile } from 'child_process';
import { app } from 'electron';
import fs from 'fs';
import path from 'path';

import { coworkLog } from './coworkLogger';

const TAG = 'mac-icon-cache-reset';

export const MAC_ICON_CACHE_RESET_VERSION_FILE = 'mac-icon-cache-reset-version.json';

export interface MacIconCacheResetPlan {
  appVersion: string;
  /** 上次清缓存时记录的版本；null = 从未记录过（含首次安装）。 */
  previousVersion: string | null;
  shouldReset: boolean;
}

interface MacIconCacheResetState {
  version: string;
  resetAt: number;
}

const resetStatePath = (): string =>
  path.join(app.getPath('userData'), MAC_ICON_CACHE_RESET_VERSION_FILE);

const describeError = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const readResetState = (): MacIconCacheResetState | null => {
  try {
    const raw = JSON.parse(fs.readFileSync(resetStatePath(), 'utf8')) as {
      version?: unknown;
      resetAt?: unknown;
    };
    if (typeof raw.version !== 'string') {
      return null;
    }
    return { version: raw.version, resetAt: typeof raw.resetAt === 'number' ? raw.resetAt : 0 };
  } catch {
    return null;
  }
};

/** 版本号是否变了（决定这次启动要不要清缓存）。纯读，不改任何状态。 */
export const planMacIconCacheReset = (): MacIconCacheResetPlan => {
  const appVersion = app.getVersion();
  const previous = readResetState();
  return {
    appVersion,
    previousVersion: previous?.version ?? null,
    // 首次安装（无 marker）也算：卸载重装会保留 userData，那条旧版本的记录会让
    // 这次「新装」看起来像没变过。多清一次只是 Dock 重绘一下。
    shouldReset: previous?.version !== appVersion,
  };
};

const markResetComplete = (plan: MacIconCacheResetPlan): void => {
  try {
    const file = resetStatePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ version: plan.appVersion, resetAt: Date.now() }, null, 2),
      'utf8',
    );
  } catch (err) {
    coworkLog('WARN', TAG, `无法写入清缓存标记（下次启动会重试）：${describeError(err)}`);
  }
};

/**
 * DARWIN_USER_CACHE_DIR：`/private/var/folders/<xx>/<yyy>/` 下与 "T" 同级的 "C" 目录，
 * 而 `app.getPath('temp')` 正是那个 "T"，所以同级推导即可，不必去扫目录树。
 * 与 appUpdateInstaller.ts 里 helper 的推导保持一致。
 */
const darwinUserCacheDir = (): string => path.join(path.dirname(app.getPath('temp')), 'C');

/**
 * 图标缓存的三个落点。删任何一个都不会丢用户数据 —— 系统会按当前 bundle 重建，
 * 所以全部 best effort。
 *
 * - `com.apple.dock.iconcache`：Dock 自己的位图缓存，2026-10-14 实测的元凶。
 * - `com.apple.iconservices`：用户级 IconServices 位图库，替换 bundle 后同样是旧的。
 * - `~/Library/Caches/com.apple.iconservices.store`：另一处 IconServices 落点。
 *
 * 系统级的 `/Library/Caches/com.apple.iconservices.store` 故意不动：删它要 sudo，
 * 而启动时弹提权框比白图标更打扰用户。
 */
const iconCacheTargets = (): string[] => [
  path.join(darwinUserCacheDir(), 'com.apple.dock.iconcache'),
  path.join(darwinUserCacheDir(), 'com.apple.iconservices'),
  path.join(app.getPath('home'), 'Library', 'Caches', 'com.apple.iconservices.store'),
];

const removeTarget = (target: string): boolean => {
  try {
    // force + recursive：文件/目录都能删，不存在也不报错。
    fs.rmSync(target, { recursive: true, force: true });
    return true;
  } catch (err) {
    coworkLog('WARN', TAG, `删除图标缓存失败（继续）：${target} —— ${describeError(err)}`);
    return false;
  }
};

const restartDock = (): void => {
  execFile('killall', ['Dock'], (error) => {
    if (error) {
      coworkLog('WARN', TAG, `重启 Dock 失败：${describeError(error)}`);
      return;
    }
    coworkLog('INFO', TAG, '已重启 Dock，图标缓存将按新 bundle 重建');
  });
};

/**
 * 清一次并写回 marker。`plan.shouldReset` 为假时直接返回 —— 闸放在这里而不是调用方，
 * 是因为这个函数本来就是 fire-and-forget 的，调用方漏判一次就会让每次启动都白清一遍。
 *
 * 延迟执行且不 await：`killall Dock` 会让整条 Dock 重绘，不能挤在冷启动关键路径上
 * （窗口首帧、引擎 bootstrap 都在这几秒里）。失败只记日志，不因此回退版本标记 ——
 * 重复执行没有额外收益，反倒会让每次启动都重绘一次 Dock。
 */
export const scheduleMacIconCacheReset = (
  plan: MacIconCacheResetPlan,
  delayMs = 2000,
): void => {
  if (!plan.shouldReset) {
    return;
  }
  if (process.platform !== 'darwin') {
    return;
  }
  // dev 下 bundle 不会被替换，清了只会平白重启开发机的 Dock。
  if (!app.isPackaged) {
    return;
  }
  setTimeout(() => {
    const targets = iconCacheTargets();
    const removed = targets.filter(removeTarget).map(target => path.basename(target));
    coworkLog(
      'INFO',
      TAG,
      `版本 ${plan.previousVersion ?? '(首次)'} → ${plan.appVersion}：已清图标缓存 ${
        removed.join('、') || '（无可清理项）'
      }`,
    );
    restartDock();
    markResetComplete(plan);
  }, delayMs);
};