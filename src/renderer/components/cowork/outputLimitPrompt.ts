import { ASK_USER_QUESTION_TOOL_NAME } from '../../../shared/cowork/constants';
import { parseOpenClawCronSessionKey } from '../../../shared/cowork/openclawCronSessionKey';
import { i18nService } from '../../services/i18n';
import type {
  CoworkMessage,
  CoworkPermissionRequest,
  CoworkPermissionResult,
} from '../../types/cowork';
import type { ActiveCoworkError } from './coworkActiveError';
import { hasText, isScheduledTaskTurnStart } from './messageDisplayUtils';

/**
 * 「这段对话装不下了」的三种形态 —— 来路与出路都不同，题面也不同：
 *
 *   - `contextFull`：上下文窗口写满（引擎一个字都没吐出来）。**先整理，再接着做**。
 *   - `replyTruncated`：输出额度够、只是这一轮一口气写不完（这一轮有可见输出）。
 *     接着往下写就行，不需要整理。
 *   - `compactionFailed`：引擎的**自动**整理没能腾出空间（`Auto-compaction could not
 *     recover this turn.`）。比 `contextFull` 更靠后一步 —— 那边是「还没试过整理」，
 *     这边是「整理已经失败过一次」。出路仍是「再整理一次 / 新建对话」，但题面得先
 *     承认这次没成（2026-10-12 诊断包 698a3a45）。
 *
 *     2026-10-15 当天一度撤出（当时把它读成「按普通报错显示」），**同一天恢复** ——
 *     用户澄清那句话说的是「别把技术报错直接摆给用户」，不是「撤掉这张卡片」：
 *     「要弹……这块本身是跟 agent 进行的交互功能，进行拆分用的。我是说对话过程中的
 *     上下文压缩失败的报错**要处理**懂么」。所谓「处理」，就是下面这套现成交互。
 */
export type OutputLimitPromptMode = 'contextFull' | 'replyTruncated' | 'compactionFailed';

/**
 * 活动错误 → 提问形态；都不沾就返回 null（照旧走错误条）。
 *
 * 顺序不能颠倒：`outputLimitNoSpace` 是 `outputLimitStopped` 的**子集**（两者都要求
 * stopReason=length），先判前者才不会把「窗口写满」当成「没写完」—— 它们的出路相反。
 *
 * 三种形态**都出卡片**。`contextOverflow`（→ `compactionFailed`）在 2026-10-15 当天
 * 被摘掉过一个下午，当时记下的理由是用户那句「这块上下文压缩失败，重试，如果还是失败
 * 按照普通报错显示懂么？不然人家不理解。」—— 同一天用户澄清**那句话被读反了**：
 *
 *   「要弹，我之前描述的有问题，这块本身是跟 agent 进行的交互功能，进行拆分用的。
 *    我是说对话过程中的上下文压缩失败的报错**要处理**懂么」
 *
 * 「要处理」= 别把引擎的技术判词原样摆到用户面前，用这套现成交互接住它。所以这一支
 * 照旧返回 `compactionFailed`，与另外两种同款 —— 摘掉它反倒把用户推回那句引擎判词。
 *
 * 与 `coworkErrorContextOverflow` 那句文案的分工：文案是**历史轮次卡片**（以及卡片
 * 没能出场时）的说法，判据见 coworkActiveError 的 resolveCoworkErrorGroupDisplay；
 * 卡片是本轮的处置入口。两者说的是同一件事「这段对话装不下」，不是两套口径 —— 所以
 * 那句文案也一并改回上下文判词，不再写成「模型请求失败」（对这条错误，「原样重发」
 * 必然撞回同一堵墙）。
 *
 * 「先重试」这一步**不在这一层** —— 它在引擎侧：压缩没成但可恢复时引擎自己发
 * `willRetry`，客户端跟着走 `ContextCompactionStatus.Retrying`（见
 * openclawRuntimeAdapter 的 handleAgentCompactionEvent）。能走到这张表的
 * `contextOverflow`，说明引擎已经重试过、仍然没救回来，这时该给用户的是一个岔路口
 *（再整理一次 / 新建对话），而不是一个点下去必然再失败一次的「重试」。
 */
