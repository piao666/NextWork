/**
 * 逐篇归位改法 B：照原型 methods.place_b（379–401 行）、methods.run_incremental_b（416–456 行）、
 * methods.refused（407–413 行）和 evaluate.gate_b（91–96 行）。
 *
 * 一篇新文档进来：
 *   1. 算它和每个目录的相似度：目录内文档向量取平均、归一化，再和新文档向量点积（run_incremental_b 424–430 行），按相似度降序稳定排序。
 *   2. 目录不超过 40 个时全部交给模型，超过时取相似度前 10；每个目录给名称、一句说明、篇数、修改时间范围、最近修改的 5 个文件名。
 *   3. 模型选一个目录或选 0 新建（并起名），写理由。三次都解析不出 JSON 记为「拒答」。
 *   4. 自动处理：模型选的目录在相似度前 R 名之内且相似度 ≥ 归位阈值 → 自动归入；判断新建且和所有目录相似度都 < 新建阈值 → 自动新建；
 *      其余（含拒答）进「待整理」。阈值默认 R = 5、0.55、0.7（结果表.md「第 3 步改法 B」在 33 篇上选出的值）。
 */
import { type ChatClient,chatJson, ChatJsonError } from "./llm";
import { dateStr, PLACE_B_RANGE_MESSAGE, placeBLine, placeBPrompt, REFUSED, REFUSED_REASON_PREFIX, SYSTEM } from "./prompts";
import { cpSlice, getItem, getOr, pyInt, pyStr, pyTruthy, valueError } from "./pyCompat";
import { type Doc, type GateB, type PlaceAction, type PlaceDecision, type PlaceDir, PlaceOutcome } from "./types";

export const DEFAULT_GATE_B: GateB = { R: 5, tPlace: 0.55, tNew: 0.7 };

export interface PlaceOptions {
  chat: ChatClient;
  /** 输出上限，原型 B 用 16000。 */
  maxTokens?: number;
  /** 目录不超过这个数时全部给模型，默认 40（B_ALL_MAX）。 */
  allMax?: number;
  /** 超过时取相似度前几，默认 10（B_TOPK）。 */
  topK?: number;
  /** 每个目录列几个最近的文件名，默认 5（B_FILES）。 */
  filesShown?: number;
  gate?: GateB;
  /** 取消：抛 signal.reason。 */
  signal?: AbortSignal;
}

/** 新文档和每个目录的相似度，降序（相同时保持目录原来的先后）。没有文件的目录跳过（原型遇到空目录会出错）。 */
export function dirSimilarities(vec: Float64Array, dirs: PlaceDir[], vecOf: (name: string) => Float64Array): Array<{ id: string; sim: number }> {
  const sims: Array<{ id: string; sim: number }> = [];
  for (const d of dirs) {
    if (d.files.length === 0) continue;
    const c = new Float64Array(vec.length);
    for (const f of d.files) {
      const v = vecOf(f);
      if (v.length !== c.length || !v.every(Number.isFinite)) continue;
      for (let i = 0; i < c.length; i++) c[i] += v[i];
    }
    for (let i = 0; i < c.length; i++) c[i] = c[i] / d.files.length;
    let sq = 0;
    for (let i = 0; i < c.length; i++) sq += c[i] * c[i];
    const norm = Math.sqrt(sq);
    if (!Number.isFinite(norm) || norm === 0) continue;
    let s = 0;
    for (let i = 0; i < c.length; i++) s += vec[i] * (c[i] / norm);
    if (Number.isFinite(s)) sims.push({ id: d.id, sim: s });
  }
  return sims.map((x, i) => [x, i] as const).sort((a, b) => b[0].sim - a[0].sim || a[1] - b[1]).map(([x]) => x);
}

/** evaluate.gate_b：自动处理的判断。 */
export function gateB(modelChoice: string, rank: number | null, similarity: number | null, topSimilarity: number, g: GateB = DEFAULT_GATE_B): PlaceAction {
  if (modelChoice === REFUSED) return PlaceOutcome.NeedsReview;
  if (modelChoice === "新建") return topSimilarity < g.tNew ? PlaceOutcome.AutoCreate : PlaceOutcome.NeedsReview;
  return rank !== null && similarity !== null && rank <= g.R && similarity >= g.tPlace ? PlaceOutcome.AutoPlace : PlaceOutcome.NeedsReview;
}

/**
 * 对一篇新文档做一次归位判断（不改 dirs）。
 * vecOf：按文件名取归一化后的向量（目录里的文档和新文档都要有）；mtimeOf：按文件名取修改时间（目录里的文档要有）。
 */
