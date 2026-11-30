/**
 * 记忆文本的语义去重与合并工具。
 *
 * 这套实现原本内联在 `coworkStore.ts` 的 SQLite 用户记忆路径上
 *（`createOrReviveUserMemory` 的近重复检测与合并），现原样抽出，供
 * `openclawMemoryFile.ts` 的 MEMORY.md 写入路径复用 —— 两条记忆写入链路
 * 必须用同一套归一化/相似度/择优判据，否则同一条记忆在 SQLite 与 MEMORY.md
 * 两侧会得到不同的去重结果。
 *
 * 迁移约定：
 * - 算法逻辑与 `coworkStore.ts` 中的原实现逐字一致，**不要**在此“优化”或改写；
 *   尤其是阈值 `NEAR_DUPLICATE_MIN_SCORE` 与 quality 打分的加减分项。
 * - 本模块不依赖 Electron / SQLite，纯字符串计算，可被任意进程侧直接单测。
 */

/** 折叠空白后的文本（不做大小写/标点处理）。 */
export function normalizeMemoryText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** 归一化 + 保留原样的匹配键（用于精确指纹）。 */
export function normalizeMatchKey(value: string): string {
  return normalizeMemoryText(value)
    .toLowerCase()
    .replace(/[\u0000-\u001f]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 归一化（去人称前缀、折叠空白、去标点、转小写）。 */
export function normalizeSemanticKey(value: string): string {
  const key = normalizeMatchKey(value);
  if (!key) return '';
  return key
    .replace(/^(?:the user|user|i am|i m|i|my|me)\s+/i, '')
    .replace(/^(?:该用户|这个用户|用户|本人|我的|我们|咱们|咱|我|你的|你)\s*/u, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildTokenFrequencyMap(value: string): Map<string, number> {
  const tokens = value
    .split(/\s+/g)
    .map(token => token.trim())
    .filter(Boolean);
  const map = new Map<string, number>();
  for (const token of tokens) {
    map.set(token, (map.get(token) || 0) + 1);
  }
  return map;
}

function scoreTokenOverlap(left: string, right: string): number {
  const leftMap = buildTokenFrequencyMap(left);
  const rightMap = buildTokenFrequencyMap(right);
  if (leftMap.size === 0 || rightMap.size === 0) return 0;

  let leftCount = 0;
  let rightCount = 0;
  let intersection = 0;
  for (const count of leftMap.values()) leftCount += count;
  for (const count of rightMap.values()) rightCount += count;
  for (const [token, leftValue] of leftMap.entries()) {
    intersection += Math.min(leftValue, rightMap.get(token) || 0);
  }

  const denominator = Math.min(leftCount, rightCount);
  if (denominator <= 0) return 0;
  return intersection / denominator;
}

function buildCharacterBigramMap(value: string): Map<string, number> {
  const compact = value.replace(/\s+/g, '').trim();
  if (!compact) return new Map<string, number>();
  if (compact.length <= 1) return new Map<string, number>([[compact, 1]]);

  const map = new Map<string, number>();
  for (let index = 0; index < compact.length - 1; index += 1) {
    const gram = compact.slice(index, index + 2);
    map.set(gram, (map.get(gram) || 0) + 1);
  }
  return map;
}

function scoreCharacterBigramDice(left: string, right: string): number {
  const leftMap = buildCharacterBigramMap(left);
  const rightMap = buildCharacterBigramMap(right);
  if (leftMap.size === 0 || rightMap.size === 0) return 0;

  let leftCount = 0;
  let rightCount = 0;
  let intersection = 0;
  for (const count of leftMap.values()) leftCount += count;
  for (const count of rightMap.values()) rightCount += count;
  for (const [gram, leftValue] of leftMap.entries()) {
    intersection += Math.min(leftValue, rightMap.get(gram) || 0);
  }

  const denominator = leftCount + rightCount;
  if (denominator <= 0) return 0;
  return (2 * intersection) / denominator;
}

/**
 * 相似度打分 [0, 1]，组合词频重叠与字符 bigram Dice。
 *
 * **调用方必须先做 `normalizeSemanticKey`**（与原 `coworkStore.ts` 实现一致）。
 * 本函数不做归一化：`normalizeSemanticKey` 只剥离*一层*人称前缀，不是幂等的
 *（`"user user prefers x"` → `"user prefers x"` → `"prefers x"`），
 * 若在此重复归一化，会把归一化后恰好以 user/我 开头的正常短语再剥一次，
 * 丢掉「我的」「user」这类真实语义，导致相似度虚高。
 */
export function scoreSimilarity(left: string, right: string): number {
  const leftKey = left;
  const rightKey = right;
  if (!leftKey || !rightKey) return 0;
  if (leftKey === rightKey) return 1;

  const compactLeft = leftKey.replace(/\s+/g, '');
  const compactRight = rightKey.replace(/\s+/g, '');
  if (compactLeft && compactLeft === compactRight) {
    return 1;
  }

  let phraseScore = 0;
  if (
    compactLeft &&
    compactRight &&
    (compactLeft.includes(compactRight) || compactRight.includes(compactLeft))
  ) {
    phraseScore =
      Math.min(compactLeft.length, compactRight.length) /
      Math.max(compactLeft.length, compactRight.length);
  }

  return Math.max(
    phraseScore,
    scoreTokenOverlap(leftKey, rightKey),
    scoreCharacterBigramDice(leftKey, rightKey),
  );
}

function scoreMemoryTextQuality(value: string): number {
  const normalized = normalizeMemoryText(value);
  if (!normalized) return 0;
  let score = normalized.length;
  if (/^(?:该用户|这个用户|用户)\s*/u.test(normalized)) {
    score -= 12;
  }
  if (/^(?:the user|user)\b/i.test(normalized)) {
    score -= 12;
  }
  if (/^(?:我|我的|我是|我有|我会|我喜欢|我偏好)/u.test(normalized)) {
    score += 4;
  }
  if (/^(?:i|i am|i'm|my)\b/i.test(normalized)) {
    score += 4;
  }
  return score;
}

/** 合并时选更优的文本（按 quality 打分，平手取更长的）。 */
export function choosePreferredText(currentText: string, incomingText: string): string {
  const normalizedCurrent = truncate(normalizeMemoryText(currentText), 360);
  const normalizedIncoming = truncate(normalizeMemoryText(incomingText), 360);
  if (!normalizedCurrent) return normalizedIncoming;
  if (!normalizedIncoming) return normalizedCurrent;

  const currentScore = scoreMemoryTextQuality(normalizedCurrent);
  const incomingScore = scoreMemoryTextQuality(normalizedIncoming);
  if (incomingScore > currentScore + 1) return normalizedIncoming;
  if (currentScore > incomingScore + 1) return normalizedCurrent;
  return normalizedIncoming.length >= normalizedCurrent.length
    ? normalizedIncoming
    : normalizedCurrent;
}

/** 按字符数截断，超长时以省略号收尾（长度计入 maxChars）。 */
export function truncate(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars - 1)}…`;
}

/** 近重复阈值。 */
export const NEAR_DUPLICATE_MIN_SCORE = 0.82;
