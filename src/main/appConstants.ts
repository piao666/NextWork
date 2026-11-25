import {
  normalizeNextworkAppProfile,
  type NextworkAppProfile,
} from '../shared/runtimeEnvironment';

export const LEGACY_APP_NAME = 'LobsterAI';
const IS_LOCAL_DEV = process.env.NODE_ENV === 'development';

const inferPackagedAppProfile = (): NextworkAppProfile | null => {
  if (IS_LOCAL_DEV) return null;

  const runtimeIdentity = [
    process.execPath,
    process.resourcesPath,
    process.argv[0],
    process.env.PORTABLE_EXECUTABLE_FILE,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (
    runtimeIdentity.includes('nextwork test')
    || runtimeIdentity.includes('nextwork-test')
    || runtimeIdentity.includes('com.nextwork.test')
  ) {
    return 'test';
  }

  return null;
};

export const APP_PROFILE = normalizeNextworkAppProfile(process.env.NEXTWORK_APP_PROFILE)
  ?? inferPackagedAppProfile()
  ?? (IS_LOCAL_DEV ? 'dev' : 'prod');

/**
 * Internal app-data identity used for userData path, backup archive root,
 * and migration compatibility. Keep this stable unless we intentionally
 * migrate storage again.
 */
const APP_NAME_BY_PROFILE = ({
  dev: 'NextWorkDev',
  'dev-prod': 'NextWorkDevProd',
  test: 'NextWorkTest',
  prod: 'NextWork',
} as const);

export const APP_NAME = APP_NAME_BY_PROFILE[APP_PROFILE];
/**
 * 所有 profile 的 userData 目录名。跨 profile 更新的外观偏好携带
 * （updateProfilePrefCarryover.ts）用它扫兄弟 profile 目录。
 */
export const ALL_APP_NAMES: readonly string[] = Object.values(APP_NAME_BY_PROFILE);
/** Display name for tray tooltip, window title, taskbar (use NextWork for user-facing UI) */
export const PRODUCT_NAME = ({
  dev: 'NextWork Dev',
  'dev-prod': 'NextWork Dev Prod',
  test: 'NextWork Test',
  prod: 'NextWork',
} as const)[APP_PROFILE];
export const APP_ID = ({
  dev: 'nextwork-dev',
  'dev-prod': 'nextwork-dev-prod',
  test: 'nextwork-test',
  prod: 'nextclaw',
} as const)[APP_PROFILE];
/**
 * Windows toast notifications surface this identifier when no installed shortcut
 * branding is available (common in development), so keep the dev value human-readable.
 * Production stays aligned with the packaged app identity.
 */
export const APP_USER_MODEL_ID = ({
  dev: 'NextWorkDev',
  'dev-prod': 'NextWorkDevProd',
  test: 'com.nextwork.test',
  prod: 'com.nextwork.app',
} as const)[APP_PROFILE];
export const DEEP_LINK_PROTOCOL = ({
  dev: 'nextwork-dev',
  'dev-prod': 'nextwork-dev-prod',
  test: 'nextwork-test',
  prod: 'lobsterai',
} as const)[APP_PROFILE];
export const DEEP_LINK_PROTOCOLS = ({
  dev: ['nextwork-dev', 'nextclaw-dev', 'nextclaw', 'lobsterai'],
  'dev-prod': ['nextwork-dev-prod', 'nextwork-dev', 'nextclaw-dev', 'nextclaw', 'lobsterai'],
  test: ['nextwork-test', 'nextclaw', 'lobsterai'],
  prod: ['lobsterai', 'nextclaw'],
} as const)[APP_PROFILE];
export const APP_ATTENTION_BADGE_COLOR = '#FF3B30';
export const DB_FILENAME = 'nextclaw.sqlite';
