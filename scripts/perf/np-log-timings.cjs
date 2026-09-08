#!/usr/bin/env node
'use strict';

/**
 * NP-LOG-TIMINGS —— 解析 NEXTWORK App 主进程日志里的 [OpenClawRuntimeTiming] 节点计时，
 * 得到「任务执行流程每个节点的消耗」统计。配合源码层已埋的计时日志使用：
 *
 *   1. 让客户端同学开着 App（或 `--enable-logging` 收集日志）做几次任务；
 *   2. 把日志存下来（含 stdout/stderr，例如 main-*.log、electron-smoke.log 或拖入的文件）；
 *   3. 跑：
 *        node scripts/perf/np-log-timings.cjs <log文件1> [log文件2 ...]
 *      或管道： cat main.log | node scripts/perf/np-log-timings.cjs
 *
 * 环境变量：
 *   NP_OUT=/path         报告输出目录（默认 scripts/perf/reports）
 *   NP_SESSION=<sid>     只统计指定 session
 *   NP_RUN=<runId>       只统计指定 run
 *
 * [OpenClawRuntimeTiming] 节点（源码 src/main/libs/agentEngine/openclawRuntimeAdapter.ts）：
 *   turn started / gateway client ready / session model sync finished /
 *   outbound prompt built / chat.send acknowledged / chat.history probe finished /
 *   first visible assistant content received —— 对应 App 侧 提交→网关→首回复 的每段耗时。
 */
const fs = require('node:fs');
const path = require('node:path');

const OUT_DIR = process.env.NP_OUT || path.join(__dirname, 'reports');
const ONLY_SESSION = process.env.NP_SESSION || '';
const ONLY_RUN = process.env.NP_RUN || '';

function stamp() { return new Date().toISOString(); }
function log(...a) { console.log(`[${stamp()}][np-log-timings]`, ...a); }
function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}
function summarize(name, vals) {
  const sorted = [...vals].filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!sorted.length) return { name, n: 0, values: [] };
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    name, n: sorted.length,
    min: sorted[0], p50: percentile(sorted, 0.5), p90: percentile(sorted, 0.9),
    p95: percentile(sorted, 0.95), p99: percentile(sorted, 0.99), max: sorted[sorted.length - 1],
    mean: Math.round(sum / sorted.length), values: sorted,
  };
}

function parseLog(text) {
  // 每行格式：
  //   [OpenClawRuntimeTiming] <节点描述>. Session <sid>. [Run <runId>.] ... Total <ms>ms.
  const runs = new Map(); // key: runId（没有 runId 用 sessionId 兜底） -> {sessionId, runId, samples:[{node,total,elapsed}]}
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes('[OpenClawRuntimeTiming]')) continue;
    let node = '';
    const headerIdx = line.indexOf('[OpenClawRuntimeTiming]');
    const rest = line.slice(headerIdx + '[OpenClawRuntimeTiming]'.length);

    // 节点描述：直到 ". Session " 或 ". Runs " 或行尾
    const sessionMatch = rest.match(/\.\s*Session\s+([^\s.]+)/);
    const runMatch = rest.match(/\.\s*Run\s+([^\s.]+)/);
    const nodeEndAt = sessionMatch ? sessionMatch.index : rest.length;
    node = rest.slice(0, nodeEndAt).replace(/^\.\s*/, '').replace(/\.\s*$/, '').trim();
    if (!node && runMatch) node = 'unknown';

    const sessionId = sessionMatch ? sessionMatch[1] : '';
    const runId = runMatch ? runMatch[1] : '';

    const totalMatch = rest.match(/Total\s+(\d+)\s*ms/);
    const elapsedMatch = rest.match(/Elapsed\s+(\d+)\s*ms/);
    const total = totalMatch ? Number(totalMatch[1]) : null;
    const elapsed = elapsedMatch ? Number(elapsedMatch[1]) : null;

    if (node === 'turn started') {
      // 该行没有 Total；作为基准 0 处理
      const key = sessionId || runId || `anon-${rest.slice(0, 20)}`;
      const rec = runs.get(key) || { sessionId, runId, samples: [] };
      rec.samples.push({ node, total: 0, elapsed: 0 });
      runs.set(key, rec);
      continue;
    }
    if (!runId && !sessionId) continue;
    if (total === null) continue;
    // 统一按 session 归组（无 runId 的前置节点与含 runId 的后续节点属于同一段）
    const key = sessionId || runId;
    const rec = runs.get(key) || { sessionId, runId, samples: [] };
    if (runId) rec.runId = runId;
    rec.sessionId = rec.sessionId || sessionId;
    rec.samples.push({ node, total, elapsed });
    runs.set(key, rec);
  }
  return runs;
}

