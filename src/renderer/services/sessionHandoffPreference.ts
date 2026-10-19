/**
 * 「压缩后占用仍偏高 → 建议开新对话」这张卡片的**处理记录**。
 *
 * 存在的唯一理由：卡片是**每会话一次**的。用户点过「开新对话」或「不用了」之后，
 * 同一次压缩（`compactionCount` 相同）不许再弹；但会话继续变长、引擎再次压缩
 * 让 `compactionCount` 递增后，应当重新具备提示资格 —— 所以记录的是
 * 「处理到第几次压缩」，不是「处理过没有」。
 *
 * 为什么必须落 localStorage：卡片本身是渲染进程内存里的瞬时态，刷新页面 / 重启应用
 * 会重放一次 contextUsage（带同一个 compactionCount），只靠 redux 会**重复弹卡**。
 *
 * 键按会话分表，沿用 modelModePreference 的 `bySession` Map 形态。
 */
const STORAGE_KEY = 'cowork.sessionHandoff.handledBySession';

/**
 * 读全表。结构损坏一律当空表：宁可让用户多看一次卡片，
 * 也不能因为一条脏数据把整张表吞掉（更不该把脏数据写回去）。
 */
export function readSessionHandoffHandledMap(): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (key && typeof value === 'number' && Number.isFinite(value) && value > 0) {
        result[key] = value;
      }
    }
    return result;
  } catch {
    return {};
  }
}

/** 记下某个会话已经处理到第几次压缩。只前进不后退：更小的 count 不覆盖已有的更大值。 */
export function writeSessionHandoffHandled(sessionId: string, compactionCount: number): void {
  const sid = sessionId.trim();
  if (!sid || !Number.isFinite(compactionCount) || compactionCount <= 0) return;
  const map = readSessionHandoffHandledMap();
  if ((map[sid] ?? 0) >= compactionCount) return;
  map[sid] = compactionCount;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // localStorage 不可用（隐私模式等）：本次仍能靠 redux 拦住重复弹卡，只是重启后会再弹一次。
  }
}