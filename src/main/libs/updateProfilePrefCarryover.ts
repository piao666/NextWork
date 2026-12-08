import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

/**
 * 跨 profile 更新的外观偏好携带（2026-11-20）。
 *
 * 背景：更新包安装器的 ProductName 签名决定 APP_PROFILE（appConstants.ts 的
 * inferPackagedAppProfile），装一个不同渠道的包 = 装完直接换 userData 目录。
 * 现场证据（1120）：dev（深色，NextWorkDev 库 theme=dark 完好）→ 安装 2.0.0
 * test 包 → APP_PROFILE 切成 test → userData 换成 NextWorkTest 的 11-12 旧
 * 配置 → 界面变浅色。主题存储本身一个字节都没丢，被换掉的是目录。
 *
 * 修法分两半：
 * 1. 安装器启动前（appUpdateCoordinator），在**当前** userData 落一个 handoff
 *    标记，记下「这次更新从哪个 profile 发起」。
 * 2. 新版本启动时（main.ts，initStore 之后、窗口创建之前——早于 getInitialTheme
 *    的 ?theme= 首帧注入），扫兄弟 profile 目录发现未消费的标记且 profile 变了
 *    → 从旧 profile 的 sqlite 只拷**设备级外观偏好** → 标记已消费。
 *
 * 只携带 theme/themeId/language/字号这组设备级偏好。刻意排除
 * api/providers/model（账号与企业下发数据，profile 隔离是设计，见
 * enterpriseConfigSync.ts「Merge with existing app_config」同一思路）。
 *
 * 幂等与防误伤：
 * - 只携带与出厂默认**不同**的值——旧 profile 从未设置过的默认值不许反向
 *   覆盖新 profile 里已有的自定义（例：dev 从没动过主题=system，test 里是
 *   深色，携带 system 会把人家的深色洗掉）。
 * - 标记消费后不再触发；同 profile 更新（未换目录）启动时直接清掉自己的
 *    marker。日常 dev/test 双开互不干扰：没有更新安装事件就没有 marker。
 */

export const PROFILE_HANDOFF_MARKER_FILE = 'update-profile-handoff.json';

const MARKER_VERSION = 1;

type FontPrefKey = 'uiFontSize' | 'codeFontSize';
type FontVersionPrefKey = `${FontPrefKey}MigrationVersion`;

export type CarriedPrefKey =
  | 'theme'
  | 'themeId'
  | 'language'
  | FontPrefKey
  | FontVersionPrefKey;

// 与 renderer/config.ts 的 defaultConfig（theme: 'system'、language: 'zh'）及
// FontPreferences（UiFontSizeDefault=15、CodeFontSizeDefault=14）保持同值。
// 只用于「源值是否等于出厂默认」的判断，防止默认值反向覆盖。
const DEFAULT_PREFS = {
  theme: 'system',
  language: 'zh',
  uiFontSize: 15,
  codeFontSize: 14,
} as const;

interface ProfileHandoffMarker {
  version: number;
  sourceProfile: string;
  writtenAt: string;
  consumedBy?: string;
  consumedAt?: string;
}

export interface PrefCarryoverResult {
  sourceProfile: string;
  carriedKeys: CarriedPrefKey[];
}

export interface PrefCarryoverDeps {
  /** 当前 APP_PROFILE。 */
  currentProfile: string;
  /** 当前 userData 目录（如 %APPDATA%/NextWorkTest）。 */
  userDataPath: string;
  /** userData 的父目录（%APPDATA% 根），兄弟 profile 目录都在这里。 */
  appDataRoot: string;
  /** 所有 profile 的 userData 目录名（appConstants 的 ALL_APP_NAMES）。 */
  siblingAppNames: readonly string[];
  /** sqlite 文件名（appConstants 的 DB_FILENAME）。 */
  dbFilename: string;
  /** 读当前库的 app_config（缺失时返回 undefined）。 */
  readAppConfig: () => Record<string, unknown> | undefined;
  /** 把合并后的 app_config 写回当前库。 */
  writeAppConfig: (next: Record<string, unknown>) => void;
}

export function writeProfileHandoffMarker(userDataPath: string, sourceProfile: string): void {
  try {
    const marker: ProfileHandoffMarker = {
      version: MARKER_VERSION,
      sourceProfile,
      writtenAt: new Date().toISOString(),
    };
    fs.mkdirSync(userDataPath, { recursive: true });
    fs.writeFileSync(
      path.join(userDataPath, PROFILE_HANDOFF_MARKER_FILE),
      `${JSON.stringify(marker, null, 2)}\n`,
      'utf-8',
    );
    console.log(`[PrefCarry] recorded update handoff marker (sourceProfile=${sourceProfile})`);
  } catch (error) {
    // best-effort：标记写不进去只是放弃本次携带，绝不阻塞安装。
    console.warn('[PrefCarry] failed to record update handoff marker:', error);
  }
}