export const resolveOutputLimitPromptMode = (
  // `contextOverflow` 读与不读都留在入参类型里：调用方传的本来就是整个 ActiveCoworkError
  // （多余字段无所谓），测试则要用字面量声明它，剔掉会撞上 TS 的多余属性检查。
  error: Pick<ActiveCoworkError, 'outputLimitNoSpace' | 'outputLimitStopped' | 'contextOverflow'>
    | null | undefined,
): OutputLimitPromptMode | null => {
  if (error?.outputLimitNoSpace) return 'contextFull';
  if (error?.outputLimitStopped) return 'replyTruncated';
  // 排在最后：前两个是 stopReason 这条机器判据，与它互斥（引擎判上下文溢出时压根不给
  // stopReason）；撞上时以那两个为准 —— 它们的出路更具体（整理后接着写 / 直接接着写）。
  if (error?.contextOverflow) return 'compactionFailed';
  return null;
};

/**
 * 「这个会话的岔路口已经处置过了」—— **进程内**的静音集合。
 *
 * 用户 2026-10-15 需求（原话）：「就定时任务第一次执行的时候约束，有个测试功能，
 * 后面都正常执行」—— 第一次弹一次，处置过就闭嘴：不然后面每个执行周期都要再问一遍。
 *
 * 按 **会话** 记，不按 jobId：轮次起点那条消息可能是 app 提前写的裸提示词
 *（只带 `pendingScheduledTaskRun` 标记、**没有** `openclawCronRunSessionKey`），
 * 从它身上解析不出 jobId —— 按 jobId 记会静音失败，退化成「每轮都弹」。
 * 会话 id 是手上现成的，没有解析失败这回事。
 *
 * 换到新会话（卡片上的「新建对话」）时，由调用方把**新会话**也一并静音，见
 * CoworkSessionDetail 的 handleOutputLimitNewChat —— 否则用户刚说完「不要再弹了」，
 * 新对话里立刻又冒一张。
 *
 * 刻意不落盘：进程重启（= 重新带环境变量起应用）就重置，测试想再验一遍直接重开；
 * 想永久静音就摘掉环境变量，这条路整个不参与。
 */
const silencedCronOverflowSessionIds = new Set<string>();

/** 这个会话的定时任务岔路口是不是已经处置过了。 */
export const isCronOverflowPromptSilenced = (sessionId: string | null | undefined): boolean => {
  const id = typeof sessionId === 'string' ? sessionId.trim() : '';
  return id !== '' && silencedCronOverflowSessionIds.has(id);
};

/**
 * 静音一个会话的定时任务岔路口 —— 在用户处置过这张卡片之后调（见 CoworkSessionDetail
 * 的 handleOutputLimitQuestionResponse），以及「新建对话」把新会话一并静音时调。
 */
export const silenceCronOverflowPrompt = (sessionId: string | null | undefined): void => {
  const id = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (id) silencedCronOverflowSessionIds.add(id);
};

