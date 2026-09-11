/**
 * 刀 2 终版：hXo（readWindowsProcessStartTimeSync）Windows startTime 查询短路。
 *
 * 探针实证（run-bh9）：4 次 PowerShell 全部 ETIMEDOUT（CMDLINE_EXEC_TIMEOUT_MS=1000
 * < 本机 PowerShell 实际 1.3-2.2s）→ stdout 空 → parse null → 锁 payload 从来
 * 拿不到 startTime（引擎在本机一直跑在无 startTime 的 cmdline fallback 模式）。
 * 短路 return null 与现状行为零差异，纯省 4×1s 超时 ≈ 4.3s。
 *
 * 逃生门：OPENCLAW_KEEP_WIN_STARTTIME=1 时走原逻辑（含已落地的 self-pid 缓存）。
 * stage 到 D:/tmp/gw-exp/bundle-shortcircuit.mjs，cat 覆盖进 vendor。
 * 孪生：openclaw/src/infra/windows-port-pids.ts。
 */
const fs = require('fs');
let b = fs.readFileSync(
  'D:/Development/项目/zoeclaw/newElectron1/vendor/openclaw-runtime/win-x64/gateway-bundle.mjs',
  'utf8',
);

const old =
  "function hXo(e,t=VLr){if(process.env.OPENCLAW_GATEWAY_STARTUP_TRACE)process.stderr.write('[gateway] startup trace: bh.pst-call pid='+e+' '+(e===process.pid&&globalThis.__stSelfCache?.has(e)?'HIT':'MISS')+'\\n');if(e===process.pid&&globalThis.__stSelfCache?.has(e))return globalThis.__stSelfCache.get(e);if(!Number.isInteger(e)||e<=0)return null;";
const nw =
  'function hXo(e,t=VLr){if(process.env.OPENCLAW_KEEP_WIN_STARTTIME!=="1")return null;if(process.env.OPENCLAW_GATEWAY_STARTUP_TRACE)process.stderr.write(\'[gateway] startup trace: bh.pst-call pid=\'+e+\' \'+(e===process.pid&&globalThis.__stSelfCache?.has(e)?\'HIT\':\'MISS\')+\'\\n\');if(e===process.pid&&globalThis.__stSelfCache?.has(e))return globalThis.__stSelfCache.get(e);if(!Number.isInteger(e)||e<=0)return null;';

if (b.split(old).length - 1 !== 1) {
  console.error('BAD_COUNT for hXo entry');
  process.exit(1);
}
b = b.split(old).join(nw);
fs.writeFileSync('D:/tmp/gw-exp/bundle-shortcircuit.mjs', b, 'utf8');
console.log('STAGED_OK len=' + b.length);
