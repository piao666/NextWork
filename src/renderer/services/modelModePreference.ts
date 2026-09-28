/**
 * 模型模式（auto / 手选）偏好的归属。
 *
 * 背景（2026-09-24 用户实测）：模式偏好原本只有一枚 app 级 localStorage 键
 * `cowork.manualModelMode`，于是「新建任务里拨回 auto」会把**所有**对话的
 * 开关、按钮、以及提交时带给主进程的 `manualModelSelection` 一起翻成 auto
 * —— 用户原话「以前的对话也变成了 Auto 模式，我不要影响到其他对话」。
 *
 * 现在拆成两层：
 * - 会话级 `cowork.manualModelMode.bySession`：某个对话自己的模式。用户在这个
 *   对话里拨过开关就写这里，别的对话一概不动。
 * - app 级 `cowork.manualModelMode`（沿用旧键，兼容线上已写下的 '1'）：只作
 *   「新建任务」上下文（没有 sessionId 时）的预设值，决定下一个新建对话继承
 *   什么模式。
 *
 * 会话没有自己的记录时（本次改动之前建的老对话）按数据层事实判定：override
 * 存在且不等于 agent 默认模型 = 用户在这个对话里真手选过；否则按 auto（那种
 * override 是新建会话时的预填）。判定后固化到会话记录，之后再拨别处的开关都
 * 不再影响它 —— 这是「不影响其他对话」这条诉求的落点。
 *
 * ⚠️ 只固化「手选」，不固化「auto」（2026-09-28 用户实测后改）：auto 是"没有
 * 记录时"的默认结论，固化它没有任何收益，却会让判定再也回不去 —— 会话记录在
 * resolveManualModelMode 里优先级最高，数据层后来出现什么变化都不再被采信。
 * 当时的现场：重新登录后一整批历史任务显示 Auto，而它们数据库里的
 * model_override 明明还写着 qwen3.6-flash（见 pinSessionModelModeIfAbsent）。
 * 同理，写用户意图的入口也只该由「用户拨开关/点模型」触发 —— 系统自愈绝不能
 * 走 applyModelModePreference（见 CoworkPromptInput 的 restoreAutoModelMode）。
 */
export type ModelModePreference = 'auto' | 'manual';

/** app 级：新建任务上下文的预设值。沿用旧键，旧值 '1' = 手选。 */
const APP_PREFERENCE_KEY = 'cowork.manualModelMode';
/** 会话级：sessionId → 模式，一张表存全部会话，便于迁移与将来清理。 */
const SESSION_PREFERENCE_KEY = 'cowork.manualModelMode.bySession';

function readAppPreference(): ModelModePreference {
  try {
    return window.localStorage.getItem(APP_PREFERENCE_KEY) === '1' ? 'manual' : 'auto';
  } catch {
    // localStorage 不可用（隐私模式等）时按 auto 处理，与 UI 的既有降级一致。
    return 'auto';
  }
}

function writeAppPreference(mode: ModelModePreference): void {
  try {
    if (mode === 'manual') {
      window.localStorage.setItem(APP_PREFERENCE_KEY, '1');
    } else {
      window.localStorage.removeItem(APP_PREFERENCE_KEY);
    }
  } catch {
    // 同上：退化为内存态由调用方的 useState 承担。
  }
}

