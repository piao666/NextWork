'use strict';
/**
 * 带真实内存采样的预览链测量（打包态，2026-11-28）。
 *
 * 为什么合成一个脚本：采样器若用 shell `&` 后台跑，会随该 shell 退出被杀（实测只
 * 采到 8 条就断）。这里在同一进程内起采样定时器，与测量严格同生命周期，且能按
 * 阶段（确认闸 / 点渲染后 / 渲染完成）分别归因内存增量。
 *
 * 用法：node scripts/office-freeze-probe/probe-preview-mem.cjs <样本根> <MB> <out.json>
 *
 * 口径见 working-set.cjs：只采 --type=renderer 主窗口进程的 WorkingSet 与 PrivateBytes。
 * baseline 是打开文件前的读数（含应用历史累积），delta 才是本次预览的净增量。
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { connect, sleep, installFreezeProbe, bindUiStore, openArtifact, closeArtifact } = require('./cdp.cjs');

const PS = `Get-CimInstance Win32_Process -Filter "Name='NextWork Test.exe'" |
  Where-Object { $_.CommandLine -match '--type=renderer' } |
  ForEach-Object { "$($_.ProcessId),$($_.WorkingSetSize),$($_.PrivatePageCount)" }`;

function readMem() {
  const raw = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS], {
    encoding: 'utf8', timeout: 15000,
  });
  const rows = raw.split(/\r?\n/).filter(Boolean).map(line => {
    const [pid, ws, priv] = line.split(',');
    return {
      pid: Number(pid),
      workingSetMB: Math.round(Number(ws) / 1048576 * 10) / 10,
      privateMB: Math.round(Number(priv) / 1048576 * 10) / 10,
    };
  });
  // 主窗口渲染进程取占用最大的那个（Office 编辑器/预览都在其中）
  return rows.sort((a, b) => b.workingSetMB - a.workingSetMB)[0] || null;
}

(async () => {
  const root = process.argv[2];
  const mb = process.argv[3] || '12';
  const outFile = process.argv[4];
  if (!root || !outFile) {
    console.error('usage: probe-preview-mem.cjs <sample-root> <MB> <out.json>');
    process.exit(2);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const sample = manifest.samples.find(s => s.format === 'sheet' && String(s.target_mb) === String(mb));
  if (!sample) throw new Error(`no sheet sample for ${mb}MB`);
  const expectRows = sample.rows + 1;
  const runDir = path.join(root, '_run');
  fs.mkdirSync(runDir, { recursive: true });
  const dst = path.join(runDir, `mem${mb}-${Date.now()}.xlsx`);
  fs.copyFileSync(path.join(root, sample.file), dst);

  const client = await connect();
  const stageLogs = client.onConsole(/SheetDiag/);
  await bindUiStore(client);
  await installFreezeProbe(client);

  const samples = [];
  let phase = 'baseline';
  const sampling = setInterval(() => {
    try {
      const m = readMem();
      if (m) samples.push({ t: Date.now(), phase, ...m });
    } catch { /* 采样失败不中断测量 */ }
  }, 400);

  const baseline = readMem();
  console.log('BASELINE:', JSON.stringify(baseline));
  const t0 = Date.now();
  phase = 'gate';
  await openArtifact(client, {
    id: 'mem' + mb, filePath: dst.split(path.sep).join('/'), fileName: `mem${mb}.xlsx`,
  });

  const GATE_BTN = `/^(在应用内渲染|Render in app)$/`;
  let gate = null;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    gate = await client.evalJs(`(() => {
      const b = [...document.querySelectorAll('button')].find(x => ${GATE_BTN}.test(x.textContent.trim()));
      return b ? JSON.stringify({ gate: true, gap: Math.round(window.__freezeProbe.maxGap) }) : null;
    })()`);
    if (gate) break;
  }
  console.log('GATE:', gate || 'NOT-FOUND');
  const gateMem = readMem();
  console.log('GATE-MEM:', JSON.stringify(gateMem));
  if (!gate) { clearInterval(sampling); client.close(); process.exit(1); }

  phase = 'parsing';
  await client.evalJs(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => ${GATE_BTN}.test(x.textContent.trim()));
    window.__freezeProbe.maxGap = 0;
    window.__t0 = performance.now();
    b.click();
    return 1;
  })()`);
  let done = null;
  for (let i = 0; i < 240; i++) {
    await sleep(500);
    done = await client.evalJs(`(() => {
      const n = (${expectRows}).toLocaleString('en-US');
      const f = [...document.querySelectorAll('div')].find(d => {
        const t = d.textContent.trim();
        return t === n + ' 行' || t === n + ' rows';
      });
      return f ? JSON.stringify({ rendered: true, elapsedMs: Math.round(performance.now() - window.__t0),
        maxGapMs: Math.round(window.__freezeProbe.maxGap), rowText: f.textContent.trim() }) : null;
    })()`);
    if (done) break;
  }
  console.log('RENDER:', done || 'TIMEOUT');
  phase = 'rendered';
  await sleep(3000); // 让首帧布局与 GC 稳定后再读峰值
  const renderedMem = readMem();
  console.log('RENDERED-MEM:', JSON.stringify(renderedMem));

  clearInterval(sampling);
  const peak = samples.reduce((a, b) => (b.workingSetMB > a.workingSetMB ? b : a), samples[0]);
  const peakPrivate = samples.reduce((a, b) => (b.privateMB > a.privateMB ? b : a), samples[0]);
  const result = {
    sample: sample.file, diskMB: sample.target_mb, rows: expectRows,
    baseline, gateMem, renderedMem,
    peakWorkingSetMB: peak.workingSetMB, peakPhase: peak.phase,
    peakPrivateMB: peakPrivate.privateMB,
    deltaWorkingSetMB: Math.round((peak.workingSetMB - baseline.workingSetMB) * 10) / 10,
    deltaPrivateMB: Math.round((peakPrivate.privateMB - baseline.privateMB) * 10) / 10,
    gate: gate && JSON.parse(gate), render: done && JSON.parse(done),
    stageLogs: stageLogs.filter(l => l.t >= t0).map(l => ({ offsetMs: l.t - t0, text: l.text })),
    sampleCount: samples.length,
  };
  fs.writeFileSync(outFile, JSON.stringify(result, null, 2), 'utf8');
  console.log('PEAK:', JSON.stringify({
    peakWorkingSetMB: result.peakWorkingSetMB, phase: result.peakPhase,
    deltaWorkingSetMB: result.deltaWorkingSetMB, deltaPrivateMB: result.deltaPrivateMB,
    samples: samples.length,
  }));
  await closeArtifact(client);
  client.close();
  process.exit(0);
})().catch(err => { console.error('ERR', err.message); process.exit(1); });