/**
 * 定时任务轮次的岔路口 —— **不必等它真的报错，这一轮一开始就弹**。
 *
 * 2026-10-15 用户拍板（原话「我执行一个定时任务就要给我触发……这块 ask_user、
 * 是否超出上下文的选择」）：定时任务是无人值守的，上下文撑爆之前没人有机会拍板，
 * 等引擎报了 `Context overflow` 再弹就已经晚了 —— 那一轮已经白跑。
 *
 * **时序**：判据取「这一轮的起点是定时任务轮次」（`isScheduledTaskTurnStart`），且
 * **这一轮已经落定**。落定判据有两道，缺一不可：
 *
 *   1. 本函数内部：这一轮的起点不是消息表最后一条（起点之后已有消息）；
 *   2. **调用方**：会话状态已经不是 `running`（CoworkSessionDetail 的 activeError 里
 *      那道闸）。
 *
 * ⚠️ 只有第 1 道是**假落定** —— 轮次跑的过程中引擎会不断写入思考与工具消息，起点之后
 * 很快就有了消息，卡片会在这一轮还在跑的时候就冒出来。2026-10-15 用户报障「定时任务
 * 执行的时候我点击弹窗关闭，按道理应该结束的啊？为啥还在执行呢？」就是它：「关闭」那
 * 一支要去停用任务、取消活跃 run，可卡片弹得太早，那一轮根本还没结束。第 2 道才是真
 * 判据（会话状态由引擎在 run 收尾时置位），所以本函数**必须**跟它一起用。
 *
 * 当天在这里反复了一轮，两个方向都试过，最后落回「落定后弹」：
 *
 *   - 用户第一句抱怨是「我还在弹窗，还没选择，为啥定时任务就出来了？」—— 想让卡片
 *     早于结果出现，于是把「落定才弹」这道闸删掉，改成轮次**刚起跑**就弹；
 *   - 结果四条出路**全部**踩坑：「新建对话」撞 `Cannot fork a running session.`，
 *     「压缩并继续」对着一个还在跑的会话压 → 引擎回 `Nothing to compact` → 卡片留着
 *     → 再点就是死循环（用户的「点击跳过没反应」「压缩半天关不掉」）；
 *   - 根子上：**四条出路都要求当前轮次已结束**（fork 不收 running 会话、压缩要有可压的
 *     终态上下文、停用要停一个跑着的 run）。而「跟正常一致」本身就蕴含了这一点 ——
 *     真超限的卡片就出现在引擎报错（= 终态）那一刻。
 *
 * 所以卡片仍与正常超限**同一时刻**出现：这一轮跑完、结果落进会话，卡片随之弹出。
 *
 * **四条出路与真超限逐字一致**（2026-10-15 用户拍板，原话：「这块功能要正常的执行
 * 触发，给人家测试用的……比如我点击压缩，就要压缩，我点击新建就要新建，我点击关闭
 * 就暂停，我点击跳过就默认继续」）：
 *
 *   - 压缩并继续 → 真的压缩再续（`handleCompactAndContinue`）；
 *   - 新建对话   → 建新会话 + 换绑定时任务归属 + 在新会话里开跑（`handleOutputLimitNewChat`）；
 *   - ❌ 关闭     → 结束本轮，定时任务会话还要**停用任务**（"暂停"）；
 *   - 跳过       → 空答案落到默认主出路（第一条 = 压缩并继续）。
 *
 * 这张卡片存在的意义就是「提前拿到一张与真超限一模一样的卡片」，好让测试不攒上下文
 * 也能演练整条流程 —— 所以**任何一条出路都不许在这里被降级/掐掉**。当天走过一段弯路：
 * 一度用 `scheduledTaskTurnPrompt` 字段把四条出路全降成「只收卡片」（怕压缩在无溢出的
 * 会话上原地打转），结果用户点「新建对话」什么都不发生（报障：「我点击新建对话，为啥
 * 没在新的对话里面执行定时任务？」）。那个字段已整个删除 —— 合成对象不再带任何标记，
 * 与真错误走**同一条**处置路径。
 *
 * ⚠️ **客户端按不住引擎**，这一条别试图改：OpenClaw 没有停 cron 的 API
 * （`ScheduledTaskIpc.Stop` 是空壳，直接 return false），唯一能取消活跃 run 的是
 * **停用任务**（`toggleJob(id,false)` → 引擎侧 requestActiveCronJobCancellation），
 * 而停用会记一条取消的运行、并撞上引擎自己的失败重试钩子
 *（maybeAutoRetryModelUnavailable / maybeScheduleRateLimitRetry）——「按住再放行」
 * 会变成「取消 → 自动重跑 → 又按住」的死循环。所以这张卡片**不试图按住那一轮**：
 * 它与真超限同一时刻出现，用户的选择作用于「这一轮之后怎么办」。
 *
 * **只约束第一次**（2026-10-15 用户需求，原话：「就定时任务第一次执行的时候约束，
 * 有个测试功能，后面都正常执行」）：它是给测试用的 —— 正常要攒很长上下文才撞得到超限，
 * 测试没法复现。所以某一轮弹过、用户处置过之后，这个会话的岔路口就**静音**（见上面
 * silencedCronOverflowSessionIds 的说明），后面每一轮都走正常流程，一个字都不多问。
 *
 * ⚠️ 这里的「第一次」**不要**实现成「数一数这个会话里跑过几轮定时任务」：当天试过，
 * 用户会话里早就跑过好几轮，「第一个轮次」这个条件永远不成立，卡片反倒一次都弹不出来。
 * 正确做法是**处置过才静音**，而不是一上来就去数历史。
 *
 * 后续对话不受影响：普通轮次（用户手打的）压根不是定时任务轮次，这条恒不命中。
 *
 * 所以这条路**不看错误**，只合成一份「活动错误」交回既有的卡片链路。合成对象没有
 * 对应的错误消息，所以 `messageId` 取**这一轮起点那条 user 消息**的 id —— 它稳定、
 * 可持久化（记账用），且天然满足 sticky 快照的「之后再出现正常回复就算已经走出超限」
 * 判据。
 *
 * 为什么合成 ActiveCoworkError 而不是另开一条链路：题面、选项、以及三条出路的处置
 * （❌ / 新建对话 / 压缩并继续）全都围绕这份结构建的，另造一份等于把它们重写一遍。
 * 形态取 `contextFull`（把 `outputLimitNoSpace` 置真）—— 题干「这次对话的内容已经
 * 很长了」，两条出路正是「压缩并继续 / 新建对话」，与定时任务要问的事一致。
 *
 * ⚠️ 调用方（CoworkSessionDetail 的 activeError）**只在调试开关
 * `COWORK_CRON_OVERFLOW_PROMPT=1` 打开时才调它** —— 本函数自己不读开关：判据与开关
 * 分开，测试才能直接喂消息验形态。开关本身在 preload 的
 * `cowork.scheduledTaskOverflowPromptEnabled`。
 */