function readSessionPreferenceMap(): Record<string, ModelModePreference> {
  try {
    const raw = window.localStorage.getItem(SESSION_PREFERENCE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, ModelModePreference> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (key && (value === 'auto' || value === 'manual')) result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

function writeSessionPreferenceMap(map: Record<string, ModelModePreference>): void {
  try {
    window.localStorage.setItem(SESSION_PREFERENCE_KEY, JSON.stringify(map));
  } catch {
    // 同上。
  }
}

/** 读某个会话自己的模式；没记录过返回 null（≠ 'auto'，两者语义不同）。 */
export function readSessionModelMode(sessionId?: string | null): ModelModePreference | null {
  const sid = sessionId?.trim() ?? '';
  if (!sid) return null;
  return readSessionPreferenceMap()[sid] ?? null;
}

/** 写下某个会话自己的模式（用户在该对话里拨过开关）。 */
export function writeSessionModelMode(sessionId: string, mode: ModelModePreference): void {
  const sid = sessionId.trim();
  if (!sid) return;
  const map = readSessionPreferenceMap();
  if (map[sid] === mode) return;
  map[sid] = mode;
  writeSessionPreferenceMap(map);
}

/** temp- 会话拿到真实 id 后把记录搬过去，免得模式在首条消息后"重置"。 */
export function migrateSessionModelMode(fromSessionId?: string | null, toSessionId?: string | null): void {
  const from = fromSessionId?.trim() ?? '';
  const to = toSessionId?.trim() ?? '';
  if (!from || !to || from === to) return;
  const map = readSessionPreferenceMap();
  const mode = map[from];
  if (!mode) return;
  delete map[from];
  map[to] = mode;
  writeSessionPreferenceMap(map);
}

/** 会话被删掉时清掉记录，避免这张表随会话历史无限长大。 */
export function forgetSessionModelMode(sessionId?: string | null): void {
  const sid = sessionId?.trim() ?? '';
  if (!sid) return;
  const map = readSessionPreferenceMap();
  if (!(sid in map)) return;
  delete map[sid];
  writeSessionPreferenceMap(map);
}

/**
 * 用户在当前上下文是不是「手选模式」（= auto 开关关着）。
 *
 * @param sessionId            当前会话；空 = 新建任务/首页上下文。
 * @param sessionModelOverride 会话自身的模型 override（数据层事实）。
 * @param agentDefaultModel    当前 agent 的默认模型。
 * @param isSameModelRef       比较两个模型引用是否同一个模型（调用方带模型列表时
 *                             能比字符串更宽容，缺省退化为字符串比较）。
 */
export function resolveManualModelMode(options: {
  sessionId?: string | null;
  sessionModelOverride?: string | null;
  agentDefaultModel?: string | null;
  isSameModelRef?: (a: string, b: string) => boolean;
}): boolean {
  const sid = options.sessionId?.trim() ?? '';
  if (!sid) return readAppPreference() === 'manual';

  const stored = readSessionModelMode(sid);
  if (stored) return stored === 'manual';

  const override = options.sessionModelOverride?.trim() ?? '';
  if (!override) {
    // 会话根本没有 override（老数据、IM 渠道等）：数据层就是 auto。
    return false;
  }
  const agentDefault = options.agentDefaultModel?.trim() ?? '';
  if (!agentDefault) {
    // agent 默认模型还没加载出来：此时"override ≠ agent 默认"恒成立，拿它判手选
    // 会把 auto 会话误钉成手选。退回预设值，等数据到位后 effect 会重算。
    return readAppPreference() === 'manual';
  }
  const sameAsAgentDefault = options.isSameModelRef
    ? options.isSameModelRef(override, agentDefault)
    : override === agentDefault;
  // override ≠ agent 默认 = 用户真手选过（引擎侧 isSessionModelUserPicked 同规则）。
  if (!sameAsAgentDefault) return true;
  // override 恰好等于 agent 默认 = 新建会话时的预填（或首页手选后建的会话）：
  // 听「新建任务」上下文的预设值。
  return readAppPreference() === 'manual';
}

/**
 * 把一个会话的模式钉下来（只在还没有记录、且是「手选」时写）。
 *
 * 只钉 'manual'：手选是用户意图，钉住它才谈得上「不影响其他对话」。
 * 'auto' 一律不写 —— 理由见文件头；传进来也直接忽略，免得调用方以为钉上了。
 */
export function pinSessionModelModeIfAbsent(sessionId?: string | null, mode?: ModelModePreference): void {
  const sid = sessionId?.trim() ?? '';
  if (!sid) return;
  if (mode !== 'manual') return;
  if (readSessionModelMode(sid)) return;
  writeSessionModelMode(sid, 'manual');
}

/**
 * 写模式偏好：有会话写该会话的记录，没有会话（新建任务/首页）只写预设值。
 * 两头都会顺带更新 app 级预设 —— 用户这次表达的模式意图，下一个新建对话继承。
 */
export function applyModelModePreference(sessionId: string | undefined | null, manual: boolean): void {
  const mode: ModelModePreference = manual ? 'manual' : 'auto';
  writeAppPreference(mode);
  const sid = sessionId?.trim() ?? '';
  if (sid) writeSessionModelMode(sid, mode);
}

/**
 * 提交时带给主进程的 `manualModelSelection`（手选态下主进程不做 auto failover /
 * 复杂度路由换模型）。会话有记录按记录；没有记录（会话刚建、还没被 UI 打开过）
 * 沿用 app 级预设，与旧行为一致。
 */
export function isManualModelSelectionForSession(sessionId?: string | null): boolean {
  const sid = sessionId?.trim() ?? '';
  if (!sid) return readAppPreference() === 'manual';
  const stored = readSessionModelMode(sid);
  if (stored) return stored === 'manual';
  return readAppPreference() === 'manual';
}