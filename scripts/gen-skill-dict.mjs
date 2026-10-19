#!/usr/bin/env node
/**
 * 生成技能名切词用的英→中离线词典（只产出词典文本，无其他附带文件）。
 * 数据源：ECDICT (MIT, https://github.com/skywind3000/ECDICT)
 * 用法：
 *   node scripts/gen-skill-dict.mjs [ecdict.csv 路径]
 * 不传路径则按 HTTP_PROXY 走代理下载 raw.githubusercontent.com 的 ecdict.csv。
 * 输出：src/renderer/services/skill-en-zh.ts —— 查询即用的对象字面量（word → 纯中文义），
 * 运行时直接引用，无需解析文本/构建索引。
 */
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'src/renderer/services/skill-en-zh.ts');
// 词典收词量：**全量收**——凡纯字母单词（2~40 位）且译出纯中文短义的一律入库，
// 不做语料排名/标签过滤（实测约 33.7 万条 ≈ 11MB TS / ~5.5MB 压缩 JSON，即 ECDICT 完整版的体积）。
// 用户确认要这份完整版（覆盖网络热词与全部生僻词），渲染包体积增量是接受代价。
// 冷僻词的坏词义靠 SKILL_KEYWORD_ZH（tuned 优先）与下方 SUPPLEMENT 覆盖修正。
const MIN_LEN = 2;
const MAX_LEN = 40;

const csvPath = process.argv[2];

// ---------- 读取源 ----------
async function acquire() {
  if (csvPath && existsSync(csvPath)) return readFileSync(csvPath, 'utf8').replace(/^﻿/, '');
  const url = 'https://raw.githubusercontent.com/skywind3000/ECDICT/master/ecdict.csv';
  console.error('本地未见 ecdict.csv，走代理下载 …');
  const proxy = process.env.HTTP_PROXY || process.env.http_proxy;
  if (!proxy) throw new Error('未提供 CSV 路径，且未配置 HTTP_PROXY');
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return buf.toString('utf8').replace(/^﻿/, '');
}

