#!/usr/bin/env node
/**
 * convert.mjs — S3：HTML → DOCX 转换底座（唯一入口）。
 *
 * 引擎：@turbodocx/html-to-docx（MIT，纯 Node，无需 Office）
 * 已知缺陷由本层固定兜住：
 *   1. 默认 US Letter      → 显式传 pageSize A4（11906×16838 twips）
 *   2. {TOTAL_PAGES} 不存在 → postprocess.mjs 注入 NUMPAGES 域
 *   3. sectPr 落在 body 首 → normalize_ooxml.py 归位到 body 末尾
 *   4. tblPr/pPr/tcBorders 子元素乱序 → normalize_ooxml.py 按 XSD sequence 重排
 *
 * 用法：
 *   node convert.mjs <input.html> <output.docx> \
 *        [--header-html f] [--footer-html f] [--title t] \
 *        [--orientation portrait|landscape] \
 *        [--font 宋体] [--font-latin "Times New Roman"] [--font-size 24] \
 *        [--base-dir DIR] [--module-dir DIR] [--no-header] [--no-footer]
 *
 * 环境变量：
 *   OFFICE_BASE_DIR  校验器所在目录（默认 s3/ 的父目录，即 SKILLs/office-base）
 *   PYTHON           Python 解释器（默认本机 Python312 绝对路径，回退 python3/python）
 *   NODE_PATH / S3_MODULE_DIR  依赖（@turbodocx/html-to-docx、jszip）所在 node_modules
 *   S3_DEBUG=1       失败时打印堆栈与注入详情
 *
 * 退出码：0 全部通过 / 1 任一门禁失败 / 2 用法错误
 * 成功时 stdout 只输出一行：{"ok":true,"bytes":N,"paragraphs":N}
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { injectPageNumberFields, resolveDependency, DEFAULT_LATIN_FONT, ImageHeightError } from './postprocess.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** html-to-docx 的 ESM/CJS 双形态兼容：拿默认导出函数 */
async function loadEngine(moduleDirs) {
  try {
    const mod = await import('@turbodocx/html-to-docx');
    return mod.default ?? mod;
  } catch {
    const mod = await resolveDependency('@turbodocx/html-to-docx', moduleDirs);
    return mod.default ?? mod;
  }
}

// ---- 固定版式默认值（中文公文/技术文档通用） -------------------------------
const A4 = { width: 11906, height: 16838 }; // twips
// 上下 2.54cm=1440，左右 3.17cm=1797，页眉 1.5cm=850，页脚 1.75cm=992
const MARGINS = { top: 1440, right: 1797, bottom: 1440, left: 1797, header: 850, footer: 992 };
const DEFAULT_FONT = '宋体';
const DEFAULT_FONT_SIZE = 24; // half-points => 12pt（小四）

// 核验方修改（2026-11-26）：移除硬编码开发机路径（不可随客户端分发）。
// 解析顺序：PYTHON 环境变量 → PATH 上的 python3/python/py。
// 开发机如需指定解释器：set PYTHON=C:/.../python.exe
// nextclaw-mod 2026-11-27：优先用客户端注入的 Python 运行时根（appendPythonRuntimeToEnv
// 设的 LOBSTERAI_PYTHON_ROOT），它才是装了 lxml 的那份。裸 python3/python 在客户机上
// 常常压根不存在或指向别的解释器，探测失败会让整条 S3 直接退出。
const PYTHON_ROOT = process.env.LOBSTERAI_PYTHON_ROOT;
const PYTHON_CANDIDATES = [
  process.env.PYTHON,
  PYTHON_ROOT && path.join(PYTHON_ROOT, process.platform === 'win32' ? 'python.exe' : 'bin/python3'),
  PYTHON_ROOT && path.join(PYTHON_ROOT, 'python3.exe'),
  'python3',
  'python',
  'py',
].filter(Boolean);

// defusedxml 随包 vendored 在 office-base/vendor/（见 NOTICE）。裸 `import defusedxml`
// 在没装该包的解释器上必然失败，从而误判「Python 不可用」——而门禁脚本自己是把 vendor/
// 前置进 sys.path 的。探测必须与门禁脚本用同一套加载口径，否则探测比实际更严。
// 用换行分隔：分号后不能接 if 这类复合语句（写成一行会 SyntaxError）。
const PYTHON_PROBE = [
  'import sys, os',
  'base = os.environ.get("OFFICE_BASE_DIR") or sys.argv[1]',
  'vendor = os.path.join(base, "vendor")',
  'if os.path.isdir(vendor):',
  '    sys.path.insert(0, vendor)',
  'import lxml, defusedxml',
].join('\n');

