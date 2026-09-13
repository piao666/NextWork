#!/usr/bin/env node
/**
 * Routing ledger stats (R1, 0913 decision A): aggregate the classifier JSONL
 * ledger into the numbers the pending decisions wait on — cold-window tuning
 * (decision ④) reads the null-rate + nullReason split.
 *
 * Usage:
 *   node scripts/perf/cr-ledger-stats.cjs [--dir <userData>/routing-ledger]
 *   (default dir: %APPDATA%/NextWorkDev/routing-ledger)
 *
 * Output: scripts/perf/reports/cr-ledger-stats-<timestamp>.md (+ .json)
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const args = process.argv.slice(2);
function argValue(name) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : null;
}

const defaultDir = path.join(
  process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
  'NextWorkDev',
  'routing-ledger',
);
const ledgerDir = argValue('--dir') || defaultDir;

if (!fs.existsSync(ledgerDir)) {
  console.error(`no ledger dir at ${ledgerDir} — run the app with engine routing on first (default since 0913), or pass --dir`);
  process.exit(1);
}

const files = fs
  .readdirSync(ledgerDir)
  .filter(f => /^ledger-\d{8}(-\d+)?\.jsonl$/.test(f))
  .sort();

const entries = [];
let tornLines = 0;
for (const file of files) {
  const text = fs.readFileSync(path.join(ledgerDir, file), 'utf8');
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      tornLines += 1;
    }
  }
}

if (!entries.length) {
  console.error(`ledger has no parsable entries (${files.length} files, ${tornLines} torn lines)`);
  process.exit(1);
}

const by = (keyFn) => entries.reduce((acc, e) => {
  const k = keyFn(e) ?? '(unset)';
  acc[k] = (acc[k] || 0) + 1;
  return acc;
}, {});
const pct = (n) => `${((n / entries.length) * 100).toFixed(1)}%`;

const nullEntries = entries.filter(e => e.result === null);
// Latency quantiles describe the model classifier only — rule hits (Step 4)
// are deterministic, zero-latency, and would drag the quantiles down.
const modelEntries = entries.filter(e => !e.ruleId);
const tookMs = modelEntries.map(e => e.tookMs || 0).sort((a, b) => a - b);
const quantile = (q) => tookMs[Math.min(tookMs.length - 1, Math.floor(q * tookMs.length))] ?? 0;

const dayBuckets = by(e => e.ts.slice(0, 10));
const channelDist = by(e => e.channel);
const tierDist = by(e => e.tier);
const phaseDist = by(e => e.enginePhase);
const modelDist = by(e => e.model);
const ruleDist = {};
for (const e of entries) {
  if (e.ruleId) ruleDist[e.ruleId] = (ruleDist[e.ruleId] || 0) + 1;
}
const reasonDist = {};
for (const e of nullEntries) {
  const k = e.nullReason || '(unmarked)';
  reasonDist[k] = (reasonDist[k] || 0) + 1;
}
// The cold-window key (§二#10): null rate split by engine phase —
// 'starting' rows are the first-message-in-cold-start scenario.
const nullByPhase = {};
for (const e of entries) {
  const p = e.enginePhase || '(unset)';
  nullByPhase[p] = nullByPhase[p] || { total: 0, null: 0 };
  nullByPhase[p].total += 1;
  if (e.result === null) nullByPhase[p].null += 1;
}

const dist = (obj) => Object.entries(obj)
  .sort((a, b) => b[1] - a[1])
  .map(([k, v]) => `| ${k} | ${v} | ${pct(v)} |`)
  .join('\n');
const nullPhaseRows = Object.entries(nullByPhase)
  .sort((a, b) => b[1].total - a[1].total)
  .map(([k, v]) => `| ${k} | ${v.total} | ${v.null} | ${((v.null / v.total) * 100).toFixed(1)}% |`)
  .join('\n');
const dayRows = Object.entries(dayBuckets)
  .sort()
  .map(([k, v]) => `| ${k} | ${v} |`)
  .join('\n');

const report = `# 分类台账统计

> 生成：${new Date().toISOString()}
> 源：${ledgerDir}（${files.length} 分片，${entries.length} 条，${tornLines} 撕裂行跳过）

## 总览

| 指标 | 值 |
|---|---|
| 分类总条数 | ${entries.length} |
| 其中规则层命中（Step 4，零延迟） | ${entries.length - modelEntries.length} |
| null 条数（决策④输入） | ${nullEntries.length}（${pct(nullEntries.length)}） |
| 模型分类 tookMs p50 / p90 / max | ${quantile(0.5)} / ${quantile(0.9)} / ${tookMs[tookMs.length - 1] ?? 0} |

## null 原因分布（timeout vs thinking-tail 是窗口调参关键）

| 原因 | 条数 |
|---|---|
${dist(reasonDist)}

## null 率 × enginePhase（冷窗口场景 = starting 行）

| phase | 总条数 | null | null率 |
|---|---|---|---|
${nullPhaseRows}

## 规则层分布（Step 4：greeting / short-anaphora 继承）

| 规则 | 条数 |
|---|---|
${dist(ruleDist)}

## tier / channel / model / phase 分布

| tier | 条数 | 占比 |
|---|---|---|
${dist(tierDist)}

| channel | 条数 | 占比 |
|---|---|---|
${dist(channelDist)}

| model | 条数 | 占比 |
|---|---|---|
${dist(modelDist)}

| enginePhase | 条数 | 占比 |
|---|---|---|
${dist(phaseDist)}

## 按天

| 日期 | 条数 |
|---|---|
${dayRows}
`;

const reportsDir = path.join(__dirname, 'reports');
fs.mkdirSync(reportsDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
const mdPath = path.join(reportsDir, `cr-ledger-stats-${stamp}.md`);
fs.writeFileSync(mdPath, report);
fs.writeFileSync(
  path.join(reportsDir, `cr-ledger-stats-${stamp}.json`),
  JSON.stringify({
    generatedAt: new Date().toISOString(),
    ledgerDir,
    files: files.length,
    entries: entries.length,
    tornLines,
    nullCount: nullEntries.length,
    nullReasons: reasonDist,
    ruleDist,
    nullByPhase,
    tierDist,
    channelDist,
    modelDist,
    phaseDist,
    dayBuckets,
    tookMs: { p50: quantile(0.5), p90: quantile(0.9), max: tookMs[tookMs.length - 1] },
  }, null, 2),
);
console.log(`OK: ${mdPath}`);
console.log(`entries=${entries.length} null=${nullEntries.length}(${pct(nullEntries.length)})`);
