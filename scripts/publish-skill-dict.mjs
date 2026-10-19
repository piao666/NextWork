#!/usr/bin/env node
/**
 * 导出技能中文字典为分发 JSON（供服务端管理系统等跨仓库使用方消费）。
 *
 * 用法：
 *   node scripts/publish-skill-dict.mjs --version=<递增版本号>
 *
 * 输出：仓库根 skill-dict.json —— 含 version、导出时间、四块词典数据：
 *   data.offline   整名表（键=归一化 id/名，品牌/专名确定性中文）
 *   data.desc      整句描述钉死表（键=归一化 id/名，本地技能描述翻不出的唯一兜底口子，被 getLocalizedSkillDescription 消费）
 *   data.keywords  词级领域词/调优词（覆盖 ECDICT 错译的高信号词，词级优先）
 *   data.dict      通用英中词典（ECDICT 高频词，由 gen-skill-dict.mjs 生成）
 *   名字查询优先级与客户端一致：offline > keywords > dict；描述走 data.desc。
 *
 * 发布流程（详见 README_zh.md「技能中文字典维护与分发」）：
 *   改词典（skill-en-zh.ts 手写区，或重跑 gen-skill-dict.mjs 刷自动区）
 *   → 跑 Vitest（skill.test.ts 锁行为）→ 本脚本导出 → 提交 skill-dict.json
 *   → 上传 OSS 固定路径 → 使用方下载替换并核对 version。
 *
 * 解析方式：TS 文件各块数据都是「字面量 = {…}/[…] ;」的固定形态，Function 直接求值
 * （仓库受控文件，无注入面；行内 // 注释是合法 JS，天然被吃掉）。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src', 'renderer', 'services', 'skill-en-zh.ts');
const OUT = join(ROOT, 'skill-dict.json');

const versionArg = process.argv.find(a => a.startsWith('--version='));
const version = versionArg ? versionArg.split('=')[1].trim() : undefined;
if (!version) {
  console.error('用法: node scripts/publish-skill-dict.mjs --version=<递增版本号>');
  process.exit(1);
}

const src = readFileSync(SRC, 'utf8');

// 版本铁律：唯一主源 skill-en-zh.ts 里 SKILL_DICT_VERSION 与 --version 必须同步递增，
// 两处不一致直接报错，防止「词典改了、客户端缓存失效版本没跟着涨」。
const srcVersionMatch = src.match(/^\s*export const SKILL_DICT_VERSION\s*=\s*['"]([^'"]+)['"]/m);
if (!srcVersionMatch) {
  console.error('[publish-skill-dict] skill-en-zh.ts 缺少 SKILL_DICT_VERSION 常量，请先补上（与 --version 同值递增）。');
  process.exit(1);
}
if (srcVersionMatch[1] !== version) {
  console.error(
    `[publish-skill-dict] SKILL_DICT_VERSION 与 --version 不一致：` +
      `源文件=${srcVersionMatch[1]}，收到的 --version=${version}。` +
      `词典词条变更时必须同步递增 skill-en-zh.ts 里的常量后再发布。`,
  );
  process.exit(1);
}

/** 解析扁平字面量块：找变量声明后的第一个开括号，按深度配到闭合括号。 */
function parseBlock(name, open, close) {
  const idx = src.indexOf(name);
  if (idx < 0) throw new Error(`[publish-skill-dict] 未找到 "${name}"`);
  const eq = src.indexOf('=', idx);
  const openAt = src.indexOf(open, eq);
  if (openAt < 0) throw new Error(`[publish-skill-dict] "${name}" 未找到开括号 ${open}`);
  let depth = 0;
  let end = -1;
  for (let i = openAt; i < src.length; i++) {
    if (src[i] === open) depth += 1;
    else if (src[i] === close) {
      depth -= 1;
      if (depth === 0) { end = i; break; }
    }
  }
  if (end < 0) throw new Error(`[publish-skill-dict] "${name}" 未闭合`);
  const literal = src.slice(openAt, end + 1);
  try {
    return new Function(`return (${literal});`)();
  } catch (e) {
    throw new Error(`[publish-skill-dict] "${name}" 字面量解析失败：${e.message}\n请先确认 skill-en-zh.ts 可被 TS 编译（tsc --noEmit）。`);
  }
}

const offline = parseBlock('export const SKILL_OFFLINE_ZH', '{', '}');
const desc = parseBlock('export const SKILL_OFFLINE_DESC_ZH', '{', '}');
const keywordsArr = parseBlock('export const SKILL_KEYWORD_ZH', '[', ']');
const dict = parseBlock('export const SKILL_EN_ZH_DICT', '{', '}');

const payload = {
  version,
  exportedAt: new Date().toISOString(),
  source: 'nextclaw-electron',
  description:
    '技能名英→中兜底词典。名字查询优先级与客户端一致：' +
    'data.offline（整名，键=归一化 id/名）> data.keywords（词级领域/调优词）> data.dict（通用英中词典）；' +
    'data.desc 是整句描述钉死表（键=归一化 id/名），服务端给本地技能下发/翻译描述时可作兜底。',
  schemaVersion: 2,
  stats: {
    offline: Object.keys(offline).length,
    desc: Object.keys(desc).length,
    keywords: keywordsArr.length,
    dict: Object.keys(dict).length,
  },
  data: {
    offline,
    desc,
    keywords: Object.fromEntries(keywordsArr),
    dict,
  },
};

writeFileSync(OUT, JSON.stringify(payload, null, 2));
const bytes = Buffer.byteLength(JSON.stringify(payload));
console.error(
  `已导出 ${OUT}（version=${version}，offline=${payload.stats.offline}，desc=${payload.stats.desc}，` +
  `keywords=${payload.stats.keywords}，dict=${payload.stats.dict}，${(bytes / 1024).toFixed(0)}KB）`,
);