// ---- CLI ------------------------------------------------------------------
function parseArgs(argv) {
  const opts = {
    input: null,
    output: null,
    headerHtml: null,
    footerHtml: null,
    title: null,
    orientation: 'portrait',
    font: DEFAULT_FONT,
    // nextclaw-mod 2026-12-01：西文字体独立于 --font。--font 只落到 w:eastAsia，
    // 西文与数字走 w:ascii/w:hAnsi，混排本就该是两套字形（见 postprocess.mjs 说明）。
    fontLatin: DEFAULT_LATIN_FONT,
    fontSize: DEFAULT_FONT_SIZE,
    baseDir: null,
    moduleDirs: [],
    header: true,
    footer: true,
  };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const take = () => {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`缺少参数值：${a}`);
      i += 1;
      return v;
    };
    switch (a) {
      case '--header-html': opts.headerHtml = take(); break;
      case '--footer-html': opts.footerHtml = take(); break;
      case '--title': opts.title = take(); break;
      case '--orientation': opts.orientation = take(); break;
      case '--font': opts.font = take(); break;
      case '--font-latin': opts.fontLatin = take(); break;
      case '--font-size': opts.fontSize = Number(take()); break;
      case '--base-dir': opts.baseDir = take(); break;
      case '--module-dir': opts.moduleDirs.push(path.resolve(take())); break;
      case '--no-header': opts.header = false; break;
      case '--no-footer': opts.footer = false; break;
      case '-h':
      case '--help': opts.help = true; break;
      default:
        if (a.startsWith('--')) throw new Error(`未知参数：${a}`);
        rest.push(a);
    }
  }
  [opts.input, opts.output] = rest;
  if (opts.help) return opts;
  if (!opts.input || !opts.output) throw new Error('必须提供 <input.html> 与 <output.docx>');
  if (!['portrait', 'landscape'].includes(opts.orientation)) {
    throw new Error(`--orientation 只支持 portrait|landscape，收到 ${opts.orientation}`);
  }
  if (!Number.isFinite(opts.fontSize) || opts.fontSize <= 0) {
    throw new Error('--font-size 必须是正数（half-points，24 = 12pt）');
  }
  if (!opts.fontLatin || !opts.fontLatin.trim()) {
    throw new Error('--font-latin 不能为空（英文段落与数字的字形位，默认 Times New Roman）');
  }
  return opts;
}

function resolveBaseDir(explicit) {
  const envDir = explicit || process.env.OFFICE_BASE_DIR;
  if (envDir) return path.resolve(envDir);
  // 默认：本级 s3/ 的父目录（SKILLs/office-base）。若那里没有门禁脚本，
  // 回退到上两级，兼容 s3/ 被移到别的层级时的部署形态。
  const candidates = [path.resolve(HERE, '..'), path.resolve(HERE, '../..')];
  for (const dir of candidates) {
    if (existsSync(path.join(dir, 'normalize_ooxml.py'))) return dir;
  }
  return candidates[0];
}

// ---- 子进程 ---------------------------------------------------------------
function run(cmd, args, { cwd, env } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (e) => resolve({ code: -1, stdout, stderr: `${stderr}${e.message}` }));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

let cachedPython = null;
async function pickPython(baseDir) {
  if (cachedPython) return cachedPython;
  const failures = [];
  for (const candidate of PYTHON_CANDIDATES) {
    const isPath = candidate.includes('/') || candidate.includes('\\');
    if (isPath && !existsSync(candidate)) {
      failures.push(`${candidate}: 不存在`);
      continue;
    }
    // 绝对路径也要真跑一次探测：文件在 ≠ 装了 lxml。原实现对绝对路径只查存在性，
    // 选中的解释器缺包时会在门禁阶段才炸，错误信息还指向门禁而不是环境。
    const r = await run(candidate, ['-c', PYTHON_PROBE, baseDir], {
      env: { ...process.env, OFFICE_BASE_DIR: baseDir },
    });
    if (r.code === 0) {
      cachedPython = candidate;
      return candidate;
    }
    failures.push(`${candidate}: ${(r.stderr || '').trim().split('\n').pop() || `exit ${r.code}`}`);
  }
  throw new Error(
    `找不到可用的 Python（需 lxml；defusedxml 已随包 vendored）。已尝试：\n  ${failures.join('\n  ')}\n` +
    '可用环境变量 PYTHON 指定解释器。'
  );
}

