// Headless OpenClaw gateway run for cold-start timing (Electron-as-Node)
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');

const RUNTIME = path.join(__dirname, '..', 'vendor', 'openclaw-runtime', 'win-x64');
const EXE = path.join(__dirname, '..', 'node_modules', 'electron', 'dist', 'electron.exe');
const BASE = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'KoniKoniDev', 'openclaw');
const STATE = path.join(BASE, 'state');
const PORT = Number(process.env.HL_PORT || '19877');
const TOKEN = process.env.HL_TOKEN || 'headless-test-token';
const ENTRY = path.join(RUNTIME, 'gateway-launcher.cjs');

const env = {
  ...process.env,
  ELECTRON_RUN_AS_NODE: '1',
  ELECTRON_NO_ASAR: '1',
  OPENCLAW_HOME: BASE,
  OPENCLAW_STATE_DIR: STATE,
  OPENCLAW_SKIP_CHANNELS: '1',
  OPENCLAW_SKIP_PROVIDERS: '1',
  OPENCLAW_SKIP_STARTUP_MODEL_PREWARM: '1',
  OPENCLAW_LOG_LEVEL: 'debug',
  NODE_OPTIONS: '',
  TZ: 'Asia/Shanghai',
  // resolve ${ENV} placeholders
  LOBSTER_PROXY_TOKEN: 'headless-proxy-token',
  LOBSTER_MCP_BRIDGE_SECRET: 'headless-mcp-secret',
  OPENCLAW_GATEWAY_TOKEN: TOKEN,
};
delete env.OPENCLAW_CONFIG_PATH;

const args = [ENTRY, 'gateway', '--bind', 'loopback', '--port', String(PORT), '--token', TOKEN, '--verbose'];
const t0 = Date.now();
const child = spawn(EXE, args, { cwd: RUNTIME, env, stdio: ['ignore', 'pipe', 'pipe'] });
let buf = '';
child.stdout.on('data', (d) => { buf += d.toString(); process.stdout.write(d); });
child.stderr.on('data', (d) => { buf += d.toString(); process.stderr.write(d); });
const timer = setTimeout(() => { console.log('[HL] SUCCESS: ready within timeout'); finish(); }, 30000);
const flushTimer = setTimeout(() => finish(), 45000);
function finish() {
  clearTimeout(timer); clearTimeout(flushTimer);
  try { child.kill('SIGKILL'); } catch {}
  process.exit(0);
}
function watchReady() {
  if (/\[gateway\] ready|http server listening/.test(buf)) {
    setTimeout(finish, 2500);
  } else {
    setTimeout(watchReady, 200);
  }
}
watchReady();
child.on('exit', (code, signal) => {
  console.log(`[HL] gateway exited code=${code} signal=${signal} at ${Date.now()-t0}ms`);
  finish();
});
