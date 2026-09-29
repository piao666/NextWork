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
 *
 * ## 2026-09-29：新建对话一律 auto（用户口径）
 *
 * 用户原话「新建对话的时候默认是 auto 模式」。原实现把 app 级键当「下一个新建
 * 对话继承什么模式」的预设，于是用户在**任意一处**手选过模型之后，**每一个**新建
 * 对话都继承手选：底部胶囊显示模型名而不是 Auto，提交时 manualModelSelection 还是
 * true —— 复杂度路由在新对话里被整个抑制掉。
 *
 * 现在「新建对话上下文」有自己的记录（HOME_CONTEXT_KEY，与草稿的 '__home__'
 * 同一字面量）：
 * - 新建对话只读它，没有记录就是默认的 auto；用户在这个上下文里当场手选才写它。
 * - 回到首页（coworkService.clearSession）清掉它 —— 手选只对那一次新建上下文有效。
 * - 新建会话发第一条消息时把记录移交给新会话（CoworkView.handleStartSession 的
 *   migrateSessionModelMode），于是「首页手选 → 发消息」仍然延续手选。
 *
 * app 级键**保留**（写入语义另有变化，见下一段）：它现在只服务「会话没有自己的记录、
 * override 又恰好等于 agent 默认」那种预填态的兜底（resolveManualModelMode 的最后
 * 一条），0928 的恢复动作（在新建任务里手选一次即救回那批历史会话）依赖它。
 *
 * 配套（缺一不可）：新建会话不再预填 modelOverride（CoworkView.handleStartSession）。
 * 预填值与 agent 默认同值、引擎本来就照用它，唯一实际效果是让新会话在老会话的判据
 * 里「同形」（override == agent 默认），把上面那条兜底也套到新对话头上 —— 表现就是
 * 发完第一条消息界面由 Auto 跳成模型名。
 *
 * ## 2026-09-29 之二：app 级键只置位、不再清除（补上 0928 病灶的另一半）
 *
 * app 级键原先用 removeItem 表达 auto，于是"用户选了 auto"与"从来没选过"不可区分
 * —— 0928 那三条里当时只堵住了系统自愈那一路（`restoreAutoModelMode` 带
 * persist:false），用户**手拨**这一路还开着：任何一次「在某个对话里拨回 auto」都会
 * 把它抹掉，那批「没有会话记录 + override == agent 默认」的老会话随即整片翻成 auto，
 * 而拨开关的人本意只是这一个对话改回 auto（原话「我不要影响到其他对话」）。
 *
 * 现在写入口只在手选时置 '1'，永不 removeItem —— 这枚键退化成单向前进的历史标记，
 * 回答的是"用户曾经手选过吗"这个历史问题，而"后来选了 auto"并不会让这个历史变成
 * "没选过"。会话级记录的优先级更高，用户想回 auto 随时盖得住，"清不掉"不会带来
 * 回不去的问题。
 */
export type ModelModePreference = 'auto' | 'manual';

/**
 * app 级：**只**用于「老会话没有自己的记录、override 又恰好等于 agent 默认」那种
 * 预填态的兜底判定（见 resolveManualModelMode 最后一条）。不再当「新建对话的预设」，
 * 见文件头 09-29 段。沿用旧键：'1' = 用户曾手选过，而且**只会被写下、不会被删掉**
 * （见 markUserPickedModelOnce）。
 */
const APP_PREFERENCE_KEY = 'cowork.manualModelMode';
/** 会话级：sessionId → 模式，一张表存全部会话，便于迁移与将来清理。 */
const SESSION_PREFERENCE_KEY = 'cowork.manualModelMode.bySession';
/**
 * 首页 / 新建对话上下文（还没有 sessionId）在这张表里的 id。刻意与草稿的
 * `draftKey`（CoworkPromptInput 的 `sessionId || '__home__'`）用同一字面量：
 * 两者的"上下文"定义本来就该是同一个。
 */
export const HOME_CONTEXT_KEY = '__home__';

function readAppPreference(): ModelModePreference {
  try {
    return window.localStorage.getItem(APP_PREFERENCE_KEY) === '1' ? 'manual' : 'auto';
  } catch {
    // localStorage 不可用（隐私模式等）时按 auto 处理，与 UI 的既有降级一致。
    return 'auto';
  }
}

/**
 * 记下「用户手选过模型」这个全局事实：**只置位，没有反向操作**。
 *
 * 原先是 `writeAppPreference(mode)`，写 auto 用 removeItem —— 于是"用户选了 auto"
 * 与"从来没选过"在数据层不可区分，**任何一次「在某个对话里拨回 auto」都会把它抹掉**，
 * 那批「没有会话记录 + override == agent 默认」的老会话随即整片翻成 auto，而拨开关
 * 的人本意只是这一个对话改回 auto（0928 病灶的另一半，见文件头）。
 *
 * 现在退化为单调的历史标记：它回答的是"用户曾经手选过吗"，这个事实不会因为后来
 * 选了 auto 而变成"没选过"。会话级记录（写 sessionId 或 HOME_CONTEXT_KEY）优先级
 * 更高，随时盖得住它，所以不清除不会让用户「回不去 auto」。
 */
