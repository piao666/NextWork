'use strict';
/**
 * Sheet 只读预览链复测（确认闸 → 点「在应用内渲染」→ 严格判定行数）。
 *
 * 用法：node scripts/office-freeze-probe/probe-preview.cjs <样本根目录> <MB> [--stage]
 *   --stage 额外打印 [SheetDiag] 阶段日志（workerMs / 首帧 frameMs），用于归因剩余卡顿。
 *
 * 判定为什么用「footer 文本 == 精确行数」而不是「表格出现」：修复前预览会先渲染出
 * 空壳/部分行，宽松判定会把「还没解析完」误判成成功。行数以 manifest 为准（+1 表头）。
 *
 * 2026-11-27 基线（12MB / 16MB）：
 *   修复前 maxGap 11358 / 11029ms（无闸，主线程一次性物化）
 *   加确认闸后 打开即出闸 ~237ms，点渲染仍冻 9084ms
 *   再加 Worker 后 maxGap 1285 / 1681ms，闸 112 / 193ms，workerMs 21070 / 26138，首帧 1ms
 */
const fs = require('fs');
const path = require('path');
const { connect, sleep, installFreezeProbe, bindUiStore, openArtifact, closeArtifact } = require('./cdp.cjs');

(async () => {
  const root = process.argv[2];
  const mb = process.argv[3] || '12';
  const wantStage = process.argv.includes('--stage');
  if (!root) {
    console.error('usage: probe-preview.cjs <sample-root> <MB> [--stage]');
    process.exit(2);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const sample = manifest.samples.find(s => s.format === 'sheet' && String(s.target_mb) === String(mb));
  if (!sample) throw new Error(`no sheet sample for ${mb}MB in manifest`);
  const expectRows = sample.rows + 1; // 表头
  const runDir = path.join(root, '_run');
  fs.mkdirSync(runDir, { recursive: true });
  const dst = path.join(runDir, `preview${mb}-${Date.now()}.xlsx`);
  fs.copyFileSync(path.join(root, sample.file), dst);

  const client = await connect();
  const stageLogs = wantStage ? client.onConsole(/SheetDiag/) : null;
  await bindUiStore(client);
  await installFreezeProbe(client);
  const t0 = Date.now();
  await openArtifact(client, {
    id: 'preview' + mb, filePath: dst.split(path.sep).join('/'), fileName: `preview${mb}.xlsx`,
  });

  // 阶段 1：等确认闸（超 8MB 应出闸且不解析）。文案中英都认，界面语言不影响判定。
  const GATE_BTN = `/^(在应用内渲染|Render in app)$/`;
  let gate = null;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    gate = await client.evalJs(`(() => {
      const load = [...document.querySelectorAll('button')].find(b => ${GATE_BTN}.test(b.textContent.trim()));
      return load ? JSON.stringify({ gate: true, gap: Math.round(window.__freezeProbe.maxGap) }) : null;
    })()`);
    if (gate) break;
  }
  console.log('GATE:', gate || 'NOT-FOUND');
  if (!gate) { client.close(); process.exit(1); }

  // 阶段 2：点继续渲染，采样 maxGap 直到行数达标
  await client.evalJs(`(() => {
    const load = [...document.querySelectorAll('button')].find(b => ${GATE_BTN}.test(b.textContent.trim()));
    window.__freezeProbe.maxGap = 0;
    window.__t0 = performance.now();
    load.click();
    return 1;
  })()`);
  let done = null;
  for (let i = 0; i < 240; i++) {
    await sleep(500);
    done = await client.evalJs(`(() => {
      const n = (${expectRows}).toLocaleString('en-US');
      const footer = [...document.querySelectorAll('div')].find(d => {
        const text = d.textContent.trim();
        return text === n + ' 行' || text === n + ' rows';
      });
      return footer ? JSON.stringify({ rendered: true, elapsedMs: Math.round(performance.now() - window.__t0),
        maxGapMs: Math.round(window.__freezeProbe.maxGap), rowText: footer.textContent.trim() }) : null;
    })()`);
    if (done) break;
  }
  console.log('RENDER:', done || 'TIMEOUT');
  if (stageLogs) {
    await sleep(1500);
    for (const log of stageLogs.filter(l => l.t >= t0)) console.log('+' + (log.t - t0) + 'ms', log.text);
  }
  await closeArtifact(client);
  client.close();
  process.exit(0);
})().catch(err => { console.error('ERR', err.message); process.exit(1); });
