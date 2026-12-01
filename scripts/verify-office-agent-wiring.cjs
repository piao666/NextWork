'use strict';

/**
 * 渲染 bundle 接线断言（修复项 F-01，2026-11-30）。
 *
 * 背景：`installOfficeAgentBridges()` 是 Word / Excel / Slides 三个编辑器 agent 工具在渲染层的
 * 唯一应答入口。它在 1.1.44 因为**没有调用点**被 tree-shaking 从渲染 bundle 里整块摇掉，
 * 发布版每次 `excel_read` / `word_read` / `ppt_read` 都必然报「No Excel editor is handling
 * this file」，而源码、单测、类型检查全绿——没有任何一处能发现。
 *
 * 本脚本是那条防线的最后一道：直接扫打包产物，确认接线函数真的进了 bundle。
 * 源码里的调用点（App.tsx 的 `useEffect(() => installOfficeAgentBridges(), [])`）一旦被误删，
 * 或者有人在 officeFormats.ts 里把函数体改成空实现，这里就以非零码失败。
 *
 * 用法：
 *   node scripts/verify-office-agent-wiring.cjs            # 默认扫 dist/assets
 *   node scripts/verify-office-agent-wiring.cjs dist       # 指定目录
 *   node scripts/verify-office-agent-wiring.cjs --dist=dist/assets
 */

const fs = require('fs');
const path = require('path');

const repoRoot = path.join(__dirname, '..');
const TAG = '[VerifyOfficeWiring]';

/**
 * 打包后仍然逐字保留的标记。属性名和字符串字面量都不会被 esbuild 压缩，
 * 所以它们能稳定地证明「函数体确实进了产物」：
 *
 * - `.onAgentRequest`：向 preload 桥注册监听的调用，接线函数的核心；
 * - `respondAgent`：回执与结果回传的出口（含 `bridge.respondAgent` 成员访问）；
 * - `Could not acknowledge the tool call`：接线函数里 ack 失败分支的文案，
 *   只可能来自 officeFormats.ts；
 * - `[WordAgent]` / `[SheetAgent]` / `[SlidesAgent]`：RENDERER_OFFICE_FORMATS 的
 *   agentLogTag。其中 Word 与 Slides 两个标签在渲染层只出现于该格式表，
 *   它们都在就说明三条格式项没被摇掉。
 */
const REQUIRED_MARKERS = [
  { needle: '.onAgentRequest', label: 'onAgentRequest 监听注册' },
  { needle: 'respondAgent', label: 'respondAgent 回执/回传出口' },
  { needle: 'Could not acknowledge the tool call', label: '接线函数的 ack 失败分支文案' },
  { needle: '[WordAgent]', label: 'Word 格式项 agentLogTag' },
  { needle: '[SheetAgent]', label: 'Sheet 格式项 agentLogTag' },
  { needle: '[SlidesAgent]', label: 'Slides 格式项 agentLogTag' },
];

function fail(message, details) {
  console.error(`\n${TAG} ✗ ${message}`);
  if (details && details.length > 0) {
    for (const line of details) console.error(`    - ${line}`);
  }
  console.error(
    `\n${TAG} 这几乎可以肯定是接线断了：请检查\n`
    + '    1. src/renderer/App.tsx 是否仍有 `useEffect(() => installOfficeAgentBridges(), [])`；\n'
    + '    2. src/renderer/services/office/officeFormats.ts 的 installOfficeAgentBridges 是否仍注册 onAgentRequest；\n'
    + `    3. 确认扫描的是最新构建产物（当前扫描 ${path.relative(repoRoot, distDir) || distDir}）。\n`
    + '    断线后果：发布版里 Word / Excel / Slides 的全部 agent 工具会 100% 报\n'
    + '    「No Excel editor is handling this file」。\n',
  );
  process.exit(1);
}

/** 解析目标目录：`--dist=<dir>`、`--dist <dir>` 或第一个位置参数。 */
function resolveDistDir(argv) {
  const eq = argv.find(arg => arg.startsWith('--dist='));
  if (eq) return path.resolve(repoRoot, eq.slice('--dist='.length));
  const index = argv.indexOf('--dist');
  if (index >= 0 && argv[index + 1]) return path.resolve(repoRoot, argv[index + 1]);
  const positional = argv.find(arg => !arg.startsWith('-'));
  return path.resolve(repoRoot, positional || path.join('dist', 'assets'));
}

/** 递归收集 .js 产物；bundle 可能被拆到子目录。 */
function collectBundles(dir) {
  const bundles = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      bundles.push(...collectBundles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      bundles.push(fullPath);
    }
  }
  return bundles;
}

const distDir = resolveDistDir(process.argv.slice(2));

if (!fs.existsSync(distDir)) {
  fail(`产物目录不存在：${path.relative(repoRoot, distDir) || distDir}`, [
    '先跑一次构建（npm run build，或只跑 vite build）再执行本断言。',
  ]);
}

const bundles = collectBundles(distDir);
if (bundles.length === 0) {
  fail(`产物目录里没有任何 .js 文件：${path.relative(repoRoot, distDir)}`, [
    '构建没跑完，或扫描目录指错了（默认 dist/assets）。',
  ]);
}

/**
 * 逐文件用 Buffer.indexOf 搜索。bundle 有 12MB 量级，转成字符串会踩
 * ERR_STRING_TOO_LONG（历史上真实踩过），所以全程按字节找。
 */
const missing = [];
const found = new Set();
let scannedBytes = 0;

for (const bundle of bundles) {
  const buffer = fs.readFileSync(bundle);
  scannedBytes += buffer.length;
  for (const marker of REQUIRED_MARKERS) {
    if (found.has(marker.needle)) continue;
    if (buffer.indexOf(marker.needle, 0, 'utf8') >= 0) found.add(marker.needle);
  }
  if (found.size === REQUIRED_MARKERS.length) break;
}

for (const marker of REQUIRED_MARKERS) {
  if (!found.has(marker.needle)) missing.push(`${marker.label}（找不到 "${marker.needle}"）`);
}

if (missing.length > 0) {
  fail(
    `渲染 bundle 里缺少 Office agent 接线（扫描 ${bundles.length} 个文件 / ${(scannedBytes / 1024 / 1024).toFixed(1)}MB）。`
    + '\n    这通常意味着 installOfficeAgentBridges() 的调用点被删掉、函数被 tree-shaking 摇掉了。',
    missing,
  );
}

console.log(
  `${TAG} ✓ 渲染 bundle 含完整 Office agent 接线：扫描 ${bundles.length} 个文件 / `
  + `${(scannedBytes / 1024 / 1024).toFixed(1)}MB，${REQUIRED_MARKERS.length} 个标记全部命中。`,
);
console.log(`${TAG}   目录 ${path.relative(repoRoot, distDir) || distDir}`);
