/**
 * 全量整理：照原型做法一（向量聚类）加一级类目和类型。
 *   1. 规整、排序文档（common.load_docs 240–242 行：按（修改时间，文件名）排序，编号就是下标）
 *   2. 算向量（methods.emb_text + common.embed，按行归一化）
 *   3. 层次聚类按阈值切候选组（methods.cluster_labels，默认 0.34 余弦距离）
 *   4. 模型给每组命名、写一句说明、拆分或合并成「事」（methods.m1_step2，103–130 行）
 *   5. 超过 10 篇的事再调模型划子事（methods._subdivide，87–100 行）
 *   6. 模型把事归成一级类目，单篇的事直接放在类目下（methods.m1_top_level，133–168 行）
 *   7. 每 15 篇一次调模型打类型标签（methods.tag_types，55–75 行）
 * 原型是顺序调用的。这里第 5 步的各个事、第 7 步的各批互不依赖，有上限地并发（默认 4），结果按原来的顺序放回，输出和顺序跑一样。
 */
import { clusterLabels, normalizeRow } from "./cluster";
import { type ChatClient, chatJson, DEFAULT_CONCURRENCY, type EmbedClient, mapLimit } from "./llm";
import {
  checkIdsMessage, clusterBlock, DEFAULT_TYPE_VOCAB, embText, EXCERPT, refinePrompt, subdividePrompt, SYSTEM,
  topLevelPrompt, topMissingMessage, typesBadMessage, typesIdMessage, typesPrompt,
} from "./prompts";
import { cpCompare, cpSlice, getItem, getOr, pyInt, pyIter, pyStem, pySuffix, pyTruthy, valueError } from "./pyCompat";
import type { Category, Doc, DocInput, DocResult, EventDir, OrganizeResult, SubEvent } from "./types";

export interface MaxTokens {
  /** 第 2 步首次整理（m1_refine）。 */
  refine: number;
  /** 划子事（m1_sub）。 */
  sub: number;
  /** 一级类目（m1_top）。 */
  top: number;
  /** 类型（types）。 */
  types: number;
}

/** 原型默认 16000（common.MAX_TOKENS）。天问团队空间 230 篇时第 2 步和划子事用 32000（run.py BIG_MAX_TOKENS）。 */
export const DEFAULT_CLUSTER_DISTANCE = 0.34;

export const DEFAULT_MAX_TOKENS: MaxTokens = { refine: 16000, sub: 16000, top: 16000, types: 16000 };

export interface OrganizeOptions {
  chat: ChatClient;
  embed: EmbedClient;
  /** 聚类阈值（余弦距离），原型在 33 篇上选定 0.34。 */
  threshold?: number;
  /** 类型词表，默认是原型三组合用的 20 个。 */
  typeVocab?: string[];
  /** 类型每批几篇，默认 15。 */
  typeBatch?: number;
  /** 一件事超过几篇再划子事，默认 10（提示词里写死了「超过 10 篇」，改这个值不会改提示词，和原型一样）。 */
  subLimit?: number;
  /** 第 2 步和划子事给模型的正文开头字数，默认 2000（原型只有提示词超长的组才会减）。 */
  excerpt?: number;
  maxTokens?: Partial<MaxTokens>;
  /** 跳过类型这一步。 */
  skipTypes?: boolean;
  /** 每一步开始时回调，便于在客户端里显示进度。 */
  onStep?: (step: string, detail?: string) => void;
  /** 能数的步骤（embed、m1_sub、types）每做完一份回调一次：已完成几份、一共几份。 */
  onProgress?: ProgressFn;
  /** 互不依赖的模型调用最多同时几个，默认 4；1 就是顺序跑。 */
  concurrency?: number;
  /** 取消：两次模型调用之间检查，正在等的请求也会停；取消后抛 signal.reason。 */
  signal?: AbortSignal;
}

export type ProgressFn = (step: string, done: number, total: number) => void;

