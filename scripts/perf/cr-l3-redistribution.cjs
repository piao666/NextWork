#!/usr/bin/env node
/**
 * 46 轮重分布报告（B3 回归锚②，2026-11 约定：B2/B3 后跑、经海总确认）。
 *
 * 对台账里「强档轮」逐轮重放两条判路：
 *  1. L3 四规则（directCoworkL3Rules 的 evaluateL3Evidence 语义）；
 *  2. 旧宽词表 isLongTaskShaped 的词族分类（file_gen / 浏览器实操 / 联网核验 / 纯文本 / 无桶）。
 * 输出：哪些轮新架构下保 strong（L2 或 L3 接住）、哪些轮回落 default——
 * 即「强档率变化」的产品级行为差异清单。
 *
 * ⚠️ L2 部分是**静态近似**：真账数据只有 tier/via，没有当时的 L2 JSON 判决，
 * V3 Prompt 的真实判决要拿本表与 [RUN-TODO] P0-C 的真模型 A/B 对齐后才能填。
 * 本表先把「L3 能确定性接住的轮」与「押在 L2 V2 身上的轮」分桶——
 * 后者正是裁决②评审时点明的风险敞口（约 29 轮）。
 *
 * Usage:
 *   node scripts/perf/cr-l3-redistribution.cjs [--dir <userData>/routing-ledger]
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
  'NextWork',
  'routing-ledger',
);
const ledgerDir = argValue('--dir') || defaultDir;

if (!fs.existsSync(ledgerDir)) {
  console.error(`no ledger dir at ${ledgerDir} — pass --dir <path>`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// 旧宽词表 isLongTaskShaped 的词族分桶（与 rules.ts 0928 版同构，只为分桶对照；
// 档位判定仍以台账行的 via=long-task-shape 为准）。
// ---------------------------------------------------------------------------
const LONG_TASK_SHAPED_MAX_WORDS = 12;
const VERB_RE = /(做|制作|生成|编写|写|开发|实现|创建|分析|整理|汇总|爬|抓取|打开|访问|检索|核对|核验|排查|设计|完成|处理|转换)/;
const NOUN_RE = /(ppt|excel|docx?|pdf|word|文档|报告|表格|网页|网站|页面|数据|代码|系统|程序|方案|清单|文案|文章|简历|总结|报表)/;

function wordCount(text) {
  return (text || '').trim().split(/\s+/).filter(Boolean).length || (text ? 1 : 0);
}

function legacyLongTaskShaped(text) {
  if (!text) return false;
  const words = wordCount(text);
  if (words > LONG_TASK_SHAPED_MAX_WORDS) return false;
  const hasVerb = VERB_RE.test(text);
  const hasNoun = NOUN_RE.test(text);
  return hasVerb && hasNoun;
}

function legacyBucket(text) {
  if (/(浏览器|网页|网站|打开|访问|url|链接)/i.test(text)) return 'browser-op';
  if (/(搜索|联网|检索|查一下|查查|核验|核对|来源)/.test(text)) return 'web-verify';
  if (/(excel|docx?|pdf|word|表格|文档|交付|生成一份|做一份|写一份)/i.test(text)) return 'file_gen';
  if (/(报告|方案|文案|文章|总结|报表|简历)/.test(text)) return 'text-heavy';
  return 'no-bucket';
}

// ---------------------------------------------------------------------------
// L3 四规则：复用 src/main/libs/agentEngine/directCoworkL3Rules.ts 的语义。
// 那是 TS 模块，这里不能直接 require —— 用 vitest 的 transform 太重。
// 实现用「同构重抄 + 测试对齐」的次优路径；两侧漂移由
// directCoworkL3Rules.test.ts 的 fixture 断言拦住（见 GOLD/规则测试）。
// ---------------------------------------------------------------------------
function evaluateL3(text) {
  const hit = (re) => new RegExp(re.source, re.flags).test(text);
  // R1 heavy_ppt_deliverable — 完整 PPT/演示文稿交付（保命线，0926 原话必命中）
  const r1 = /(做|制作|生成|产出|完成|帮我)[^]{0,12}(ppt|演示文稿|幻灯片|slides?)/i.test(text)
    && /(完整|多页|整套|一份|正式|含|包括|页)/.test(text)
    && !/(一页|单页|大纲|怎么做|如何制作|什么是|介绍)/.test(text);
  // R2 multi_source_report — 多源材料对照合成正式成文
  const r2 = /(多个|多份|多个来源|不同来源|这几个|这几份|交叉|对比|对照|汇总)/.test(text)
    && /(财报|文件|材料|资料|数据|来源|报告)/.test(text)
    && /(报告|分析|汇总|综述|结论)/.test(text);
  // R3 multi_module_implementation — 完整多模块可运行工程
  const r3 = /(实现|开发|搭建|构建)[^]{0,10}(系统|平台|应用|工程|项目)/.test(text)
    && /(模块|多模块|功能|可运行|可执行|部署|测试)/.test(text);
  // R4 critical_multi_step_operation — 浏览器实操 / 联网检索核验（裁决②并入）
  const r4 = hit(/(浏览器|网页|网站|打开.*网址|访问)/) && hit(/(获取|提取|读取|核验|保存|截图)/)
    || (hit(/(联网|搜索|检索)/) && hit(/(核验|核实|来源|交叉)/));

  if (r1) return { ruleId: 'heavy_ppt_deliverable' };
  if (r4) return { ruleId: 'critical_multi_step_operation' };
  if (r2) return { ruleId: 'multi_source_report' };
  if (r3) return { ruleId: 'multi_module_implementation' };
  return null;
}

// ---------------------------------------------------------------------------
const files = fs
  .readdirSync(ledgerDir)
  .filter(f => /^ledger-\d{8}(-\d+)?\.jsonl$/.test(f))
  .sort();

const entries = [];
let tornLines = 0;
for (const file of files) {
  for (const line of fs.readFileSync(path.join(ledgerDir, file), 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      tornLines += 1;
    }
  }
}
if (!entries.length) {
  console.error(`ledger has no parsable entries (${files.length} files)`);
  process.exit(1);
}

// 强档轮全集：实际执行在 strong（含 vision 搬家与 null-fallback）。
const strongRows = entries.filter(e => e.tier === 'strong');
// 41% 口径的分母沿总纲：via=long-task-shape 的升档轮（46/113 那一桶）。
const viaLongTask = strongRows.filter(e => e.via === 'long-task-shape' || (e.upgradeTrail || []).some(u => u.via === 'long-task-shape'));

const rows = strongRows.map((e) => {
  // 台账行不直接存 prompt：用户原文在 input.recentUserMessages 的最后一条。
  const messages = (e.input && Array.isArray(e.input.recentUserMessages)) ? e.input.recentUserMessages : [];
  const text = messages.length ? messages[messages.length - 1] : '';
  const l3 = evaluateL3(text);
  const viaWordTable = e.via === 'long-task-shape' || (e.upgradeTrail || []).some(u => u.via === 'long-task-shape');
  const category = e.result && e.result.category ? e.result.category : null;
  const l2WasHeavy = category
    ? ['agent:multi_step_planning'].includes(category) || (e.result && /complex|reasoning/.test(e.result.complexity || ''))
    : null;
  return {
    ts: e.ts,
    channel: e.channel,
    via: e.via || (e.upgradeTrail?.[0]?.via ?? '(unset)'),
    prompt: text.slice(0, 80),
    legacyBucket: legacyBucket(text),
    l3RuleId: l3 ? l3.ruleId : null,
    l2WasHeavy,
    routedByV2Scheme: viaWordTable, // 词表轮：新架构下档位交还 L2
  };
});

const l3Kept = rows.filter(r => r.l3RuleId);
const l3Missed = rows.filter(r => !r.l3RuleId);
const bucketOf = (rs) => rs.reduce((m, r) => { m[r.legacyBucket] = (m[r.legacyBucket] || 0) + 1; return m; }, {});
const keepBucket = bucketOf(l3Kept);
const missBucket = bucketOf(l3Missed);

const dist = (obj) => Object.entries(obj).sort((a, b) => b[1] - a[1]).map(([k, v]) => `| ${k} | ${v} |`).join('\n');

const report = `# L3 四规则 46 轮重分布报告（B3 回归锚②）

> 生成：${new Date().toISOString()}
> 源：${ledgerDir}（${files.length} 分片，${entries.length} 条，${tornLines} 撕裂行跳过）
> 口径：strong 轮全集 ${strongRows.length}；其中 via=long-task-shape（词表升档轮）${viaLongTask.length} —— 与总纲 ledger-20261103 的 113/46 同口径重放。

## 结论（静态重放）

| 分桶 | 轮数 | 说明 |
|---|---|---|
| L3 四规则确定性接住（保 strong） | ${l3Kept.length} | R1–R4 命中，shadow/strict 下都不降档 |
| 押在 L2 V2 判决质量上（词表轮交还 L2） | ${l3Missed.filter(r => r.routedByV2Scheme).length} | 词表命中但四规则不命中 —— B2 Prompt V3 的判对率决定这些轮的档位去向 |
| L2 当时已判复杂（不靠词表也保 strong） | ${rows.filter(r => r.l2WasHeavy).length} | 台账 result.complexity=complex/reasoning 或 category=multi_step |

## L3 接住 vs 接不住 × 旧词表词族

| 接住轮的词族 | 数量 |
|---|---|
${dist(keepBucket) || '| (none) | 0 |'}

| 接不住轮的词族 | 数量 |
|---|---|
${dist(missBucket) || '| (none) | 0 |'}

## 逐轮明细（接不住的强档轮 —— P0-C 真模型 A/B 要重点覆盖的输入）

| ts | channel | via | 词族 | 当时 L2 | prompt（截 80 字） |
|---|---|---|---|---|---|
${l3Missed.map(r => `| ${r.ts} | ${r.channel ?? ''} | ${r.via} | ${r.legacyBucket} | ${r.l2WasHeavy === null ? 'null' : String(r.l2WasHeavy)} | ${r.prompt.replace(/\|/g, '\\|')} |`).join('\n')}

## 方法说明与限制

- L3 判定用四规则的 JS 同构重抄（cjs 无法 require TS 模块），与 directCoworkL3Rules.test.ts 的用例对齐；命中/否决边界以 TS 实现为准。
- L2 侧只读台账当时的 category/complexity 记录，**不重放 V3 Prompt**——真模型 A/B 是 [RUN-TODO] P0-C 的活，本报告把它的输入清单列清楚。
- vision 搬家轮（via=vision）与 l3 无关，不参与分桶结论，仅在 strong 全集里计数。
`;

const reportsDir = path.join(__dirname, 'reports');
fs.mkdirSync(reportsDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
const mdPath = path.join(reportsDir, `cr-l3-redistribution-${stamp}.md`);
fs.writeFileSync(mdPath, report);

// 机器可读版：供 P0-C 与统计脚本消费
fs.writeFileSync(
  path.join(reportsDir, `cr-l3-redistribution-${stamp}.json`),
  JSON.stringify({
    generatedAt: new Date().toISOString(),
    ledgerDir,
    totalEntries: entries.length,
    strongRows: strongRows.length,
    viaLongTask: viaLongTask.length,
    l3Kept: l3Kept.length,
    l3V2SchemeDependent: l3Missed.filter(r => r.routedByV2Scheme).length,
    keepBucket,
    missBucket,
    rows,
  }, null, 2),
);

console.log(`OK: ${mdPath}`);
console.log(`strong=${strongRows.length} viaLongTask=${viaLongTask.length} l3Kept=${l3Kept.length} l2Dependent=${l3Missed.filter(r => r.routedByV2Scheme).length}`);
