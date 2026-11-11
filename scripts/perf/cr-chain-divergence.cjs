#!/usr/bin/env node
/**
 * 链路级旁路对比 · 每日分歧报告（T3 compare 形态的观测工具）
 *
 * 读台账目录（*.jsonl 全分片），按「行」统计 legacy 判定 vs next 判定的分歧：
 *   - 分歧率 = chainDivergent 行数 / 可比行数（只有 compare 模式的行有双判字段）
 *   - legacy-only-strong = 旧链路升了强档、新链路没升（旧判定的"水分"）
 *   - next-only-strong   = 新链路升了、旧链路没升（新链路的"补漏"）
 *   - 与 tierEffective 交叉：分歧是否真的落到不同模型
 *
 * 用法：
 *   node scripts/perf/cr-chain-divergence.cjs --dir <ledger 目录> [--days N] [--out <输出目录>]
 * 默认输出目录：<workspace>/.cowork-temp/chain-divergence（仓库外，不进 git）
 *
 * 纪律：只读台账、只写报告；统计按 routingPolicyVersion 过滤（历史批次混在同一目录，
 * 旧行没有双判字段，必须排除，否则分母错拉）。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_OUT = path.resolve(REPO_ROOT, '..', '.cowork-temp', 'chain-divergence');
const POLICY_VERSION = 'l1-l3-v3';

function parseArgs(argv) {
  const args = { dir: null, days: null, out: DEFAULT_OUT };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dir') args.dir = argv[++i];
    else if (a === '--days') args.days = Number(argv[++i]);
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log('usage: cr-chain-divergence.cjs --dir <ledger dir> [--days N] [--out <dir>]');
      process.exit(0);
    }
  }
  return args;
}

function readAllRows(dir) {
  if (!dir || !fs.existsSync(dir)) throw new Error(`ledger dir not found: ${dir}`);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort();
  const rows = [];
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try { rows.push(JSON.parse(line)); } catch { /* 半行/损坏行跳过 */ }
    }
  }
  return { files, rows };
}

const dayOf = (ts) => (typeof ts === 'string' ? ts.slice(0, 10) : 'unknown');

function pct(n, d) {
  if (!d) return '—';
  return `${((n / d) * 100).toFixed(1)}%`;
}

