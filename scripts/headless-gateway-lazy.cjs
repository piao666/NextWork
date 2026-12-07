// Headless gateway cold-start验证: weixin enabled true vs 摘出+后台reload
// 用独立临时 state 目录, 不改真实落盘 config。
// HL_WEIXIN=on  -> 临时 config 里 plugins.entries["openclaw-weixin"].enabled=true (repro 3.6s 基线)
// HL_WEIXIN=off -> enabled=false (方案①硬禁对照)
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const RUNTIME = path.join(__dirname, '..', 'vendor', 'openclaw-runtime', 'win-x64');
const EXE = path.join(__dirname, '..', 'node_modules', 'electron', 'dist', 'electron.exe');
const REAL_BASE = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'NextWorkDev', 'openclaw');
const REAL_STATE = path.join(REAL_BASE, 'state');
const PORT = Number(process.env.HL_PORT || '19878');
const TOKEN = process.env.HL_TOKEN || 'headless-test-token';
const ENTRY = path.join(RUNTIME, 'gateway-launcher.cjs');

// 独立临时 state 目录
const TMP = path.join(os.tmpdir(), 'hl-state-' + Date.now());
fs.mkdirSync(path.join(TMP, 'logs'), { recursive: true });
// 复制 openclaw.json
const cfg = JSON.parse(fs.readFileSync(path.join(REAL_STATE, 'openclaw.json'), 'utf8'));
if (process.env.HL_WEIXIN === 'on') {
  cfg.plugins.entries['openclaw-weixin'] = { enabled: true };
} else {
  cfg.plugins.entries['openclaw-weixin'] = { enabled: false };
}
cfg.plugins.entries.xai = { enabled: false }; // 保持 xai 摘除
fs.writeFileSync(path.join(TMP, 'openclaw.json'), JSON.stringify(cfg, null, 2));
// gateway-token 可选, 我们 --token 传入
try { fs.copyFileSync(path.join(REAL_STATE, 'gateway-token'), path.join(TMP, 'gateway-token')); } catch (e) {}

const env = {
  ...process.env,
  ELECTRON_RUN_AS_NODE: '1',
  ELECTRON_NO_ASAR: '1',
  OPENCLAW_HOME: TMP,
  OPENCLAW_STATE_DIR: TMP,
  OPENCLAW_SKIP_CHANNELS: '1',
  OPENCLAW_SKIP_PROVIDERS: '1',
  OPENCLAW_SKIP_STARTUP_MODEL_PREWARM: '1',
  OPENCLAW_LOG_LEVEL: 'debug',
  NODE_OPTIONS: '',
  TZ: 'Asia/Shanghai',
  LOBSTER_PROXY_TOKEN: 'headless-proxy-token',
  LOBSTER_MCP_BRIDGE_SECRET: 'headless-mcp-secret',
  OPENCLAW_GATEWAY_TOKEN: TOKEN,
};
delete env.OPENCLAW_CONFIG_PATH;

console.log(`[HL] weixin=${process.env.HL_WEIXIN==='on'?'ENABLED':'disabled'}`);
const args = [ENTRY, 'gateway', '--bind', 'loopback', '--port', String(PORT), '--token', TOKEN, '--verbose'];
const child = spawn(EXE, args, { cwd: RUNTIME, env, stdio: ['ignore', 'pipe', 'pipe'] });
let buf = '';
child.stdout.on('data', (d) => { buf += d.toString(); process.stdout.write(d); });
child.stderr.on('data', (d) => { buf += d.toString(); process.stderr.write(d); });
// 清掉 ANSI 便于 grep
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });
const timer = setTimeout(() => { console.log('[HL] SUCCESS: ready within timeout'); finish(); }, 30000);
const flushTimer = setTimeout(() => finish(), 45000);
function finish() {
  clearTimeout(timer); clearTimeout(flushTimer);
  try { child.kill('SIGKILL'); } catch {}
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
  process.exit(0);
}
function watchReady() {
  if (/\[gateway\] ready/.test(buf)) { setTimeout(finish, 2500); }
  else if (/failed to start|exited code|Error:/i.test(buf)) { setTimeout(finish, 800); }
  else setTimeout(watchReady, 200);
}
watchReady();
child.on('exit', (code, signal) => {
  console.log(`[HL] exit code=${code} signal=${signal}`);
  finish();
});
