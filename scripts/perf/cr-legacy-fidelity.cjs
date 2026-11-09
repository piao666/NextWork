#!/usr/bin/env node
/**
 * T3 硬门槛：legacy 保真回放（1103 台账 125 行）。
 *
 * 对 ledger-20261103.jsonl 的 125 行逐行重放 directCoworkLegacyTier 的
 * decideLegacyTurnTier（B1/B4 之前的时代语义），与当时实际记录的
 * tier / upgradeTrail[0].via 对账：
 *   - tier 一致率 ≥ 98%（125 行 → 允许 ≤ 2 行不一致）
 *   - via  一致率 ≥ 95%（125 行 → 允许 ≤ 6 行不一致；direct 通道缺失
 *     via 时按 125 轮全集统计——本批全部是 engine 通道）
 * 不过门槛则 T3 不得进入 compare 常开（整合设计 §2.2）。
 *
 * 「上一轮」语境的重建口径：按台账顺序逐行扫描，同一 sessionId 的
 * 前一行即当时 readLastRoutingVerdictBySession 会读到的行（当时它只看
 * 最近一行：readRecentRoutingLedgerBySession(sessionId, 1)）。L2 判决
 * 直接用行内存档的 result.complexity（当时分类器的真实输出）——回放的是
 * 「合并层决策」，不重跑模型。
 *
 * ⚠️ legacy 判定本体在 src/main/libs/agentEngine/directCoworkLegacyTier.ts
 * （TS）。cjs 无法直接 require —— 与 cr-l3-redistribution.cjs 同一条纪律：
 * 用 requireesm 不可行，故用 tsx-less 方案：node --experimental-strip-types
 * ≥22.6 可直接跑 TS；开发机 node 版本不定，稳妥起见用
 * `npx tsx` 或 vitest 的稳定路径 —— 本脚本用『vitest 一次性 run 一个
 * 专用测试文件』的形态实现（directCoworkLegacyTier.test.ts 的 fidelity
 * describe 块），md/json 报告仍由本脚本*cjs 部分*生成前先由测试跑出
 * 机器可读结果文件。简化：本脚本不再自带 TS 转译，直接调用
 * `npx vitest run src/main/libs/agentEngine/directCoworkLegacyTier.test.ts`
 * 的 --fidelity 子集，读它落盘的 JSON，再格式化成 md 报告。
 *
 * Usage:
 *   node scripts/perf/cr-legacy-fidelity.cjs [--dir <userData>/routing-ledger] [--out <dir>]
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const args = process.argv.slice(2);
function argValue(name) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : null;
}

const defaultDir = path.join(
  process.env.APPDATA || path.join(process.env.homedir ? process.env.homedir() : require('os').homedir(), 'AppData', 'Roaming'),
  'NextWork',
  'routing-ledger',
);
const ledgerDir = argValue('--dir') || path.join(
  'E:', 'Nextwork', '.cache', 'nextwork-test-appdata', 'NextWorkTest', 'routing-ledger',
);
const outDir = argValue('--out') || path.join('E:', 'Nextwork', '.cowork-temp', 'legacy-fidelity');

const ledgerFile = path.join(ledgerDir, 'ledger-20261103.jsonl');
if (!fs.existsSync(ledgerFile)) {
  // Allow any single-day file via --file.
  const alt = argValue('--file');
  if (alt && fs.existsSync(alt)) {
    ledgerFile = alt;
  } else {
    console.error(`no ledger file at ${ledgerFile} — pass --file <path>`);
    process.exit(1);
  }
}

const repoRoot = path.resolve(__dirname, '..', '..');
const vitestJs = path.join(repoRoot, 'node_modules', 'vitest', 'vitest.mjs');
const resultJson = path.join(outDir, 'fidelity-result.json');

fs.mkdirSync(outDir, { recursive: true });

// Run the fidelity vitest case with the ledger path injected via env.
// (win 上 spawnSync .cmd 会撞 EINVAL —— 直接跑 vitest.mjs，与 npx 同入口)
const env = { ...process.env, LEGACY_FIDELITY_LEDGER: ledgerFile, LEGACY_FIDELITY_OUT: resultJson };
execFileSync(process.execPath, [
  vitestJs,
  'run', 'src/main/libs/agentEngine/directCoworkLegacyTier.test.ts',
  '-t', 'legacy fidelity replay on ledger-20261103',
], { cwd: repoRoot, env, stdio: 'inherit' });

if (!fs.existsSync(resultJson)) {
  console.error('fidelity test did not write result json');
  process.exit(1);
}
const result = JSON.parse(fs.readFileSync(resultJson, 'utf8'));

// ---------------------------------------------------------------- md report
const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
const mdPath = path.join(outDir, `cr-legacy-fidelity-${stamp}.md`);
const pct = (n, d) => (d ? ((100 * n) / d).toFixed(1) + '%' : 'n/a');
const report = `# legacy 链路保真回放（T3 硬门槛）· ${stamp}

> 源台账：${ledgerFile}
> 语义冻结基线：5db339db（B1/B4 之前）——见 src/main/libs/agentEngine/directCoworkLegacyTier.ts 文件头
> 判定引擎：decideLegacyTurnTier（era 纯函数重抄，独立于现行 rules/tierDecision/L3）

## 结论

| 指标 | 值 | 门槛 | 判定 |
|---|---|---|---|
| tier 一致率（全 ${result.totalRows} 行） | ${result.tierMatch}/${result.totalRows} = ${pct(result.tierMatch, result.totalRows)} | ≥98% | ${result.tierMatch / result.totalRows >= 0.98 ? '✅ 通过' : '❌ 未过'} |
| via 一致率（${result.viaRows} 个 strong 行——via 只在有升档 trail 的行上对账） | ${result.viaMatch}/${result.viaRows} = ${pct(result.viaMatch, result.viaRows)} | ≥95% | ${result.viaMatch / (result.viaRows || 1) >= 0.95 ? '✅ 通过' : '❌ 未过'} |

## 不一致行（tier）

${result.tierMismatches.length ? '| ts | channel | 记录 tier | 回放 tier | 记录 via | 回放 via | L2 | prompt |\n|---|---|---|---|---|---|---|---|\n' + result.tierMismatches.map(r => `| ${r.ts} | ${r.channel} | ${r.actualTier} | ${r.replayTier} | ${r.actualVia} | ${r.replayVia} | ${r.l2} | ${r.prompt} |`).join('\n') : '（无）'}

## 不一致行（via）

${result.viaMismatches.length ? '| ts | 记录 via | 回放 via | L2 | prompt |\n|---|---|---|---|---|\n' + result.viaMismatches.map(r => `| ${r.ts} | ${r.actualVia} | ${r.replayVia} | ${r.l2} | ${r.prompt} |`).join('\n') : '（无）'}

## 方法说明

- L2 判决取行内存档 result.complexity（回放合并层，不重跑模型）。
- 「上一轮」= 台账顺序中同 sessionId 的前一行（当时 readLastRoutingVerdictBySession 读的就是最近一行）。
- direct 通道的 via 折算按 era main.ts 的口径（engine-route→direct-route）；本批 125 行全部为 engine 通道。
- null 行（无 result）：回放用 legacy nullTierFallback 语义（长任务形态 / 继承 strong，含轻交互否决）。
`;
fs.writeFileSync(mdPath, report);
fs.copyFileSync(resultJson, path.join(outDir, `cr-legacy-fidelity-${stamp}.json`));
console.log(`OK: ${mdPath}`);
console.log(`tier ${result.tierMatch}/${result.totalRows} (${pct(result.tierMatch, result.totalRows)}), via ${result.viaMatch}/${result.viaRows} (${pct(result.viaMatch, result.viaRows)})`);
const tierOk = result.tierMatch / result.totalRows >= 0.98;
const viaOk = result.viaRows > 0 && result.viaMatch / result.viaRows >= 0.95;
process.exit(tierOk && viaOk ? 0 : 1);