// ---------- CSV 语义解析（处理引号多行字段） ----------
function parseCsv(csv) {
  const records = [];
  let cur = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (inQuotes) {
      if (ch === '"') {
        if (csv[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cur.push(field); field = '';
    } else if (ch === '\n') {
      cur.push(field); field = '';
      if (cur.some(f => f.trim() !== '')) records.push(cur);
      cur = [];
    } else {
      field += ch;
    }
  }
  if (field || cur.length) { cur.push(field); records.push(cur); }
  return records;
}

// ---------- 中文释义清洗 ----------
// 只要「纯中文短义」：逐段切割（;；,，\n），跳过含拉丁字母/数字的段（缩写展开、
// "3D" 之类不带进副标题），没有干净段就弃词——绝不把英文垃圾混进词典文本。
function cleanZh(raw) {
  if (!raw) return '';
  for (const s of raw.split(/[;,；，\n]/)) {
    let t = s.trim();
    if (!t) continue;
    t = t.replace(/^\[[^\]]*\]\s*/, ''); // [网络] 等
    t = t.replace(/^(?:abbr|n|v|vt|vi|adj|a|adv|prep|pron|conj|int|art|num|aux|pl|us|uc|c)\.?\s*/, ''); // 词性
    t = t.replace(/^网络\s*/, '');
    t = t.replace(/\s+/g, '');
    if (!t) continue;
    if (/[A-Za-zÀ-ɏ0-9]/.test(t)) continue; // 含拉丁/数字 → 丢这段
    if (!/[一-鿿]/.test(t)) continue; // 无中文 → 丢
    if (t.length < 2) continue;
    return t;
  }
  return '';
}

// ---------- 主流程 ----------
const csv = await acquire();
const rows = parseCsv(csv);
// [0]word [2]definition [3]translation [8]bnc [9]frq
const seen = new Set();
const entries = [];
for (const r of rows) {
  if (r[0] === 'word') continue;
  const word = (r[0] || '').toLowerCase();
  if (!/^[a-z][a-z-]*$/.test(word)) continue; // 只收纯字母单词，数字/连字符不由词典兜底
  // 首/尾连字符 = ECDICT 的前后缀词缀行（super-、-ability、un- ← 译成「过度」这类），
  // 切词时会整体命中毒害结构，一律不收（内部连字符的复合词 day-by-day 照常收）。
  if (word.startsWith('-') || word.endsWith('-')) continue;
  if (word.length < MIN_LEN || word.length > MAX_LEN) continue;
  const zh = cleanZh(r[3] || '');
  if (!zh) continue;
  if (seen.has(word)) continue;
  seen.add(word);
  entries.push({ word, zh });
}

// 复数/第三人称形态继承单数词义：全量收词后，ECDICT 复数行的首义常与单数不一致
// （skills→「技术」、frames→「框架」），而词级切词是最长匹配、会先命中更长的复数形态。
// 只要复数有干净单数词干（skills→skill、activities→activity）且单数在词典中，
// 就把复数义覆盖为单数义（同运行时复数回退逻辑）；显式 SUPPLEMENT 人工钉死最后生效。
{
  const byWord = new Map(entries.map(e => [e.word, e]));
  for (const e of entries) {
    const w = e.word;
    if (w.length < 5 || !w.endsWith('s')) continue;
    const stems = [];
    if (w.endsWith('ies') && w.length > 4) stems.push(w.slice(0, -3) + 'y');
    stems.push(w.slice(0, -1));
    for (const stem of stems) {
      const s = byWord.get(stem);
      if (s && s.zh) { e.zh = s.zh; break; }
    }
  }
}

// 网络/软件类常用词补充：ECDICT 语料多为传统英语，login/screenshot 一类无排名进不来，
// 而它们恰恰是技能名高频词。静态补一份（纯中文义），同样走词条。
const SUPPLEMENT = [
  ['login', '登录'], ['logout', '登出'], ['signin', '登录'], ['signup', '注册'],
  ['username', '用户名'], ['password', '密码'], ['avatar', '头像'], ['token', '令牌'],
  ['oauth', '授权'], ['auth', '认证'], ['screenshot', '截图'], ['screencast', '录屏'],
  ['toolbar', '工具栏'], ['sidebar', '侧边栏'], ['dropdown', '下拉菜单'],
  ['checkbox', '复选框'], ['popup', '弹窗'], ['toast', '轻提示'],
  ['thumbnail', '缩略图'], ['fixture', '夹具'], ['runtime', '运行时'],
  ['sdk', '开发工具包'], ['plugin', '插件'], ['extension', '扩展'],
  ['upload', '上传'], ['download', '下载'], ['browser', '浏览器'],
  ['website', '网站'], ['homepage', '主页'], ['desktop', '桌面端'],
  ['icon', '图标'], ['button', '按钮'], ['editor', '编辑器'], ['player', '播放器'],
  ['search-engine', '搜索引擎'], ['search', '搜索'], ['database', '数据库'],
  ['classifier', '分类器'], ['classification', '分类'], ['downloader', '下载器'],
  ['blog', '博客'], ['webpage', '网页'], ['homepage', '主页'],
  ['theme', '主题'], ['skins', '皮肤'], ['skin', '皮肤'],
  ['podcast', '播客'], ['newsletter', '通讯稿'], ['rss', '订阅'],
  ['deadline', '截止时间'], ['invoice', '发票'], ['receipt', '收据'],
  ['datasource', '数据源'], ['dataset', '数据集'], ['timesheet', '工时表'],
  ['playlist', '播放列表'], ['storyboard', '分镜脚本'], ['moodboard', '情绪板'],
  ['wireframe', '线框图'], ['prototype', '原型'], ['mockup', '样机'],
  ['typography', '排版'], ['palette', '色板'], ['gradient', '渐变'],
  ['marquee', '跑马灯'], ['carousel', '轮播'], ['accordion', '手风琴'],
  ['breadcrumb', '面包屑'], ['pagination', '分页'], ['tooltip', '提示框'],
  ['badge', '徽标'], ['pill', '胶囊标签'], ['skeleton', '骨架屏'],
  ['loader', '加载器'], ['spinner', '加载圈'], ['watermark', '水印'],
  ['clipboard', '剪贴板'], ['pasteboard', '剪贴板'], ['barcode', '条形码'],
  ['hologram', '全息图'], ['timeline', '时间线'], ['gantt', '甘特图'],
  ['kanban', '看板'], ['roadmap', '路线图'], ['backlog', '待办池'],
  ['sprint', '冲刺'], ['standup', '站会'], ['retrospective', '复盘会'],
  ['onboarding', '新手引导'], ['changelog', '更新日志'], ['faq', '常见问题'],
  ['whitelist', '白名单'], ['blacklist', '黑名单'], ['firewall', '防火墙'],
  ['runtime', '运行时'], ['startup', '启动'], ['shutdown', '关机'],
  ['sync', '同步'], ['offline', '离线'], ['online', '在线'],
  ['webdriver', '网络驱动'], ['headless', '无头模式'], ['selenium', '自动化测试'],
  ['scraper', '爬虫'], ['parser', '解析器'], ['compiler', '编译器'],
  ['interpreter', '解释器'], ['linter', '静态检查'], ['formatter', '格式化工具'],
  ['minifier', '压缩工具'], ['bundler', '打包工具'], ['transpiler', '转译器'],
  ['polyfill', '兼容垫片'], ['middleware', '中间件'], ['pipeline', '流水线'],
  ['callback', '回调'], ['debounce', '防抖'], ['throttle', '节流'],
  ['websocket', '长连接'], ['webhook', '回调钩子'], ['graphql', '接口查询'],
  ['restful', '接口服务'], ['crud', '增删改查'], ['monorepo', '多包仓库'],
  ['sandbox', '沙盒'], ['container', '容器'], ['docker', '容器化'],
  ['kubernetes', '容器编排'], ['devops', '运维开发'], ['cicd', '持续集成'],
  ['deployment', '部署'], ['rollback', '回滚'], ['migration', '迁移'],
  ['replication', '复制'], ['sharding', '分片'], ['indexing', '索引'],
  ['caching', '缓存'], ['backpressure', '背压'], ['concurrency', '并发'],
  ['multiplayer', '多人联机'], ['leaderboard', '排行榜'], ['achievement', '成就'],
  ['quest', '任务'], ['badge', '徽章'], ['inventory', '背包'],
  ['weapon', '武器'], ['armor', '护甲'], ['spawn', '生成点'],
  ['spell', '法术'], ['buff', '增益'], ['nerf', '削弱'],
  ['cooldown', '冷却'], ['respawn', '重生'], ['levelup', '升级'],
  ['tutorial', '教程'], ['walkthrough', '攻略'],
  // 技术缩写/组合词：技能名高频（ai-seo / html-ppt / nano-pdf 这类短名），
  // ECDICT 语料多为传统英语，这些 bnc=0 缩写进不来，静态补齐纯中文义。
  // ≥3 字母的进通用词典；2 字母（ai/ui/ux/db/js/pdf）受 len>=3 匹配门限制，
  // 必须由 skill-en-zh.ts 手写 SKILL_KEYWORD_ZH 承(见该文件顶部)。
  ['seo', '搜索引擎优化'], ['sem', '搜索营销'], ['ppt', '幻灯片'],
  ['html', '网页'], ['css', '样式表'], ['js', '脚本'],
  ['json', '数据格式'], ['xml', '标记语言'], ['txt', '纯文本'],
  ['csv', '表格数据'], ['sql', '查询语句'], ['db', '数据库'],
  ['url', '链接'], ['api', '接口'], ['www', '万维网'], ['svg', '矢量图'],
  ['ocr', '文字识别'], ['tts', '语音合成'], ['asr', '语音识别'],
  ['nlp', '自然语言处理'], ['cms', '内容管理'], ['vpn', '虚拟专用网络'],
  ['cron', '定时任务'], ['nano', '纳米'], ['pdf', '文档'],
  // —— 2020s 网络热词/互联网新词 ——
  // ECDICT 是传统英语语料：emo 的释义还是「应急措施组织」缩写、gpt/nft/meme 进了词典但词义
  // 偏旧，metaverse/blockchain/bitcoin 这类 2020s 新词排名 0 直接进不来。技能市场是互联网产物，
  // 这里显式覆盖为通用网络语境下的纯中文义（SUPPLEMENT 命中即覆盖 CSV 词义、未命中则补入）。
  ['metaverse', '元宇宙'], ['cryptocurrency', '加密货币'], ['bitcoin', '比特币'],
  ['blockchain', '区块链'], ['ethereum', '以太坊'], ['web3', '去中心化网络'],
  ['douyin', '抖音'], ['tiktok', '短视频'], ['vtuber', '虚拟主播'],
  ['danmaku', '弹幕'], ['chatgpt', '人工智能对话'], ['gpt', '大模型'],
  ['meme', '网络梗'], ['emo', '情绪'], ['nft', '数字藏品'], ['prompt', '提示词'],
  // 中文网络文化词（电子木鱼族/摸鱼/永远的神）：中文字典源永远收不到拼音/生造词，手工补纯中文义。
  ['muyu', '木鱼'], ['woodfish', '木鱼'], ['moyu', '摸鱼'], ['yyds', '永远的神'],
];
entries.sort((a, b) => (a.word < b.word ? -1 : 1));
// 补充词（网络/软件/复数形态纠错）优先级最高，全量收词不受截断影响：
// 已在 entries 里的换成更贴切的义（如 sync→同步、skills→技能），没进的全量直接补入。
for (const [word, zh] of SUPPLEMENT) {
  const hit = entries.find(e => e.word === word);
  if (hit) hit.zh = zh;
  else entries.push({ word, zh });
}
const final = entries.sort((a, b) => (a.word < b.word ? -1 : 1));

// 直接落地「查询即用」的对象字面量：运行时不解析文本、不构建 Map，
// 生成器与运行时不再有两头同步格式的成本。
// 义项偶发自带单引号（如 `'各阶级合作'主义`），需转义以通过在对象字面量中。
const esc = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const body = final.map(e => `  '${e.word}': '${esc(e.zh)}',`).join('\n');
const maxTokenLen = final.reduce((m, e) => Math.max(m, e.word.length), 0);
// 只替换 AUTO-GEN 标记之间的通用词典块，手写区（SKILL_OFFLINE_ZH / SKILL_KEYWORD_ZH）原样保留。
const MARKER_START = '// ==== AUTO-GEN START ====';
const MARKER_END = '// ==== AUTO-GEN END ====';
const block = `${MARKER_START}
export const SKILL_EN_ZH_DICT: Readonly<Record<string, string>> = {
${body}
};
// 词典内最长英语单词长度：切词上限直接取用，无需运行时扫描
export const SKILL_EN_ZH_DICT_MAX_TOKEN_LEN = ${maxTokenLen};
${MARKER_END}`;
let existing = '';
try { existing = readFileSync(OUT, 'utf8'); } catch { /* 不存在则走初始化 */ }
if (!existing.includes(MARKER_START) || !existing.includes(MARKER_END)) {
  throw new Error(`[gen-skill-dict] ${OUT} 缺少 AUTO-GEN 标记，无法安全刷新（手写区不能丢）。请先提交含标记的词典文件。`);
}
// 用正则替换 AUTO-GEN 块：字符串模板会当成字面量（永远不匹配），
// 导致「刷新成功」实际写回旧内容，新词典永远不落盘。
const AUTO_GEN_BLOCK_RE = /\/\/ ==== AUTO-GEN START ====[^]*?\/\/ ==== AUTO-GEN END ====/;
const next = existing.replace(AUTO_GEN_BLOCK_RE, () => block);
writeFileSync(OUT, next);
// 写后立刻读回，验证词条真实落盘（该字典文件大、生成耗时，宁可多读一次确认）
{
  const back = readFileSync(OUT, 'utf8');
  if (!back.includes("'seo': '搜索引擎优化'")) {
    throw new Error('[gen-skill-dict] 写后回读未找到补充词条，疑似替换未落盘，中止');
  }
}
console.error(`已刷新 ${OUT}（自动区词条 ${final.length} 条，最长词长 ${maxTokenLen}，${(Buffer.byteLength(block) / 1024).toFixed(0)}KB，源 CSV ${(csv.length / 1024 / 1024).toFixed(0)}MB）`);