function buildReport(runs) {
  const output = { generatedAt: stamp(), files: [], runs: [], stats: [] };
  const byNode = new Map();
  const runRows = [];
  for (const [key, rec] of runs.entries()) {
    if (ONLY_SESSION && rec.sessionId !== ONLY_SESSION) continue;
    if (ONLY_RUN && rec.runId !== ONLY_RUN) continue;
    if (!rec.samples.length) continue;

    // 按 cumulative Total 排序，形成时间线
    const sorted = [...rec.samples].sort((a, b) => a.total - b.total);
    let prev = 0;
    const nodes = [];
    for (let i = 0; i < sorted.length; i += 1) {
      const s = sorted[i];
      const delta = Math.max(0, s.total - prev);
      prev = s.total;
      nodes.push({ node: s.node, total: s.total, delta });
      const arr = byNode.get(s.node) || [];
      arr.push(delta);
      byNode.set(s.node, arr);
    }
    runRows.push({ runId: rec.runId || 'anon', sessionId: rec.sessionId, nodeCount: nodes.length, nodes });
    output.runs.push({ key, sessionId: rec.sessionId, runId: rec.runId, nodes });
  }
  if (ONLY_SESSION || ONLY_RUN) {
    output.filter = { session: ONLY_SESSION || undefined, run: ONLY_RUN || undefined };
  }
  for (const [nodeName, samples] of byNode.entries()) {
    output.stats.push(summarize(nodeName, samples));
  }
  output.stats.sort((a, b) => (b.max || 0) - (a.max || 0));
  return { output, runRows };
}

function renderMarkdown(r) {
  const lines = [];
  lines.push('# NEXTWORK App 侧节点计时统计（[OpenClawRuntimeTiming]）');
  lines.push('');
  lines.push(`- 生成时间：${stamp()}`);
  lines.push(`- 统计 run/会话数：${r.output.runs.length}`);
  if (r.output.filter) lines.push(`- 过滤：${JSON.stringify(r.output.filter)}`);
  lines.push('');
  lines.push('## 一、每个节点耗时（ms，delta=该节点相对上一节点）');
  lines.push('');
  lines.push('| 节点 | n | min | p50 | p90 | p95 | p99 | max | mean |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const s of r.output.stats) {
    lines.push(`| ${s.name} | ${s.n} | ${s.min} | ${s.p50} | ${s.p90} | ${s.p95} | ${s.p99} | ${s.max} | ${s.mean} |`);
  }
  lines.push('');
  lines.push('## 二、每个 run 时间线');
  lines.push('');
  for (const row of r.runRows) {
    lines.push(`### ${row.runId}`);
    lines.push(`- session ${row.sessionId || '-'}，节点 ${row.nodeCount} 个`);
    lines.push('');
    let prevTotal = 0;
    for (const n of row.nodes) {
      const fromPrev = n.total - prevTotal;
      lines.push(`- ${n.node}： cum ${n.total}ms（+${Math.max(0, fromPrev)}ms）`);
      prevTotal = n.total;
    }
    lines.push('');
  }
  return lines.join('\n');
}

async function main() {
  const files = process.argv.slice(2).filter((f) => f && f !== '.');
  let text = '';
  let source = '';
  if (files.length) {
    for (const f of files) {
      source += (source ? '、' : '') + f;
      try {
        text += fs.readFileSync(f, 'utf8') + '\n';
      } catch (err) {
        log(`读取失败 ${f}: ${err.message}`);
        process.exit(1);
      }
    }
  } else if (!process.stdin.isTTY) {
    source = '<stdin>';
    text = fs.readFileSync(0, 'utf8');
  } else {
    console.log('用法: node scripts/perf/np-log-timings.cjs <app日志文件...>');
    console.log('示例: node scripts/perf/np-log-timings.cjs main-2026-08-14.log electron-smoke.log');
    process.exit(1);
  }

  const runs = parseLog(text);
  log(`解析完成：${runs.size} 个 run/会话，来源 ${source}`);
  if (!runs.size) {
    log('没找到 [OpenClawRuntimeTiming] 行，确认日志来自登录了网关的 NEXTWORK App 主进程。');
    process.exit(1);
  }

  const r = buildReport(runs);
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const mdPath = path.join(OUT_DIR, `np-log-timings-${ts}.md`);
  const jsonPath = path.join(OUT_DIR, `np-log-timings-${ts}.json`);
  r.output.files = files;
  fs.writeFileSync(mdPath, renderMarkdown(r));
  fs.writeFileSync(jsonPath, JSON.stringify(r.output, null, 2));
  log('报告已写入:');
  log('  ', mdPath);
  log('  ', jsonPath);

  const node = r.output.stats.filter((s) => s.n > 0).sort((a, b) => (b.mean || 0) - (a.mean || 0))[0];
  if (node) log(`最耗时的节点：${node.name}（mean ${node.mean}ms / max ${node.max}ms）—— 优先盯这里。`);
}

main().catch((err) => { console.error(err); process.exit(1); });