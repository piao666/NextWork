/**
 * 「上下文写满」那张提问卡片的**已处理记录**。
 *
 * 存在的唯一理由：卡片是纯派生态 —— 只要会话尾部那条超限错误还在，`activeError`
 * 就非空，卡片就会重新出现（判据见 CoworkSessionDetail 的 activeError）。而组件内
 * 那份 `dismissedErrorMessageId` 是**内存态、换会话即清零**，所以用户点了 ❌ 或
 *「新建对话」之后，从侧边栏点回这个会话，卡片照样复活（2026-10-12 用户反馈：
 * 「切走时消失了，回来又复活」）。
 *
 * 为什么必须落 localStorage：与 sessionHandoffPreference 同一个理由 —— 卡片本身的
 * 处理痕迹只在渲染进程内存里，刷新页面 / 重启应用就会重放一次那份转录，只靠 redux
 * 会重复弹卡。
 *
 * 记的是「**这条**超限错误已经处理过」，不是「这个会话处理过」：会话继续变长、再次
 * 撞满窗口会落一条**新的**错误消息（新的 messageId），那时应当重新具备提示资格。
 * 所以键是会话、值是 messageId 列表。
 *
 * 顺带记下那条错误接管的 `suppressedMessageIds`：activeError 被这条记录压掉之后，
 * `suppressedErrorIds` 就失去了这组 id 的来源，转录里那组报错卡片会冒回来。存下来
 * 才能把它们一并钉住。
 *
 * 键按会话分表，沿用 sessionHandoffPreference / modelModePreference 的 `bySession` 形态。
 */
const STORAGE_KEY = 'cowork.outputLimitPrompt.resolvedBySession';

/**
 * 每个会话最多记多少条。超限错误是「一次撞满一条」，任何真实会话都到不了这个量级；
 * 设上限只是防着一张表无限长下去（会话删了这里的行不会被清）。
 */
const MAX_ENTRIES_PER_SESSION = 20;

export interface OutputLimitPromptResolution {
  /** 被处理掉的那条超限错误消息 id。 */
  messageId: string;
  /** 那条错误条接管的其余转录消息 id（见 ActiveCoworkError.suppressedMessageIds）。 */
  suppressedMessageIds: string[];
}

const isResolution = (value: unknown): value is OutputLimitPromptResolution => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.messageId === 'string'
    && entry.messageId.length > 0
    && Array.isArray(entry.suppressedMessageIds)
    && entry.suppressedMessageIds.every(id => typeof id === 'string');
};

/**
 * 读全表。结构损坏一律当空表：宁可让用户多看一次卡片，
 * 也不能因为一条脏数据把整张表吞掉（更不该把脏数据写回去）。
 */
export function readOutputLimitPromptResolutionMap(): Record<string, OutputLimitPromptResolution[]> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, OutputLimitPromptResolution[]> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!key || !Array.isArray(value)) continue;
      const entries = value.filter(isResolution);
      if (entries.length > 0) result[key] = entries;
    }
    return result;
  } catch {
    return {};
  }
}

/** 读某个会话已处理过的那几条超限错误。 */
export function readOutputLimitPromptResolutions(sessionId: string): OutputLimitPromptResolution[] {
  const sid = sessionId.trim();
  if (!sid) return [];
  return readOutputLimitPromptResolutionMap()[sid] ?? [];
}

/**
 * 记下某个会话的一条超限错误已处理。
 *
 * 幂等：同一条 messageId 重复写只保留一份（用户可能连点，或者两条出路都走一遍）。
 * 超出上限时丢最老的 —— 老的错误早就沉进历史，不再影响尾部那条活动错误。
 */
export function writeOutputLimitPromptResolution(
  sessionId: string,
  resolution: OutputLimitPromptResolution,
): void {
  const sid = sessionId.trim();
  if (!sid || !resolution.messageId) return;
  const map = readOutputLimitPromptResolutionMap();
  const existing = map[sid] ?? [];
  const next: OutputLimitPromptResolution[] = [
    ...existing.filter(entry => entry.messageId !== resolution.messageId),
    {
      messageId: resolution.messageId,
      suppressedMessageIds: [...new Set(resolution.suppressedMessageIds.filter(Boolean))],
    },
  ];
  map[sid] = next.slice(-MAX_ENTRIES_PER_SESSION);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // localStorage 不可用（隐私模式等）：本次仍能靠组件内 state 拦住重弹，
    // 只是重启后会再弹一次。
  }
}