export const buildScheduledTaskTurnOutputLimitError = (
  messages: readonly CoworkMessage[] | null | undefined,
  sessionId: string | null | undefined,
): ActiveCoworkError | null => {
  const list = messages ?? [];
  // 这一轮的起点 = 尾部往前最近一条有正文的 user 消息（跳过的两类与 coworkActiveError
  // 的 findRetrySourceIndex 同源，免得两处对「哪条算起点」各认各的）。
  let startIndex = -1;
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const message = list[index];
    if (message.type === 'tool_use' || message.type === 'tool_result') continue;
    if (message.type === 'user' && hasText(message.content)) {
      startIndex = index;
      break;
    }
  }
  if (startIndex < 0) return null;
  const turnStart = list[startIndex];
  if (!isScheduledTaskTurnStart(turnStart)) return null;
  // **这一轮必须已经落定**（起点之后已经有消息了，不是正跑到一半）。
  //
  // 2026-10-15 当天在这里反复过一轮：先删掉这道闸（想让卡片在任务还没出结果时就弹），
  // 结果四条出路**全部**踩坑 —— 「新建对话」撞 `Cannot fork a running session.`
  //（coworkStore.forkSession 的守卫；main 侧那套「先停再 fork」只在源会话挂着
  // scheduledTaskId 且 isSessionActive 已落 false 时才过得去），「压缩并继续」对着一个
  // 正在跑的会话压 → 引擎回 `Nothing to compact (session too small)` → 卡片留着 →
  // 再点 → 就是用户连着报的「点击跳过没反应」「压缩半天关不掉」。
  //
  // 根子上：**四条出路都要求当前轮次已经结束**。这也正是「跟正常一致」的含义 ——
  // 真超限的卡片本来就出现在引擎报错（= 终态）那一刻，轮次还在跑时就不该有这张卡片。
  if (startIndex >= list.length - 1) return null;
  // 这个会话处置过一次就**不再弹**（用户需求「就定时任务第一次执行的时候约束，有个
  // 测试功能，后面都正常执行」）。判据与理由见上面静音集合的说明。
  if (isCronOverflowPromptSilenced(sessionId)) return null;

  const cronSessionKey = typeof turnStart.metadata?.openclawCronRunSessionKey === 'string'
    ? turnStart.metadata.openclawCronRunSessionKey
    : '';
  return {
    messageId: turnStart.id,
    title: i18nService.t('coworkContextOverflowCardTitle'),
    detailLine: null,
    detailText: null,
    suppressedMessageIds: [],
    action: 'retry',
    outputLimitStopped: false,
    // true → contextFull 形态（见 resolveOutputLimitPromptMode 的次序）。
    outputLimitNoSpace: true,
    contextOverflow: false,
    retryPrompt: turnStart.content,
    retryPayload: {
      skillIds: turnStart.metadata?.skillIds,
      kitIds: turnStart.metadata?.kitIds,
      imageAttachments: turnStart.metadata?.imageAttachments,
      selectedTextSnippets: turnStart.metadata?.selectedTextSnippets,
      browserAnnotations: turnStart.metadata?.browserAnnotations,
    },
    cronJobId: parseOpenClawCronSessionKey(cronSessionKey)?.scheduledTaskId ?? null,
  };
};

