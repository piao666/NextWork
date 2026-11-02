'use strict';

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const DEFAULT_DEV_PORT = 5180;
const DEFAULT_START_TIMEOUT_MS = 300000;
const configuredStartTimeoutMs = Number.parseInt(process.env.LOBSTERAI_DEV_START_TIMEOUT_MS || '', 10);
const START_TIMEOUT_MS = Number.isFinite(configuredStartTimeoutMs) && configuredStartTimeoutMs > 0
  ? configuredStartTimeoutMs
  : DEFAULT_START_TIMEOUT_MS;
const POLL_INTERVAL_MS = 500;
const rootDir = path.resolve(__dirname, '..');
const distElectronReadyFile = path.join(rootDir, 'dist-electron', '.electron-ready');
const npmCli = process.env.npm_execpath || path.join(rootDir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
const nodeBin = process.execPath;
const viteCli = path.join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js');

function parseDevPort(argv, fallbackPort) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      return 'help';
    }
    if (arg === '--port') {
      return argv[i + 1] || fallbackPort;
    }
    if (arg.startsWith('--port=')) {
      return arg.slice('--port='.length);
    }
  }

  return fallbackPort;
}

function readOption(argv, name) {
  const prefix = `--${name}=`;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === `--${name}`) {
      return argv[i + 1] || '';
    }
    if (arg.startsWith(prefix)) {
      return arg.slice(prefix.length);
    }
  }
  return '';
}

function normalizeApiEnv(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return '';
  if (normalized === 'test' || normalized === 'testing') return 'test';
  if (normalized === 'prod' || normalized === 'production') return 'prod';
  throw new Error(`Invalid --api-env: ${value}. Expected test or prod.`);
}

function normalizeAppProfile(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return '';
  if (normalized === 'dev' || normalized === 'development') return 'dev';
  if (normalized === 'dev-prod' || normalized === 'development-prod') return 'dev-prod';
  if (normalized === 'test' || normalized === 'testing') return 'test';
  if (normalized === 'prod' || normalized === 'production') return 'prod';
  throw new Error(`Invalid --profile: ${value}. Expected dev, dev-prod, test, or prod.`);
}

function normalizePort(input) {
  const value = Number.parseInt(String(input), 10);
  if (!Number.isInteger(value) || value <= 0 || value > 65535) {
    throw new Error(`Invalid dev port: ${input}`);
  }
  return value;
}

function printHelp() {
  console.log('Usage: npm run electron:dev -- --port 5176 --api-env test --profile dev');
  console.log('   or: LOBSTERAI_DEV_PORT=5176 npm run electron:dev:test');
}

function runOrExit(command, args, env) {
  const result = spawnSync(command, args, {
    cwd: rootDir,
    env,
    stdio: 'inherit',
  });

  if (typeof result.status === 'number') {
    if (result.status !== 0) process.exit(result.status);
    return;
  }

  if (result.error) {
    console.error('[electron:dev] Failed to spawn process:', result.error);
  }
  process.exit(1);
}

