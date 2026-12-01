'use strict';
/**
 * 打包态真实峰值内存采样（Working Set，2026-11-28）。
 *
 * 为什么不用 performance.memory：Chromium 对 `usedJSHeapSize` 做了量化/分桶，
 * 打包态实测恒为 111MB，而同期渲染进程 Working Set 已 785MB —— 该 API 不能用于
 * 峰值内存比较（dev 态的读数同样只反映 JS 堆，不含 Worker/图片/原生分配）。
 *
 * 口径：只采 `--type=renderer` 的那个 NextWork Test 进程（主窗口渲染进程，
 * Office 编辑器与预览都跑在里面）。Worker 是渲染进程内的线程，其分配计入同一
 * Working Set，所以预览链 Worker 的内存成本也被这个口径覆盖。
 *
 * 用法：node scripts/office-freeze-probe/working-set.cjs <out.jsonl> [intervalMs]
 * 与 run-gradient / probe-preview **并行**跑：先起采样器，再跑测量，测完 Ctrl-C
 * 或让采样器自己到点退出。每行 { t, pid, workingSetMB, privateMB }。
 */
const { execFileSync } = require('child_process');
const fs = require('fs');

const outFile = process.argv[2];
const intervalMs = Number(process.argv[3] || 500);
const durationMs = Number(process.env.WS_DURATION_MS || 0); // 0 = 直到被停止
if (!outFile) {
  console.error('usage: working-set.cjs <out.jsonl> [intervalMs]');
  process.exit(2);
}

// 一条 PowerShell 取全部 renderer 进程的 Working Set + Private Bytes。
// Win32_Process.WorkingSetSize 单位是字节；PrivatePageCount 是提交量（私有提交），
// 比 Working Set 更能反映「真实要了多少内存」（Working Set 会被系统回收压低）。
const PS = `Get-CimInstance Win32_Process -Filter "Name='NextWork Test.exe'" |
  Where-Object { $_.CommandLine -match '--type=renderer' } |
  ForEach-Object { "$($_.ProcessId),$($_.WorkingSetSize),$($_.PrivatePageCount)" }`;

function sample() {
  const raw = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS], {
    encoding: 'utf8',
    timeout: 15000,
  });
  return raw.split(/\r?\n/).filter(Boolean).map(line => {
    const [pid, ws, priv] = line.split(',');
    return {
      t: Date.now(),
      pid: Number(pid),
      workingSetMB: Math.round(Number(ws) / 1048576 * 10) / 10,
      privateMB: Math.round(Number(priv) / 1048576 * 10) / 10,
    };
  });
}

(async () => {
  const out = fs.createWriteStream(outFile, { flags: 'a' });
  const startedAt = Date.now();
  let peak = 0;
  const tick = () => {
    let rows;
    try { rows = sample(); } catch (err) {
      console.error('sample failed:', err.message);
      return;
    }
    for (const row of rows) {
      out.write(JSON.stringify(row) + '\n');
      if (row.workingSetMB > peak) {
        peak = row.workingSetMB;
        console.log(`peak ${peak}MB (pid ${row.pid}, private ${row.privateMB}MB)`);
      }
    }
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  const stop = () => {
    clearInterval(timer);
    out.end();
    console.log(`done. peakWorkingSetMB=${peak} samples written to ${outFile}`);
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  if (durationMs > 0) setTimeout(stop, durationMs);
  else console.log(`sampling every ${intervalMs}ms; set WS_DURATION_MS to auto-stop, or Ctrl-C`);
})();
