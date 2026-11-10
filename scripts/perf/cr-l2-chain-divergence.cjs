#!/usr/bin/env node
/**
 * L2-chain 对照实验 · 每日分歧报告（race arm vs laya arm）
 *
 * 读台账目录（*.jsonl 全分片），按行聚合 L2 实现层（race vs laya）的对照结果：
 *   - 实验轴：l2Chain（'laya' 行是 B 臂；缺省 = race 臂 / 旧行）
 *   - 失败率：layaFallbackApplied 行占 laya 行比例（Laya 网关不稳信号）
 *   - 分歧率：l2ChainDivergent=true 占可比行（有 race shadow 行）比例
 *   - 分歧方向：laya-stronger / race-stronger 分桶
 *   - 时延分布：layaLatencyMs / layaFallbackComplexity / shadowRaceLatencyMs p50/p95
 *
 * 用法：
 *   node scripts/perf/cr-l2-chain-divergence.cjs --dir <ledger 目录> [--days N] [--out <输出目录>]
 *
 * 默认输出目录：<workspace>/.cowork-temp/l2-chain-divergence（仓库外，不进 git）
 *
 * 判读阈值（v2.1 §八）：
 *   - race-stronger > 30% → Laya 漏判超阈（先核 criteria 是否落后 race prompt）
 *   - laya-stronger > 30% → Laya 误升超阈
 *   - layaFallbackApplied > 20% → Laya 网关不稳
 *   - l2ChainDivergent < 10% 且 fallbackApplied < 10% → 可考虑 cron 通道也切到链路 B
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_OUT = path.resolve(REPO_ROOT, '..', '.cowork-temp', 'l2-chain-divergence');

// 可比分母的定义：有 l2Chain==='laya' 的臂行（新轴启用后轮次）。
// 旧行没有 l2Chain 字段；P5 之后 race 臂也不写 l2Chain（让「启用前」与「race 臂」可区分）。
// 判别规则：本行 l2Chain==='laya' → B 臂；否则非 B 臂（不在对照分母里）。
const isBArm = (row) => row && row.l2Chain === 'laya';
const hasShadowRace = (row) => row && typeof row.shadowRaceComplexity === 'string';

function parseArgs(argv) {
  const args = { dir: null, days: null, out: DEFAULT_OUT };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dir') args.dir = argv[++i];
    else if (a === '--days') args.days = Number(argv[++i]);
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log('usage: cr-l2-chain-divergence.cjs --dir <ledger dir> [--days N] [--out <dir>]');
      process.exit(0);
    }
  }
  return args;
}

function readAllRows(dir) {
  if (!dir || !fs.existsSync(dir)) return { files: [], rows: [] };
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort();
  const rows = [];
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try { rows.push(JSON.parse(line)); } catch { /* 半行 / 损坏行跳过 */ }
    }
  }
  return { files, rows };
}

const dayOf = (ts) => (typeof ts === 'string' ? ts.slice(0, 10) : 'unknown');

function pct(n, d) {
  if (!d) return '—';
  return `${((n / d) * 100).toFixed(1)}%`;
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))));
  return sorted[idx];
}

function dist(values) {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!nums.length) return { n: 0, p50: null, p95: null, max: null };
  return {
    n: nums.length,
    p50: quantile(nums, 0.5),
    p95: quantile(nums, 0.95),
    max: nums[nums.length - 1],
  };
}

