/**
 * Puts folders created during per-document placement under an existing top-level category.
 *
 * Full organize builds categories over all folders at once (core/organize). Placement creates
 * folders one at a time and has no category step, so a new folder used to hang under a
 * placeholder. Here one model call picks a category for every new folder and writes a one-line
 * description in the same style as organize; without a model answer the caller falls back to
 * the nearest category by vector similarity.
 */
import { type ChatClient, chatJson } from './core/llm';
import { SYSTEM } from './core/prompts';
import { valueError } from './core/pyCompat';

/** Shown to the model: an existing category and the folders already in it. */
export interface CategoryBrief {
  name: string;
  events: string[];
}

/** Shown to the model: a new folder and the files in it. */
export interface NewEventBrief {
  name: string;
  files: string[];
}

export interface CategoryChoice {
  /** Index into the categories passed in, or -1 for a new category. */
  category: number;
  /** Name of the new category when `category` is -1. */
  newCategoryName: string;
  desc: string;
}

/** Category name the model is told to use when nothing fits; also the fallback category. */
export const OTHER_CATEGORY_NAME = '其他';

const MAX_EVENTS_PER_CATEGORY = 12;
const MAX_FILES_PER_EVENT = 8;
const MAX_TOKENS = 16000;

function joinCapped(items: string[], cap: number): string {
  const shown = items.slice(0, cap).join('、');
  return items.length > cap ? `${shown} 等 ${items.length} 个` : shown;
}

export function newEventCategoryPrompt(categories: CategoryBrief[], events: NewEventBrief[]): string {
  const catLines = categories.map((c, i) => `[${i}] ${c.name}：${joinCapped(c.events, MAX_EVENTS_PER_CATEGORY)}`);
  const evLines = events.map((e, i) => `[${i}] ${e.name}：${joinCapped(e.files, MAX_FILES_PER_EVENT)}`);
  return (
    '下面是一个人工作文件夹里已经建好的一级类目，每个类目后面列出它下面的事。' +
    '新放进来的文档又新建了几件事，请给每件事选一个最合适的一级类目。' +
    `和哪个类目都不相关时，有「${OTHER_CATEGORY_NAME}」类目就选它，没有就填 -1 并起一个类目名。` +
    '再给每件事写一句说明，说清这件事是什么，不超过 30 字。\n\n' +
    '一级类目：\n' + catLines.join('\n') +
    '\n\n新建的事（事名：里面的文件）：\n' + evLines.join('\n') +
    '\n\n输出 JSON 数组，每件事一条：[{"id": 编号, "类目": 类目编号或 -1, "新类目名": "选 -1 时填", "说明": "一句话"}]'
  );
}

/** Validates the model output; throws a retryable error (see chatJson) when it does not fit. */
export function parseCategoryChoices(obj: unknown, nCategories: number, nEvents: number): CategoryChoice[] {
  if (!Array.isArray(obj)) throw valueError('应输出 JSON 数组');
  const out: Array<CategoryChoice | undefined> = Array.from({ length: nEvents }, (): undefined => undefined);
  for (const row of obj) {
    if (typeof row !== 'object' || row === null) throw valueError('每条应是对象');
    const r = row as Record<string, unknown>;
    const id = Number(r['id']);
    const category = Number(r['类目']);
    if (!Number.isInteger(id) || id < 0 || id >= nEvents) throw valueError(`id 应在 0 到 ${nEvents - 1}`);
    if (out[id]) throw valueError(`id ${id} 重复`);
    if (!Number.isInteger(category) || category < -1 || category >= nCategories) {
      throw valueError(`类目应是 -1 到 ${nCategories - 1}`);
    }
    const newCategoryName = typeof r['新类目名'] === 'string' ? r['新类目名'].trim() : '';
    if (category === -1 && !newCategoryName) throw valueError(`id ${id} 选了 -1 但没给新类目名`);
    const desc = typeof r['说明'] === 'string' ? r['说明'].trim() : '';
    out[id] = { category, newCategoryName, desc };
  }
  const missing = out.map((c, i) => (c ? -1 : i)).filter((i) => i >= 0);
  if (missing.length > 0) throw valueError(`缺少这些 id：${missing.join(', ')}`);
  return out as CategoryChoice[];
}

export async function chooseCategories(a: {
  chat: ChatClient;
  categories: CategoryBrief[];
  events: NewEventBrief[];
  signal?: AbortSignal;
}): Promise<CategoryChoice[]> {
  let parsed: CategoryChoice[] = [];
  await chatJson({
    chat: a.chat,
    prompt: newEventCategoryPrompt(a.categories, a.events),
    system: SYSTEM,
    tag: 'place_category',
    maxTokens: MAX_TOKENS,
    signal: a.signal,
    check: (obj) => {
      parsed = parseCategoryChoices(obj, a.categories.length, a.events.length);
    },
  });
  return parsed;
}

/** Category planning is optional; both organizing and automatic placement can use vectors instead. */
export async function tryChooseCategories(a: Parameters<typeof chooseCategories>[0]): Promise<CategoryChoice[] | null> {
  if (!a.categories.length || !a.events.length) return null;
  try {
    return await chooseCategories(a);
  } catch (error) {
    a.signal?.throwIfAborted();
    console.warn('[DocClassify] choosing categories for new folders failed, using vectors:', error);
    return null;
  }
}

function cosineToCentroid(vec: number[], members: number[][]): number {
  const dim = vec.length;
  const centroid = new Array<number>(dim).fill(0);
  for (const m of members) {
    if (m.length !== dim) continue;
    for (let i = 0; i < dim; i += 1) centroid[i] += m[i];
  }
  let dot = 0;
  let nv = 0;
  let nc = 0;
  for (let i = 0; i < dim; i += 1) {
    dot += vec[i] * centroid[i];
    nv += vec[i] * vec[i];
    nc += centroid[i] * centroid[i];
  }
  return nv > 0 && nc > 0 ? dot / Math.sqrt(nv * nc) : -Infinity;
}

/** Category whose documents' mean vector is closest to `vecs`' mean; null when nothing comparable. */
export function nearestCategory(
  vecs: number[][],
  categories: Array<{ id: string; vectors: number[][] }>,
): string | null {
  const usable = vecs.filter((v) => v.length > 0);
  if (usable.length === 0) return null;
  const dim = usable[0].length;
  const mean = new Array<number>(dim).fill(0);
  for (const v of usable) {
    if (v.length !== dim) continue;
    for (let i = 0; i < dim; i += 1) mean[i] += v[i];
  }
  let best: string | null = null;
  let bestSim = -Infinity;
  for (const c of categories) {
    if (c.vectors.length === 0) continue;
    const sim = cosineToCentroid(mean, c.vectors);
    if (sim > bestSim) {
      bestSim = sim;
      best = c.id;
    }
  }
  return best;
}