const readMarker = (dir: string): ProfileHandoffMarker | null => {
  try {
    const raw = fs.readFileSync(path.join(dir, PROFILE_HANDOFF_MARKER_FILE), 'utf-8');
    const parsed = JSON.parse(raw) as ProfileHandoffMarker;
    if (parsed.version !== MARKER_VERSION || typeof parsed.sourceProfile !== 'string') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

const markConsumed = (dir: string, marker: ProfileHandoffMarker, currentProfile: string): void => {
  try {
    fs.writeFileSync(
      path.join(dir, PROFILE_HANDOFF_MARKER_FILE),
      `${JSON.stringify({
        ...marker,
        consumedBy: currentProfile,
        consumedAt: new Date().toISOString(),
      }, null, 2)}\n`,
      'utf-8',
    );
  } catch (error) {
    console.warn('[PrefCarry] failed to mark handoff marker as consumed:', error);
  }
};

const readSiblingAppConfig = (
  siblingDir: string,
  dbFilename: string,
): { ok: true; config: Record<string, unknown> | null } | { ok: false } => {
  const dbPath = path.join(siblingDir, dbFilename);
  if (!fs.existsSync(dbPath)) return { ok: true, config: null };
  let db: Database.Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true });
    const row = db
      .prepare("SELECT value FROM kv WHERE key = 'app_config'")
      .get() as { value: string } | undefined;
    if (!row?.value) return { ok: true, config: null };
    return { ok: true, config: JSON.parse(row.value) as Record<string, unknown> };
  } catch (error) {
    // 旧库打不开（损坏/被占）只是放弃本次携带，不消费标记——下次启动还能重试。
    console.warn(`[PrefCarry] failed to read sibling app_config at ${dbPath}:`, error);
    return { ok: false };
  } finally {
    try { db?.close(); } catch { /* best-effort */ }
  }
};

export function applyUpdateProfilePrefCarryover(deps: PrefCarryoverDeps): PrefCarryoverResult | null {
  // ① 自己目录里有 marker = 这次更新前后同 profile（或安装器根本没跑成）。
  // 清掉即可：兄弟扫描不会看自己目录，留着只会让下一次同 profile 安装的
  // 判断沾上旧数据。
  const ownMarkerPath = path.join(deps.userDataPath, PROFILE_HANDOFF_MARKER_FILE);
  if (fs.existsSync(ownMarkerPath)) {
    try { fs.rmSync(ownMarkerPath, { force: true }); } catch { /* best-effort */ }
  }

  // ② 找兄弟 profile 里未消费、写入时间最新的 handoff marker。
  let source: { dir: string; marker: ProfileHandoffMarker } | null = null;
  for (const appName of deps.siblingAppNames) {
    const siblingDir = path.join(deps.appDataRoot, appName);
    if (path.resolve(siblingDir) === path.resolve(deps.userDataPath)) continue;
    const marker = readMarker(siblingDir);
    if (!marker || marker.consumedBy || marker.sourceProfile === deps.currentProfile) continue;
    if (!source || marker.writtenAt > source.marker.writtenAt) {
      source = { dir: siblingDir, marker };
    }
  }
  if (!source) return null;

  const siblingRead = readSiblingAppConfig(source.dir, deps.dbFilename);
  if (!siblingRead.ok) {
    // 旧库暂时读不了：不消费标记，下次启动重试。
    return null;
  }
  const sourceConfig = siblingRead.config;
  const carried: Partial<Record<CarriedPrefKey, unknown>> = {};

  if (sourceConfig) {
    // 主题成对携带：theme 被用户改过（≠默认 system）才带，themeId 跟随 theme。
    if ('theme' in sourceConfig && sourceConfig.theme !== DEFAULT_PREFS.theme) {
      carried.theme = sourceConfig.theme;
      if ('themeId' in sourceConfig) carried.themeId = sourceConfig.themeId;
    }
    if ('language' in sourceConfig && sourceConfig.language !== DEFAULT_PREFS.language) {
      carried.language = sourceConfig.language;
    }
    for (const key of ['uiFontSize', 'codeFontSize'] as const) {
      if (key in sourceConfig && sourceConfig[key] !== DEFAULT_PREFS[key]) {
        carried[key] = sourceConfig[key];
        const versionKey: FontVersionPrefKey = `${key}MigrationVersion`;
        if (versionKey in sourceConfig) carried[versionKey] = sourceConfig[versionKey];
      }
    }
  }

  if (Object.keys(carried).length > 0) {
    const base = deps.readAppConfig() ?? {};
    deps.writeAppConfig({ ...base, ...carried });
  }

  markConsumed(source.dir, source.marker, deps.currentProfile);
  console.log(
    `[PrefCarry] update switched profile ${source.marker.sourceProfile} -> ${deps.currentProfile}; `
    + `carried prefs: ${JSON.stringify(carried)}`,
  );
  return {
    sourceProfile: source.marker.sourceProfile,
    carriedKeys: Object.keys(carried) as CarriedPrefKey[],
  };
}