/** 问题 id —— 同时是判卷时在 `answers` 里取答案的键。 */
export const OUTPUT_LIMIT_QUESTION_ID = 'cowork-output-limit';

/** 主出路（整理后继续 / 直接继续）的选项文案。 */
export const outputLimitPrimaryLabel = (mode: OutputLimitPromptMode): string => i18nService.t(
  mode === 'replyTruncated' ? 'coworkOutputLimitContinue' : 'coworkContextOverflowCompactAndContinue',
);

/** 次出路（新建对话）的选项文案。 */
export const outputLimitNewChatLabel = (): string => i18nService.t('coworkOutputLimitNewChat');

/** 一个形态的三处文案：卡片标题、标题下的那行小字、主出路选项的小字。 */
interface OutputLimitCardCopy {
  title: string;
  description: string;
  primaryHint: string;
}

/**
 * 三个形态各写一套，集中成表而不是在 buildOutputLimitQuestions 里套三元 ——
 * 纵向排开才看得出哪个形态缺了哪句话（加第三个形态时最容易漏的就是这里）。
 */
const OUTPUT_LIMIT_CARD_COPY: Record<OutputLimitPromptMode, OutputLimitCardCopy> = {
  contextFull: {
    title: 'coworkContextOverflowCardTitle',
    description: 'coworkContextOverflowCardDescription',
    primaryHint: 'coworkContextOverflowCompactHint',
  },
  replyTruncated: {
    title: 'coworkReplyTruncatedCardTitle',
    description: 'coworkReplyTruncatedCardDescription',
    primaryHint: 'coworkOutputLimitContinueHint',
  },
  compactionFailed: {
    title: 'coworkCompactionFailedCardTitle',
    description: 'coworkCompactionFailedCardDescription',
    primaryHint: 'coworkCompactionFailedCompactHint',
  },
};

/**
 * 把「这段对话装不下了」拼成一次 **ask_user 形态的提问**。
 *
 * 为什么是提问而不是一张专用卡片（2026-10-10 用户拍板）：这套交互——题面、单/多选、
 * 「其他」输入、跳过 / 提交——早就做好了，设计稿也在（`CoworkQuestionWizard`），超限
 * 要不要接着做本质上就是**一次问用户**。另造一张卡片等于把同一套交互重画一遍。
 *
 * 字段与 `parseQuestionItems` 的契约对齐：
 *   - `question` 会被用作卡片标题（没有 `title` 时 `cardTitle` 就取它），
 *     所以题干不必在下面再重复一遍（`showQuestionHeading` 会因此为 false）；
 *   - `subtitle` 是标题下的那行小字；
 *   - `isOther: false` 关掉「其他 请输入自定义答案」—— 这个岔路口只有两条出路，
 *     不需要自由文本；
 *   - `optional: true` 让本题**允许空答案**：用户点「跳过」就是在说「你按默认来」，
 *     空答案交给 resolveOutputLimitChoice 落回默认主出路。不标的话，跳过会撞上
 *     通用的「每题必答」自查，换来一句「还有题目未作答，请作答后再提交」——
 *     用户点的是跳过，收到的却是报错（2026-10-15 用户报障）。
 *
 * **第一条选项就是那个形态的默认出路**（见 resolveOutputLimitChoice）—— 顺序别动。
 */
