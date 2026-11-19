import { app, dialog } from 'electron';
import fs from 'fs';
import path from 'path';

import { APP_NAME, DB_FILENAME } from './appConstants';
import { setLanguage, t } from './i18n';
import { findBrandMigrationSource, migrateBrandUserData } from './libs/brandDataMigration';

const appDataRoot = app.getPath('appData');
const targetPath = path.join(appDataRoot, APP_NAME);
const input = { appName: APP_NAME, appDataRoot, dbFilename: DB_FILENAME, homePath: app.getPath('home') };

try {
  const source = findBrandMigrationSource(input);
  fs.mkdirSync(source ?? targetPath, { recursive: true });
  app.setPath('userData', source ?? targetPath);
  if (!app.requestSingleInstanceLock()) {
    app.exit(0);
  } else {
    migrateBrandUserData(input);
    fs.mkdirSync(targetPath, { recursive: true });
    app.setPath('userData', targetPath);
    app.setPath('sessionData', targetPath);
  }
} catch (error) {
  console.error('[BrandMigration] Startup migration failed; original data was preserved', error);
  const chinese = Intl.DateTimeFormat().resolvedOptions().locale.startsWith('zh');
  setLanguage(chinese ? 'zh' : 'en');
  dialog.showErrorBox(
    t('brandMigrationFailedTitle'),
    t('brandMigrationFailedBody'),
  );
  app.exit(1);
}