function isHttpReady(port) {
  return new Promise(resolve => {
    const req = http.get(
      {
        host: '127.0.0.1',
        port,
        path: '/',
        timeout: 1000,
      },
      res => {
        res.resume();
        resolve(true);
      },
    );

    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForRendererAndElectron(port, viteChild) {
  const deadline = Date.now() + START_TIMEOUT_MS;

  while (Date.now() < deadline) {
    if (viteChild.exitCode !== null) {
      throw new Error(`Vite exited early with code ${viteChild.exitCode}`);
    }

    const electronReady = fs.existsSync(distElectronReadyFile);
    const rendererReady = await isHttpReady(port);
    if (electronReady && rendererReady) {
      return;
    }

    await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  throw new Error(`Timed out waiting for dev server on http://localhost:${port}`);
}

async function main() {
  const argv = process.argv.slice(2);
  const parsedPort = parseDevPort(argv, process.env.LOBSTERAI_DEV_PORT || DEFAULT_DEV_PORT);
  if (parsedPort === 'help') {
    printHelp();
    return;
  }

  const devPort = normalizePort(parsedPort);
  const apiEnv = normalizeApiEnv(readOption(argv, 'api-env') || process.env.NEXTWORK_API_ENV);
  const appProfile = normalizeAppProfile(readOption(argv, 'profile') || process.env.NEXTWORK_APP_PROFILE);
  const startUrl = `http://localhost:${devPort}`;
  const profileDataDirectory = {
    dev: 'NextWorkDev',
    'dev-prod': 'NextWorkDevProd',
    test: 'NextWorkTest',
    prod: 'NextWork',
  }[appProfile] || 'NextWorkDev';
  const appDataRoot = process.env.NEXTWORK_DEV_APP_DATA_ROOT
    || process.env.APPDATA
    || path.join(os.homedir(), 'AppData', 'Roaming');
  const env = {
    ...process.env,
    LOBSTERAI_DEV_PORT: String(devPort),
    ...(apiEnv ? { NEXTWORK_API_ENV: apiEnv } : {}),
    ...(appProfile ? { NEXTWORK_APP_PROFILE: appProfile } : {}),
    // Engine data-dir isolation: the shared %APPDATA%/NextWorkDev/openclaw is
    // owned by the 6.1-era runtime (schema 1) still in use by the newElectron
    // line. This 8.1 (2.0) build writes sqlite schema 15 — keep its gateway
    // state/logs/agents under a dedicated sibling dir so neither runtime ever
    // migrates the other's database.
    ...(process.env.NEXTWORK_OPENCLAW_BASE_DIR
      ? {}
      : {
          NEXTWORK_OPENCLAW_BASE_DIR: path.join(
            appDataRoot,
            profileDataDirectory,
            'openclaw-8.1',
          ),
        }),
  };

  console.log('[electron:dev] environment:', {
    port: devPort,
    apiEnv: apiEnv || '(legacy/default)',
    appProfile: appProfile || '(legacy/default)',
  });

  if (!fs.existsSync(viteCli)) {
    console.error('[electron:dev] Missing local vite executable. Run `npm install` first.');
    process.exit(1);
  }

  // Windows 上残留的 electron/杀毒/索引服务会短暂占用 dist-electron 里的文件，
  // 单次 rmSync 撞 ENOTEMPTY/EBUSY 就崩。rmSync 的 maxRetries/retryDelay 恰好
  // 覆盖 ENOTEMPTY、EBUSY、EPERM 等错误码的重试，留给句柄释放一个窗口。
  const distElectronDir = path.join(rootDir, 'dist-electron');
  try {
    fs.rmSync(distElectronDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (error) {
    console.error(
      '[electron:dev] Failed to clear dist-electron — a previous dev/electron process may still hold files open. Close it and retry:',
      error,
    );
    process.exit(1);
  }
  runOrExit(nodeBin, [npmCli, 'run', 'compile:electron'], env);

  const children = new Set();
  let shuttingDown = false;

  const stopChildren = signal => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const child of children) {
      if (!child.killed) child.kill(signal);
    }
  };

  process.on('SIGINT', () => stopChildren('SIGINT'));
  process.on('SIGTERM', () => stopChildren('SIGTERM'));

  const viteChild = spawn(nodeBin, [viteCli, '--port', String(devPort)], {
    cwd: rootDir,
    env,
    stdio: 'inherit',
  });
  children.add(viteChild);

  viteChild.on('exit', code => {
    children.delete(viteChild);
    if (shuttingDown) return;
    shuttingDown = true;
    process.exit(code ?? 1);
  });

  try {
    await waitForRendererAndElectron(devPort, viteChild);
  } catch (error) {
    console.error('[electron:dev] Failed to start dev environment:', error);
    stopChildren('SIGTERM');
    process.exit(1);
  }

  const electronChild = spawn(nodeBin, [npmCli, 'run', 'start:electron'], {
    cwd: rootDir,
    env: {
      ...env,
      ELECTRON_START_URL: startUrl,
    },
    stdio: 'inherit',
  });
  children.add(electronChild);

  electronChild.on('exit', code => {
    children.delete(electronChild);
    stopChildren('SIGTERM');
    process.exit(code ?? 0);
  });
}

main().catch(error => {
  console.error('[electron:dev] Unexpected failure:', error);
  process.exit(1);
});