function summarize(rows) {
  const comparable = rows.filter((r) => typeof r.chainDivergent === 'boolean');
  const divergent = comparable.filter((r) => r.chainDivergent === true);
  const legacyOnlyStrong = divergent.filter((r) => r.chainDivergence === 'legacy-only-strong');
  const nextOnlyStrong = divergent.filter((r) => r.chainDivergence === 'next-only-strong');
  const byTier = {};
  for (const r of comparable) {
    const key = `${r.legacyTier ?? '?'}->${r.nextTier ?? '?'}`;
    byTier[key] = (byTier[key] ?? 0) + 1;
  }
  const effCross = {};
  for (const r of divergent) {
    const key = `${r.legacyTier ?? '?'}->${r.nextTier ?? '?'} @ ${r.tierEffective ?? 'unknown'}`;
    effCross[key] = (effCross[key] ?? 0) + 1;
  }
  return {
    total: rows.length,
    comparable: comparable.length,
    divergent: divergent.length,
    divergenceRate: comparable.length ? divergent.length / comparable.length : null,
    legacyOnlyStrong: legacyOnlyStrong.length,
    nextOnlyStrong: nextOnlyStrong.length,
    byTier,
    effCross,
    examples: divergent.slice(0, 8).map((r) => ({
      ts: r.ts,
      channel: r.channel ?? null,
      legacyTier: r.legacyTier ?? null,
      nextTier: r.nextTier ?? null,
      nextTierSource: r.nextTierSource ?? null,
      tierEffective: r.tierEffective ?? null,
      promptHead: String((r.input?.recentUserMessages ?? []).slice(-1)[0] ?? '').slice(0, 90),
    })),
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.dir) {
    console.error('missing --dir <ledger dir>');
    process.exit(2);
  }
  const { files, rows } = readAllRows(args.dir);
  const scoped = rows.filter((r) => r.routingPolicyVersion === POLICY_VERSION);
  const cutoff = args.days ? Date.now() - args.days * 86_400_000 : null;
  const inWindow = cutoff ? scoped.filter((r) => {
    const t = Date.parse(r.ts);
    return Number.isFinite(t) && t >= cutoff;
  }) : scoped;

  // 2026-11-11 护栏：本报告只服务「旧 L1/L3 判定语义轴」（chainDivergent）。
  // P5（COWORK_ROUTING_CHAIN=next）下旧链影子按设计停产、该字段零产出——若把
  // 这类台账喂进来，会得到「可比行 0 / 分歧率 —」的全零报告，极易被误读成
  // 「两链零分歧、链路健康」。这里显式识别并把「本窗口无此轴」写进报告头，
  // 同时点名正确的工具（L2 轴日报）。
  const l2ArmRows = inWindow.filter((r) => r.l2Chain === 'laya');
  const comparableRows = inWindow.filter((r) => typeof r.chainDivergent === 'boolean');
  const axisNotApplicable = l2ArmRows.length > 0 && comparableRows.length === 0;
  if (axisNotApplicable) {
    console.warn(`warn: 本窗口无旧链判定轴 —— 含 ${l2ArmRows.length} 行 l2Chain=laya 但 0 行 chainDivergent（next 模式，旧链影子按 P5 停产）。`);
    console.warn('      本报告的分歧率在此窗口恒为 0，不代表两链一致；请改用 scripts/perf/cr-l2-chain-divergence.cjs 出 L2 轴报告。');
  }

  const byDay = new Map();
  for (const r of inWindow) {
    const d = dayOf(r.ts);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(r);
  }
  const days = [...byDay.keys()].sort();
  const today = days.length ? summarize(byDay.get(days[days.length - 1])) : summarize([]);

  const report = {
    generatedAt: new Date().toISOString(),
    ledgerDir: args.dir,
    files,
    policyVersion: POLICY_VERSION,
    // 护栏字段（2026-11-11）：axisNotApplicable=true 表示「本窗口跑的是 next 模式、
    // 旧链轴不存在」——消费本 JSON 的脚本必须先看这个字段，别把全零当结论。
    axisNotApplicable,
    l2ArmRows: l2ArmRows.length,
    oldChainRows: comparableRows.length,
    windowDays: args.days ?? null,
    perDay: Object.fromEntries(days.map((d) => [d, summarize(byDay.get(d))])),
    latestDay: days[days.length - 1] ?? null,
    latest: today,
  };

  fs.mkdirSync(args.out, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const jsonPath = path.join(args.out, `cr-chain-divergence-${stamp}.json`);
  const mdPath = path.join(args.out, `cr-chain-divergence-${stamp}.md`);
  fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);

  const md = [];
  md.push(`# 链路级旁路对比 · 每日分歧报告（${stamp}）`);
  md.push('');
  md.push(`- 台账目录：\`${args.dir}\`（${files.length} 个分片）`);
  md.push(`- 口径：routingPolicyVersion = \`${POLICY_VERSION}\`${args.days ? `，最近 ${args.days} 天` : ''}`);
  md.push(`- 可比行 = 有 chainDivergent 的 compare/swap 轮（legacy/next 模式行无此字段，不计入分母）`);
  md.push('');
  if (axisNotApplicable) {
    md.push('> ⚠ **本窗口无旧链判定轴（不是「零分歧」）**');
    md.push(`> 台账含 **${l2ArmRows.length} 行 L2 实验行**（\`l2Chain=laya\`），但 **0 行 \`chainDivergent\`** —— 该窗口跑的是 \`COWORK_ROUTING_CHAIN=next\`（P5 拍板：旧链影子停产，字段按设计不产出）。`);
    md.push('> 因此下方「分歧率」在此窗口**恒为 0、无判定意义**，**不代表两链一致**。');
    md.push('> 请改用 **`scripts/perf/cr-l2-chain-divergence.cjs`**（L2 轴日报，读 \`l2-shadow-race.jsonl\`）出本窗口的对照结论。');
    md.push('');
  }
  md.push('## 趋势（按天）');
  md.push('');
  md.push('| 日期 | 可比行 | 分歧 | 分歧率 | legacy-only-strong | next-only-strong |');
  md.push('|---|---|---|---|---|---|');
  for (const d of days) {
    const s = report.perDay[d];
    md.push(`| ${d} | ${s.comparable} | ${s.divergent} | ${pct(s.divergent, s.comparable)} | ${s.legacyOnlyStrong} | ${s.nextOnlyStrong} |`);
  }
  md.push('');
  md.push('## 最新一天（' + (report.latestDay ?? '无数据') + '）明细');
  md.push('');
  md.push('### 双判交叉（legacyTier → nextTier）');
  md.push('');
  md.push('| 组合 | 行数 |');
  md.push('|---|---|');
  for (const [k, v] of Object.entries(today.byTier)) md.push(`| ${k} | ${v} |`);
  md.push('');
  md.push('### 分歧是否落到不同模型（× tierEffective）');
  md.push('');
  if (Object.keys(today.effCross).length === 0) md.push('（无分歧行）');
  else {
    md.push('| 组合 @ 实际档位 | 行数 |');
    md.push('|---|---|');
    for (const [k, v] of Object.entries(today.effCross)) md.push(`| ${k} | ${v} |`);
  }
  md.push('');
  md.push('### 分歧轮样例（前 8 条）');
  md.push('');
  if (!today.examples.length) md.push('（无分歧行）');
  for (const e of today.examples) {
    md.push(`- \`${e.ts}\` ${e.channel ?? '-'} · ${e.legacyTier} → ${e.nextTier} @ ${e.tierEffective ?? 'unknown'} · ${e.promptHead}`);
  }
  md.push('');
  fs.writeFileSync(mdPath, `${md.join('\n')}\n`);
  console.log(md.join('\n'));
  console.log(`\nwrote ${mdPath}\nwrote ${jsonPath}`);
}

main();
