'use strict';
/**
 * 冻结点梯度测量驱动（Office 编辑链）。
 *
 * 用法：
 *   node scripts/office-freeze-probe/run-gradient.cjs <样本根目录> <out.jsonl> [filter]
 * 例：
 *   node scripts/office-freeze-probe/run-gradient.cjs \
 *     E:/N-log/out/workbuddy_out/office-probe/freeze-test output/freeze-test/dev-results.jsonl sheet
 *
 * 前置（**脚本不启动应用**）：
 *   1. 使用者自己起 dev，并开放 CDP：ELECTRON_REMOTE_DEBUGGING_PORT=9222；
 *   2. 在应用里点开任意一个会话（bindUiStore 靠会话输入框定位 fiber）；
 *   3. 样本根目录下有 manifest.json + sheet/ + slides/（gen_samples.py 产出）。
 *
 * 采集：initialize elapsedMs（OfficeDocDiag）、主线程 maxGap（50ms 心跳）、JS heap、
 * 编辑器是否挂载、只读徽标与轻提示文案。每样本一份唯一路径副本——编辑器按 filePath
 * 作 React key，同路径重开不重挂载、不会再发 initialize 日志。
 */
const fs = require('fs');
const path = require('path');
const { connect, sleep, installFreezeProbe, bindUiStore, openArtifact, closeArtifact } = require('./cdp.cjs');

(async () => {
  const root = process.argv[2];
  const outFile = process.argv[3];
  const filter = process.argv[4] || '';
  if (!root || !outFile) {
    console.error('usage: run-gradient.cjs <sample-root> <out.jsonl> [filter]');
    process.exit(2);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const out = fs.createWriteStream(outFile, { flags: 'a' });
  // 副本落在样本根下的 _run/：vite.config.ts 已忽略 output/freeze-test/**，
  // 否则 Electron 持锁瞬间 watcher 触碰即 EBUSY 崩掉整个 dev server。
  const runDir = path.join(root, '_run');
  fs.mkdirSync(runDir, { recursive: true });

  const client = await connect();
  const diag = client.onConsole(/OfficeDocDiag/);
  console.log('UI store:', JSON.stringify(await bindUiStore(client)));
  await installFreezeProbe(client);

  const samples = manifest.samples.filter(s => !filter || s.file.includes(filter));
  for (const sample of samples) {
    const ext = path.extname(sample.file);
    const base = path.basename(sample.file, ext);
    const runCopy = path.join(runDir, `${base}-${Date.now()}${ext}`);
    fs.copyFileSync(path.join(root, sample.file), runCopy);
    diag.length = 0;
    await openArtifact(client, {
      id: 'freeze-' + sample.file.replace(/[/.]/g, '-'),
      filePath: runCopy.split(path.sep).join('/'),
      fileName: path.basename(sample.file),
    });
    const t0 = Date.now();
    let endLog = null;
    while (Date.now() - t0 < 120000) {
      await sleep(500);
      endLog = diag.find(d => /initialize (end|failed)|gate-blocked/.test(d.text));
      if (endLog) break;
    }
    await sleep(1500); // 让排版/首帧再跑一会
    const state = await client.evalJs(`(() => {
      const p = window.__freezeProbe;
      const heap = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null;
      const notice = document.querySelector('.lobster-office-notice');
      const editor = document.querySelector('.lobster-sheet-editor,.lobster-slides-workspace,.lobster-word-surface');
      const readonlyBadge = document.body.textContent.includes('只读') || document.body.textContent.includes('Read-only');
      return JSON.stringify({ maxGapMs: Math.round(p.maxGap), heapMB: heap,
        editorMounted: !!editor, notice: notice ? notice.textContent.slice(0, 100) : null, readonlyBadge });
    })()`);
    const record = {
      file: sample.file, diskMB: sample.target_mb, diskBytes: sample.disk_bytes,
      rows: sample.rows, slides: sample.slides,
      diag: diag.map(d => d.text), wallMs: Date.now() - t0, ...JSON.parse(state),
    };
    out.write(JSON.stringify(record) + '\n');
    console.log(JSON.stringify(record));
    await closeArtifact(client);
    await sleep(1000);
  }
  out.end();
  client.close();
  process.exit(0);
})().catch(err => { console.error('FATAL', err.message); process.exit(1); });
