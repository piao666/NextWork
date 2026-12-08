import { app, dialog, protocol } from 'electron';
import fs from 'fs';
import path from 'path';
import { Worker } from 'worker_threads';

import { ArtifactPreviewProtocol } from '../shared/artifactPreview/constants';
import { BrandMigrationPhase, type BrandMigrationProgress } from '../shared/branding/migration';
import { SkinProtocol } from '../shared/skin/constants';
import { APP_NAME, DB_FILENAME } from './appConstants';
import { createLocalFileProtocolResponse } from './artifactLocalFileProtocol';
import { setLanguage, t } from './i18n';
import { prepareBrandBrowserSession } from './libs/brandBrowserSession';
import { findBrandMigrationSource, resolveMigratedBrandPath } from './libs/brandDataMigration';
import { hasBrandMigrationWindow, setBrandMigrationState, showBrandMigrationWindow } from './libs/brandMigrationWindow';
import { registerSkinAssetProtocol } from './skins/registerSkinElectron';

const appDataRoot = app.getPath('appData');
const targetPath = path.join(appDataRoot, APP_NAME);
const input = { appName: APP_NAME, appDataRoot, dbFilename: DB_FILENAME, homePath: app.getPath('home') };

async function start(): Promise<void> {
  const source = findBrandMigrationSource(input);
  fs.mkdirSync(source ?? targetPath, { recursive: true });
  app.setPath('userData', source ?? targetPath);
  if (!app.requestSingleInstanceLock()) {
    app.exit(0);
    return;
  }
  const migrating = Boolean(source) && !fs.existsSync(path.join(targetPath, DB_FILENAME));
  const browserPath = prepareBrandBrowserSession(targetPath, source ? (migrating ? source : targetPath) : null);
  fs.mkdirSync(targetPath, { recursive: true });
  app.setPath('userData', targetPath);
  app.setPath('sessionData', browserPath);
  if (process.platform === 'win32' || process.platform === 'linux') app.commandLine.appendSwitch('no-sandbox');
  if (process.platform === 'linux') app.commandLine.appendSwitch('disable-dev-shm-usage');
  if (['LOBSTERAI_DISABLE_GPU', 'ELECTRON_DISABLE_GPU'].some(key => ['1', 'true'].includes(process.env[key] ?? ''))) {
    app.commandLine.appendSwitch('disable-gpu');
    app.commandLine.appendSwitch('disable-software-rasterizer');
    app.disableHardwareAcceleration();
  }
  if (['1', 'true'].includes(process.env.ELECTRON_ENABLE_LOGGING ?? '')) {
    app.commandLine.appendSwitch('enable-logging');
    app.commandLine.appendSwitch('v', '1');
  }
  const debuggingPort = process.env.ELECTRON_REMOTE_DEBUGGING_PORT;
  if (debuggingPort && /^\d+$/.test(debuggingPort) && Number(debuggingPort)) {
    app.commandLine.appendSwitch('remote-debugging-port', String(Number(debuggingPort)));
  }
  protocol.registerSchemesAsPrivileged([ArtifactPreviewProtocol.LocalFile, SkinProtocol.Scheme].map(scheme => ({
    scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  })));

  if (migrating) {
    await app.whenReady();
    app.configureHostResolver({ enableBuiltInResolver: true, secureDnsMode: 'off' });
    // Resource handlers must exist before the renderer that main.ts will reuse.
    registerSkinAssetProtocol();
    protocol.handle(ArtifactPreviewProtocol.LocalFile, request => createLocalFileProtocolResponse(
      request, filePath => resolveMigratedBrandPath(filePath, targetPath),
    ));
    await showBrandMigrationWindow();
  }
  await new Promise<void>((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'libs', 'brandMigrationWorker.js'), { workerData: input });
    worker.on('message', (progress: BrandMigrationProgress) => {
      setBrandMigrationState({ phase: BrandMigrationPhase.Migrating, progress });
    });
    worker.once('error', reject);
    worker.once('exit', code => code === 0 ? resolve() : reject(new Error(`Migration worker exited with code ${code}`)));
  });
  setBrandMigrationState({ phase: BrandMigrationPhase.Initializing });
  await import('./main');
}

setLanguage(Intl.DateTimeFormat().resolvedOptions().locale.startsWith('zh') ? 'zh' : 'en');
void start().catch(error => {
  const diagnosticPath = path.join(app.getPath('temp'), 'KoniKoni-brand-migration.log');
  console.error('[BrandMigration] Startup failed', error);
  try {
    fs.appendFileSync(diagnosticPath, `${new Date().toISOString()} ${JSON.stringify(input)}\n${error instanceof Error ? error.stack : String(error)}\n`);
  } catch (logError) {
    console.error('[BrandMigration] Failed to write startup diagnostic', logError);
  }
  if (hasBrandMigrationWindow()) {
    setBrandMigrationState({ phase: BrandMigrationPhase.Failed, diagnosticPath });
    return;
  }
  dialog.showErrorBox(t('brandMigrationFailedTitle'), `${t('brandMigrationFailedBody')}\n\n${String(error)}\n${diagnosticPath}`);
  app.exit(1);
});