function summarize(rows) {
  const bArm = rows.filter(isBArm);
  const comparable = bArm; // 分母：全部 laya 臂行（可对比因为有 shadow 字段或理论上有）
  const withShadow = bArm.filter(hasShadowRace);
  const fallbackApplied = bArm.filter((r) => r.layaFallbackApplied === true);
  const divergent = bArm.filter((r) => r.l2ChainDivergent === true);
  const layaStronger = divergent.filter((r) => r.l2ChainDivergence === 'laya-stronger');
  const raceStronger = divergent.filter((r) => r.l2ChainDivergence === 'race-stronger');

  // 档位分布：laya 主路径判定的分桶（含 fallback 后结论）
  const layaTierDist = {};
  for (const r of bArm) {
    const c = r.result?.complexity ?? null;
    const key = c ?? 'null';
    layaTierDist[key] = (layaTierDist[key] ?? 0) + 1;
  }
  // 与 race shadow 的对比（仅有 shadow 分桶的行）
  const shadowTierDist = {};
  for (const r of withShadow) {
    const c = r.shadowRaceComplexity;
    const key = c ?? 'null';
    shadowTierDist[key] = (shadowTierDist[key] ?? 0) + 1;
  }
  // 翻转矩阵：laya-tier → shadow-tier
  const flipMatrix = {};
  for (const r of withShadow) {
    const l = r.result?.complexity ?? null;
    const s = r.shadowRaceComplexity ?? null;
    if (l === null || s === null) continue;
    const key = `${l} → ${s}`;
    flipMatrix[key] = (flipMatrix[key] ?? 0) + 1;
  }
  return {
    total: rows.length,
    bArm: bArm.length,
    comparable: comparable.length,
    withShadowRace: withShadow.length,
    withShadowRate: comparable.length ? withShadow.length / comparable.length : null,
    fallbackApplied: fallbackApplied.length,
    fallbackRate: comparable.length ? fallbackApplied.length / comparable.length : null,
    divergent: divergent.length,
    // 分母修正（2026-11-10）：l2ChainDivergent 只在「本轮 race 影子真的归来」
    // 时才有 true/false 意义；分母用 withShadow.length 而不是 comparable.length，
    // 否则影子未归的行会把 divergence 率系统性稀释（影子超时率混入分母）。
    divergentRate: withShadow.length ? divergent.length / withShadow.length : null,
    layaStronger: layaStronger.length,
    raceStronger: raceStronger.length,
    layaTierDist,
    shadowTierDist,
    flipMatrix,
    latencies: {
      layaMainPath: dist(bArm.map((r) => r.layaLatencyMs)),
      shadowRace: dist(withShadow.map((r) => r.shadowRaceLatencyMs)),
    },
    examples: divergent.slice(0, 8).map((r) => ({
      ts: r.ts,
      channel: r.channel ?? null,
      layaComplexity: r.result?.complexity ?? null,
      shadowRaceComplexity: r.shadowRaceComplexity ?? null,
      divergence: r.l2ChainDivergence ?? null,
      fallbackApplied: !!r.layaFallbackApplied,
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
  const cutoff = args.days ? Date.now() - args.days * 86_400_000 : null;
  const inWindow = cutoff ? rows.filter((r) => {
    const t = Date.parse(r.ts);
    return Number.isFinite(t) && t >= cutoff;
  }) : rows;

  if (files.length === 0) {
    console.warn(`warn: ledger dir is empty or missing: ${args.dir}`);
  }

  const byDay = new Map();
  for (const r of inWindow) {
    const d = dayOf(r.ts);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(r);
  }
  const days = [...byDay.keys()].sort();
  const latestDay = days.length ? days[days.length - 1] : null;
  const latest = latestDay ? summarize(byDay.get(latestDay)) : summarize([]);

  const report = {
    generatedAt: new Date().toISOString(),
    ledgerDir: args.dir,
    files,
    windowDays: args.days ?? null,
    perDay: Object.fromEntries(days.map((d) => [d, summarize(byDay.get(d))])),
    latestDay,
    latest,
  };

  fs.mkdirSync(args.out, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const jsonPath = path.join(args.out, `cr-l2-chain-divergence-${stamp}.json`);
  const mdPath = path.join(args.out, `cr-l2-chain-divergence-${stamp}.md`);
  fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);

  const md = [];
  md.push(`# L2-chain 对照实验 · 每日分歧报告（${stamp}）`);
  md.push('');
  md.push(`- 台账目录：\`${args.dir}\`（${files.length} 个分片）`);
  md.push(`- 分母口径：l2Chain==='laya' 行（旧行/race 臂不计入；非 compare 时无对照意义）`);
  md.push('- race 影子字段来自 C3 影子调用（台账写入处 ~500ms 有界等待取回）；null = 影子未归');
  if (args.days) md.push(`- 时间窗：最近 ${args.days} 天`);
  md.push('');
  md.push('## 趋势（按天）');
  md.push('');
  md.push('| 日期 | 全部行 | Laya 臂 | 有 shadow race | 兜底率 | 分歧 | 分歧率 | laya-stronger | race-stronger |');
  md.push('|---|---|---|---|---|---|---|---|---|');
  for (const d of days) {
    const s = report.perDay[d];
    md.push(`| ${d} | ${s.total} | ${s.bArm} | ${s.withShadowRace} (${pct(s.withShadowRace, s.bArm)}) | ${pct(s.fallbackApplied, s.comparable)} | ${s.divergent} | ${pct(s.divergent, s.withShadowRace)} | ${s.layaStronger} | ${s.raceStronger} |`);
  }
  md.push('');
  md.push(`## 最新一天（${report.latestDay ?? '无数据'}）`);
  md.push('');
  md.push('### Laya 主路径判定分桶 vs Race shadow 判定分桶（同 prompt 同源输入）');
  md.push('');
  md.push('| 档位 | Laya 主路径 | Race shadow |');
  md.push('|---|---|---|');
  const allTiers = new Set([...Object.keys(latest.layaTierDist), ...Object.keys(latest.shadowTierDist)]);
  for (const tier of allTiers) {
    md.push(`| ${tier} | ${latest.layaTierDist[tier] ?? 0} | ${latest.shadowTierDist[tier] ?? 0} |`);
  }
  md.push('');
  md.push('### Laya→Race 翻转矩阵（仅含两臂都有结论的行）');
  md.push('');
  if (Object.keys(latest.flipMatrix).length === 0) md.push('（无可比行）');
  else {
    md.push('| 组合 | 行数 |');
    md.push('|---|---|');
    for (const [k, v] of Object.entries(latest.flipMatrix)) md.push(`| ${k} | ${v} |`);
  }
  md.push('');
  md.push('### 时延分布（ms）');
  md.push('');
  md.push('| 路径 | n | p50 | p95 | max |');
  md.push('|---|---|---|---|---|');
  md.push(`| Laya 主路径 | ${latest.latencies.layaMainPath.n} | ${latest.latencies.layaMainPath.p50 ?? '—'} | ${latest.latencies.layaMainPath.p95 ?? '—'} | ${latest.latencies.layaMainPath.max ?? '—'} |`);
  md.push(`| Race shadow | ${latest.latencies.shadowRace.n} | ${latest.latencies.shadowRace.p50 ?? '—'} | ${latest.latencies.shadowRace.p95 ?? '—'} | ${latest.latencies.shadowRace.max ?? '—'} |`);
  md.push('');
  md.push('### 分歧轮样例（前 8 条）');
  md.push('');
  if (!latest.examples.length) md.push('（无分歧行）');
  for (const e of latest.examples) {
    const fb = e.fallbackApplied ? ' [fallback]' : '';
    md.push(`- \`${e.ts}\` ${e.channel ?? '-'}${fb} · Laya=${e.layaComplexity} ↔ ShadowRace=${e.shadowRaceComplexity}（${e.divergence}）· ${e.promptHead}`);
  }
  md.push('');

  fs.writeFileSync(mdPath, `${md.join('\n')}\n`);
  console.log(`wrote ${jsonPath}`);
  console.log(`wrote ${mdPath}`);
}

main();
