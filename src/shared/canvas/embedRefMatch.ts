import { CANVAS_DOCUMENT_ID_RE } from './constants';

/**
 * 模型抄错的卡片 id 映射回本轮真实 view.id（2026-11-27 诊断包 050614b3）。
 *
 * 现场：deepseek-v4.1-flash 把 show_widget 返回的 `cv_00beba53ce064b52aae55466be63b30d`
 * 抄进正文时写成了 `cv_00beba53ce064b52eaa55466be63b30d`（`aae` → `eaa`）。错的 id 形态
 * 完全合法，renderer 当「引用历史图」放行 → 「Canvas document HTTP 404」空白卡片；
 * main 的悬空判断又因 title 命中本轮别名提前放行，没有重驱。
 *
 * 两个随机 32 位十六进制 id 的编辑距离约 30，抄写错位一般只差几个字符，阈值取 4：
 * 足以覆盖错位 / 漏字 / 多字，又不可能把两张不同的卡片混在一起。距离并列（多张卡
 * 同样接近）时判不了，返回 undefined —— 宁可不映射也不映射错。
 */
export const CANVAS_ID_TYPO_MAX_DISTANCE = 4;

const editDistanceWithin = (a: string, b: string, max: number): number | null => {
  if (Math.abs(a.length - b.length) > max) return null;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const curr = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr.push(value);
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > max) return null;
    prev = curr;
  }
  const distance = prev[b.length];
  return distance <= max ? distance : null;
};

/**
 * `ref` 是真实 id 形态但不在 `candidates` 里时，找出与它只差几个字符的那一个候选。
 * `ref` 不是 id 形态、本来就命中、或找不到唯一最近候选时返回 undefined。
 */
export const findNearCanvasDocumentId = (
  ref: string,
  candidates: Iterable<string | undefined>,
): string | undefined => {
  if (!CANVAS_DOCUMENT_ID_RE.test(ref)) return undefined;
  const needle = ref.toLowerCase();
  let best: string | undefined;
  let bestDistance = Infinity;
  let tied = false;
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate || !CANVAS_DOCUMENT_ID_RE.test(candidate)) continue;
    const normalized = candidate.toLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    if (normalized === needle) return undefined;
    const distance = editDistanceWithin(needle, normalized, CANVAS_ID_TYPO_MAX_DISTANCE);
    if (distance === null) continue;
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
      tied = false;
    } else if (distance === bestDistance) {
      tied = true;
    }
  }
  return tied ? undefined : best;
};
