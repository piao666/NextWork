/**
 * 提示词原文。逐字照抄原型，出处写在每个函数上（原型/methods.py、原型/common.py 的函数名和行号）。
 * 改这里的任何一个字，回放验证就会对不上缓存；要改提示词请先确认不需要和原型对照了。
 */
import { cpSlice, pyRepr, pyStr } from "./pyCompat";
import type { Doc } from "./types";

/** methods.SYSTEM（26–27 行）。全量整理和逐篇归位的每次调用都用它当系统提示。 */
export const SYSTEM =
  "你是文档整理助手，帮一个人整理他工作文件夹里的文档。只依据给出的文件名、扩展名、修改时间和正文开头判断，" +
  "不编造。严格按要求只输出 JSON。";

/** common.EXCERPT（42 行）：正文开头取多少字。 */
export const EXCERPT = 2000;

/**
 * 类型词表：原型三组参考答案（资产评估、天问空间、销售文件夹）的文书类型里出现 2 次及以上的，加「其他」（common.build_type_vocab，48–53 行）。
 * 这是 结果/销售文件夹/类型标注.json 里实际用的词表。接入时建议由调用方按自己的场景传词表。
 */
export const DEFAULT_TYPE_VOCAB = [
  "技术方案", "会议纪要", "报价单", "手册", "制度", "合同", "周报", "拜访记录", "测算表", "说明",
  "需求", "需求纪要", "复盘", "报告", "方案", "日程", "清单", "调研笔记", "随手记", "其他",
];

const p2 = (n: number) => String(n).padStart(2, "0");

/** strftime("%Y-%m-%d")，本地时区。 */
export function dateStr(t: Date): string {
  return `${String(t.getFullYear()).padStart(4, "0")}-${p2(t.getMonth() + 1)}-${p2(t.getDate())}`;
}

/** common.Doc.mtime_str（75–79 行）：时、分都是 0 时只写日期。 */
export function mtimeStr(t: Date): string {
  if (t.getHours() === 0 && t.getMinutes() === 0) return dateStr(t);
  return `${dateStr(t)} ${p2(t.getHours())}:${p2(t.getMinutes())}`;
}

/** methods.emb_text（31–33 行）：拼给向量模型的文本。 */
export function embText(d: Doc): string {
  return `文件名：${d.name}\n正文开头：${d.text}`;
}

/** common.doc_brief（311–314 行）。 */
export function docBrief(d: Doc, n: number = EXCERPT): string {
  const head = `文件名：${d.name}\n扩展名：${d.ext}\n修改时间：${mtimeStr(d.mtime)}`;
  const body = cpSlice(d.text, n).replaceAll("\n", " ");
  return `${head}\n正文开头：${body}`;
}

/** methods.doc_list（36–39 行）。ids 不传时编号 0、1、2…；n 是正文开头字数，不传是 2000。 */
export function docList(docs: Doc[], ids?: number[], n?: number): string {
  const k = ids ? Math.min(ids.length, docs.length) : docs.length;
  const parts: string[] = [];
  for (let j = 0; j < k; j++) parts.push(`[${ids ? ids[j] : j}] ` + docBrief(docs[j], n ?? EXCERPT));
  return parts.join("\n\n");
}

/** methods.m1_step2（110–111 行）：聚类后每组一块。k 从 1 开始，ids 是组内文档的全局编号。 */
export function clusterBlock(k: number, docs: Doc[], ids: number[], n?: number): string {
  return `=== 第 ${k} 组（${ids.length} 篇）===\n` + docList(docs, ids, n);
}

/** methods.m1_step2（113–120 行）：模型给每组命名、写说明、拆分或合并。tag m1_refine。 */
export function refinePrompt(blocks: string[]): string {
  return (
    "下面是一个人工作文件夹里的文档，已经按向量相似度做了层次聚类，分成若干组。每组应当对应一件事" +
    "（一个项目、一个产品版本、一场活动、一个研究专题等）。请：\n" +
    "1. 为每组起一个目录名，像人平时建文件夹那样具体到这件事，并写一句说明这组放的是什么；\n" +
    "2. 判断每组是否需要拆分（一组里混了不同的事）、几组之间是否需要合并（其实是同一件事），需要就调整。\n" +
    "输出调整后的目录，每篇文档在且只在一个目录里出现。\n\n" + blocks.join("\n\n") +
    '\n\n输出 JSON：{"目录": [{"名称": "目录名", "说明": "一句话", "文档": [编号, ...], ' +
    '"调整": "保持 / 拆自第几组 / 合并第几组和第几组"}]}'
  );
}

/** methods._subdivide（95–98 行）：超过 10 篇的事划子事。part 已按修改时间排好。tag m1_sub。 */
export function subdividePrompt(name: unknown, desc: unknown, part: Doc[], n?: number): string {
  return (
    `目录「${pyStr(name)}」（${pyStr(desc)}）里有 ${part.length} 篇文档，超过 10 篇。` +
    "请在这件事下面再划分子事（例如不同阶段、不同子项目），每个子事起个名字。\n\n文档：\n" + docList(part, undefined, n) +
    '\n\n输出 JSON：{"目录": [{"名称": "子事名", "文档": [编号, ...]}]}，每篇只出现一次。'
  );
}

/** methods.m1_top_level（142–146 行）：把事归成一级类目。tag m1_top。 */
export function topLevelPrompt(events: Array<{ name: unknown; desc: unknown }>): string {
  const lines = events.map((e, i) => `[${i}] ${pyStr(e.name)}：${pyStr(e.desc)}`);
  return (
    "下面是一个人工作文件夹里已经按「事」整理好的目录，每个目录对应一件事，给出目录名和一句说明。" +
    "请在这些目录上面再建一层一级类目，像人平时建文件夹那样把相关的事归到一起，并给每个类目起名。类目个数不预设。\n\n" +
    lines.join("\n") +
    '\n\n输出 JSON：{"类目": [{"名称": "类目名", "事": [编号, ...]}]}，每件事在且只在一个类目里出现。'
  );
}

