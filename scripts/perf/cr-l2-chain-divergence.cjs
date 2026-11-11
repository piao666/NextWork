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
// C3-radical（2026-11-10）：shadow 数据唯一权威源 = trace 文件 l2-shadow-race.jsonl。
// 台账 shadowRace* 三字段退役不写（避免双源歧义）；本脚本通过 run_id/ts 把两者
// join 起来后再做分桶 / 时延 / 分歧统计。
const hasShadowRace = (row) => row && typeof row.shadowRaceComplexity === 'string';

function parseArgs(argv) {
  const args = { dir: null, days: null, out: DEFAULT_OUT, trace: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dir') args.dir = argv[++i];
    else if (a === '--days') args.days = Number(argv[++i]);
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--trace') args.trace = argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log('usage: cr-l2-chain-divergence.cjs --dir <ledger dir> [--trace <l2-shadow-race.jsonl>] [--days N] [--out <dir>]');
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

/** C3-radical：从 trace 文件读影子 race 结果。至少两键 join：
 *   1. 精确 run_id（engine 通道）
 *   2. sessionId+同 tick 时间邻近（direct 通道 fallback——direct run_id 是
 *      `direct:<sessionId>:<ms>` 派生键）。
 */
function readShadowTrace(traceFile) {
  if (!traceFile || !fs.existsSync(traceFile)) return [];
  const lines = fs.readFileSync(traceFile, 'utf8');
  const rows = [];
  for (const line of lines.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { /* skip */ }
  }
  return rows;
}

/** 把 shadow trace join 到 ledger 行上：engine 用 run_id；direct 用 sessionId
 *  + 最近 ts 邻近（同 tick 起跑窗口内）。另起 _joinedShadow 字段挂在行对象上。
 */
function joinShadowToLedger(ledgerRows, shadowRows) {
  const byRunId = new Map();
  const bySessionThenTs = new Map();
  for (const s of shadowRows) {
    if (!s || typeof s !== 'object') continue;
    if (s.run_id) byRunId.set(s.run_id, s);
    const key = s.sessionId;
    if (key) {
      const arr = bySessionThenTs.get(key) ?? [];
      arr.push(s);
      bySessionThenTs.set(key, arr);
    }
  }
  for (const arr of bySessionThenTs.values()) {
    arr.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  }
  for (const row of ledgerRows) {
    if (!isBArm(row)) continue;
    let shadow = null;
    // 1. engine 通道精确 run_id
    if (row.run_id && byRunId.has(row.run_id)) shadow = byRunId.get(row.run_id);
    if (shadow) {
      row._joinedShadow = shadow;
      row._joinMethod = 'run_id';
      continue;
    }
    // 2. direct 通道：sessionId 时间邻近
    const arr = bySessionThenTs.get(row.sessionId);
    if (arr && arr.length) {
      const rowTs = Date.parse(row.ts);
      let best = null;
      let bestDelta = Number.POSITIVE_INFINITY;
      for (const s of arr) {
        const delta = Math.abs(Date.parse(s.ts) - rowTs);
        if (delta < bestDelta) {
          bestDelta = delta;
          best = s;
        }
      }
      if (best && bestDelta <= 10_000) {
        row._joinedShadow = best;
        // 2026-11-11：记录 join 方式。engine 行本该走 run_id 精确命中——若
        // engine 行落到本兜底分支，说明 trace/台账的 run_id 又错位了（历史上
        // 就是 trace 取号早于 runId 铸造造成的 0% 命中），日报要告警。
        // 但**修复前的历史 trace 行**用的是 `engine:<sessionId>:<ms>` 复合键，
        // 它们本来就对不上裸 UUID —— 那是已知的旧数据形态，向后兼容走兜底，
        // 不算错位。两者必须分开，否则历史数据会永远触发假告警。
        row._joinMethod = 'session_near_ts';
        row._legacyCompositeKey = typeof best.run_id === 'string'
          && /^(engine|direct):/.test(best.run_id);
      }
    }
  }
  return ledgerRows;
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
  const comparable = bArm;
  // C3-radical：shadow 数据由 join 过的 _joinedShadow 字段承载（兜底：旧行
  // runtime 里硬写的 shadowRace* 字段——本既原样读，但新数据零占位）。
  const shadowOf = (r) => r._joinedShadow ?? (
    typeof r.shadowRaceComplexity === 'string'
      ? { complexity: r.shadowRaceComplexity, settleMs: r.shadowRaceLatencyMs ?? null, legCount: r.shadowRaceLegCount ?? null }
      : null
  );
  const shadowComplexityOf = (r) => shadowOf(r)?.complexity ?? null;
  const withShadow = bArm.filter((r) => shadowComplexityOf(r) !== null);
  const fallbackApplied = bArm.filter((r) => r.layaFallbackApplied === true);
  // divergent：两臂都拿到档位结论时，strong laya vs strong race 是否翻转
  const divergent = bArm.filter((r) => {
    const shadow = shadowComplexityOf(r);
    if (shadow === null) return false;
    const layaC = r.result?.complexity ?? null;
    if (layaC === null) return false;
    const layaStrong = layaC === 'complex' || layaC === 'reasoning';
    const raceStrong = shadow === 'complex' || shadow === 'reasoning';
    return layaStrong !== raceStrong;
  });
  const layaStronger = divergent.filter((r) => {
    const c = r.result?.complexity;
    return c === 'complex' || c === 'reasoning';
  });
  const raceStronger = divergent.filter((r) => {
    const c = shadowComplexityOf(r);
    return c === 'complex' || c === 'reasoning';
  });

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
    const c = shadowComplexityOf(r);
    const key = c ?? 'null';
    shadowTierDist[key] = (shadowTierDist[key] ?? 0) + 1;
  }
  // 翻转矩阵：laya-tier → shadow-tier
  const flipMatrix = {};
  for (const r of withShadow) {
    const l = r.result?.complexity ?? null;
    const s = shadowComplexityOf(r) ?? null;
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
    divergentRate: withShadow.length ? divergent.length / withShadow.length : null,
    layaStronger: layaStronger.length,
    raceStronger: raceStronger.length,
    layaTierDist,
    shadowTierDist,
    flipMatrix,
    latencies: {
      layaMainPath: dist(bArm.map((r) => r.layaLatencyMs)),
      // C3-radical：shadow 时延读 trace 文件的 settleMs（fire→settle 全量，
      // 不再受台账写入处 ~500ms 观察窗截断）。
      shadowRace: dist(withShadow.map((r) => shadowOf(r)?.settleMs ?? r.shadowRaceLatencyMs)),
    },
    examples: divergent.slice(0, 8).map((r) => ({
      ts: r.ts,
      channel: r.channel ?? null,
      layaComplexity: r.result?.complexity ?? null,
      shadowRaceComplexity: shadowComplexityOf(r) ?? null,
      divergence: (r.result?.complexity === 'complex' || r.result?.complexity === 'reasoning')
        ? 'laya-stronger' : 'race-stronger',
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
  // C3-radical：join 影子 trace（不传 --trace 时尝试常见位置）
  const traceCandidates = [];
  if (args.trace) traceCandidates.push(args.trace);
  else {
    traceCandidates.push(
      path.join(args.dir, '..', 'native-trace', 'l2-shadow-race.jsonl'),
      path.join(args.dir, 'l2-shadow-race.jsonl'),
    );
  }
  for (const cand of traceCandidates) {
    rows.forEach((r) => { delete r._joinedShadow; delete r._joinMethod; });
    const shadowRows = readShadowTrace(cand);
    if (shadowRows.length) {
      joinShadowToLedger(rows, shadowRows);
      console.log(`info: joined ${shadowRows.length} shadow trace rows from ${cand}`);
      break;
    }
  }
  // 2026-11-11 观测护栏：把 join 质量显式化——engine 行本应全部走 run_id 精确
  // 命中。落兜底的 engine 行分两类：**历史复合键**（`engine:<sessionId>:<ms>`，
  // 修复前的旧 trace 形态，向后兼容走兜底、正常）与**真错位**（裸 UUID 却对
  // 不上台账，说明取号时机又错了，多轮会话下会错配/重复计数）。只有后者告警。
  const joinStats = { runId: 0, sessionNearTs: 0, legacyComposite: 0, trueDrift: 0 };
  for (const r of rows) {
    if (r._joinMethod === 'run_id') joinStats.runId += 1;
    else if (r._joinMethod === 'session_near_ts') {
      joinStats.sessionNearTs += 1;
      if (r._legacyCompositeKey) joinStats.legacyComposite += 1;
      else if (r.channel === 'engine') joinStats.trueDrift += 1;
    }
  }
  if (joinStats.trueDrift > 0) {
    console.warn(`warn: ${joinStats.trueDrift} 条 engine 行以裸 UUID 却未命中 run_id、只能靠 sessionId 近邻兜底 —— trace/台账 run_id 疑似再次错位（多轮会话下有错配风险），优先核查影子 trace 的取号时机。`);
  }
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
    // 2026-11-11 观测护栏：影子 join 质量（engine 行应全部 runId 精确命中）。
    joinStats,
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
  md.push(`- race 影子数据源：\`l2-shadow-race.jsonl\`（C3-radical：settle 即落独立 trace，无线程内等待）；null = 该轮影子未产出`);
  md.push(`- 影子 join 质量：run_id 精确命中 **${joinStats.runId}** 行 / sessionId+近邻兜底 ${joinStats.sessionNearTs} 行（其中历史复合键 ${joinStats.legacyComposite} 行，向后兼容属正常；**真错位 ${joinStats.trueDrift} 行**——>0 说明 run_id 又错位、数字有错配风险）`);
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