// ---------------------------------------------------------------- 第 1、2 步：规整、向量
/** 规整并排序：扩展名、去扩展名的文件名、正文截到 2000 字；按（修改时间，文件名）排序。文件名重复时报错（原型按文件名索引，重名会互相覆盖）。 */
export function prepareDocs(inputs: DocInput[]): Doc[] {
  const seen = new Set<string>();
  for (const d of inputs) {
    if (seen.has(d.name)) throw new Error(`文件名重复：${d.name}（原型按文件名索引，重名的文档要先改名或带上路径）`);
    seen.add(d.name);
  }
  const docs: Doc[] = inputs.map((d) => ({
    name: d.name,
    stem: pyStem(d.name),
    ext: d.ext ?? pySuffix(d.name).toLowerCase().replace(/^\.+/, ""),
    mtime: d.mtime,
    text: cpSlice(d.text, EXCERPT),
  }));
  docs.sort((a, b) => a.mtime.getTime() - b.mtime.getTime() || cpCompare(a.name, b.name));
  return docs;
}

/** 算向量并按行归一化（common.embed）。返回按文件名查的 Map。 */
export async function embedDocs(
  docs: Doc[], embed: EmbedClient, o: { signal?: AbortSignal; onProgress?: ProgressFn } = {},
): Promise<Map<string, Float64Array>> {
  const onProgress = o.onProgress;
  const raw = await embed.embed(docs.map(embText), {
    signal: o.signal, onProgress: onProgress ? (done, total) => onProgress("embed", done, total) : undefined,
  });
  const out = new Map<string, Float64Array>();
  docs.forEach((d, i) => out.set(d.name, normalizeRow(raw[i])));
  return out;
}

// ---------------------------------------------------------------- 检查函数（报错原文要和 Python 一致）
/** methods._check_ids（42–51 行）。 */
function checkIds(n: number, key = "文档") {
  return (obj: unknown) => {
    const ids: number[] = [];
    for (const x of pyIter(getItem(obj, "目录"))) {
      const part = pyIter(getItem(x, key)).map(pyInt);
      ids.push(...part);
    }
    const sorted = [...ids].sort((a, b) => a - b);
    if (sorted.length === n && sorted.every((v, i) => v === i)) return;
    const set = new Set(ids);
    const missing: number[] = [];
    for (let i = 0; i < n; i++) if (!set.has(i)) missing.push(i);
    const counter = new Map<number, number>();
    for (const i of ids) counter.set(i, (counter.get(i) ?? 0) + 1);
    const dup = [...counter].filter(([, k]) => k > 1).map(([i]) => i);
    throw valueError(checkIdsMessage(missing, dup));
  };
}

function stableSortBy<T>(arr: T[], cmp: (a: T, b: T) => number): T[] {
  return arr.map((v, i) => [v, i] as const).sort((a, b) => cmp(a[0], b[0]) || a[1] - b[1]).map(([v]) => v);
}

// ---------------------------------------------------------------- 第 3–5 步：聚类、命名、划子事
export interface RefineOptions {
  chat: ChatClient;
  threshold: number;
  excerpt?: number;
  subLimit?: number;
  maxTokens: Pick<MaxTokens, "refine" | "sub">;
  onStep?: (step: string, detail?: string) => void;
  onProgress?: ProgressFn;
  /** 划子事的各个事最多同时问几个，默认 4。 */
  concurrency?: number;
  signal?: AbortSignal;
}

/**
 * 原型 methods.m1_step2：聚类、模型调整成事、超过 10 篇的划子事。docs 要已经排好序，vectors 是归一化后的向量。
 * 返回事目录和每篇的聚类标签。
 */
export async function refineEvents(docs: Doc[], vectors: Map<string, Float64Array>, o: RefineOptions): Promise<{ events: EventDir[]; labels: number[] }> {
  const E = docs.map((d) => vectors.get(d.name)!);
  const labels = clusterLabels(E, o.threshold);
  const groups = new Map<number, number[]>();
  labels.forEach((l, i) => {
    if (!groups.has(l)) groups.set(l, []);
    groups.get(l)!.push(i);
  });
  const ordered = [...groups.values()].sort((a, b) => a[0] - b[0]); // 按组内最小编号（组内编号本来就升序）
  const blocks = ordered.map((idx, k) => clusterBlock(k + 1, idx.map((i) => docs[i]), idx, o.excerpt));
  o.onStep?.("m1_refine", `${docs.length} 篇，${ordered.length} 组`);
  const obj = await chatJson({
    chat: o.chat, prompt: refinePrompt(blocks), system: SYSTEM, tag: "m1_refine", maxTokens: o.maxTokens.refine,
    check: checkIds(docs.length), signal: o.signal,
  });
  const events: EventDir[] = pyIter(getItem(obj, "目录")).map((x, k) => ({
    id: `C${k + 1}`,
    name: getOr(x, "名称", "") as string,
    desc: getOr(x, "说明", "") as string,
    adjust: getOr(x, "调整", "") as string,
    files: pyIter(getItem(x, "文档")).map((i) => docs[pyInt(i)].name),
    sub: null as SubEvent[] | null,
  }));
  await subdivide(docs, events, o);
  return { events, labels };
}