// ---- 主流程 ---------------------------------------------------------------
async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    e.usage = true;
    throw e;
  }
  if (opts.help) {
    console.log(
      'usage: node convert.mjs <input.html> <output.docx> ' +
      '[--header-html f] [--footer-html f] [--title t] ' +
      '[--orientation portrait|landscape] [--font 宋体] ' +
      '[--font-latin "Times New Roman"] [--font-size 24] [--base-dir DIR]'
    );
    return 0;
  }

  const baseDir = resolveBaseDir(opts.baseDir);
  const gates = {
    normalize: path.join(baseDir, 'normalize_ooxml.py'),
    validate: path.join(baseDir, 'validate.py'),
    content: path.join(baseDir, 'content_assert.py'),
  };
  for (const [name, script] of Object.entries(gates)) {
    if (!existsSync(script)) {
      throw new Error(`门禁脚本缺失（${name}）：${script}；用 --base-dir 或 OFFICE_BASE_DIR 指定`);
    }
  }

  const input = path.resolve(opts.input);
  const output = path.resolve(opts.output);
  const html = await readFile(input, 'utf8');
  const headerHtml = opts.headerHtml
    ? await readFile(path.resolve(opts.headerHtml), 'utf8')
    : '<p></p>';
  const footerHtml = opts.footerHtml
    ? await readFile(path.resolve(opts.footerHtml), 'utf8')
    : '<p></p>';

  // 注意：引擎内部会自己按 orientation 交换宽高
  // （DocxDocument: this.width = isPortrait ? width : height）。
  // 所以这里恒传 A4 竖向尺寸，横版由引擎换出 pgSz w=16838 h=11906。
  const pageSize = { width: A4.width, height: A4.height };

  // 1) HTML -> DOCX
  const HTMLtoDOCX = await loadEngine(opts.moduleDirs);
  const raw = await HTMLtoDOCX(html, headerHtml, {
    orientation: opts.orientation,
    pageSize,
    margins: MARGINS,
    font: opts.font,
    fontSize: opts.fontSize,
    title: opts.title || path.basename(input, path.extname(input)),
    creator: 'nextclaw-office-base',
    lastModifiedBy: 'nextclaw-office-base',
    table: { row: { cantSplit: true }, borderOptions: { size: 4, color: '000000' } },
    header: opts.header,
    footer: opts.footer,
    // 页号域由 postprocess 统一注入：库自带的 PAGE 域是空的，且无 NUMPAGES
    pageNumber: false,
    lang: 'zh-CN',
    heading: {
      heading1: { font: '黑体', fontSize: 32, bold: true, spacing: { before: 240, after: 120 }, keepNext: true },
      heading2: { font: '黑体', fontSize: 28, bold: true, spacing: { before: 200, after: 100 }, keepNext: true },
      heading3: { font: '黑体', fontSize: 26, bold: true, spacing: { before: 160, after: 80 }, keepNext: true },
    },
  }, footerHtml);

  // 2) 注入 PAGE / NUMPAGES 域 + 中西文配对 + 图片限高
  const { buffer, injected, gridsRemoved, fontsFixed, imagesClamped } = await injectPageNumberFields(Buffer.from(raw), {
    moduleDirs: opts.moduleDirs,
    // 中文字体归位：引擎只写 w:ascii，汉字字形走 w:eastAsia
    font: opts.font,
    // 西文字形位（w:ascii / w:hAnsi），与中文字体分开
    latinFont: opts.fontLatin,
  });
  if (process.env.S3_DEBUG) {
    console.error(
      `[S3] 注入域：${JSON.stringify(injected)}；清理重复 tblGrid：${gridsRemoved}；` +
      `中西文配对：${fontsFixed}；图片限高：${JSON.stringify(imagesClamped)}`
    );
  }

  const tmpRaw = `${output}.raw-${process.pid}.docx`;
  await writeFile(tmpRaw, buffer);

  try {
    // 3) 归一化（sectPr 归位 + 子元素序）；产物直接落 output
    const py = await pickPython(baseDir);
    const norm = await run(py, [gates.normalize, tmpRaw, output]);
    if (norm.code !== 0) {
      throw new GateError('normalize_ooxml.py', norm);
    }

    // 4) XSD 校验
    const val = await run(py, [gates.validate, output]);
    if (val.code !== 0) {
      throw new GateError('validate.py', val);
    }

    // 5) 内容量断言（防「空包假通过」）
    const ca = await run(py, [gates.content, output]);
    if (ca.code !== 0) {
      throw new GateError('content_assert.py', ca);
    }
    let paragraphs = 0;
    try {
      paragraphs = JSON.parse(ca.stdout.trim().split('\n').pop()).actual.paragraphs;
    } catch {
      paragraphs = 0;
    }

    const info = await stat(output);
    console.log(JSON.stringify({ ok: true, bytes: info.size, paragraphs }));
    return 0;
  } finally {
    await unlink(tmpRaw).catch(() => {});
  }
}

class GateError extends Error {
  constructor(gateName, result) {
    super(`${gateName} 失败（exit ${result.code}）`);
    this.gateName = gateName;
    this.result = result;
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(`[S3] 转换失败：${err.message}`);
    // 图片超版心高且无法安全反算（缺 extent）：明确指向回 S2 补显式宽高
    if (err instanceof ImageHeightError) console.error(`[S3] ${err.s2Action}`);
    if (err.result) {
      if (err.result.stdout.trim()) console.error(`--- ${err.gateName} stdout ---\n${err.result.stdout.trim()}`);
      if (err.result.stderr.trim()) console.error(`--- ${err.gateName} stderr ---\n${err.result.stderr.trim()}`);
    } else if (process.env.S3_DEBUG && err.stack) {
      console.error(err.stack);
    }
    // 2 = 用法错误；1 = 门禁/运行失败
    process.exit(err.usage ? 2 : 1);
  });