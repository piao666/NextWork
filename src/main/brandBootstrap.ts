import { app, dialog } from 'electron';

import { configureAppStorage } from './appStorage';
import { t } from './i18n';

// The migration implementation remains available on the backup branch and in
// compatibility modules, but must never run automatically on application startup.
configureAppStorage();

async function start(): Promise<void> {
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
  await import('./main');
}

void start().catch(error => {
  console.error('[Startup] Application initialization failed', error);
  dialog.showErrorBox(t('storageStartupFailedTitle'), String(error));
  app.exit(1);
});