/** methods._subdivide（87–100 行）。各个事互不依赖，并发问；每个事的结果只写回它自己。 */
async function subdivide(docs: Doc[], events: EventDir[], o: RefineOptions): Promise<void> {
  const byName = new Map(docs.map((d) => [d.name, d]));
  const limit = o.subLimit ?? 10;
  const big = events.filter((ev) => ev.files.length > limit);
  if (big.length === 0) return;
  o.onStep?.("m1_sub", `${big.length} 个事`);
  o.onProgress?.("m1_sub", 0, big.length);
  let done = 0;
  await mapLimit(big, o.concurrency ?? DEFAULT_CONCURRENCY, async (ev) => {
    const part = stableSortBy(ev.files.map((n) => byName.get(n)!), (a, b) => a.mtime.getTime() - b.mtime.getTime());
    const obj = await chatJson({
      chat: o.chat, prompt: subdividePrompt(ev.name, ev.desc, part, o.excerpt), system: SYSTEM, tag: "m1_sub",
      maxTokens: o.maxTokens.sub, check: checkIds(part.length), signal: o.signal,
    });
    // 原型是 {名称: [文件...]} 的字典：子事重名时后面的覆盖前面的，位置留在第一次出现处
    const sub = new Map<unknown, string[]>();
    for (const x of pyIter(getItem(obj, "目录"))) {
      sub.set(getItem(x, "名称"), pyIter(getItem(x, "文档")).map((i) => part[pyInt(i)].name));
    }
    ev.sub = [...sub].map(([name, files]): SubEvent => ({ name: name as string, files }));
    done++;
    o.onProgress?.("m1_sub", done, big.length);
  }, o.signal);
}

// ---------------------------------------------------------------- 第 6 步：一级类目
/** methods.m1_top_level（133–168 行）。返回两层目录树和每篇所在类目的序号。 */
export async function buildCategories(
  docs: Doc[], events: EventDir[],
  o: { chat: ChatClient; maxTokens: number; onStep?: (s: string, d?: string) => void; signal?: AbortSignal },
): Promise<{ categories: Category[]; top: Map<string, number> }> {
  const order = new Map(docs.map((d) => [d.name, d]));
  const byMtimeName = (a: string, b: string) => {
    const da = order.get(a)!;
    const db = order.get(b)!;
    return da.mtime.getTime() - db.mtime.getTime() || cpCompare(a, b);
  };
  o.onStep?.("m1_top", `${events.length} 个事目录`);
  const check = (obj: unknown) => {
    const ids: number[] = [];
    for (const x of pyIter(getItem(obj, "类目"))) for (const i of pyIter(getItem(x, "事"))) ids.push(pyInt(i));
    const sorted = [...ids].sort((a, b) => a - b);
    if (sorted.length === events.length && sorted.every((v, i) => v === i)) return;
    const set = new Set(ids);
    const missing: number[] = [];
    for (let i = 0; i < events.length; i++) if (!set.has(i)) missing.push(i);
    throw valueError(topMissingMessage(missing));
  };
  const obj = await chatJson({ chat: o.chat, prompt: topLevelPrompt(events), system: SYSTEM, tag: "m1_top", maxTokens: o.maxTokens, check, signal: o.signal });
  const categories: Category[] = [];
  const top = new Map<string, number>();
  pyIter(getItem(obj, "类目")).forEach((x, k) => {
    if (!pyTruthy(getItem(x, "事"))) return;
    const node: Category = { name: getItem(x, "名称") as string, index: k, events: [], directFiles: [] };
    for (const i of pyIter(getItem(x, "事"))) {
      const ev = events[pyInt(i)];
      const files = [...ev.files].sort(byMtimeName);
      if (files.length === 1) node.directFiles.push(...files);
      else node.events.push({ id: ev.id, name: ev.name, desc: ev.desc, files });
      for (const f of files) top.set(f, k);
    }
    categories.push(node);
  });
  return { categories, top };
}

// ---------------------------------------------------------------- 第 7 步：类型
/**
 * methods.tag_types（55–75 行）。docs 按排好的顺序每 batch 篇一次。返回 文件名 → [类型, 理由]。
 * 各批互不依赖，并发问；每批的结果先存着，最后按批的顺序、批内按模型输出的顺序写进 Map，和顺序跑的插入顺序一样。
 */