export const buildOutputLimitQuestions = (mode: OutputLimitPromptMode): Record<string, unknown>[] => {
  const copy = OUTPUT_LIMIT_CARD_COPY[mode];
  return [
    {
      id: OUTPUT_LIMIT_QUESTION_ID,
      question: i18nService.t(copy.title),
      subtitle: i18nService.t(copy.description),
      options: [
        {
          label: outputLimitPrimaryLabel(mode),
          description: i18nService.t(copy.primaryHint),
        },
        {
          label: outputLimitNewChatLabel(),
          description: i18nService.t('coworkOutputLimitNewChatHint'),
        },
      ],
      isOther: false,
      optional: true,
    },
  ];
};

/**
 * 合成一个 permission 请求，喂给 `CoworkQuestionWizard`。
 *
 * 这是 **renderer 自己造的**，引擎那侧没有人在等这个回答 —— 所以回执不能走
 * `coworkService.respondToPermission`（那条路会去找引擎的待答问题，找不到就静默丢），
 * 由 CoworkSessionDetail 直接处置。
 */
export const buildOutputLimitPermission = (
  sessionId: string,
  mode: OutputLimitPromptMode,
): CoworkPermissionRequest => ({
  sessionId,
  toolName: ASK_USER_QUESTION_TOOL_NAME,
  requestId: `cowork-output-limit:${sessionId}:${mode}`,
  toolInput: { questions: buildOutputLimitQuestions(mode) },
});

/**
 * 这张卡片最终走哪条出路：
 *
 *   - `primary`：整理后继续 / 直接继续 —— 用户点了第一条，或者交上来的答复认不出。
 *   - `newChat`：另开一个新对话（带上下文交接，见 handleOutputLimitNewChat）。
 *   - `dismiss`：关掉卡片，**这轮到此为止** —— 不压缩、不续写、什么都不做。
 */
export type OutputLimitChoice = 'primary' | 'newChat' | 'dismiss';

/** 用户按文案认出来的那条出路；认不出（答了别的）返回 null。 */
const matchOutputLimitAnswer = (
  updatedInput: Record<string, unknown> | undefined,
  mode: OutputLimitPromptMode,
): 'primary' | 'newChat' | null => {
  const answers = updatedInput?.answers;
  if (!answers || typeof answers !== 'object') return null;
  const raw = (answers as Record<string, unknown>)[OUTPUT_LIMIT_QUESTION_ID];
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (value === outputLimitPrimaryLabel(mode)) return 'primary';
  if (value === outputLimitNewChatLabel()) return 'newChat';
  return null;
};

/**
 * 这张卡片最终走哪条出路。
 *
 * **关掉卡片（右上角 ❌ = `behavior:'deny'`）走 `dismiss`** —— 2026-10-12 用户拍板：
 * 「点击关闭的时候不要压缩」。关掉就是这轮到此为止，什么都不做。
 *
 * 这条推翻了 2026-10-10 那次「跳过 / 关掉一律按主出路来」的拍板，原因就是那次拍板
 * 让 ❌ 变成了**静默地替用户选了第一条**：卡片上唯一的推动入口是个写着「取消请求」
 * 的图标（tooltip 见 i18n 的 coworkPermissionCancel），点下去却在跑压缩，用户毫无
 * 预期。❌ 在通用提问卡片上的语义本来就是「结束本轮」—— 这里回到那个语义。
 *
 * 认不出用户答复（答了别的）仍旧按默认主出路：那是用户**提交**了一份没对上的答案，
 * 不是放弃这轮，往前推比停在原地更符合预期（两条出路里「继续做」永远是安全的那条）。
 */
export const resolveOutputLimitChoice = (
  result: Pick<CoworkPermissionResult, 'behavior'> & { updatedInput?: Record<string, unknown> },
  mode: OutputLimitPromptMode,
): OutputLimitChoice => {
  if (result.behavior !== 'allow') return 'dismiss';
  return matchOutputLimitAnswer(result.updatedInput, mode) ?? 'primary';
};