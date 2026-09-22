import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { app } from 'electron';

const AUTO_LAUNCH_ARGS = ['--auto-launched'];
const APP_LAUNCH_ITEM_NAMES = new Set(['nextwork', 'nextclaw', 'lobsterai']);
const LEGACY_MAC_LOGIN_ITEM_NAMES = ['LobsterAI', 'NextClaw'] as const;

const normalizeArgs = (args: string[] | undefined): string[] => (
  Array.isArray(args)
    ? args.filter((arg): arg is string => typeof arg === 'string')
    : []
);

const hasAutoLaunchArgs = (args: string[] | undefined): boolean => {
  const normalized = normalizeArgs(args);
  return normalized.length === AUTO_LAUNCH_ARGS.length
    && normalized.every((arg, index) => arg === AUTO_LAUNCH_ARGS[index]);
};

const isCurrentExecutablePath = (candidatePath: string | undefined): boolean => {
  if (!candidatePath) return false;
  return candidatePath.toLowerCase() === process.execPath.toLowerCase();
};

const isCurrentExecutableBasename = (candidatePath: string | undefined): boolean => {
  if (!candidatePath) return false;
  return path.basename(candidatePath).toLowerCase() === path.basename(process.execPath).toLowerCase();
};

const isKnownAppExecutableBasename = (candidatePath: string | undefined): boolean => {
  if (!candidatePath) return false;
  return APP_LAUNCH_ITEM_NAMES.has(path.basename(candidatePath, path.extname(candidatePath)).toLowerCase());
};

export type AutoLaunchStatus = {
  enabled: boolean;
  openAtLogin: boolean;
  status?: string;
  executableWillLaunchAtLogin?: boolean;
  launchItems?: Array<{
    name: string;
    path: string;
    args: string[];
    enabled: boolean;
    scope: string;
  }>;
};

type WindowsLaunchItem = NonNullable<AutoLaunchStatus['launchItems']>[number];

const isCurrentAppLaunchItem = (item: WindowsLaunchItem): boolean => {
  const itemName = item.name.trim().toLowerCase();
  const appName = app.getName().trim().toLowerCase();
  return isCurrentExecutablePath(item.path)
    || isCurrentExecutableBasename(item.path)
    || isKnownAppExecutableBasename(item.path)
    || hasAutoLaunchArgs(item.args)
    || (itemName.length > 0 && (itemName === appName || APP_LAUNCH_ITEM_NAMES.has(itemName)));
};

const getMatchingWindowsLaunchItems = (launchItems: WindowsLaunchItem[]): WindowsLaunchItem[] => (
  launchItems.filter(isCurrentAppLaunchItem)
);

const resolveWindowsAutoLaunchEnabled = (
  settings: Electron.LoginItemSettings,
  matchingLaunchItems: WindowsLaunchItem[],
): boolean => {
  if (matchingLaunchItems.some(item => item.enabled)) {
    return true;
  }

  if (matchingLaunchItems.length === 0) {
    // No launch item could be attributed to this app, so the StartupApproved
    // lookup behind executableWillLaunchAtLogin has nothing to read and reports
    // false. Windows itself treats a missing StartupApproved\Run record as
    // ENABLED (Task Manager only writes a record to disable an item), and OEM
    // startup managers (Lenovo, 360) leave that key empty, which made every
    // correctly registered app look disabled. openAtLogin already compared both
    // path and args against the Run entry, so trust it instead.
    return Boolean(settings.openAtLogin);
  }

  // Launch items exist but none is enabled: the OS (Task Manager /
  // StartupApproved blob) explicitly disabled them, so re-enabling would not
  // take effect. Report disabled rather than pretending it worked.
  return false;
};

const getLoginItemSettings = () => {
  if (process.platform === 'win32') {
    // Windows: must pass the same args used in setLoginItemSettings,
    // otherwise openAtLogin defaults to comparing against [] which
    // won't match the registered ['--auto-launched'] and returns false.
    return app.getLoginItemSettings({
      args: AUTO_LAUNCH_ARGS,
    });
  }

  return app.getLoginItemSettings();
};

export function getAutoLaunchStatus(): AutoLaunchStatus {
  const settings = getLoginItemSettings();
  const status = typeof settings.status === 'string' ? settings.status : undefined;
  const launchItems = Array.isArray(settings.launchItems)
    ? settings.launchItems.map(item => ({
        name: item.name,
        path: item.path,
        args: item.args,
        enabled: item.enabled,
        scope: item.scope,
      }))
    : undefined;
  const matchingLaunchItems = process.platform === 'win32' && launchItems
    ? getMatchingWindowsLaunchItems(launchItems)
    : [];
  const enabled = process.platform === 'darwin' && status
    ? status === 'enabled'
    : process.platform === 'win32'
      ? resolveWindowsAutoLaunchEnabled(settings, matchingLaunchItems)
      : settings.openAtLogin;

  return {
    enabled,
    openAtLogin: settings.openAtLogin,
    status,
    executableWillLaunchAtLogin: settings.executableWillLaunchAtLogin,
    launchItems,
  };
}

const disableWindowsLoginItems = () => {
  const settings = getLoginItemSettings();
  const launchItems = Array.isArray(settings.launchItems) ? settings.launchItems : [];
  const matchingLaunchItems = getMatchingWindowsLaunchItems(launchItems);
  for (const item of matchingLaunchItems) {
    app.setLoginItemSettings({
      openAtLogin: false,
      path: item.path,
      args: item.args,
      name: item.name,
    });
  }

  app.setLoginItemSettings({
    openAtLogin: false,
    args: AUTO_LAUNCH_ARGS,
  });
  app.setLoginItemSettings({
    openAtLogin: false,
    args: [],
  });
};

const disableLegacyMacLoginItems = () => {
  const deleteStatements = LEGACY_MAC_LOGIN_ITEM_NAMES
    .map(name => `if exists login item "${name}" then delete login item "${name}"`)
    .join('\n');

  try {
    execFileSync('/usr/bin/osascript', ['-e', `
tell application "System Events"
  ${deleteStatements}
end tell
`], {
      stdio: 'ignore',
      timeout: 5_000,
    });
  } catch (error) {
    console.warn('[AutoLaunch] failed to remove legacy macOS login items:', error);
  }
};

export function setAutoLaunchEnabled(enabled: boolean): void {
  const isMac = process.platform === 'darwin';
  const isWindows = process.platform === 'win32';

  try {
    if (isWindows && !enabled) {
      disableWindowsLoginItems();
      return;
    }

    if (isMac && !enabled) {
      app.setLoginItemSettings({ openAtLogin: false, openAsHidden: false });
      disableLegacyMacLoginItems();
      return;
    }

    app.setLoginItemSettings({
      openAtLogin: enabled,
      // macOS: kept for older versions; Electron marks this deprecated on macOS 13+.
      openAsHidden: isMac ? enabled : false,
      // Windows: 通过命令行参数标记自启动
      args: isWindows ? AUTO_LAUNCH_ARGS : [],
    });
  } catch (error) {
    console.error('Failed to set auto-launch settings:', error);
    throw error;
  }
}

export function isAutoLaunched(): boolean {
  try {
    if (process.platform === 'darwin') {
      const settings = app.getLoginItemSettings();
      return settings.wasOpenedAtLogin || false;
    }
    // Windows: 检查命令行参数
    return process.argv.includes('--auto-launched');
  } catch (error) {
    console.error('Failed to check auto-launch status:', error);
    return false;
  }
}