export async function tagTypes(
  docs: Doc[], vocab: string[],
  o: {
    chat: ChatClient; maxTokens: number; batch?: number; onStep?: (s: string, d?: string) => void; onProgress?: ProgressFn;
    concurrency?: number; signal?: AbortSignal;
  },
): Promise<Map<string, [string, string]>> {
  const out = new Map<string, [string, string]>();
  const batch = o.batch ?? 15;
  const parts: Doc[][] = [];
  for (let s = 0; s < docs.length; s += batch) parts.push(docs.slice(s, s + batch));
  if (parts.length === 0) return out;
  o.onStep?.("types", `${docs.length} 篇，${parts.length} 批`);
  o.onProgress?.("types", 0, parts.length);
  let done = 0;
  const perBatch = await mapLimit(parts, o.concurrency ?? DEFAULT_CONCURRENCY, async (part) => {
    const n = part.length;
    const check = (obj: unknown) => {
      const ids = pyIter(obj).map((x) => pyInt(getItem(x, "id"))).sort((a, b) => a - b);
      if (!(ids.length === n && ids.every((v, i) => v === i))) throw valueError(typesIdMessage(n));
      const bad = pyIter(obj).map((x) => getItem(x, "类型")).filter((t) => !vocab.includes(t as string));
      if (bad.length) throw valueError(typesBadMessage(bad));
    };
    const obj = await chatJson({
      chat: o.chat, prompt: typesPrompt(part, vocab), system: SYSTEM, tag: "types", maxTokens: o.maxTokens, check, signal: o.signal,
    });
    const rows = pyIter(obj).map((x): [string, [string, string]] => (
      [part[pyInt(getItem(x, "id"))].name, [getItem(x, "类型") as string, getOr(x, "理由", "") as string]]
    ));
    done++;
    o.onProgress?.("types", done, parts.length);
    return rows;
  }, o.signal);
  for (const rows of perBatch) for (const [name, v] of rows) out.set(name, v);
  return out;
}

// ---------------------------------------------------------------- 一次跑完
/** 全量整理。输入一批文档，输出两层目录树、每个事目录的名称和一句说明、每篇所属目录、类型、理由。 */
export async function organize(inputs: DocInput[], o: OrganizeOptions): Promise<OrganizeResult> {
  const mt: MaxTokens = { ...DEFAULT_MAX_TOKENS, ...(o.maxTokens ?? {}) };
  const docs = prepareDocs(inputs);
  const { signal, onStep, onProgress, concurrency } = o;
  onStep?.("embed", `${docs.length} 篇`);
  const vectors = await embedDocs(docs, o.embed, { signal, onProgress });
  const { events, labels } = await refineEvents(docs, vectors, {
    chat: o.chat, threshold: o.threshold ?? DEFAULT_CLUSTER_DISTANCE, excerpt: o.excerpt, subLimit: o.subLimit, maxTokens: mt, onStep, onProgress,
    concurrency, signal,
  });
  const { categories, top } = await buildCategories(docs, events, { chat: o.chat, maxTokens: mt.top, onStep, signal });
  const types = o.skipTypes
    ? new Map<string, [string, string]>()
    : await tagTypes(docs, o.typeVocab ?? DEFAULT_TYPE_VOCAB, {
      chat: o.chat, maxTokens: mt.types, batch: o.typeBatch, onStep, onProgress, concurrency, signal,
    });

  const evOf = new Map<string, EventDir>();
  for (const ev of events) for (const f of ev.files) evOf.set(f, ev);
  const catByIndex = new Map(categories.map((c) => [c.index, c]));
  const perDoc: DocResult[] = docs.map((d) => {
    const ev = evOf.get(d.name)!;
    const cat = catByIndex.get(top.get(d.name)!)!;
    const sub = (ev.sub ?? []).find((s) => s.files.includes(d.name));
    const [type, typeReason] = types.get(d.name) ?? ["", ""];
    return {
      name: d.name, mtime: d.mtime, category: cat.name, categoryIndex: cat.index, eventId: ev.id, eventName: ev.name,
      subName: sub ? (sub.name as string) : "", direct: cat.directFiles.includes(d.name), type, typeReason,
    };
  });
  return { docs, vectors, clusterLabels: labels, events, categories, perDoc };
}