function markUserPickedModelOnce(): void {
  try {
    window.localStorage.setItem(APP_PREFERENCE_KEY, '1');
  } catch {
    // localStorage 不可用（隐私模式等）：退化为内存态由调用方的 useState 承担。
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

/**
 * 把模式记录从一枚 id 搬到另一枚（搬完删掉旧的）。两个用途：temp- 会话拿到真实 id
 * 后搬过去，免得模式在首条消息后"重置"；新建对话发第一条消息时把 HOME_CONTEXT_KEY
 * 上的记录搬给新会话，让「首页手选 → 发消息」延续手选意图（见文件头 09-29 段）。
 */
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
  // 新建对话（首页大输入框，还没有会话）：只看它自己的记录，没有就是 auto ——
  // 用户上一次在别处手选过什么，不该漏进一个全新的对话（见文件头 09-29 段）。
  if (!sid) return readSessionModelMode(HOME_CONTEXT_KEY) === 'manual';

  const stored = readSessionModelMode(sid);
  if (stored) return stored === 'manual';

  const override = options.sessionModelOverride?.trim() ?? '';
  if (!override) {
    // 会话根本没有 override：数据层就是 auto。老数据、IM 渠道是这条，新建会话
    // （09-29 起不再预填 override）也是这条。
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
  // override 恰好等于 agent 默认 = 历史遗留的预填态：0928 那批会话当年就是被 UI
  // 「手选即改写 agent 默认模型」写成的这个形状，"用户手选过"与"新建时预填"在数据层
  // 完全同形，只能靠 app 级预设区分。2026-09-29 起新建会话不再预填 override，所以
  // 走到这里的只可能是老会话。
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
 * 写模式偏好：有会话写该会话的记录，没有会话（新建任务/首页）写 HOME_CONTEXT_KEY
 * 的记录。
 *
 * app 级键只在手选时置位（拨回 auto 不动它）：它**不再**代表「下一个新建对话继承
 * 什么模式」（那是 09-29 之前的语义，也是"新建对话都是非 auto"的病根），也不再被
 * 清除 —— 现在只服务老会话预填态的兜底判定，见文件头。
 */
export function applyModelModePreference(sessionId: string | undefined | null, manual: boolean): void {
  const mode: ModelModePreference = manual ? 'manual' : 'auto';
  // 只在手选时碰 app 级键：它记的是"用户曾经手选过"这个**全局事实**，只置位、不清除。
  // 拨回 auto 是**当前这个上下文**的意图，由下面的会话记录承担 —— 若在这里把它抹掉，
  // 那批「没有会话记录 + override == agent 默认」的老会话会跟着整片翻成 auto（0928
  // 病灶的另一半），而拨开关的人本意只是这一个对话改回 auto（见 markUserPickedModelOnce）。
  if (manual) markUserPickedModelOnce();
  const sid = sessionId?.trim() ?? '';
  // 没有 sessionId = 首页/新建对话上下文：记在 HOME_CONTEXT_KEY 上。只写这里而不是
  // 只写 app 级，是为了让这次手选只对**这一个**新建上下文有效，不漏给每一个新对话。
  writeSessionModelMode(sid || HOME_CONTEXT_KEY, mode);
}

/**
 * 「已有会话，但会话数据还没挂到本地」时的过渡猜法。
 *
 * 此时 override 读不到，`resolveManualModelMode` 会判成 auto —— 一个手选过的老会话
 * 打开瞬间就会先显示 Auto 再跳回模型名。用 app 级预设兜这一下：用户手选过就先按
 * 手选显示，数据到位后 effect 会重算成真实值。
 *
 * ⚠️ 只在 sessionId **非空**时用它（某个老会话正在加载）。新建对话上下文没有这个
 * 问题，那边直接按 HOME_CONTEXT_KEY 判 —— 拿 app 预设去兜新建对话，正是「上次手选
 * 过就漏给每一个新对话」的老毛病。
 */
export function resolveManualModelModeBeforeSessionLoad(): boolean {
  return readAppPreference() === 'manual';
}

/**
 * 提交时带给主进程的 `manualModelSelection`（手选态下主进程不做 auto failover /
 * 复杂度路由换模型）。会话有记录按记录；没有记录时看数据层事实：
 * - `sessionModelOverride` 是**空串** = 数据层就是 auto（新建会话即此态，09-29 起
 *   不再预填 override）→ false。这里**绝不能**拿 app 级预设兜底，否则"上次在别处
 *   手选过"会让每个新对话的首条消息都被当成手选，复杂度路由整个失效。
 * - `sessionModelOverride` 是 **undefined** = 调用方压根拿不到这个会话（不认识这个
 *   id），override 未知 → 保持旧行为回落 app 级预设，别把一个看不清的手选会话误降。
 * - override 非空（老会话的预填态）→ 也回落 app 级预设，与旧行为一致。
 */
export function isManualModelSelectionForSession(
  sessionId?: string | null,
  sessionModelOverride?: string | null,
): boolean {
  const sid = sessionId?.trim() ?? '';
  if (!sid) return readSessionModelMode(HOME_CONTEXT_KEY) === 'manual';
  const stored = readSessionModelMode(sid);
  if (stored) return stored === 'manual';
  if (sessionModelOverride !== undefined && !(sessionModelOverride?.trim() ?? '')) return false;
  return readAppPreference() === 'manual';
}