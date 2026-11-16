#!/usr/bin/env node
/**
 * 形态 B 灰度 · Laya 工具失败诊断 trace 统计
 *
 * 输入：`laya-tool-diagnosis.jsonl`（一行一个诊断事件，字段见
 *       `src/main/libs/agentEngine/layaToolDiagnosis.ts` 的 `ToolDiagnosisTrace`）。
 *
 * 输出：Markdown 报告（默认写 `.work/tool-diag/reports/`，已 gitignore）+ 一行摘要。
 *
 * 用法：
 *   node scripts/perf/cr-tool-diagnosis-stats.cjs --file <path> [--out <dir>] [--json]
 *
 * ⚠️ **必须用 `--file` 精确指定，不要扫目录**（灰度方案 §1.4.3②）：
 *    同一目录下还有 L2 实验的 `native-trace.jsonl`，混读会把 L2 记录算进诊断统计。
 *
 * ── 判据来源 ────────────────────────────────────────────────────────────
 * 全部阈值硬编码自 `形态B_灰度测试方案.md` §5.1 / §5.3 / §5.5。
 * 改阈值前先改文档——否则报告与文档会各说各话。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
// 默认写到 `.work/`（已 gitignore）而不是 `scripts/perf/reports/`：
// 灰度报告是实验中间产物，不该进版本库。要归档时用 --out 显式指定。
const DEFAULT_OUT = path.join(REPO_ROOT, '.work', 'tool-diag', 'reports');

// ─────────────────────────────────────────────────────────────────────────
// 判据（与灰度方案 §5 一一对应）
// ─────────────────────────────────────────────────────────────────────────

const THRESHOLDS = Object.freeze({
  /** §5.3 可用率下限：status=valid 占比。 */
  minValidRate: 0.8,
  /** §5.3 超时率上限。 */
  maxTimeoutRate: 0.1,
  /** §5.3 延迟 P95 上限（= 超时预算）。 */
  maxLatencyP95Ms: 1500,
  /** §5.3 每 turn 诊断上限触发率上限。 */
  maxTurnCallCapRate: 0.2,
  /**
   * §5.5 外发字节 P95 上限（= 截断上限）。
   *
   * 必须与 `layaToolDiagnosis.ts` 的 `MAX_DIAGNOSIS_EGRESS_BYTES` 相等。
   * 那边从 2026-11-16 起按**整条 state 的字节数**截断（含 `工具：/连续失败次数：`
   * 前缀），所以这里的 500 与 trace 的 `egress_bytes` 是同一口径。
   */
  maxEgressBytesP95: 500,
});

const VALID_STATUSES = new Set(['valid', 'invalid', 'timeout', 'http_error', 'not_ready', 'skipped']);

// ─────────────────────────────────────────────────────────────────────────
// 参数
// ─────────────────────────────────────────────────────────────────────────

function printHelp() {
  console.log(`usage: cr-tool-diagnosis-stats.cjs --file <laya-tool-diagnosis.jsonl> [--out <dir>] [--json]

  --file <path>  必填。诊断 trace 的完整路径（不要传目录）。
  --out <dir>    报告输出目录。默认 .work/tool-diag/reports（已 gitignore）。
  --json         只打印 JSON 摘要到 stdout，不写 Markdown。
  --help, -h     显示本帮助。`);
}

function parseArgs(argv) {
  const args = { file: null, out: DEFAULT_OUT, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--file') args.file = argv[++i];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--json') args.json = true;
    else if (a === '--help' || a === '-h') { printHelp(); process.exit(0); }
    else {
      console.error(`[X] 未知参数: ${a}`);
      printHelp();
      process.exit(2);
    }
  }
  return args;
}

// ─────────────────────────────────────────────────────────────────────────
// 读取
// ─────────────────────────────────────────────────────────────────────────

/**
 * 读 trace。损坏行（半行、JSON 截断）**计数跳过**而不是整体失败——
 * 灰度期 trace 可能正在被写入，尾部半行是常态。
 */