export async function placeOne(
  doc: Doc, dirs: PlaceDir[], vecOf: (name: string) => Float64Array, mtimeOf: (name: string) => Date, o: PlaceOptions,
): Promise<PlaceDecision> {
  const allMax = o.allMax ?? 40;
  const topK = o.topK ?? 10;
  const nFiles = o.filesShown ?? 5;
  const byId = new Map(dirs.map((d) => [d.id, d]));
  const sims = dirSimilarities(vecOf(doc.name), dirs, vecOf);
  const cands = sims.length <= allMax ? sims : sims.slice(0, topK);
  const lines = cands.map((c, i) => {
    const d = byId.get(c.id)!;
    const mem = d.files.map((f, j) => [f, j] as const)
      .sort((a, b) => mtimeOf(a[0]).getTime() - mtimeOf(b[0]).getTime() || a[1] - b[1]).map(([f]) => f);
    const span = `${dateStr(mtimeOf(mem[0]))} 到 ${dateStr(mtimeOf(mem[mem.length - 1]))}`;
    const files = mem.slice(-nFiles).reverse().join("、");
    return placeBLine(i + 1, d.name, d.desc, mem.length, span, Math.min(mem.length, nFiles), files);
  });
  const check = (obj: unknown) => {
    const k = pyInt(getItem(obj, "选择"));
    if (!(k >= 0 && k <= cands.length)) throw valueError(PLACE_B_RANGE_MESSAGE);
  };

  let modelChoice: string;
  let targetId: string | null = null;
  let newNameRaw: unknown = "";
  let reason: string;
  try {
    const obj = await chatJson({
      chat: o.chat, prompt: placeBPrompt(doc, lines, cands.length, sims.length), system: SYSTEM, tag: "place_b",
      maxTokens: o.maxTokens ?? 16000, check, signal: o.signal,
    });
    const k = pyInt(getItem(obj, "选择"));
    targetId = k === 0 ? null : cands[k - 1].id;
    modelChoice = targetId ?? "新建";
    newNameRaw = getOr(obj, "新目录名", "");
    reason = getOr(obj, "理由", "") as string;
  } catch (e) {
    // methods.refused：三次都没给出 JSON 记为拒答；别的错误（网络、回放没命中、其他解析错误）照常往外抛
    if (!(e instanceof ChatJsonError) || !e.message.includes("没有 JSON")) throw e;
    modelChoice = REFUSED;
    const parts = e.message.split("没有 JSON：");
    reason = REFUSED_REASON_PREFIX + cpSlice(parts[parts.length - 1], 60);
  }

  const rankIdx = targetId === null ? -1 : sims.findIndex((s) => s.id === targetId);
  const rank = rankIdx >= 0 ? rankIdx + 1 : null;
  const similarity = rankIdx >= 0 ? sims[rankIdx].sim : null;
  const topSimilarity = sims.length ? sims[0].sim : -Infinity;
  const isNew = modelChoice === "新建";
  return {
    name: doc.name,
    action: gateB(modelChoice, rank, similarity, topSimilarity, o.gate ?? DEFAULT_GATE_B),
    modelChoice,
    targetId,
    targetName: targetId !== null ? byId.get(targetId)!.name : (newNameRaw as string),
    newDirName: isNew ? (pyTruthy(newNameRaw) ? (newNameRaw as string) : `新目录（${doc.stem}）`) : "",
    reason,
    rank,
    similarity,
    topSimilarity,
    secondSimilarity: sims.length > 1 ? sims[1].sim : -1.0,
    topDirId: sims.length ? sims[0].id : null,
    candidates: cands.map((c) => ({ id: c.id, name: byId.get(c.id)!.name, similarity: c.sim })),
    dirCount: sims.length,
  };
}

/**
 * 全量整理的事目录 → 逐篇归位用的目录。原型 B 用的是第 2 步的事目录（不是一级类目），
 * 只有 1 篇、在目录树里直接放在类目下的事也照样算一个目录。
 */
export function eventsToPlaceDirs(events: Array<{ id: string; name: string; desc: string; files: string[] }>): PlaceDir[] {
  return events.map((e) => ({ id: e.id, name: e.name, desc: e.desc, files: [...e.files] }));
}

/** 按归位结果改目录：归入就加进那个目录，新建就加一个新目录（编号由调用方给），拒答不动。返回新建的目录或 null。 */
export function applyDecision(dirs: PlaceDir[], dec: PlaceDecision, newId: string): PlaceDir | null {
  if (dec.modelChoice === REFUSED) return null;
  if (dec.targetId !== null) {
    dirs.find((d) => d.id === dec.targetId)!.files.push(dec.name);
    return null;
  }
  const nd: PlaceDir = { id: newId, name: dec.newDirName, desc: "", files: [dec.name] };
  dirs.push(nd);
  return nd;
}

export interface SequenceRecord extends PlaceDecision {
  /** 判断这一篇时各目录的文件（原型记录里的「当时目录」）。只在 recordState 为真时有。 */
  state?: Record<string, string[]>;
}

/**
 * 照原型 run_incremental_b：按顺序逐篇判断，每篇都按模型自己的选择放进目录或新建（不管是否过了自动处理的阈值），
 * 新目录编号 N1、N2…，拒答的不放。用于复现原型的结果；客户端里待整理的文档要不要先放进去，由调用方决定。
 */
export async function placeSequence(
  baseDirs: PlaceDir[], newDocs: Doc[], vecOf: (name: string) => Float64Array, mtimeOf: (name: string) => Date,
  o: PlaceOptions & { recordState?: boolean },
): Promise<{ records: SequenceRecord[]; dirs: PlaceDir[] }> {
  const dirs = baseDirs.map((d) => ({ ...d, files: [...d.files] }));
  const records: SequenceRecord[] = [];
  let newI = 0;
  for (const d of newDocs) {
    const state = o.recordState ? Object.fromEntries(dirs.map((x) => [x.id, [...x.files]])) : undefined;
    const dec = await placeOne(d, dirs, vecOf, mtimeOf, o);
    records.push(state ? { ...dec, state } : dec);
    if (dec.modelChoice === "新建") newI++;
    applyDecision(dirs, dec, `N${newI}`);
  }
  return { records, dirs };
}

/** 方便调试：把一条结果写成一句话。 */
export function describeDecision(r: PlaceDecision): string {
  const sim = r.similarity === null ? "—" : r.similarity.toFixed(3);
  const target = r.targetId ? `${r.targetId}「${pyStr(r.targetName)}」` : r.modelChoice === "新建" ? `新建「${pyStr(r.newDirName)}」` : r.modelChoice;
  return `${r.name}：${r.action}，${target}，名次 ${r.rank ?? "—"}，相似度 ${sim}，最高 ${r.topSimilarity.toFixed(3)}`;
}
