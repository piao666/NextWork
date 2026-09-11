/**
 * 刀 2 self-pid startTime 缓存补丁：readWindowsProcessStartTimeSync（bundle 内 hXo）
 * 每次锁 payload 构建都同步 spawn PowerShell（Get-CimInstance，实测 1.7-2.2s/次）。
 * acquireGatewayLock 内 stateLock+configLock 各构建一次 payload（都是 self pid）→
 * 两次 PowerShell ≈ 4.3s。同 pid 的 OS 创建时刻在进程生命周期内恒定 → 缓存第二次
 * 直接命中。**缓存仅对 process.pid 开放**：别人 pid 的查询结果缓存会有 PID 回收
 * 误判（A 死后 pid 被 C 回收，缓存旧值 → resolveGatewayOwnerStatus 误判 alive）。
 *
 * 幂等：重复跑锚点 NOT FOUND 退出。备份：gateway-bundle.mjs.bak-stcache-0911。
 * 孪生：openclaw/src/infra/windows-port-pids.ts（readWindowsProcessStartTimeSync）。
 */
const fs = require('fs');
const P = 'vendor/openclaw-runtime/win-x64/gateway-bundle.mjs';
let b = fs.readFileSync(P, 'utf8');

const SET = 'if(e===process.pid)(globalThis.__stSelfCache??=new Map()).set(e,';

const patches = [
  // R1 入口缓存检查（hXo = readWindowsProcessStartTimeSync）
  {
    old: 'function hXo(e,t=VLr){if(!Number.isInteger(e)||e<=0)return null;',
    new:
      'function hXo(e,t=VLr){if(e===process.pid&&globalThis.__stSelfCache?.has(e))return globalThis.__stSelfCache.get(e);if(!Number.isInteger(e)||e<=0)return null;',
  },
  // R2 PowerShell 成功路径写缓存（old 带后文保唯一）
  {
    old: 'if(!n.error&&n.status===0){let o=dSd(n.stdout);if(o!==null)return o}let r=MLn(Vkr()',
    new:
      'if(!n.error&&n.status===0){let o=dSd(n.stdout);if(o!==null){' +
      SET +
      'o);return o}}let r=MLn(Vkr()',
  },
  // R3 wmic fallback 成功路径写缓存（old 带后随函数头保唯一）
  {
    old: 'return!r.error&&r.status===0?dSd(r.stdout):null}function axt(e,t=VLr)',
    new:
      'if(!r.error&&r.status===0){let s=dSd(r.stdout);if(s!=null){' +
      SET +
      's);return s}}return null}function axt(e,t=VLr)',
  },
];

let applied = 0;
for (const p of patches) {
  const first = b.indexOf(p.old);
  const second = b.indexOf(p.old, first + 1);
  if (first === -1) {
    console.error('NOT FOUND:', JSON.stringify(p.old.slice(0, 80)));
    process.exit(1);
  }
  if (second !== -1) {
    console.error('NOT UNIQUE:', JSON.stringify(p.old.slice(0, 80)));
    process.exit(1);
  }
  b = b.slice(0, first) + p.new + b.slice(first + p.old.length);
  applied++;
  console.log('ok[' + applied + ']');
}
fs.writeFileSync(P, b, 'utf8');
console.log('written, new size', b.length);