function readTrace(file) {
  const text = fs.readFileSync(file, 'utf8');
  const rows = [];
  let malformed = 0;
  let blank = 0;
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim()) { blank += 1; continue; }
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object') rows.push(parsed);
      else malformed += 1;
    } catch {
      malformed += 1;
    }
  }
  return { rows, malformed, totalLines: lines.length };
}

// ─────────────────────────────────────────────────────────────────────────
// 统计原语
// ─────────────────────────────────────────────────────────────────────────

/** 最近秩（nearest-rank）分位数；空数组返回 null。 */
function percentile(values, p) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  const idx = Math.min(Math.max(rank - 1, 0), sorted.length - 1);
  return sorted[idx];
}

function mean(values) {
  if (!values.length) return null;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function ratio(numerator, denominator) {
  if (!denominator) return null;
  return numerator / denominator;
}

function round(value, digits = 4) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function pct(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(1)}%`;
}

function ms(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${Math.round(value)}ms`;
}

/** 按某字段计数，降序；用于分布表。 */
function countBy(rows, pick) {
  const map = new Map();
  for (const row of rows) {
    const key = pick(row);
    const normalized = key === null || key === undefined ? '(null)' : String(key);
    map.set(normalized, (map.get(normalized) ?? 0) + 1);
  }
  return [...map.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

// ─────────────────────────────────────────────────────────────────────────
// 聚合
// ─────────────────────────────────────────────────────────────────────────

function aggregate(rows) {
  const total = rows.length;

  // ── 状态分布 ──
  const statusDistribution = countBy(rows, (r) => r.status);
  const validRows = rows.filter((r) => r.status === 'valid');
  const skippedRows = rows.filter((r) => r.status === 'skipped');

  // 未知 status 单列（协议漂移信号：代码加了新状态但脚本没跟上）
  const unknownStatusRows = rows.filter((r) => !VALID_STATUSES.has(r.status));

  // ── 延迟：只算真实发过请求的行（skipped 的 latency_ms 恒为 0，混入会拉低分位数）──
  const latencyValues = rows
    .filter((r) => r.status !== 'skipped' && Number.isFinite(r.latency_ms))
    .map((r) => r.latency_ms);

  // ── 外发：同样排除 skipped（egress_bytes 恒为 0）──
  const egressByteValues = rows
    .filter((r) => r.status !== 'skipped' && Number.isFinite(r.egress_bytes))
    .map((r) => r.egress_bytes);

  // ── 每 turn 诊断次数 ──
  const turnCallIndexValues = rows
    .filter((r) => Number.isFinite(r.turn_call_index))
    .map((r) => r.turn_call_index);

  // ── 会话 / run 规模 ──
  const sessionIds = new Set(rows.map((r) => r.session_id).filter(Boolean));
  const runIds = new Set(rows.map((r) => r.run_id).filter(Boolean));

  // ── 判定质量分布（只看 valid）──
  const failureClassDistribution = countBy(validRows, (r) => r.failure_class);
  const capabilityDistribution = countBy(validRows, (r) => r.alternative_capability);
  const resolvedToolDistribution = countBy(validRows, (r) => r.alternative_tool_resolved);

  // ── 替代工具命中率 ──
  // 分母 = 「capability 不是 none」的 valid 行（none 本就不该解析出工具）。
  const capabilityNotNoneRows = validRows.filter(
    (r) => r.alternative_capability && r.alternative_capability !== 'none',
  );
  const resolvedRows = capabilityNotNoneRows.filter((r) => r.alternative_tool_resolved);

  // ── 未命中的两种根因（D8，2026-11-16 审计）──
  //
  // `alternative_tool_resolved: null` 有两种完全相反的处置：
  //   - `score = 0`：清单里根本没有像的工具 → 该补 `CAPABILITY_KEYWORDS`
  //   - `score > 0` 且 `rejected_below_threshold`：有候选但分数不够 → 该调阈值
  // 之前 trace 里没这两个字段，报告只能写「命中率低」，无法定位。
  //
  // 兼容旧 trace：字段缺失时按 `undefined` 处理，归入「其他」而不是「无候选」——
  // 旧记录无法区分两种根因，硬算进任何一桶都会误导。
  const unresolvedRows = capabilityNotNoneRows.filter((r) => !r.alternative_tool_resolved);
  const unresolvedBelowThreshold = unresolvedRows.filter(
    (r) => r.alternative_tool_rejected_below_threshold === true,
  ).length;
  const unresolvedNoCandidate = unresolvedRows.filter(
    (r) => r.alternative_tool_rejected_below_threshold === false
      && r.alternative_tool_score === 0,
  ).length;
  const unresolvedOther = unresolvedRows.length - unresolvedNoCandidate - unresolvedBelowThreshold;

  // ── 跳过原因分布 ──
  const skippedReasonDistribution = countBy(skippedRows, (r) => r.skipped_reason);
  const turnCallCapCount = skippedRows.filter((r) => r.skipped_reason === 'turn_call_cap').length;

  // ── 跨 turn 重复：同一 run 内同一工具被诊断多次（说明模型没听）──
  const runToolKeyCount = new Map();
  for (const r of validRows) {
    if (!r.run_id || !r.tool_name) continue;
    const key = `${r.run_id}\u0000${r.tool_name}`;
    runToolKeyCount.set(key, (runToolKeyCount.get(key) ?? 0) + 1);
  }
  const repeatedDiagnosis = [...runToolKeyCount.values()].filter((n) => n > 1).length;

  const metrics = {
    total,
    malformed: 0, // 由调用方填

    validRate: ratio(validRows.length, total),
    timeoutRate: ratio(rows.filter((r) => r.status === 'timeout').length, total),
    httpErrorRate: ratio(rows.filter((r) => r.status === 'http_error').length, total),
    invalidRate: ratio(rows.filter((r) => r.status === 'invalid').length, total),
    notReadyRate: ratio(rows.filter((r) => r.status === 'not_ready').length, total),
    skippedRate: ratio(skippedRows.length, total),

    latencyP50Ms: percentile(latencyValues, 50),
    latencyP95Ms: percentile(latencyValues, 95),
    latencyMaxMs: latencyValues.length ? Math.max(...latencyValues) : null,
    latencyMeanMs: mean(latencyValues),

    egressBytesP50: percentile(egressByteValues, 50),
    egressBytesP95: percentile(egressByteValues, 95),
    egressBytesMax: egressByteValues.length ? Math.max(...egressByteValues) : null,

    turnCallIndexMean: mean(turnCallIndexValues),
    turnCallCapRate: ratio(turnCallCapCount, total),

    sessionCount: sessionIds.size,
    runCount: runIds.size,

    capabilityResolveRate: ratio(resolvedRows.length, capabilityNotNoneRows.length),
    capabilityUnresolvedNoCandidate: unresolvedNoCandidate,
    capabilityUnresolvedBelowThreshold: unresolvedBelowThreshold,
    capabilityUnresolvedOther: unresolvedOther,
    alternativeToolPresentRate: ratio(
      validRows.filter((r) => r.alternative_tool_resolved).length,
      validRows.length,
    ),

    repeatedDiagnosisRuns: repeatedDiagnosis,
    unknownStatusCount: unknownStatusRows.length,
  };

  return {
    metrics,
    statusDistribution,
    skippedReasonDistribution,
    failureClassDistribution,
    capabilityDistribution,
    resolvedToolDistribution,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// 判据
// ─────────────────────────────────────────────────────────────────────────

function evaluate(metrics, total) {
  const checks = [];
  const add = (id, label, value, threshold, comparator, unit) => {
    const ok = value === null || value === undefined
      ? null // 无数据：不判失败，但标注
      : comparator(value, threshold);
    checks.push({ id, label, value, threshold, unit, ok });
  };

  add(
    'valid_rate', '可用率（status=valid）', metrics.validRate,
    THRESHOLDS.minValidRate, (v, t) => v >= t, 'pct',
  );
  add(
    'timeout_rate', '超时率', metrics.timeoutRate,
    THRESHOLDS.maxTimeoutRate, (v, t) => v <= t, 'pct',
  );
  add(
    'latency_p95', '延迟 P95', metrics.latencyP95Ms,
    THRESHOLDS.maxLatencyP95Ms, (v, t) => v <= t, 'ms',
  );
  add(
    'turn_call_cap_rate', '每 turn 上限触发率', metrics.turnCallCapRate,
    THRESHOLDS.maxTurnCallCapRate, (v, t) => v <= t, 'pct',
  );
  add(
    'egress_p95', '外发字节 P95', metrics.egressBytesP95,
    THRESHOLDS.maxEgressBytesP95, (v, t) => v <= t, 'bytes',
  );

  // 数据量提示（不是判据，是「结论可信度」提示）
  const sampleWarning = total < 20
    ? `样本仅 ${total} 行（< 20），分位数与比率噪声大，不要据此下结论。`
    : null;

  const failed = checks.filter((c) => c.ok === false);
  const unknown = checks.filter((c) => c.ok === null);

  return { checks, failed, unknown, sampleWarning };
}

// ─────────────────────────────────────────────────────────────────────────
// 外发合规扫描（§5.5 第一条）
// ─────────────────────────────────────────────────────────────────────────

/**
 * 扫 trace 文件里是否出现「本该只存在于请求体」的敏感模式。
 *
 * 这是**弱检查**：trace 设计上只落 digest 与字节数，不含明文。但实现可能有
 * 遗漏（比如将来有人往 trace 里加 `failure_summary` 字段），所以扫一遍。
 *
 * 命中不等于泄漏——`egress_preview_digest` 是十六进制，可能偶然撞上
 * `[0-9a-f]{32}` 这类模式；因此只报「命中行号」，由人工复核。
 *
 * ── 2026-11-16 审计修正 ──────────────────────────────────────────────
 * 修正前实测：POSIX 路径、GitHub token、AWS AccessKey、内网 IP、内网域名、
 * 连接串凭据**全部漏报**——安全判据给出的是假通过。两处根因：
 *   1. POSIX 正则 `[^A-Za-z0-9_.] \/` 误多了一个空格，语义变成「非字母数字
 *      字符 + 空格 + `/`」，行首 `/etc/passwd` 与句中 `cat /etc` 都抓不到；
 *   2. 模式集本身不含 GitHub / AWS / 内网 IP / 内网域名 / 连接串。
 * 每条模式都有 `trace-probe/` 下的回归样本，改之前先跑一遍。
 */
const SENSITIVE_PATTERNS = [
  // 文件路径（两种分隔符都要，且不能要求前面有空格）
  // 盘符前加 `(?<![A-Za-z])`：否则 `http://` 里的 `p:/` 会被当成盘符路径。
  { name: 'Windows 绝对路径', re: /(?<![A-Za-z])[A-Za-z]:[\\/][^\s"']+/ },
  { name: 'POSIX 绝对路径', re: /(?:^|[^A-Za-z0-9_.])\/(?:Users|home|root|var|etc|opt|tmp)\// },
  { name: 'UNC 路径', re: /\\\\\\\\[A-Za-z0-9_.-]+\\/ },
  // 凭据
  { name: 'Bearer 令牌', re: /Bearer\s+[A-Za-z0-9._\-]{20,}/ },
  { name: 'sk- 风格密钥', re: /\bsk-[A-Za-z0-9]{16,}/ },
  { name: 'GitHub 令牌', re: /\bgh[pousr]_[A-Za-z0-9]{16,}/ },
  { name: 'AWS AccessKey', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'JWT', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  { name: '连接串凭据', re: /:\/\/[^/\s:]+:[^@\s]+@/ },
  // 内网标识
  { name: '内网 IP', re: /\b(?:10|172|192)\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/ },
  { name: '内网域名', re: /\b[a-z0-9-]+\.(?:internal|corp|local|lan|intranet)\b/ },
  // 个人 / 业务标识
  { name: '邮箱地址', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  { name: '疑似订单号/长数字串', re: /\b\d{15,}\b/ },
];

function scanForSensitiveText(rows) {
  const hits = [];
  for (let i = 0; i < rows.length; i += 1) {
    // 只扫「值」，不扫字段名——避免 `tool_name` 里的 `name` 之类误报。
    const serialized = JSON.stringify(rows[i]);
    for (const { name, re } of SENSITIVE_PATTERNS) {
      if (re.test(serialized)) {
        hits.push({ lineIndex: i + 1, pattern: name, runId: rows[i].run_id ?? null });
      }
    }
  }
  return hits;
}

// ─────────────────────────────────────────────────────────────────────────
// 报告
// ─────────────────────────────────────────────────────────────────────────

function formatValue(value, unit) {
  if (unit === 'pct') return pct(value);
  if (unit === 'ms') return ms(value);
  if (unit === 'bytes') return value === null || value === undefined ? '—' : `${Math.round(value)}B`;
  return String(value);
}

function formatDistribution(distribution, total) {
  if (!distribution.length) return ['_（无数据）_', ''];
  const lines = ['| 值 | 条数 | 占比 |', '|---|---|---|'];
  for (const { key, count } of distribution) {
    lines.push(`| \`${key}\` | ${count} | ${pct(ratio(count, total))} |`);
  }
  return [lines.join('\n'), ''];
}

function buildMarkdown({ file, rowsCount, malformed, aggregated, evaluation, sensitiveHits, generatedAt }) {
  const { metrics, statusDistribution, skippedReasonDistribution, failureClassDistribution,
    capabilityDistribution, resolvedToolDistribution } = aggregated;
  const lines = [];

  lines.push('# 形态 B 灰度 · 工具失败诊断统计');
  lines.push('');
  lines.push(`- **生成时间**：${generatedAt}`);
  lines.push(`- **trace 文件**：\`${file}\``);
  lines.push(`- **有效行数**：${rowsCount}`);
  lines.push(`- **损坏行数**：${malformed}`);
  lines.push('');

  if (evaluation.sampleWarning) {
    lines.push(`> ⚠️ **${evaluation.sampleWarning}**`);
    lines.push('');
  }

  // ── 判据总览 ──
  lines.push('## 一、判据总览（§5.3 / §5.5）');
  lines.push('');
  lines.push('| # | 指标 | 实测 | 阈值 | 判定 |');
  lines.push('|---|---|---|---|---|');
  for (const check of evaluation.checks) {
    const verdict = check.ok === null ? '⚪ 无数据' : check.ok ? '✅ 通过' : '❌ 未通过';
    const comparator = check.unit === 'pct' && check.id === 'valid_rate' ? '≥' : '≤';
    lines.push(
      `| ${check.id} | ${check.label} | ${formatValue(check.value, check.unit)} `
      + `| ${comparator} ${formatValue(check.threshold, check.unit)} | ${verdict} |`,
    );
  }
  lines.push('');

  const failedCount = evaluation.failed.length;
  if (rowsCount === 0) {
    lines.push('**结论：trace 为空。** 检查 `COWORK_TOOL_DIAGNOSIS=laya` 是否生效、路径是否正确。');
  } else if (failedCount === 0) {
    lines.push('**结论：全部判据通过。** 可以进入下一阶段。');
  } else {
    lines.push(`**结论：${failedCount} 项未通过。** 按灰度方案 §六「不通过怎么办」处置。`);
  }
  lines.push('');

  // ── 状态分布 ──
  lines.push('## 二、链路健康（§5.3）');
  lines.push('');
  const [statusTable] = formatDistribution(statusDistribution, rowsCount);
  lines.push('### 状态分布');
  lines.push('');
  lines.push(statusTable);
  lines.push('');
  lines.push('| 指标 | 值 |');
  lines.push('|---|---|');
  lines.push(`| 延迟 P50 | ${ms(metrics.latencyP50Ms)} |`);
  lines.push(`| 延迟 P95 | ${ms(metrics.latencyP95Ms)} |`);
  lines.push(`| 延迟最大 | ${ms(metrics.latencyMaxMs)} |`);
  lines.push(`| 延迟均值 | ${ms(metrics.latencyMeanMs)} |`);
  lines.push(`| 每 turn 平均诊断次数 | ${metrics.turnCallIndexMean === null ? '—' : metrics.turnCallIndexMean.toFixed(2)} |`);
  lines.push(`| 会话数 | ${metrics.sessionCount} |`);
  lines.push(`| run 数 | ${metrics.runCount} |`);
  lines.push('');

  if (skippedReasonDistribution.length) {
    lines.push('### 跳过原因');
    lines.push('');
    const [skipTable] = formatDistribution(skippedReasonDistribution, rowsCount);
    lines.push(skipTable);
    lines.push('');
    lines.push('> `turn_call_cap` 占比 > 20% 说明每 turn 上限 3 太紧（§七 R5），该调。');
    lines.push('');
  }

  // ── 判定质量 ──
  lines.push('## 三、判定质量（§5.1 / §5.2）');
  lines.push('');
  lines.push('> ⚠️ **以下分布不含准确率**——准确率必须人工标注 20 条（见 §5.1）。');
  lines.push('> 这里只验证「六类是否都被覆盖到」，避免某一类在真实流量里根本不会出现。');
  lines.push('');

  lines.push('### 失败类别分布');
  lines.push('');
  const [classTable] = formatDistribution(failureClassDistribution, metrics.validRate === null ? 0 : Math.round(metrics.validRate * rowsCount));
  lines.push(classTable);
  lines.push('');

  lines.push('### 替代能力分布');
  lines.push('');
  const [capTable] = formatDistribution(capabilityDistribution, metrics.validRate === null ? 0 : Math.round(metrics.validRate * rowsCount));
  lines.push(capTable);
  lines.push('');

  lines.push('### 替代工具解析结果');
  lines.push('');
  const [resolvedTable] = formatDistribution(resolvedToolDistribution, metrics.validRate === null ? 0 : Math.round(metrics.validRate * rowsCount));
  lines.push(resolvedTable);
  lines.push('');
  lines.push('| 指标 | 值 | 说明 |');
  lines.push('|---|---|---|');
  lines.push(
    `| 能力解析命中率 | ${pct(metrics.capabilityResolveRate)} `
    + '| 分母 = `capability != none` 的 valid 行；命中率低说明 `CAPABILITY_KEYWORDS` 与真实工具名脱节 |',
  );
  lines.push(
    `| valid 行含替代工具比例 | ${pct(metrics.alternativeToolPresentRate)} `
    + '| 分母 = 全部 valid 行（含 none） |',
  );
  lines.push('');

  // ── 未命中根因（D8）──
  //
  // 这是「命中率低时该改什么」的直接答案。三桶互斥：
  //   - 无候选（score=0）→ 补词表
  //   - 低于阈值（rejected）→ 调阈值
  //   - 其他（旧 trace 无字段 / tools.effective 失败）→ 先查链路
  const unresolvedTotal = metrics.capabilityUnresolvedNoCandidate
    + metrics.capabilityUnresolvedBelowThreshold
    + metrics.capabilityUnresolvedOther;
  if (unresolvedTotal > 0) {
    lines.push('### 未命中根因（命中率低时先看这里）');
    lines.push('');
    lines.push('| 根因 | 条数 | 该改什么 |');
    lines.push('| --- | --- | --- |');
    lines.push(
      `| 清单里没有像的工具（score=0） | ${metrics.capabilityUnresolvedNoCandidate} `
      + '| 补 `CAPABILITY_KEYWORDS` 的词 |',
    );
    lines.push(
      `| 有候选但低于阈值 | ${metrics.capabilityUnresolvedBelowThreshold} `
      + '| 调 `CAPABILITY_MATCH_THRESHOLD` |',
    );
    lines.push(
      `| 其他（旧 trace 无字段 / 清单拉取失败） | ${metrics.capabilityUnresolvedOther} `
      + '| 先查 `tools.effective` 链路 |',
    );
    lines.push('');
  }

  // ── 外发合规 ──
  lines.push('## 四、外发合规（§5.5）');
  lines.push('');
  lines.push('| 检查 | 结果 |');
  lines.push('|---|---|');
  lines.push(`| 外发字节 P50 | ${formatValue(metrics.egressBytesP50, 'bytes')} |`);
  lines.push(`| 外发字节 P95 | ${formatValue(metrics.egressBytesP95, 'bytes')} |`);
  lines.push(`| 外发字节最大 | ${formatValue(metrics.egressBytesMax, 'bytes')} |`);
  lines.push(`| 敏感模式扫描 | ${sensitiveHits.length === 0 ? '✅ 0 命中' : `⚠️ ${sensitiveHits.length} 处命中，需人工复核`} |`);
  lines.push('');

  if (sensitiveHits.length > 0) {
    lines.push('### 敏感模式命中明细');
    lines.push('');
    lines.push('> 命中**不等于**泄漏：`egress_preview_digest` 是十六进制，可能偶然撞上模式。逐条人工看一眼。');
    lines.push('');
    lines.push('| 行号 | 模式 | run_id |');
    lines.push('|---|---|---|');
    for (const hit of sensitiveHits.slice(0, 50)) {
      lines.push(`| ${hit.lineIndex} | ${hit.pattern} | \`${hit.runId ?? '—'}\` |`);
    }
    if (sensitiveHits.length > 50) {
      lines.push(`| … | 另有 ${sensitiveHits.length - 50} 处 | |`);
    }
    lines.push('');
  }

  lines.push('> ⚠️ **本脚本不能替代人工抽查**。灰度方案 §5.5 第三条要求从 Laya 请求日志里');
  lines.push('> 抽 20 条**实际外发内容**人工核对——`sanitizeTaskText` 不承诺识别订单号、');
  lines.push('> 自定义错误码 `ERR_PAYMENT_4021`、内部接口 JSON 片段。trace 只落 digest，看不到明文。');
  lines.push('');

  // ── 行为收益占位 ──
  lines.push('## 五、行为收益（§5.4）');
  lines.push('');
  lines.push('> **本脚本不计算行为收益。** 它需要把 trace 的 `run_id` join 到 chat 历史，');
  lines.push('> 看诊断后模型是否换工具 / 改参数 / 停止重试。灰度方案 §4.3 明确「人工抽样，不做自动化」。');
  lines.push('');
  lines.push(`本次可用于抽样的素材：**${metrics.runCount}** 个 run、**${Math.round(metrics.validRate === null ? 0 : metrics.validRate * rowsCount)}** 条 valid 记录。`);
  lines.push('');
  lines.push('抽样方法：从 valid 行里挑 20 个不同 `run_id`，去 chat 历史看后续 3 轮。');
  lines.push('');
  if (metrics.repeatedDiagnosisRuns > 0) {
    lines.push(
      `> 🔍 **${metrics.repeatedDiagnosisRuns}** 个「run + 工具」组合被诊断了 **2 次以上**——`,
    );
    lines.push('> 这是 F1（原样重发）的强信号，优先抽查这些 run。');
    lines.push('');
  }

  // ── 原始字段说明 ──
  lines.push('---');
  lines.push('');
  lines.push('## 附：字段口径');
  lines.push('');
  lines.push('| 字段 | 口径 |');
  lines.push('|---|---|');
  lines.push('| `validRate` | `status=valid` 行数 / 总行数（**含** skipped 行） |');
  lines.push('| `timeoutRate` 等 | 各 status 行数 / 总行数 |');
  lines.push('| `latencyP*` | **排除** `status=skipped`（其 `latency_ms` 恒 0，混入会拉低分位数） |');
  lines.push('| `egressBytesP*` | 同上。口径是**整条 state 的字节数**（含 `工具：/连续失败次数：/失败摘要：` 前缀），与 `layaToolDiagnosis.ts` 的 `MAX_DIAGNOSIS_EGRESS_BYTES` 同值 |');
  lines.push('| `capabilityResolveRate` | 解析出工具名 / 全部 `capability != none` 的 valid 行 |');
  lines.push('| `capabilityUnresolved*` | 未命中的三桶根因，互斥。旧 trace 缺 `alternative_tool_score` 时归入「其他」 |');
  lines.push('| `turnCallCapRate` | `skipped_reason=turn_call_cap` / 总行数 |');
  lines.push('');
  lines.push('> **`skipped_reason` 只有两个值**：`none` / `turn_call_cap`。开关关闭与一次性闸都在写 trace 之前返回，**设计上不产生 trace 行**——分布里缺这两项不是数据缺失。');
  lines.push('');
  lines.push('> **准确率不在本报告里**。灰度方案 §5.1 要求人工标注 20 条，模板见 `.work/tool-diag/labeling-template.md`（仓库根同级的交付目录）。');
  lines.push('');

  return lines.join('\n');
}

// ─────────────────────────────────────────────────────────────────────────
// main
// ─────────────────────────────────────────────────────────────────────────

function main() {
  const args = parseArgs(process.argv.slice(2));

  if (!args.file) {
    console.error('[X] 缺少 --file。本脚本禁止扫目录（会混入 native-trace.jsonl）。');
    printHelp();
    process.exit(2);
  }

  const file = path.resolve(args.file);
  if (!fs.existsSync(file)) {
    console.error(`[X] 文件不存在: ${file}`);
    process.exit(2);
  }
  if (fs.statSync(file).isDirectory()) {
    console.error(`[X] --file 传的是目录: ${file}`);
    console.error('    必须指定到 laya-tool-diagnosis.jsonl（见灰度方案 §1.4.3②）。');
    process.exit(2);
  }
  // 防呆：文件名不对就提示，但不强制（允许用户改名存档）
  if (!file.endsWith('laya-tool-diagnosis.jsonl')) {
    console.warn(`[!] 文件名不是 laya-tool-diagnosis.jsonl：${path.basename(file)}`);
    console.warn('    确认这不是 L2 实验的 native-trace.jsonl。');
  }

  const { rows, malformed } = readTrace(file);
  const aggregated = aggregate(rows);
  aggregated.metrics.malformed = malformed;
  const evaluation = evaluate(aggregated.metrics, rows.length);
  const sensitiveHits = scanForSensitiveText(rows);
  const generatedAt = new Date().toISOString();

  if (args.json) {
    console.log(JSON.stringify({
      generatedAt,
      file,
      rows: rows.length,
      malformed,
      metrics: aggregated.metrics,
      checks: evaluation.checks,
      sensitiveHitCount: sensitiveHits.length,
    }, null, 2));
  } else {
    const markdown = buildMarkdown({
      file,
      rowsCount: rows.length,
      malformed,
      aggregated,
      evaluation,
      sensitiveHits,
      generatedAt,
    });
    fs.mkdirSync(args.out, { recursive: true });
    const stamp = generatedAt.replace(/[:.]/g, '-');
    const outFile = path.join(args.out, `cr-tool-diagnosis-stats-${stamp}.md`);
    fs.writeFileSync(outFile, markdown, 'utf8');
    console.log(`[i] 报告: ${outFile}`);
  }

  // ── 摘要（一行，方便 CI / 脚本捕获）──
  const m = aggregated.metrics;
  const failed = evaluation.failed.length;
  const verdict = rows.length === 0 ? 'EMPTY' : failed === 0 ? 'PASS' : 'FAIL';
  console.log(
    `[${verdict}] rows=${rows.length} valid=${pct(m.validRate)} `
    + `timeout=${pct(m.timeoutRate)} p95=${ms(m.latencyP95Ms)} `
    + `capRate=${pct(m.turnCallCapRate)} egressP95=${formatValue(m.egressBytesP95, 'bytes')} `
    + `sensitiveHits=${sensitiveHits.length} malformed=${malformed}`,
  );

  // 退出码：0 = 全通过；1 = 有判据未过；2 = 用法错误（上面已 exit）
  process.exit(rows.length === 0 ? 1 : failed === 0 ? 0 : 1);
}

main();
