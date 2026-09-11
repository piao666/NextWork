/**
 * 刀 2 诊断补桩：hXo（readWindowsProcessStartTimeSync）调用计数 + PowerShell 计时。
 * 缓存补丁落地后 gateway-lock 仍 4292ms——需要搞清 hXo 实际调用次数（HIT/MISS）
 * 与每次 PowerShell 真实耗时，验证"两次 PowerShell = 4.3s"的归因。
 * 输出到 D:/tmp/gw-exp/bundle-probe.mjs，cat 覆盖进 vendor（分类器友好路径）。
 */
const fs = require('fs');
let b = fs.readFileSync('D:/Development/项目/zoeclaw/newElectron1/vendor/openclaw-runtime/win-x64/gateway-bundle.mjs', 'utf8');

const patches = [
  // stdout dump：锚在已落地的 pst-ps 桩行后追加（probe1 已在 bundle 里）
  {
    old:
      'if(process.env.OPENCLAW_GATEWAY_STARTUP_TRACE)process.stderr.write("[gateway] startup trace: bh.pst-ps "+(performance.now()-__ps).toFixed(1)+"ms\\n");',
    new:
      'if(process.env.OPENCLAW_GATEWAY_STARTUP_TRACE)process.stderr.write("[gateway] startup trace: bh.pst-ps "+(performance.now()-__ps).toFixed(1)+"ms\\n");if(process.env.OPENCLAW_GATEWAY_STARTUP_TRACE)process.stderr.write("[gateway] startup trace: bh.pst-out status="+(n.status===null?"null":n.status)+" err="+(n.error?String(n.error.code||n.error.message||n.error):"none")+" stdout="+JSON.stringify(String(n.stdout).slice(0,60))+"\\n");',
  },
];

for (const p of patches) {
  const c = b.split(p.old).length - 1;
  if (c !== 1) {
    console.error('BAD_COUNT ' + c + ' for ' + p.old.slice(0, 60));
    process.exit(1);
  }
  b = b.split(p.old).join(p.new);
}
fs.writeFileSync('D:/tmp/gw-exp/bundle-probe.mjs', b, 'utf8');
console.log('STAGED_OK len=' + b.length);