/** methods.tag_types（60–64 行）：每批文档选一个类型。tag types。 */
export function typesPrompt(part: Doc[], vocab: string[]): string {
  return (
    "为下面每篇文档选一个文书类型。文书类型指这份文件是什么文书，不是 Word、Excel 这种文件格式。" +
    `只能从这个类型词表里选一个，原样写出，不要改写：${vocab.join("、")}` +
    (vocab.includes("其他") ? "。词表里都不合适时选「其他」" : "") + "\n\n文档：\n" + docList(part) +
    '\n\n输出 JSON 数组，每篇一条：[{"id": 编号, "类型": "词表里的一个", "理由": "一句话"}]'
  );
}

/** methods.place_b（387 行）：给模型看的一个目录。 */
export function placeBLine(i: number, name: unknown, desc: unknown, count: number, span: string, shown: number, files: string): string {
  return `${i}. 目录「${pyStr(name)}」：${pyStr(desc)} 共 ${count} 篇，修改时间 ${span}；文件（最近的 ${shown} 篇）：${files}`;
}

/** methods.place_b（388–393 行）：逐篇归位改法 B。tag place_b。 */
export function placeBPrompt(doc: Doc, lines: string[], nCands: number, nAll: number): string {
  return (
    "工作文件夹里新出现了一篇文档，要放进已有目录，或者新建目录。" +
    (nCands === nAll ? `下面是现有的全部 ${nCands} 个目录。` : `现有 ${nAll} 个目录，下面是和它向量相似度最接近的 ${nCands} 个。`) +
    "\n\n新文档：\n" + docBrief(doc) + "\n\n目录：\n" + lines.join("\n") +
    "\n\n如果它和某个目录是同一件事，选那个目录的编号；如果和这些目录都不是同一件事，选 0 表示新建，并给新目录起名。给出理由。" +
    '\n\n输出 JSON：{"选择": 编号或0, "新目录名": "选0时填", "理由": "一句话"}'
  );
}

/** common.chat_json（456 行）：解析或检查失败后在原提示词后面加的提醒。errText 是 Python 的 str(e)，attempt 从 0 开始。 */
export function retrySuffix(errText: string, attempt: number): string {
  return `\n\n（上一次输出有问题：${cpSlice(errText, 200)}。请严格只输出符合要求的 JSON。第 ${attempt + 1} 次重试）`;
}

// ---------------------------------------------------------------- 检查函数的报错原文（会拼进重试提示词）
/** methods._check_ids（49–50 行）。 */
export function checkIdsMessage(missing: number[], dup: number[]): string {
  return `每篇文档要在且只在一个目录里出现：缺 ${pyRepr(missing.slice(0, 10))}，重复 ${pyRepr(dup.slice(0, 10))}`;
}

/** methods.tag_types check（68、71 行）。 */
export const typesIdMessage = (n: number): string => `应有 id 0 到 ${n - 1} 各一条`;
export const typesBadMessage = (bad: unknown[]): string => `这些类型不在词表里：${pyRepr(bad)}`;

/** methods.m1_top_level check（151 行）。 */
export const topMissingMessage = (missing: number[]): string =>
  `每件事要在且只在一个类目里出现：缺 ${pyRepr(missing.slice(0, 10))}`;

/** methods.place_b check（397 行）。 */
export const PLACE_B_RANGE_MESSAGE = "选择超出范围";

/** common.parse_json（432 行）。 */
export const NO_JSON_PREFIX = "模型输出里没有 JSON：";

/** methods.refused（413 行）：拒答时记的理由。 */
export const REFUSED = "拒答";
export const REFUSED_REASON_PREFIX = "模型三次都没给出选择，最后一次回的是：";

/** onestep.py split_prompt：复核一件大事，是否能沿同一维度拆成数件独立的事。 */
export function splitPrompt(category: string, event: { name: string; desc: string }, docs: Doc[]): string {
  return (
    '请复核已经归在同一个一级类目下的一件事。只看这件事及其文档，判断它应该拆开还是保持原样。\n\n' +
    '拆：有清楚的证据表明，文档沿同一个维度分成几件各自独立的事，例如不同期次或届次、地区、年份、产品或版本、客户或项目。' +
    '每件新事给出具体名称和一句说明，至少包含 2 篇文档。无法归入任何一件新事的文档放入「保留」，程序会让它们继续使用原事的名称和说明。' +
    '「保留」有文档时算作一件事，拆后合计必须至少有 2 件事。\n' +
    '不拆：文档属于同一件事，或证据不足以确认一个清楚的拆分维度。篇数多不是拆的理由。不要按通知、纪要、报告等文档形式拆，不要拆成一篇一件。\n\n' +
    '只输出 JSON。拆时填写「新事」和「保留」，没有保留文档则填空数组。每个输入文档编号必须在这两个字段合起来恰好出现一次，不能新增编号。\n' +
    '拆的格式：{"决定": "拆", "新事": [{"名称": "事名", "说明": "一句话", "文档": [编号, ...]}], "保留": [编号, ...]}\n' +
    '不拆的格式：{"决定": "不拆"}\n\n待复核的事：\n' +
    JSON.stringify({ 一级类目名称: category, 事名称: event.name, 事说明: event.desc }) +
    '\n\n文档：\n' + docList(docs)
  );
}
