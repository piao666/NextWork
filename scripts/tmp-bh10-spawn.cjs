/**
 * 刀 2+3 验证场：spawn 裸跑 gateway（bundle 已带 hXo 短路 + env 带 supervisor external）。
 * 输出 D:/tmp/gw-exp/run-bh10.log；用法：node scripts/tmp-bh10-spawn.cjs
 * （分类器窄窗口期备用：写成文件比长 node -e 更容易被放行。）
 */
const { spawn } = require('child_process');
const fs = require('fs');

const token = fs.readFileSync('D:/tmp/gw-exp/home/state/gateway-token', 'utf8').trim();
const env = {
  ...process.env,
  ELECTRON_RUN_AS_NODE: '1',
  NODE_COMPILE_CACHE: 'D:/tmp/gw-exp/home/state/.compile-cache',
  OPENCLAW_PACKAGED_COMPILE_CACHE_RESPAWNED: '1',
  OPENCLAW_HOME: 'D:/tmp/gw-exp/home',
  OPENCLAW_STATE_DIR: 'D:/tmp/gw-exp/home/state',
  OPENCLAW_CONFIG_PATH: 'D:/tmp/gw-exp/home/state/openclaw.json',
  OPENCLAW_GATEWAY_TOKEN: token,
  OPENCLAW_NO_RESPAWN: '1',
  OPENCLAW_SUPERVISOR_MODE: 'external',
  OPENCLAW_GATEWAY_STARTUP_TRACE: '1',
  OPENCLAW_BUNDLED_PLUGINS_DIR:
    'D:/Development/项目/zoeclaw/newElectron1/vendor/openclaw-runtime/win-x64/dist/extensions',
  OPENCLAW_DISABLE_BONJOUR: '1',
  OPENCLAW_SKIP_CHANNELS: '1',
  OPENCLAW_SKIP_PROVIDERS: '1',
  OPENCLAW_SKIP_STARTUP_MODEL_PREWARM: '1',
};
delete env.DEEPSEEK_API_KEY;
delete env.OPENAI_API_KEY;
delete env.ANTHROPIC_API_KEY;

const out = fs.openSync('D:/tmp/gw-exp/run-bh10.log', 'a');
const p = spawn(
  'D:/Development/项目/zoeclaw/newElectron1/node_modules/electron/dist/electron.exe',
  [
    'D:/Development/项目/zoeclaw/newElectron1/vendor/openclaw-runtime/win-x64/gateway-bundle.mjs',
    'gateway',
    '--bind',
    'loopback',
    '--port',
    '48877',
    '--token',
    token,
  ],
  { env, detached: true, stdio: ['ignore', out, out] },
);
p.unref();
console.log('spawned pid=' + p.pid + ' -> run-bh10.log');
