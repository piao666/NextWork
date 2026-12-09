import { app, dialog, protocol } from 'electron';
import fs from 'fs';
import path from 'path';

import { ArtifactPreviewProtocol } from '../shared/artifactPreview/constants';
import { SkinProtocol } from '../shared/skin/constants';
import { APP_PROFILE, DB_FILENAME } from './appConstants';
import { setLanguage, t } from './i18n';
import { type BrandStoragePaths, resolveBrandStoragePaths } from './libs/brandStoragePaths';

let selected: BrandStoragePaths | undefined;

/** Both packaged bootstrap and the Vite main entry use this cached decision. */
export function configureAppStorage(): BrandStoragePaths {
  if (selected) return selected;
  try {
    const paths = resolveBrandStoragePaths({
      profile: APP_PROFILE, appDataRoot: app.getPath('appData'),
      homePath: app.getPath('home'), dbFilename: DB_FILENAME,
    });
    fs.mkdirSync(paths.lockPath, { recursive: true });
    app.setPath('userData', paths.lockPath);
    if (!app.hasSingleInstanceLock() && !app.requestSingleInstanceLock()) {
      app.exit(0);
      // app.exit is synchronous in Electron. This also stops mocked/test startup.
      throw new Error('Another application instance owns the data profile');
    }
    fs.mkdirSync(paths.userData, { recursive: true });
    app.setPath('userData', paths.userData);
    app.setPath('sessionData', paths.sessionData);
    protocol.registerSchemesAsPrivileged([ArtifactPreviewProtocol.LocalFile, SkinProtocol.Scheme].map(scheme => ({
      scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
    })));
    selected = paths;
    console.log('[AppStorage] Using historical channel storage paths', paths);
    return paths;
  } catch (error) {
    setLanguage(Intl.DateTimeFormat().resolvedOptions().locale.startsWith('zh') ? 'zh' : 'en');
    const diagnosticPath = path.join(app.getPath('temp'), 'KoniKoni-storage-startup.log');
    console.error('[AppStorage] Cannot safely open data profile', error);
    try {
      fs.appendFileSync(diagnosticPath, new Date().toISOString() + ' ' + String(error instanceof Error ? error.stack : error) + '\n');
    } catch (logError) {
      console.error('[AppStorage] Cannot write diagnostic', logError);
    }
    dialog.showErrorBox(t('storageStartupFailedTitle'), t('storageStartupFailedBody') + '\n\n' + String(error) + '\n' + diagnosticPath);
    app.exit(1);
    throw error;
  }
}

export function getAppStoragePaths(): BrandStoragePaths {
  if (!selected) throw new Error('Application storage must be configured before use');
  return selected;
}
