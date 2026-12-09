import {
  classifyErrorKey,
  CoworkErrorI18nKey,
  looksLikeLocalizedErrorCopy,
} from '../../../common/coworkErrorClassify';
import type { CoworkBrowserAnnotationMessageBatch } from '../../../shared/cowork/browserAnnotations';
import {
  formatCoworkErrorDetailText,
  formatCoworkRawErrorDetailText,
  localizeCoworkErrorDetailValue,
  parseCoworkErrorDetail,
  sanitizeCoworkErrorBrandText,
} from '../../../shared/cowork/errorDetail';
import type { CoworkImageAttachmentPreview } from '../../../shared/cowork/imageAttachments';
import { parseOpenClawCronSessionKey } from '../../../shared/cowork/openclawCronSessionKey';
import type { CoworkSelectedTextSnippet } from '../../../shared/cowork/selectedText';
import {
  hasStructuredCoworkErrorCause,
  isEngineFailureFallbackText,
  resolveFriendlyCoworkErrorText,
} from '../../services/coworkErrorDisplay';
import { i18nService } from '../../services/i18n';
import {
  type CoworkImageAttachment,
  type CoworkMessage,
} from '../../types/cowork';
import { resolveScheduledTaskOnlyErrorKey } from '../scheduledTasks/utils';
import { hasText, isScheduledTaskTurnStart } from './messageDisplayUtils';

/**
 * 「当前这一轮挂了」的错误条状态推导。
 *
 * cowork 的错误不是独立状态，而是转录里的一条消息（`metadata.error` /
 * `metadata.errorDetail` / `metadata.isError`）。输入框上方的错误条只在
 * **会话尾部最新一条有内容的对话消息就是错误**时显示：用户一发新消息或点重试，
 * 尾部就换成了正常消息，错误条自动消失，不残留历史错误。
 *
 * 一次失败往往连落好几条错误（「模型不允许」后面又跟一条「模型请求失败」）。
 * 从尾部那条往上连着挂的都算这一组：文案取尾部那条，技术详情把整组汇总起来，
 * 组内消息 id 一并交给对话流去重（`suppressedMessageIds`）—— 错误只在一处讲。
 */
/**
 * 这条错误属于哪一类「该做的事」。
 *
 * 2026-09-28 的分类口径：**原样重发结果必然相同**的错误（换模型、充值、重新
 * 登录）与其余可重试的（限流 / 超时 / 网络 / 服务端 / 通用失败…）分开。当时它
 * 决定错误条主按钮的文案与行为（换成「去充值」这类动作）；
 * **2026-10-08 用户拍板错误条「永远都是重试」之后，按钮不再消费它** —— 现在
 * 只剩一个用途：驱动「同一类错误反复出现（≥3 轮）时在技术详情末尾补一句提醒」
 *（见 withRepeatHint / countRepeatedActionErrors）。
 *
 * 2026-10-10 补：那条「永远都是重试」当天开过一个**定点例外**（对
 * `stopReason=length` 换成「继续 / 新建对话」），但同一天就被用户收回 —— 输出长度
 * 上限的两种形态都改走输入框槽位的**提问卡片**（复用 CoworkQuestionWizard，题意拼装
 * 见 outputLimitPrompt.ts），错误条这边一行没留（理由见 CoworkModelErrorNotice 的
 * 组件注释）。所以现在**没有例外**：错误条上的按钮就是「重试」。
   *
   * 2026-10-12 再补：同一条路当天又收下第三种形态 —— 上下文溢出、引擎的自动整理没能
   * 腾出空间（下面 ActiveCoworkError.contextOverflow）。它同样是「先挪出错误条」而不是
   *「在错误条上换一个按钮」，「没有例外」这句依然成立。
 *
 * 例外当时也**不走这个 action 类型**，走的是 ActiveCoworkError.outputLimitStopped
 * —— 那个字段现在改喂提问形态（见 resolveOutputLimitPromptMode），action 仍然只用于
 * 下面这一件事。
 */
export type CoworkErrorActionKind = 'retry' | 'switchModel' | 'recharge' | 'relogin';

export interface ActiveCoworkError {
  messageId: string;
  /** 面向用户的友好主文案（复用 cowork 的错误分类 + i18n）。 */
  title: string;
  /** 一行技术摘要，形如 `glm-5 | model not allowed: ...`；没有 errorDetail 时为 null。 */
  detailLine: string | null;
  /** 技术详情全文（多行 `key: value`），展开后展示；没有 errorDetail 时为 null。 */
  detailText: string | null;
  /**
   * 已被这条错误条接管的转录消息 id —— 尾部连着挂的那一组错误（可能不止一条，
   * 比如「模型不允许」后面又跟一条「模型请求失败」），对话流里不再重复渲染。
   */
  suppressedMessageIds: readonly string[];
  /**
   * 这条错误该做的事（分类依据见 CoworkErrorActionKind）。**不再决定错误条的
   * 按钮** —— 按钮恒为重试，见该类型的说明。
   */
  action: CoworkErrorActionKind;
  /**
   * 这一轮是被模型**输出长度上限**截断的（引擎 `stopReason=length`）。
   *
   * 这个字段现在只喂给 resolveOutputLimitPromptMode（→ `replyTruncated` 形态，即
   *「这一轮有可见输出、只是没写完」）。2026-10-10 用户拍板它不再是错误：错误条上那个
   *「继续 / 新建对话」按钮当天下线，改走输入框槽位的提问卡片；**2026-10-19 用户再拍板
   * 那张卡片也不弹了** —— 检测到这个形态直接**自动重发上一条用户消息**（与手动点错误条上
   * 的「重试」同一个动作，整轮重跑），跑满三次还撞才把决定权交回给用户（判据与理由见
   * CoworkSessionDetail 的 autoContinueState）。
   * 判定见 isOutputLimitStopMessage。
   */
  outputLimitStopped: boolean;
  /**
   * 这条输出上限是**上下文窗口写满**的形态 —— 引擎一个字都没吐出来（原文
   * "Agent couldn't generate a response."，归类为 ModelNoVisibleReply）。
   *
   * 与上面那种分成两个字段，是因为处置相反：这种形态**得先整理上下文**才能接着做
   *（原样发一句「继续」出去，还是那份顶穿窗口的上下文，输出额度照样被夹到 1 个
   * token，原地再撞一次）。判据见 isOutputLimitNoSpaceMessage。
   *
   * 名字里的 "NoSpace" 说的正是这件事 —— 窗口没有空间了。至于「要不要新建对话」，
   * 那是整理**之后**才轮到的问题：压缩后的占用若仍然偏高，由既有的 sessionHandoff
   * 卡片（「开新对话」）接手（coworkService 的 evaluateSessionHandoff）。
   */
  outputLimitNoSpace: boolean;
  /**
   * 这条错误是「模型这一轮只出了思考、一个字没吐出来」（归类 `ModelNoVisibleReply`，
   * 引擎原文 "Agent couldn't generate a response."）—— 2026-10-31 用户现场（截图）。
   *
   * **这个字段本身不改变任何呈现**，它只是把判据交给渲染层（CoworkSessionDetail 的
   * outputLimitPromptMode）：上下文占用同时到 danger 档（≥90%）时，这一轮按
   * 「内容很长、不是报错」处理 —— 复用 contextFull 那张 ask_user 提问卡片
   *（压缩并继续 / 新建对话），红条 warning 不弹（用户原话：「本身只是内容很长了，
   * 不是报错……直接组件复用就行」）。占用没到 danger 时照旧走红条 —— 那可能是
   * 模型偶发没吐字，与上下文无关，重试才是正路。
   *
   * 与 `outputLimitNoSpace` 的分工：那边要求 stopReason=length（写满、连输出额度
   * 都被夹没的形态）；这边恰恰相反 —— reasoning-only 轮**没有** stopReason，
   * 判据只剩归类本身。
   */
  modelNoVisibleReply: boolean;
  /**
   * 这一轮是被**上下文溢出**顶掉的 —— 引擎自己报了 `Auto-compaction failed
   * (Context overflow: prompt too large for the model (precheck).)`，它的**自动**
   * 整理没能把窗口腾出来（2026-10-12 诊断包 698a3a45 现场）。
   *
   * 为什么与上面两个字段分开：来路不同（那两个是 stopReason 这条**机器判据**，
   * 这个是引擎原文里的自主判词），出路也不同 —— 它比 `outputLimitNoSpace` 更靠后
   * 一步：那边是「还没试过整理」，这边是「整理已经失败过一次」。
   *
   * ⚠️ 2026-10-15 当天摘过又装回：摘的时候记的理由是用户那句「这块上下文压缩失败，
   * 重试，如果还是失败按照普通报错显示懂么？不然人家不理解」，**当天用户澄清那句话
   * 被读反了** ——「要弹……这块本身是跟 agent 进行的交互功能，进行拆分用的。我是说
   * 对话过程中的上下文压缩失败的报错**要处理**懂么」。所以它照旧喂给
   * resolveOutputLimitPromptMode 的 `compactionFailed` 形态，与其他两种同款。
   *
   * 它同时被下面 `hasNamedCause` 当作「这一轮有结构化原因」的判据之一。
   *
   * 历史（2026-10-10 拍板）：原先它只喂给提问卡片的 `compactionFailed` 形态，与那两个
   * 字段一样**不走错误条** ——「这段对话装不下了，怎么办」被归成「上下文交互提醒」而不是
   * 报错，统一在输入框槽位问一句。判据见 isContextOverflowMessage。
   */
  contextOverflow: boolean;
  /**
   * 这一轮是被**上游内容安全审核**拦下来的（判据见 isContentFilteredMessage）。
   *
   * 2026-10-21 用户曾拍板这类失败**不给重试入口**（冯岩现场，Mac 会话 918493c7
   * 诊断包）：那颗按钮的动作恒为「把上一条用户消息原样再发一次」，而拦下它的正是
   * 那条消息本身，用户当场连点六次、六次被拦，输入 token 从 207k 涨到 270k。
   *
   * ⚠️ **2026-10-27 用户推翻**：按钮照常渲染，正常重试。理由是我们已经把处置建议
   * 写进了提示文案（「当前内容未通过模型服务的安全审核，本轮已停止。请调整相关内容
   * 后重新发送。」），点不点、怎么改由用户自己判断；界面不替他拿掉出口。字段本身
   * 保留给文案/未来判据用，但**不再有任何地方据此摘按钮或置灰**。
   */
  contentFiltered: boolean;
  /**
   * 错误之前最近一条 user 消息的原文，重试就是把它原样再发一次。
   * 错误条按钮恒为重试（见 CoworkErrorActionKind），所以它始终是重试载荷。
   * 为空时**不再置灰**（2026-10-27 用户拍板：按钮永远可点）；载荷怎么兜底见
   * CoworkSessionDetail 的 retryActiveErrorOnce。
   */
  retryPrompt: string | null;
  /** 重发要一并带回的能力选择与附件。 */
  retryPayload: {
    skillIds?: string[];
    kitIds?: string[];
    imageAttachments?: CoworkImageAttachment[];
    /**
     * 出错那条 user 消息落库时留下的**预览图**（2026-12-08）。落库消息里只有它、没有
     * imageAttachments，所以重试要带回原图只能按它上面的 localPath 重新读文件 —— 见
     * restoreImageAttachments。
     */
    imageAttachmentPreviews?: CoworkImageAttachmentPreview[];
    selectedTextSnippets?: CoworkSelectedTextSnippet[];
    browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
  };
  /**
   * 这一轮的失败来自哪次定时任务运行（引擎 cron finished 事件里的 jobId）。
   *
   * 2026-10-13 用户现场：定时任务会话里点「重试」只是把上一条用户消息再发一次
   *（普通对话轮，没有 job 上下文），引擎不会按 `delivery.mode = announce` 投递，
   * 于是「对话页重试了、钉钉没收到、任务本身也没重跑」。有 jobId 时按钮改走
   * ScheduledTaskIpc.RunManually 重跑该任务，投递与记录才跟着回来。
   *
   * 两个来路，前者优先：
   *   1. 错误消息 metadata.cronJobId —— 主进程 cron 失败出口直接写下的；
   *   2. 这一轮入口那条 user 消息的 openclawCronRunSessionKey
   *     （`agent:<agentId>:cron:<jobId>:run:<runId>`）里解析出来的。
   * 普通对话失败两个都没有，恒为 null（按钮照旧「重试」）。
   */
  cronJobId: string | null;
  /**
   * 这一轮失败是因为**定时任务归属的数字员工已被删除**（归类 CronAgentDeleted，
   * 2026-12-03 用户拍板）。
   *
   * 与 contentFiltered 不同，这个字段**会**决定按钮：任务已由主进程自动停掉
   * （CronJobService.disableJobForDeletedAgent），而定时任务轮的「重试」走
   * runManually(resumeIfPaused: true) —— 点下去等于把刚停掉的任务重新打开，
   * 再以同一句话失败一次。所以这一条不给重试入口，用户该做的是去编辑任务、
   * 改选执行员工（文案里已经写明）。数字员工有专门的人设、技能和操作指引，
   * 也不改成「用普通对话继续」—— 那会得到不一样的结果。
   */
  cronAgentDeleted: boolean;
}

const DETAIL_LINE_MAX_CHARS = 240;

/**
 * 只有 system / assistant 才可能是模型级或任务级错误。工具结果同样带
 * `metadata.isError`（工具执行失败），不能让它点亮模型错误条。
 */
const ERROR_BEARING_TYPES: ReadonlySet<CoworkMessage['type']> = new Set(['system', 'assistant']);

/**
 * 引擎失败时会把兜底文案合成一条**普通 assistant 消息**写进转录 —— 没有
 * `metadata.isError`、也没有 `metadata.error`（见
 * openclawRuntimeAdapter 的 isOpenClawFailureFinalText 与 cron 历史同步路径），
 * 所以它一直是「不在错误条管辖范围内」的普通回复。可它和真正的错误消息说的是
 * 同一件事：这一轮挂了。不把它算进来，错误条就会和它在对话流里各讲一句 ——
 * 2026-09-26 用户实证：「当前余额不足，请企业管理员充值后继续使用」（错误条，
 * 取自带 errorDetail 的 system 消息）与「模型请求失败，请重试…」（对话流里的
 * 兜底消息）并排出现，用户以为是两个报错。
 *
 * 2026-09-29 补充：这条判定的作用范围收窄了。整组错误都没给出具体原因时
 *（引擎只剩 GENERIC），错误条**整个不弹**（见 resolveActiveCoworkError 里那段
 * 判断），用户只看得到对话流里引擎自己那条结果。所以上面这段「并进错误条」只在
 * 组里另有一条说得清原因的错误时才生效 —— 那正是 2026-09-26 那个现场的形状
 *（欠费系统消息 + 兜底消息并排，前者有 errorDetail、说得清，所以照旧弹）。
 */
const isEngineFailureFallbackMessage = (message: CoworkMessage): boolean => (
  message.type === 'assistant'
  && message.metadata?.isThinking !== true
  && isEngineFailureFallbackText(message.content)
);

/**
 * 暂停通知（操作者亲手停用任务）的统一识别：`type:'system'` + 暂停 errorKey。
 * 覆盖两种落库形态 —— 1112 起带 metadata.error 的新形态，与 1112 前只带 errorKey
 * 的存量形态（见 isLegacyCronDisabledNotice 的说明）。errorKey 判据的纪律同
 * sessionTailHasCronDisabledNotice：这个 key 只会由暂停出口落，别的出口不会写它。
 */
const isCronDisabledNotice = (message: CoworkMessage): boolean => (
  message.type === 'system'
  && message.metadata?.errorKey === CoworkErrorI18nKey.CronRunDisabledByOperator
);

/**
 * 定时任务归属的数字员工已被删除（CronAgentDeleted，2026-12-03 用户拍板）：任务
 * 已被主进程自动停掉，错误条据此不给「重试」入口（见 ActiveCoworkError.cronAgentDeleted）。
 * 只认落库的 errorKey —— 这是主进程我们自己写下的标记，引擎原文里的 agentId 不外露。
 */
const isCronAgentDeletedMessage = (message: CoworkMessage): boolean => (
  message.metadata?.errorKey === CoworkErrorI18nKey.CronAgentDeleted
);

/**
 * 2026-11-07 ~ 2026-11-12 窗口期落库的**存量**暂停通知：1107 第三态只带 errorKey、
 * 不带 `metadata.error`（中性通知形态）。1112 拍板翻案后 settleCronRunDisabledByOperator
 * 落库带 error，新消息没问题；但存量那条（用户 2026-11-13 报障现场，会话 61c660ba
 * seq 118「测试8」）永远不满足下面 isError/error 两个判据 → warning 一次都不弹，
 * 暂停通知只以提示卡躺在消息流里 —— 与拍板口径正好相反。
 *
 * ⚠️ 绝不能放宽成「带 errorKey 就算 error-bearing」：CronSilentCompletion /
 * TurnRetriesExhausted / CronRateLimitExhausted 等一整族中性告知落库时**刻意**只带
 * errorKey 不带 error（见 coworkErrorClassify 与 openclawRuntimeAdapter 各处的注释），
 * 卷进来会把成功轮渲染成红色待办、把警告条弹到本不该弹的位置。
 */
/**
 * 【2026-12-07 用户拍板，口径收敛】一条消息是不是「这一轮失败了」的判词。
 *
 * 用户原话：「报错组件默认走 warning；err 跟 warning 互斥，历史的报错走 err，当前
 * 最新的报错走 warning」。
 *
 * 所以这里只回答一个问题：**这条消息是不是在说「这一轮挂了」**。三条来路，任何一条
 * 命中就算：
 *   1. 主进程标了 isError / 写了 metadata.error（绝大多数报错出口）；
 *   2. 引擎失败时合成的兜底助手消息（见 isEngineFailureFallbackMessage）；
 *   3. 暂停通知（两种落库形态，见 isCronDisabledNotice）。
 *
 * ⚠️ 上面第 262 行那段「绝不能放宽成带 errorKey 就算」的告诫仍然成立：成功告知
 *（静默完成、重试预算用尽……）只带 errorKey、不带 error，它们**不是**失败，不在
 * 这里卷进来。它们不上 warning 靠的是「不算失败」，而不是「算失败但被例外」。
 */
const isLegacyCronDisabledNotice = isCronDisabledNotice;

export const isCoworkErrorBearingMessage = (message: CoworkMessage): boolean => (
  ERROR_BEARING_TYPES.has(message.type)
  && (message.metadata?.isError === true || hasText(message.metadata?.error))
) || isEngineFailureFallbackMessage(message) || isLegacyCronDisabledNotice(message)
  || isFailureNoticeMessage(message);

/**
 * 【2026-12-07】这条消息是不是「这一轮挂了，但主进程没按报错的格式落库」。
 *
 * 只有两个 key：模型响应超时 / 网络中断的中性提示（ModelResponseTimeoutNotice /
 * NetworkErrorNotice）。2026-10-22 用户拍板「这两类不要出现点击重试」，当时的做法是
 * 落成**不带 metadata.error** 的中性提示 —— 副作用是它不再被当成报错：warning 不弹，
 * 底部那行「任务执行失败」又因为「warning 没弹」而照常显示，于是并排两条。
 *
 * 2026-12-07 起这类失败**同样上 warning**。warning 上的「重试」按钮 2026-12-08 恢复
 * （此前 12-07 ~ 12-08 之间不带，用户拍板「要重试按钮」）：重试现在会带上原图，
 * 超时后点它就是重做刚才失败的那一轮。它们算失败，所以在这里被认作报错。
 *
 * ⚠️ 名单只有这两个，别顺手加：别的只带 errorKey 的消息都是成功/中性告知。
 */
const NOTICE_KEYS_THAT_ARE_FAILURES: ReadonlySet<string> = new Set<string>([
  CoworkErrorI18nKey.ModelResponseTimeoutNotice,
  CoworkErrorI18nKey.NetworkErrorNotice,
]);

/** 这条「中性提示」其实说的是这一轮失败了（见 NOTICE_KEYS_THAT_ARE_FAILURES）。 */
export const isFailureNoticeMessage = (message: CoworkMessage): boolean => (
  typeof message.metadata?.errorKey === 'string'
  && NOTICE_KEYS_THAT_ARE_FAILURES.has(message.metadata.errorKey.trim())
);

/**
 * 「报错已经属于历史」的分界信号 —— 收掉输入框上方 warning 的依据
 * （2026-11-11 用户拍板二次收敛：**只看报错是不是最新的**）。
 *
 * 报错之后对话已推进过的两种形态：
 *  - **用户又发了消息**：新一轮对话开始，历史报错不能再挂 warning —— 否则新对话
 *    被那条旧报错拦在输入框上方（用户原话「没办法使用 warning，不然新对话会被
 *    拦截发送」）。报错回到消息流里的卡片样式。
 *  - **成功的 assistant 回复**：有正文、不是思考流、也不是引擎失败时的那句兜底
 *    文案（后者由 isEngineFailureFallbackMessage 划到「错误」那边去了）。
 *
 * **不算**推进：中性系统通知、thinking 流、tool 消息 —— 报错后面只跟着这些时，
 * 它仍是「最新的报错」，warning 照挂（2026-11-11 测试反馈的现场：余额报错之后跟了
 * 一条暂停通知，报错正是最新的、该走 warning，原先却被「尾部不是错误」整个吞掉）。
 * ⚠️ 2026-11-12 拍板后暂停通知本身已是 error-bearing（1112 落库带 error，1113 起
 * 存量 errorKey-only 形态也由 isLegacyCronDisabledNotice 兜住），所以「报错 → 暂停
 * 通知」的尾部在倒扫时**先命中暂停通知自己**（它是更新的报错，且是 run 终局），
 * 不会再走到这里问它算不算推进 —— 本分支认的中性通知只剩真正告知类的 key。另有成功的系统告知：定时任务「静默完成」
 * （CronSilentCompletion，成功的一种形态）。
 */
const isHistoricizingMessage = (message: CoworkMessage): boolean => {
  if (message.type === 'user') return true;
  if (message.type === 'assistant') {
    return message.metadata?.isThinking !== true
      && !isEngineFailureFallbackMessage(message)
      && hasText(message.content);
  }
  if (message.type === 'system') {
    return message.metadata?.errorKey === CoworkErrorI18nKey.CronSilentCompletion;
  }
  return false;
};

/**
 * 【2026-12-07 用户拍板】纯状态播报 —— 客户端某个状态转变的通知，**不是这一轮的报错**。
 *
 * 与下面 CONVERSATION_ONLY_ERROR_KEYS 的分工：那边的仍是失败、仍要在对话流里讲；这边
 * 的连对话流都不进。共同点是**报错另有其人** —— 它们出现时，同一轮里必定还有一条真正的
 * 失败判词（或者这一轮其实是成功的）。结论显示在别处（定时任务详情页的黄条）。
 */
const STATUS_BROADCAST_ONLY_ERROR_KEYS: ReadonlySet<string> = new Set<string>([
  CoworkErrorI18nKey.CronAutoFallbackEngaged,
  CoworkErrorI18nKey.CronAutoFallbackExhausted,
  CoworkErrorI18nKey.CanvasGeometryUnresolvedNotice,
]);

/**
 * 只在对话流里讲、**不上升为输入框上方错误条**的错误。
 *
 * ⚠️【2026-12-07 用户拍板，口径翻转】「最新的报错不管什么类型都要显示 warning 组件」。
 * 此前这里是「默认不上 warning、逐个 key 申请上抬」—— 每新增一种报错形态就是一个
 * 漏洞。同一个问题（warning 不弹 + 底部「任务执行失败」并排成两条）两个月里修了不下
 * 七次，每次都是把一个 key 挪出例外集合（11-12 暂停、11-13 存量暂停、11-24 Auto 介入、
 * 12-01 引擎连接中断 / 引擎准备超时、12-02 引擎重启打断……）。现在**默认上 warning**，
 * 这里只剩真正的「告知，不是这一轮的失败」：
 *   - 状态播报（已移到上面 STATUS_BROADCAST_ONLY_ERROR_KEYS）；
 *   - 投递没送达（CronDeliveryTargetUnavailable）—— 模型这一轮**跑成了**，只是结果
 *     没送出去，重跑整个任务只会再花一次钱；
 *   - 「客户端的重试链已走完」（限流 / 超时预算用尽）—— 本轮失败原文早由各自的出口落过。
 *
 * ⚠️ 往这里加 key 之前先想清楚：**它是不是这一轮的失败**。是失败就别加。判断依据只有
 * 一条：这条消息出现时，用户还需要**知道这一轮挂了**吗。需要 = 失败，上 warning；
 * 不需要（已经知道，或这一轮根本没挂）= 告知，才可以留在这里。
 *
 * 以下 2026-10-19 的原始拍板保留作记录（当时为什么让这几条留在对话流）。
 *
 * 2026-10-19 用户拍板（原话：「报错信息按照我发的这种格式展示」——指的是对话流里
 * 那种圆角框 + 图标 + 一行文案的样子，不是输入框上方那颗带红按钮的错误条）。
 *
 * 为什么它们跟别的错误反着来：这两条都是**告知**，不是待办。「这一轮挂了、你重试一下」
 * 才该占住输入框上方那个位置；而它们说的是「这个任务该换个模型了」／「结果没送到渠道去」
 * —— 本轮失败（或其实已经成功）早由各自的出口结算过，顶上再挂一颗「重试」（真点下去会
 * 重跑那个任务）只会把同一堵墙再撞一次。留在对话流里，用户翻回去还能看见当时的判词。
 *
 * 按 key 精确命中，而不是按文案或按轮次类型 —— 别把它当成「以后报错都往对话流里塞」
 * 的口子。
 */
const CONVERSATION_ONLY_ERROR_KEYS: ReadonlySet<string> = new Set<string>([
  CoworkErrorI18nKey.CronRateLimitExhausted,
  /**
   * BUG-004（2026-11-03）：超时自动重试额度用尽 —— 与上面限流那条同构的**告知**：
   * 客户端已经把能做的（3 次同模型重跑）做完了，本轮失败与报错原文早由各自的出口
   * 落过；顶上再挂一颗「重试」只会把同一堵墙撞第四次。留在对话流里（形态与理由
   * 同 CronRateLimitExhausted，详见其注释与 surfaceCronTimeoutRetriesExhausted）。
   */
  CoworkErrorI18nKey.CronTimeoutRetriesExhausted,
  /**
   * 定时任务跑完了、正文也产出了，**只有投递没成功**：目标渠道未启用/未配置，
   * 引擎原文 `Unsupported channel: <channelId>`（2026-10-20 补）。
   *
   * 与上面那条同构：这是一条告知，不是待办。顶上那颗「重试」点下去重跑的是**整个
   * 任务** —— 模型再跑一遍、再花一次钱，而渠道还是没启用，必然以同一条错误收场。
   *
   * 用户 2026-10-20 报障的正是这个形状（会话 6c80b56a，job 27822e75「科技早报」）：
   * 会话里正文完整，输入框上方却压着一条红色「本次任务已执行完成，结果未能发送到
   * 目标渠道…」，用户读成「本地定时任务执行报错了？但是产出了一部分了」。文案本身
   * 没问题（已写明任务执行完成、模型和网络均正常），问题只在于它占住了「待办」的位置。
   * 判据链（本机 main-2026-10-20.log，16:11 那一轮）：`embedded run agent end …
   * isError=false`（模型侧成功）→ 547ms 后 `outcome=error error="Unsupported channel:
   * dingtalk-connector"` → `running -> error`。
   *
   * 留在对话流里：renderSystemMessage 照常渲染成一张系统消息卡片，用户回翻还看得见
   * 那句「请在渠道设置中启用该渠道」的指引。
   *
   * ⚠️ 会话 status 仍会被主进程标成 `error`（引擎把 run 与 delivery 当成一件事，
   * 见 delivery-dispatch 的 failDeliveryTarget 返回 `status:"error"`）—— 本轮刻意
   * 不动它：动 status 会牵连 settleCronRunWithoutOutput / syncChannelSessionRunStatus
   * 等多个结算出口，风险大于收益。用户能感知到的变化是「不再被红条拦在输入框上方」。
   */
  CoworkErrorI18nKey.CronDeliveryTargetUnavailable,
  /**
   * [2026-11-24] 恢复受阻：原模型已下架，任务留在 Auto 继续跑。告知「去
   * 改配置」而不是「点重试」—— 重试解决不了模型下架。同族同处置。
   *
   * [2026-12-07] 它留在本集合的前提：同一轮里**另有一条真实的失败判词**上抬
   * warning（见 resolveActiveCoworkError 对本 key 的让位）。Auto 介入提示与六连败
   * 关闭两条已移到 STATUS_BROADCAST_ONLY_ERROR_KEYS —— 它们连对话流都不进。
   */
  CoworkErrorI18nKey.CronAutoFallbackModelUnavailable,
]);

/**
 * ⚠️ **不在这个集合里**：CronRunDisabledByOperator「操作者亲手停用任务」。
 *
 * **2026-11-12 用户拍板移出**（原话「我要求这块的报错走 warning」）—— 暂停那一轮
 * 现在走输入框上方的 warning 组件，卡片也回到红色错误样式。
 *
 * 决策史（此前翻过三轮，均已被这次拍板推翻，留作记录别再翻回去）：
 *   - 2026-10-10 静默结算；
 *   - 2026-10-12 落错误条（用户读成「任务出故障了」）；
 *   - 2026-11-07 第三态：主进程落**不带 metadata.error** 的中性通知、只留在对话流，
 *     本集合收下旧版存量形态（带 error + 暂停 key）兜底；
 *   - **2026-11-12 拍板**：暂停也上抬 warning。主进程落库改为带 `metadata.error`
 *     （见 settleCronRunDisabledByOperator），本集合同步移出。
 *
 * ⚠️ 别顺手翻掉 CronRunCancelledByOperator（删除任务 / 取消某次运行）：那句是另一
 * 件事，维持错误条行为不动（重试按钮还有「重跑那个任务」的实际出路）。
 */

/**
 * ⚠️ **不在这个集合里**：CronRunNoResult「这一轮没有跑完，也没有任何结果」。
 * 2026-11-05 它曾被收进来（现场：钉钉私聊 job fa5805df，会话中部躺着 11:01 /
 * 11:09 两条丢终态的历史判词，尾部是 18:13 的「已正常完成」，用户读成「同一轮
 * 既完成又失败」）；2026-11-11 用户拍板「**只看报错是不是最新的**」后移出：
 *
 *   - 11-05 那个现场由尾扫自然兜住，不再需要这条豁免：resolveActiveCoworkError
 *     从尾部倒扫，先命中 18:13 的 CronSilentCompletion（isHistoricizingMessage
 *     认它）→ return null，warning 不弹；错误照常留在消息流里当历史卡片。
 *   - 而豁免留在集合里的唯一剩余作用，是把**尾部就是这条错误**的现场也一并拦掉
 *     —— 2026-11-11 13:37 实证（job 955dccb3「娱乐新闻推荐」：13:37 唤醒 →
 *     13:40:39 落 CronRunNoResult，是会话最后一条），用户原话「我当前的这条定时
 *     任务，是最后一条啊？应该展示warning组件啊？」。任务执行没跑完就是当前执行
 *     报错，与 CronRunInterruptedByRestart（同日已从 SYSTEM_LEVEL_ERROR_KEYS
 *     移出，见那段注释）同一口径：最新 → 上抬 warning，历史 → 消息流卡片。
 *   - 移出后 11-07 现场（turnHasCronFailureNotice 的立身之本）不再依赖第三条
 *     来路：NoResult 上抬 warning → suppressFailureActivity（= Boolean
 *     (activeError)）为真，底部「任务执行失败」行照旧被收掉。

/**
 * 导出给渲染侧用：AssistantTurnBlock 要把它从「本轮报错组」里摘出去 —— 它跟引擎那条
 * 「这一轮失败了」不是同一条信息，并进同一组就只剩第一条渲染，这条又没了。
 * 2026-10-19 由调试面板发现（见 isSupersedableCoworkError 的注释）。
 */
/** 这条消息是不是「纯状态播报」（不是这一轮的报错，见 STATUS_BROADCAST_ONLY_ERROR_KEYS）。 */
export const isStatusBroadcastOnlyError = (message: CoworkMessage): boolean => (
  typeof message.metadata?.errorKey === 'string'
  && STATUS_BROADCAST_ONLY_ERROR_KEYS.has(message.metadata.errorKey.trim())
);

export const isConversationOnlyError = (message: CoworkMessage): boolean => {
  if (typeof message.metadata?.errorKey !== 'string') return false;
  const key = message.metadata.errorKey.trim();
  return CONVERSATION_ONLY_ERROR_KEYS.has(key) || STATUS_BROADCAST_ONLY_ERROR_KEYS.has(key);
};

/**
 * **系统级**报错 —— 成因在本机引擎 / 网关 / 会话基础设施，不是「这一轮模型请求 /
 * 上下文输出」本身（2026-11-11 用户拍板口径：输入框上方的 warning 只承接 agent
 * 输入交互、上下文输出这一链路的报错；引擎启动这类系统 message 报错留在对话流里
 * 照常渲染成卡片）。
 *
 * 判定按 key 精确命中（与 isConversationOnlyError 同构），不按文案反推 —— 多条
 * 余额文案共用同一句话的前车之鉴见 getSystemMessageErrorKey 的注释。**唯一例外**
 * 是 errorKey 落库之前（2026-10-12 起 buildRuntimeErrorMetadata 才写）的历史消息：
 * 它们只有 metadata.error / content 里的引擎原文，两道闸（这里与
 * AssistantTurnBlock renderSystemMessage 的收卡片判定）都只认 key 的话整条漏过 ——
 * 2026-11-11 报障实证：11-09 落库的 `Agent "twin-…" no longer exists in
 * configuration`（无 errorKey）在新包上被反推出 AgentConfigMissing，卡片被收走、
 * 错误条照弹「这个数字分身当前不可用」，把两天前已自愈的瞬时错当成了当前错。
 * 所以对**无 key** 的消息回落一次 classifyErrorKey（优先 metadata.error，与
 * getSystemMessageErrorKey 同一优先级）：能分到系统级 key 的按系统级走 —— 卡片
 * 留在对话流里当历史痕迹，不上抬 warning。有 key 的仍只认 key（key 压过文案，
 * 语义见 hasNamedCause 里那段说明）。
 *
 * 【2026-12-07 用户拍板，口径翻转】「最新的报错不管什么类型都要显示 warning 组件」。
 * 引擎未就绪、网关正在重启这类报错，是最新的那条时**也上 warning**。所以下面那个
 * 集合现在**恒为空**。原先的成员与每一条的决策史挪到了紧跟其后的
 * RETIRED_SYSTEM_LEVEL_ERROR_KEYS 里，只为留档 —— 它不参与任何判断。
 */
const SYSTEM_LEVEL_ERROR_KEYS: ReadonlySet<string> = new Set<string>([]);

/**
 * 【留档，不参与判断】曾经被归为「系统级」的报错 key，以及每一条的决策史。
 *
 * 这些 key 现在**全部上 warning**（最新时）。保留这份清单和注释，是因为它记录了同一个
 * 问题被反复修复的完整过程 —— 加进这个集合的每一个 key，后来都在现场制造出
 * 「warning 不弹 + 底部『任务执行失败』并排两条」，再被逐个请出去。
 *
 * 导出只为了告诉 TypeScript「它是有意保留的」；**没有任何代码读它**，也别去读 ——
 * 判断「上不上 warning」只看 SYSTEM_LEVEL_ERROR_KEYS（现为空）。
 */
export const RETIRED_SYSTEM_LEVEL_ERROR_KEYS: ReadonlySet<string> = new Set<string>([
  /** 引擎未就绪（会话建立时网关还没起来）。 */
  CoworkErrorI18nKey.EngineNotReady,
  /**
   * ⚠️ **不在这个集合里**：GatewayDisconnected「引擎连接中断 —— 已建立的连接
   * 断了，这一轮被打死」。2026-12-01 测试反馈（诊断包 生成一个 xlsx 记录本周开支
   * 3b418c3a）：引擎事件循环被占满 → 主进程杀网关重启 → 容忍窗口兜底把在飞轮
   * 全部 reject，落 `OpenClaw gateway client disconnected (tolerant window
   * expired)`。它留在系统级集合里制造了 RuntimeReloaded / CronRunInterruptedByRestart
   * 移出前**同款的连环问题**：① warning 不弹（用户原话「报错没有走warning组件」）；
   * ② activeError 为空 → suppressFailureActivity 为假 → turn 底部「任务执行失败」行
   * 照渲染，与消息流红卡「AI 引擎连接中断，请重试…」并排两条，且两处说法对不上
   * （一处让重试、一处说任务失败；用户原话「两个报错冲突了」）。
   *
   * 为什么它属于「当前执行的终局判词」而不是「引擎没起来」的系统事件：这条报错
   * **只在轮次已被 reject 之后才落库** —— 非容忍路径 `settleActiveTurnsForGatewayStop`
   * 与容忍兜底 `fallbackFromTolerantDisconnect` 都是先结算轮次再 emit error；容忍
   * 窗口内重连成功的 `recoverFromTolerantDisconnect` 不杀轮次、**不落报错**。所以
   * 不存在「轮次还活着却挂 warning」的形态，最新时上抬 warning 是准确的。
   *
   * 注意分工（别顺手挪别的 key）：
   *   - EngineNotReady / GatewayDraining 等仍留在集合里 —— 那些是「引擎没起来 /
   *     正在重启」的基础设施事件；
   *   - GatewayConnectTimeout 刻意不进集合（2026-11-17 拍板「失败显示 warning
   *     组件」，见 coworkErrorClassify.ts 枚举上的说明）。
   */
  /** 引擎正在重启（draining）。 */
  CoworkErrorI18nKey.GatewayDraining,
  /** 引擎内存不足并已自动重启 —— 基础设施事件。 */
  CoworkErrorI18nKey.GatewayHeapOutOfMemory,
  /**
   * ⚠️ **不在这个集合里**：ServiceRestart「AI 引擎正在重启，请稍后重试」。2026-12-02
   * 测试反馈（诊断包 619819c9「结合视频写朋友圈文案」）：主进程因配置下发失败硬重启
   * 网关，在飞的轮被 `settleActiveTurnsForGatewayStop` 逐条 reject，落的就是这条。
   * 用户原话「引擎启动报错，为啥没显示 warning 组件」。它此前被当成「引擎正在重启」
   * 的基础设施事件留在集合里，但它和 RuntimeReloaded / CronRunInterruptedByRestart /
   * GatewayDisconnected 是同一回事：**这一轮已经被判死了**，引擎起来后不会替用户续跑。
   * 移出后与那三条同口径：最新 → 上抬 warning，历史 → 消息流卡片。
   */
  /** 会话启动失败（引擎侧 session start 报错）。 */
  CoworkErrorI18nKey.SessionStartFailed,
  /** 会话续发失败（引擎侧 continue 报错，基础设施层）。 */
  CoworkErrorI18nKey.SessionContinueFailed,
  /** 会话文件被锁（本地文件系统问题）。 */
  CoworkErrorI18nKey.SessionFileLocked,
  /** 历史记录过大、引擎保护性拒发 —— 引擎侧保护，不是这一轮请求挂了。 */
  CoworkErrorI18nKey.TranscriptOversized,
  /** 引擎 transcript 投影重建中（可自愈的瞬时态）。 */
  CoworkErrorI18nKey.TranscriptProjectionRebuilding,
  /**
   * ⚠️ **不在这个集合里**：RuntimeReloaded「引擎重启把这一轮打断」。2026-11-24
   * 用户拍板（诊断包 减肥食谱推荐 533ca878）：任务执行中退出应用 → 重开 → 点错误条
   * 的「重试」→ 引擎还在重建 model runtime plugin（"prepared model runtime plugin
   * generation was superseded"），重试轮 15s 后被打死、落 RuntimeReloaded。它留在
   * 系统级集合里制造了与 CronRunInterruptedByRestart 移出前**一模一样**的连环问题：
   * ① warning 不弹（用户拍板「应该调用 warning 组件」——它就是刚点重试那一轮的
   * 当前执行报错，与 CronRunInterruptedByRestart 同族）；② activeError 为空 →
   * suppressFailureActivity 为假 → 底部「任务执行失败」行照渲染，与消息流里的
   * 系统卡片并排两条（用户原话「为啥展示俩文本报错的提示」）。移出后两条收敛与
   * CronRunInterruptedByRestart 当年同款：最新 → 上抬 warning（suppressedMessageIds
   * 收卡片 + suppressFailureActivity 收失败行），历史 → 消息流卡片。
   *
   * 注意与 EngineNotReady 等真·基础设施 key 的分工：那些是「引擎没起来」的系统
   * 事件；RuntimeReloaded 是**已经把用户的一轮打死了的终局判词**，run 死了引擎
   * 不会续跑它（CronRunStatus 结算为 terminal、CronJobService 判定无人接手自动
   * 重试 —— main 日志原话「the run stays error until the user re-runs it or the
   * next schedule cycle fires」，连「稍后会自动重试」那句文案在这条路上都不成立），
   * 语义上属于终局型执行失败，不是引擎侧可自愈的瞬态。
   *
   * [2026-12-02 补齐] 上面这两处「不成立」当天在主进程侧落地（诊断包 71b61898
   *「学习总结」，用户原话「因为我们有重试按钮，报错了用户自己重试就行了」）：
   * ① cron 出口不再把 RuntimeReloaded 挂起 5 分钟（isSelfHealingCronRunError 只剩
   *   AuthMissing）—— 此前它挂起、不落报错条，warning 全靠引擎迟到的 chat.error
   *   从另一条出口补落，纯属碰巧；现在立刻落条 = warning 立刻有数据源；
   * ② 文案「稍后会自动重试，无需操作」改为「请点击重试」。
   * 本文件的判定一行没动：报错条带上 errorKey 落库，这里就上抬 warning。
   */

  /**
   * ⚠️ **不在**这个集合里：CronRunInterruptedByRestart（应用重启打断了正在跑的
   * 任务轮）。2026-11-11 用户拍板（对着实录纠正）：任务**执行**被中断是当前执行
   * 报错，报错是最新一条时走输入框上方的 warning 组件 —— 它不属于「引擎启动
   * message 报错」那类系统级例外。此前把它归进系统级还连带制造了重复：warning
   * 不弹 → activeError 为空 → suppressFailureActivity（= Boolean(activeError)）
   * 为假，turn 底部那行「任务执行失败」照旧渲染，与消息流里的错误卡片并排两条。
   * 上抬 warning 后两处一起被收敛（suppressedMessageIds 收卡片、
   * suppressFailureActivity 收失败行）。
   */
  /** 分身配置未送达引擎内存 / 分身已删（引擎配置侧，可自愈）。 */
  CoworkErrorI18nKey.AgentConfigMissing,
  /** 会话归属的 agent 在引擎里不存在（引擎配置侧）。 */
  CoworkErrorI18nKey.AgentMissing,
]);

/**
 * 系统级报错：留在对话流里渲染卡片，不上抬输入框上方的 warning。
 *
 * 【2026-12-07】SYSTEM_LEVEL_ERROR_KEYS 已清空，本函数现在**恒返回 false** —— 保留
 * 它是为了不动调用方（resolveActiveCoworkError 与 AssistantTurnBlock）的分支结构，
 * 行为等价于「没有任何报错属于系统级」。日后若真有报错需要例外，加进那个集合即可，
 * 但先读一遍它上方 2026-12-07 那段话：**是这一轮的失败就别加**。
 */
export const isSystemLevelCoworkError = (message: CoworkMessage): boolean => {
  const storedKey = typeof message.metadata?.errorKey === 'string'
    ? message.metadata.errorKey.trim()
    : '';
  if (storedKey) return SYSTEM_LEVEL_ERROR_KEYS.has(storedKey);

  // 历史（errorKey 落库之前的）消息：回落一次原文分类，判定优先级与
  // getSystemMessageErrorKey 一致 —— metadata.error 优先于 content。只对
  // 「能分到系统级 key」生效，分不到的一律 false，行为与旧版完全一致。
  const errorText = hasText(message.metadata?.error) ? message.metadata?.error : message.content;
  if (typeof errorText !== 'string') return false;
  const classified = classifyErrorKey(errorText);
  return classified !== null && SYSTEM_LEVEL_ERROR_KEYS.has(classified);
};

/**
 * 引擎表示「这一轮输出被长度上限截断」的 stopReason 取值。
 *
 * 与主进程的 `GatewayStopReason.Length` 是同一个字面量（那个常量定义在
 * openclawRuntimeAdapter 内部，renderer 取不到，所以这里单独写一份）。
 */
const OUTPUT_LIMIT_STOP_REASON = 'length';

/**
 * 这条错误是不是「模型单次回复撞到了输出长度上限」。
 *
 * 两个落库出口各写各的字段，所以两条判据都要认：
 *   - `handleChatFinal` 的 stoppedByIncomplete 分支写的是**顶层**
 *     `metadata.stopReason`（同一条消息还带 isIncomplete / isTruncated）；
 *   - `handleChatError` 的输出上限分支写的是**结构化**的
 *     `metadata.errorDetail.stopReason` —— 用户在「技术详情 → 停止原因」里看到的
 *     就是它。
 *
 * `CoworkMessageMetadata` 带 `[key: string]: unknown`，顶层那个 stopReason 不在
 * 类型声明里，所以要收窄成 string 再比。errorDetail 走既有的
 * parseCoworkErrorDetail 解析（它已经处理过裸字符串 / 对象两种形态）。
 */
const isOutputLimitStopMessage = (message: CoworkMessage): boolean => {
  const metadata = message.metadata;
  if (!metadata) return false;
  if (metadata.stopReason === OUTPUT_LIMIT_STOP_REASON) return true;
  return parseCoworkErrorDetail(metadata.errorDetail)?.stopReason === OUTPUT_LIMIT_STOP_REASON;
};

/**
 * 这条输出上限是**上下文窗口写满**的形态吗。
 *
 * 判据一（优先）：主进程落库的 `metadata.errorKey`。文案会漂移、key 不会，理由与
 * `hasNamedCause` 里那段完全相同。**这条是 2026-10-14 补的**：在此之前只认下面那条
 * 引擎原文，而那份原文只在 chat.error 那条出口上（见判据二），从 chat.final 来的
 * 上下文写满一个都漏。
 *
 * 判据二（历史消息）：`handleChatError` 的输出上限分支会把上一轮那条通用失败文案
 *（"Agent couldn't generate a response."）作为 rawErrorMessage 归一进技术详情，
 * 而这句话本身就是引擎「只出思考、没有可见输出」那条出口（reasoning-only retries
 * exhausted）的签名。只认 errorDetail 里那条原文，不看落库后的正文：正文已经被换成
 * 我们自己的判词，拿它分类等于自己认自己。诊断包 b8c1ad37 的形态正是如此。
 *
 * 两种形态的差别只在**这一轮吐没吐出可见字符**，处置却是同一条（新建对话）：
 *   - 一个字都没吐 → chat.error 出口 → 靠判据二命中；
 *   - 吐了 1 个 token 就撞 length → chat.final 出口，引擎原话根本不存在
 *     → 只能靠判据一。
 *
 * 2026-10-14 诊断包 7edb406b 就是后者：上下文 265k 顶穿 200k 窗口，transport 把
 * 输出额度夹成 1，三轮各吐「这是一个」「用户」「用户」—— 漏判成「模型话太多写不完」
 * 之后卡片只给「继续」，点一次撞一次，成了死循环。
 */
const isOutputLimitNoSpaceMessage = (message: CoworkMessage): boolean => {
  if (!isOutputLimitStopMessage(message)) return false;
  if (message.metadata?.errorKey === CoworkErrorI18nKey.OutputLimitNoSpace) return true;
  const rawErrorMessage = parseCoworkErrorDetail(message.metadata?.errorDetail)?.rawErrorMessage;
  if (!rawErrorMessage) return false;
  return classifyErrorKey(rawErrorMessage) === CoworkErrorI18nKey.ModelNoVisibleReply;
};

/** 与用户可见对话流无关、需要跳过倒扫的消息：工具调用/结果，以及既无错误又无文本的系统消息（上下文压缩分隔、媒体完成提示等）。 */
const isStreamNoise = (message: CoworkMessage): boolean => {
  if (message.type === 'tool_use' || message.type === 'tool_result') return true;
  if (isCoworkErrorBearingMessage(message)) return false;
  return !hasText(message.content);
};

/**
 * 出错之前最近一条有内容的用户消息下标（重试就是把它原样再发一次）；没有则 -1。
 * 它同时是「这一轮」的起点：这之后落的错误都属于当前这轮没跑成的那次。
 */
const findRetrySourceIndex = (
  messages: readonly CoworkMessage[],
  beforeIndex: number,
): number => {
  for (let index = beforeIndex - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.type === 'user' && hasText(message.content)) return index;
  }
  return -1;
};

/** 一条消息留给用户的错误文本：优先 `metadata.error`，回落正文。 */
const messageErrorText = (message: CoworkMessage): string => {
  const errorText = typeof message.metadata?.error === 'string' ? message.metadata.error : '';
  return errorText || message.content;
};

/**
 * [2026-11-27] 这条消息是不是「模型不可用」族报错（引擎 `model not allowed` /
 * 定时任务闸落的同句系）。只服务于倒扫的历史化豁免（见 resolveActiveCoworkError
 * 里 [2026-11-27] 那段注释）：静默完成条压不掉它，warning 必须一直挂着直到用户
 * 换了模型。
 */
const isModelUnavailableErrorMessage = (message: CoworkMessage): boolean => (
  isCoworkErrorBearingMessage(message)
  && classifyErrorKey(messageErrorText(message)) === CoworkErrorI18nKey.ModelUnavailable
);

/**
 * 这条错误是不是**上游内容安全审核**拦下来的。
 *
 * 两个来路（同一件事，位置不同）：
 *   1. 输入侧 —— 上游 HTTP 400 `data_inspection_failed`，原文形如
 *      `<400> ***.***.DataInspectionFailed: Input text data may contain inappropriate
 *      content.`；
 *   2. 输出侧 —— 上游 HTTP **200** 就把这次生成判掉了（SSE `choices[].finish_reason
 *      === 'content_filter'`），状态码上看不出来，引擎留下的原文是
 *      `Provider finish_reason: content_filter`。
 * 两条都落在 common/coworkErrorClassify.ts 里 ContentFiltered 那条**宽规则**内。
 *
 * 判据顺序与 hasNamedCause 同源 —— **文案会漂移、key 不会**：先认主进程落库的
 * `metadata.errorKey`（2026-10-14 起就有），历史消息没有这个字段时再退回按引擎原文
 * 分类。刻意不走「按文案字符串比」那条路：主进程与渲染侧两张 coworkError* 文案表
 * 之间没有任何同步机制，措辞一分叉这个判据就永远为假，而它一为假，按钮就又会回来。
 */
const isContentFilteredMessage = (message: CoworkMessage): boolean => {
  const metadataErrorKey = typeof message.metadata?.errorKey === 'string'
    ? message.metadata.errorKey.trim()
    : '';
  if (metadataErrorKey === CoworkErrorI18nKey.ContentFiltered) return true;
  return classifyErrorKey(messageErrorText(message)) === CoworkErrorI18nKey.ContentFiltered;
};

/**
 * 一条错误消息里**所有可能是引擎原文**的文本位。
 *
 * 为什么不能只用 messageErrorText：那个读的是 `metadata.error` / `content`，而这两位
 * 常常落的是**我们自己写的中文 displayMessage**（「模型请求失败，请重试。」），引擎
 * 原文被挤到 `errorDetail` 的 rawError* / providerError* 里 —— 定时任务专属表认的全是
 * 引擎英文原文，只扫前两位会一条都命不中，白改。所以两处都给。反过来，中文文案过一遍
 * 专属表没有副作用：那几条正则只认英文形态，`classifyErrorKey` 对中文也返回 null。
 */
const messageRawErrorTexts = (
  message: CoworkMessage,
  options: { includeContent?: boolean } = {},
): string[] => {
  const detail = parseCoworkErrorDetail(message.metadata?.errorDetail);
  const texts = [
    detail?.rawErrorMessage,
    detail?.rawErrorPreview,
    detail?.providerErrorMessagePreview,
    detail?.providerErrorType,
    typeof message.metadata?.error === 'string' ? message.metadata.error : undefined,
  ];
  // content 位默认**不扫** —— 它大多不是引擎的话，谁有资格扫见 canScanMessageContent。
  if (options.includeContent) texts.push(message.content);
  return texts.filter((text): text is string => hasText(text));
};

/**
 * 这条消息的 `content` 位能不能当引擎原文扫。
 *
 * 只有**引擎失败兜底 assistant 消息**算 —— 那种消息的 content 就是引擎原话
 *（`Context overflow: this conversation is too large for the model.` 等模板，见
 * coworkErrorDisplay 的 ENGINE_ASSISTANT_FALLBACK_TEMPLATES）。其余一律不算：
 *   - system 消息的 content 是我们自己写的中文 displayMessage（「模型请求失败，请重试。」），
 *     拿它过一次分类表等于自己认自己；
 *   - **模型自己的可见回复**更不能扫。2026-10-14 现场：定时任务读了
 *     `daily-trending/SKILL.md`，文档正文里就有 "To avoid context overflow, fetch in
 *     batches with character limits!"，模型复述一句就把整组判成上下文溢出，卡片弹出
 *     「这次对话已经装不下了」；而引擎那一侧对同一会话 `sessions.compact` 回的是 Noop
 *     （「当前上下文无需压缩」，引擎日志 `route=fits estimatedPromptTokens=39340
 *     overflowTokens=0`）。全库 7482 条消息命中 ContextOverflow 正则的只有 5 条，
 *     其中 4 条就是这份技能文档的正文。
 */
const canScanMessageContent = (message: CoworkMessage): boolean => (
  isEngineFailureFallbackMessage(message)
);

/**
 * 这条消息命中定时任务专属报错表吗（命中则给出 i18n key）。
 *
 * 只在这条错误所在的轮次**确实是定时任务**时才有调用价值 —— 表里那几条都是
 * 「只有定时任务这条链路才会产生」的形态（见 scheduledTasks/utils 的说明）。
 */
const resolveScheduledTaskOwnErrorKey = (message: CoworkMessage): string | null => {
  for (const text of messageRawErrorTexts(message, {
    includeContent: canScanMessageContent(message),
  })) {
    const key = resolveScheduledTaskOnlyErrorKey(text);
    if (key) return key;
  }
  return null;
};

/**
 * 这一轮是不是被**上下文溢出**顶掉的（引擎的自动整理没能腾出空间）。
 *
 * 判据一（优先）：主进程落库的 `metadata.errorKey` —— 与
 * `isOutputLimitNoSpaceMessage` 同一条纪律：文案会漂移、key 不会。
 *
 * 判据二（历史消息）：引擎原文，两种形态都落在 `CoworkErrorI18nKey.ContextOverflow`
 * 上（规则见 common/coworkErrorClassify.ts，2026-10-12 诊断包 698a3a45 补）：
 *   - `⚠️ Auto-compaction could not recover this turn. …`（chat.error 终态）
 *   - `Auto-compaction failed (Context overflow: prompt too large for the model (precheck).)`
 *     （引擎 stderr 那条）
 * 这条错误的原文同时落在 errorDetail 与 metadata.error 两处，所以两个位都扫 ——
 * 只认 `errorDetail.rawErrorMessage` 等于把覆盖面砍掉一半。中文判词过一遍分类表
 * 没有副作用：ERROR_RULES 认的全是英文形态，对中文返回 null。
 *
 * ⚠️ **`content` 位要卡资格**（`canScanMessageContent`）：从前是六个位全扫，于是
 * 模型复述一句技能文档里的 "context overflow" 就能把这组判成溢出 —— 2026-10-14
 * 现场见 canScanMessageContent 的注释。只有引擎失败兜底 assistant 消息的正文
 * 才算引擎原文。
 *
 * 放在这个位置（`messageRawErrorTexts` 之后、`#resolveActiveCoworkError` 之前）是因为
 * 它依赖前者，而上面那两个 outputLimit 判据只认结构化的 stopReason，不依赖原文。
 */
const isContextOverflowMessage = (message: CoworkMessage): boolean => {
  if (message.metadata?.errorKey === CoworkErrorI18nKey.ContextOverflow) return true;
  return messageRawErrorTexts(message, { includeContent: canScanMessageContent(message) })
    .some(text => classifyErrorKey(text) === CoworkErrorI18nKey.ContextOverflow);
};

/**
 * 这条错误是不是「模型这一轮只出思考、没吐任何可见回复」（`ModelNoVisibleReply`）。
 *
 * 判据与 isContextOverflowMessage 同一套纪律 —— 文案会漂移、key 不会：
 *   1. 主进程落库的 `metadata.errorKey`（优先）；
 *   2. 引擎原文 —— 这条归类认的就是那句兜底模板
 *      （"Agent couldn't generate a response." 等），它落在 errorDetail 的
 *      rawError* 位，也可能作为兜底 assistant 消息的 content（canScanMessageContent
 *      只放引擎兜底消息的正文进来，模型自己的可见回复不许扫）。
 *
 * 与 isOutputLimitNoSpaceMessage 判据二读的是同一句原文，但**不要求** stopReason=length：
 * reasoning-only 轮（思考流断了、连终态 stopReason 都没有）就是靠这个差别区分的 ——
 * 那边是「写满」，这边是「模型没吐字」，只有结合上下文占用（渲染层判）才知道
 * 是不是「内容太长挤掉了输出」。
 */
const isModelNoVisibleReplyMessage = (message: CoworkMessage): boolean => {
  if (message.metadata?.errorKey === CoworkErrorI18nKey.ModelNoVisibleReply) return true;
  if (classifyErrorKey(messageErrorText(message)) === CoworkErrorI18nKey.ModelNoVisibleReply) {
    return true;
  }
  return messageRawErrorTexts(message, { includeContent: canScanMessageContent(message) })
    .some(text => classifyErrorKey(text) === CoworkErrorI18nKey.ModelNoVisibleReply);
};

/**
 * 一组错误里由谁定标题。
 *
 * 默认取组尾 —— 它通常是最具体的那条。但引擎兜底 assistant 消息
 *（`isEngineFailureFallbackMessage`）也可能落在组尾，它只有一句通用文案，
 * 顶掉组里带 errorDetail 的那条（余额不足、429 …）就把准确的判词弄丢了。
 * 所以优先取组内最后一条带结构化 errorDetail 的，其次才是带 error 的。
 */
const resolveTitleSourceMessage = (group: CoworkMessage[]): CoworkMessage => {
  for (let index = group.length - 1; index >= 0; index -= 1) {
    if (group[index].metadata?.errorDetail) return group[index];
  }
  for (let index = group.length - 1; index >= 0; index -= 1) {
    if (hasText(group[index].metadata?.error)) return group[index];
  }
  return group[group.length - 1];
};

/**
 * 一组错误的友好主文案。
 *
 * 「模型不可用」压过组内其他任何一条：同一轮里引擎判定 `model not allowed` 之后，
 * 往往还跟着一条主进程前置校验落下的「平台模型信息暂不可用」，只按尾部那条取文案的话
 * 用户看到的就是后者 —— 而真正该做的动作是换模型，跟「刷新后重试」毫无关系
 *（2026-09-24 用户实证截图）。这里统一到模型选择器下面那句
 * `agentModelInvalidHint`，同一个模型问题在界面上只有一种说法。
 *
 * `scheduledTaskTurn` 为真时先走定时任务专属表（2026-10-10）。顺序刻意排在下面
 * 「模型不可用压过全组」之前：那张表里的 `scheduledTasksFormValidationModelUnavailable`
 * 就是定时任务版的「模型不可用」，本就该赢；而它认的形态（cron allowlist 拒绝等）
 * 通用 `classifyErrorKey` 一条都不认，排在后面会直接漏掉。
 *
 * 组内**倒序**逐条试（与 hasNamedCause 的 some 同向）：组尾通常是最具体的那条，
 * 与下方 resolveTitleSourceMessage 的口径一致。
 */
const resolveErrorTitle = (group: CoworkMessage[], scheduledTaskTurn: boolean, isPostpaid = false): string => {
  if (scheduledTaskTurn) {
    for (let index = group.length - 1; index >= 0; index -= 1) {
      const ownKey = resolveScheduledTaskOwnErrorKey(group[index]);
      if (ownKey) return sanitizeCoworkErrorBrandText(i18nService.t(ownKey));
    }
  }

  if (
    group.some(
      entry => classifyErrorKey(messageErrorText(entry)) === CoworkErrorI18nKey.ModelUnavailable,
    )
  ) {
    return sanitizeCoworkErrorBrandText(i18nService.t(CoworkErrorI18nKey.ModelUnavailable));
  }

  const message = resolveTitleSourceMessage(group);
  const friendly = resolveFriendlyCoworkErrorText({
    content: message.content,
    error: typeof message.metadata?.error === 'string' ? message.metadata.error : undefined,
    errorDetail: message.metadata?.errorDetail,
    isPostpaid,
    localizeUnclassified: true,
  });
  if (friendly.trim()) return friendly.trim();
  const key = classifyErrorKey(messageErrorText(message));
  return sanitizeCoworkErrorBrandText(i18nService.t(key ?? 'coworkErrorUnknown'));
};

/**
 * 「引擎说不出原因」的兜底归类。
 *
 * `ModelRequestFailed` 是 ERROR_RULES 表尾那族通用 LLM 失败的落点 —— 表里凡带具体
 * 原因的规则都排在它前面（`LLM request failed: connection refused` 会先被网络规则
 * 吃掉，`agent failed before reply: session file locked` 会先被锁规则吃掉），所以
 * **能落到这条上的，就是引擎没给出任何可辨识原因**的那种。`coworkErrorUnknown`
 *（`unknown error`）同理。
 */
const UNNAMED_CAUSE_ERROR_KEYS: ReadonlySet<string> = new Set([
  CoworkErrorI18nKey.ModelRequestFailed,
  // 用成员名而不是字面量 'coworkErrorUnknown'：2026-10-12 之前这条 key 不在
  // CoworkErrorI18nKey 里，只能写字面量；补全枚举后走成员名，改错会编译期报错。
  CoworkErrorI18nKey.Unknown,
]);

/**
 * 错误文案的**比对形式** —— 抹掉标点、空白与引号。
 *
 * 主进程（src/main/i18n.ts）与渲染侧（src/renderer/services/i18n.ts）各自维护
 * 一份 coworkError* 文案，同一句话的收尾常有出入：
 *   主进程落库 `请求的模型不存在或不可用。`
 *   渲染侧表里 `请求的模型不存在或不可用，请在设置中检查模型配置。`
 * 这些字符不承载语义，比对前先统一抹掉。
 */
const normalizeCoworkErrorCopy = (text: string): string =>
  text.replace(/[\s。，、；：！？.,;:!?「」『』（）()[\]【】“”‘’"']/g, '');

/**
 * 这段文本是不是**我们自己**给出的具体判词（而不是「引擎说不出原因」那种兜底）。
 *
 * 为什么需要它：renderer 的失败分支会先把主进程给的原文过一遍 `classifyError`
 * 再落进消息的 content（见 services/cowork.ts 的 continueSession 失败段），于是
 * `hasNamedCause` 看到的 content **已经是译文** —— 而 classifyErrorKey 只认引擎原文，
 * 对译文一无所知，一句说得清清楚楚的错误会被判成「说不出原因」→ 错误条整个不弹。
 * 2026-10-09 用户实测「选 kimi k3 报错，没返回报错 warning 的组件」正是这个形状：
 * 对话流里躺着「该平台模型的任务兼容配置不受当前版本支持。」，warning 条却没出来。
 *
 * 判据刻意与 UNNAMED_CAUSE_ERROR_KEYS 对齐：只有**非兜底** key 的译文才算「有原因」，
 * 「模型请求失败…」「任务执行出错…」这两句自己的兜底文案照旧不算。
 *
 * ⚠️ 2026-10-12 客户机实证（会话 e3f78708，17:01 那轮定时任务）—— 错误条整条不弹。
 * 现场落库的是主进程那句 `请求的模型不存在或不可用。`，查下来是**两个**毛病叠在一起，
 * 少修哪个都不行：
 *
 *   ① 跨表措辞漂移：这两份文案表**没有任何同步机制**，同一 key 一侧写简称、另一侧
 *      写全句（实测 4 处，方向都是「主进程写简称、渲染侧写全句」），严格 `===` 恒假
 *      → 下面改成「去标点后一方是另一方的前缀即算同一句话」。
 *   ② 遍历来源残缺：这里原先遍历 `Object.values(CoworkErrorI18nKey)`，而那个枚举
 *      长期只有 34 个成员、渲染侧表里却有 56 个 coworkError* 条目 ——
 *      ModelNotFound / CouldNotProcessPdf / GatewayDisconnected / InputTooLong
 *      **全都落在枚举外**，压根不在候选集合里。也就是说：光加前缀判定救不了它们，
 *      因为循环根本轮不到这几个 key。② 已在 common/coworkErrorClassify.ts 补全
 *      （34 → 60，含主进程独有的那 9 个；见该文件尾部的说明），渲染侧表也同步补了
 *      那 9 条文案。
 *
 * 两道合起来才成立：**枚举覆盖全**（候选集合不再漏）+ **前缀抗漂移**（措辞分叉仍能
 * 认出同一句）。兜底 key 由上面那道闸排除，放宽不会把「模型请求失败…」误判成有原因。
 */
const isNamedCauseCopy = (text: string): boolean => {
  const target = normalizeCoworkErrorCopy(text);
  if (!target) return false;
  return Object.values(CoworkErrorI18nKey).some(key => {
    if (UNNAMED_CAUSE_ERROR_KEYS.has(key)) return false;
    const copy = normalizeCoworkErrorCopy(i18nService.t(key));
    if (!copy) return false;
    return copy === target || copy.startsWith(target) || target.startsWith(copy);
  });
};

/** 一段文本能不能分类出**非兜底**的原因。 */
const isNamedCauseText = (text?: string | null): boolean => {
  const trimmed = text?.trim();
  if (!trimmed) return false;
  const key = classifyErrorKey(trimmed);
  if (key !== null && !UNNAMED_CAUSE_ERROR_KEYS.has(key)) return true;
  // 原文认不出，再看它是不是我们自己已经给出的判词（见 isNamedCauseCopy）。
  return isNamedCauseCopy(trimmed);
};

/**
 * 这条消息有没有给出**具体原因** —— 整组都没给出时错误条不弹（见
 * resolveActiveCoworkError 里那段判断，用户 2026-09-29 拍板）。
 *
 * 只看**引擎给的证据**，刻意不看 metadata.error / content 里我们自己写的中文文案：
 * 那是主进程落库时写进去的 displayMessage，任何历史版本的兜底文案都可能躺在里面
 *（旧包写的是「…请查看技术详情或检查模型配置」），拿它判不出「引擎到底说没说
 * 原因」——这一点已被测试直接证伪过一次。判据顺序：
 *   1. 结构化 errorDetail —— 欠费与限流不走 ERROR_RULES，只有这一层认得出来；
 *   2. errorDetail 里的引擎原文 —— 能分类出非兜底 key 就是说得出原因；
 *   3. 原文全都落在兜底档 → 引擎确实没说出原因（用户反馈包 25de0e0b 即此形）；
 *   4. 没有 errorDetail 时才退到正文 —— 引擎把兜底文案写成普通 assistant 消息的
 *      那条路（见 isEngineFailureFallbackMessage）；
 *   0. 输出上限（stopReason=length）在第 1 步之前直接认下 —— 它恰恰是「原因写在
 *      stopReason 上、引擎原文里反而什么都没有」的终态，下面四步必然全落空。
 *      详见下面那段的说明。
 *
 * 第 0 条为什么必须补（2026-10-10 实证，不是推测）：输出上限走的是引擎的通用失败
 * 模板（"Agent run ended before producing a complete result."），ERROR_RULES 表尾
 * 三条模板规则一条都不认，errorDetail 里也没有任何 rawError* / providerError* 文本
 *（截图的「技术详情」正好只有 服务商 / 模型 / 模型来源 / 停止原因 四行，**没有
 *「原始错误」**）。于是第 1~4 步全部落空，整组被判成「引擎说不出原因」→
 * 错误条**一次都不弹**。stopReason 本身就是引擎给的**机器判词**（同一条数据在
 * 技术详情里作为「停止原因: length」展示给用户），完全在上面「只看引擎证据」的
 * 口径之内 —— 拿它当原因，比替换掉它去猜原文更可靠。
 *
 * 2026-10-10 再补 `scheduledTaskTurn`：定时任务那张专属表里的形态（投递渠道缺失、
 * legacy workspace、被操作者停用/删除、本地 provider 预检跳过、cron allowlist 拒绝
 * 模型…）通用链**一条都不认**，只按下面的通用判据走，整组还是会被判成「说不出原因」
 * → 条不弹 —— 那就跟用户要的「以定时任务详情页为准」正好相反（详情页认得出、
 * 说得出话，对话侧一声不吭）。所以定时任务轮次先把专属表过一遍。
 */
const hasNamedCause = (message: CoworkMessage, scheduledTaskTurn = false): boolean => {
  // 落库时算好的机器判据，压过下面一切文案比对。
  //
  // 为什么它必须排在最前：下面所有判据都在拿**文案**认原因，而主进程
  // （src/main/i18n.ts）与渲染侧（services/i18n.ts）各持一份 coworkError* 文案表，
  // 两张表之间没有任何同步机制，措辞一分叉就永远比不中。2026-10-12 客户机实证
  //（会话 e3f78708，17:01 那轮定时任务失败）：落库的是主进程那句
  // `请求的模型不存在或不可用。`，渲染侧表里却是「…，请在设置中检查模型配置。」，
  // 严格相等恒假 → 判「引擎说不出原因」→ 错误条一次都不弹，用户只看到任务卡住。
  // 实测漂移 4 处，另有 9 个 key 渲染侧根本不存在（`t()` 只能回落成 key 字面量）。
  //
  // 主进程现在把归类出的 key 一并落进 metadata（buildRuntimeErrorMetadata）——
  // **文案会漂移，key 不会**。历史消息没有这个字段，继续走下面的老路。
  // 兜底 key 照样排除，否则降级成「一律都弹」，又把用户 2026-09-29 拍板删掉的
  // 兜底行为装了回来。
  const metadataErrorKey = typeof message.metadata?.errorKey === 'string'
    ? message.metadata.errorKey
    : '';
  if (metadataErrorKey && !UNNAMED_CAUSE_ERROR_KEYS.has(metadataErrorKey)) return true;
  if (isOutputLimitStopMessage(message)) return true;
  // 上下文溢出（引擎的自动整理没成功）同理：它是**引擎自己给出的处置判词**，
  // 不是我们猜的。这一行还兼一个接线作用 —— resolveActiveCoworkError 在本函数为假时
  // 直接 return null，那 contextOverflow 字段根本轮不到计算：一条本可以走提问卡片的
  // 错误会被当成「引擎说不出原因」整条吞掉（正是 2026-10-12 诊断包 698a3a45 的前半段）。
  // 两个判据必须同源：isContextOverflowMessage 全扫、本函数只认严格路径，不同源就会有
  // 「算得出 contextOverflow 却已经在上面 return null 了」的缝。
  if (isContextOverflowMessage(message)) return true;
  if (scheduledTaskTurn && resolveScheduledTaskOwnErrorKey(message)) return true;
  // [2026-11-27] 原文分类兜底：裸英文判词（`model not allowed: <provider>/<model>`
  // 等）在主进程没落 errorKey 的出口（1125 的目录闸红字条就是）与历史消息上，
  // 前面所有判据全空 —— 按既有口径「有具体原因的一律照旧弹」（2026-09-29），
  // classifyErrorKey 认得出的非兜底 key 就算 named。现场：模型不可用红字条因
  // 无 errorKey 被判「说不出原因」整组吞掉，warning 一次不弹（2026-11-27 14:45
  // 「查询北京天气」，用户原话「应该报错 warning 组件啊」）。兜底 key
  //（ModelRequestFailed / Unknown）仍排除——那条「不弹」的拍板原样保留。
  const classifiedFromRawText = classifyErrorKey(messageErrorText(message));
  if (
    classifiedFromRawText !== null
    && classifiedFromRawText !== CoworkErrorI18nKey.ModelRequestFailed
    && classifiedFromRawText !== CoworkErrorI18nKey.Unknown
  ) return true;
  const detail = parseCoworkErrorDetail(message.metadata?.errorDetail);
  if (hasStructuredCoworkErrorCause(detail)) return true;
  // 引擎 2026-11-07 起的显式判词（诊断包 d55f55f6）：那轮失败**没有留下任何原始
  // 错误文本**——四个分类字段全空，errorDetail 里此前只剩 provider/model 两行，
  // 用户看到会话红、界面一声不吭。引擎现在对这个形态落
  // `unclassifiedRawError: "missing"`（值不含原文，canary 抑制语义不动）。
  //
  // 为什么它算「有原因」而 2026-09-29 拍板的「说不出原因就不弹」不再拦它：那次
  // 拍板针对的是**零判词**的旧形态（引擎什么证据都没给，弹出来只能是猜的兜底
  // 文案）。missing 是引擎**明说**的机器判词 —— 同上面 stopReason=length 那条
  // 第 0 条先例的口径（「机器判词算引擎证据，拿它当原因比猜原文可靠」）。点亮后
  // 错误条说 ModelRequestFailed 那句（重试是合理出路，不像超时类原样重发必再撞），
  // 技术详情多一行「失败原因识别: 无原始错误文本（引擎未能归类）」。旧版引擎落
  // 的消息没有这个标记，行为不变（仍不弹）。
  //
  // 只认 "missing" 这一个值：引擎对「有原文但认不出」报的是
  // providerRuntimeFailureKind: "unclassified"（下面 engineTexts 那条老路自己认），
  // 两档别混。
  if (detail?.unclassifiedRawError === 'missing') return true;
  const engineTexts = [
    detail?.providerErrorType,
    detail?.providerErrorMessagePreview,
    detail?.rawErrorPreview,
    detail?.rawErrorMessage,
  ];
  if (engineTexts.some(isNamedCauseText)) return true;
  if (engineTexts.some(text => hasText(text))) return false;
  return isNamedCauseText(message.content);
};

/**
 * 「错误条没弹」的日志 —— 2026-09-29 用户要求「加个日志，方便下次报错信息回收、
 * 快速定位」。
 *
 * 为什么单独补这一条：整组错误都没说出原因时（引擎回落成 GENERIC
 * `"LLM request failed."`）错误条**不弹**，界面上一点痕迹都没有 —— 用户报「没提示、
 * 活也没干完」时，光看界面反推不出到底是「引擎真的没给原因」还是「我们判错了把一条
 * 该弹的吞了」。这条日志把判定当时的证据原样留下（引擎原文、errorDetail、我们自己
 * 写进转录的中文文案），下次回收直接对得上。
 *
 * 弹条的情形**不打**：那种用户自己看得见，界面就是证据。日志只补盲区。
 *
 * 落盘路径是 `log:fromRenderer` IPC —— renderer 的 console 只有 error 级别会被主进程
 * 转发（见 main.ts 的 console-message 那处），warn 出不去，必须显式发。测试环境是
 * node（vitest environment: 'node'），没有 window，直接跳过。
 */
const UNNAMED_CAUSE_LOG_LIMIT = 100;
/** 最近记过日志的错误消息 id —— 见下面那句为什么要去重。 */
const loggedUnnamedCauseIds = new Set<string>();

const serializeForCoworkErrorLog = (value: unknown): string => {
  try {
    return JSON.stringify(value) ?? 'null';
  } catch {
    return '<unserializable>';
  }
};

const logUnnamedCauseSuppression = (
  sessionId: string | undefined,
  group: CoworkMessage[],
  outcome = '错误条未弹',
): void => {
  if (typeof window === 'undefined') return;

  // 本函数被 resolveActiveCoworkError 在 useMemo 里调用，而流式每来一条消息就重算
  // 一次 —— 同一条错误会被反反复复看到，不去重就会每帧打一遍。上限满了整体清空：
  // 这个 Set 只当「最近记过谁」的窗口用，长会话不会无限长。
  const fresh = group.filter(entry => !loggedUnnamedCauseIds.has(entry.id));
  if (fresh.length === 0) return;
  for (const entry of fresh) loggedUnnamedCauseIds.add(entry.id);
  if (loggedUnnamedCauseIds.size > UNNAMED_CAUSE_LOG_LIMIT) {
    loggedUnnamedCauseIds.clear();
    for (const entry of fresh) loggedUnnamedCauseIds.add(entry.id);
  }

  const message = '引擎未给出可识别原因'
    + ` | ${outcome}`
    + ` | session=${sessionId ?? 'unknown'}`
    + ` | filtered=${fresh.length}`
    + ` | errors=${serializeForCoworkErrorLog(fresh.map(entry => ({
      id: entry.id,
      type: entry.type,
      content: (entry.content ?? '').slice(0, 300),
      errorDetail: entry.metadata?.errorDetail ?? null,
    })))}`;

  console.warn(`[CoworkError] ${message}`);
  try {
    // preload 可能还没暴露这个通道（App.tsx 里同样包了 try），发不出去不影响渲染。
    window.electron?.log?.fromRenderer?.('warn', 'CoworkError', message);
  } catch {
    // best-effort
  }
};

/**
 * 各动作对应的错误归类。这三张表就是用户 2026-09-28 定的**不可重试集合**：
 * 模型类 + 欠费类 + 认证类。原样重发对它们毫无意义。
 */
const RELOGIN_ERROR_KEYS: ReadonlySet<string> = new Set([
  CoworkErrorI18nKey.AuthInvalid,
  CoworkErrorI18nKey.AuthMissing,
  CoworkErrorI18nKey.LobsterAILoginExpired,
  CoworkErrorI18nKey.OAuthInvalid,
]);

const RECHARGE_ERROR_KEYS: ReadonlySet<string> = new Set([
  CoworkErrorI18nKey.QuotaExhausted,
  CoworkErrorI18nKey.FreeQuotaExhausted,
  CoworkErrorI18nKey.InsufficientBalance,
]);

const SWITCH_MODEL_ERROR_KEYS: ReadonlySet<string> = new Set([
  CoworkErrorI18nKey.ModelUnavailable,
  CoworkErrorI18nKey.ModelAccessDenied,
  CoworkErrorI18nKey.ModelParameterUnsupported,
  CoworkErrorI18nKey.ToolCallingUnsupported,
  CoworkErrorI18nKey.ApiModeUnsupported,
  CoworkErrorI18nKey.MultimodalContentUnavailable,
  // 「接入凭证被上游临时停用」（2026-10-10 诊断包 c4de398a）。归到换模型这一类，
  // 是因为这条错误的行为与上面几条同构：**原样重发必然得到相同结果** —— 冷却少则
  // 几分钟、多则 5~24 小时（见 coworkErrorClassify 的 ProviderCooldown 注释），
  // 而文案本身就写着「可先切换其他模型继续」。用户在冷却窗口里连撞 ≥3 轮，说明
  // 他没换模型，正是该补那句「这类问题已经反复出现」的场景。
  //
  // 归到 RECHARGE（充值）是 2026-10-10 之前的误报形态，绝不能再回去：那次用户
  // 账上 54,435.71，被指去「请企业管理员充值」——照着做永远修不好。
  CoworkErrorI18nKey.ProviderCooldown,
  // 「余额够别的、只是不够这一轮」（上游 pre-deduction 拒绝，2026-10-12 客户机）。
  // 归到**换模型**这一类而不是充值类，理由与上面 ProviderCooldown 同构：原样重发
  // 必然得到同一句 403 —— 余额不会因为重发而变化，得换一个消耗更低的模型才跑得起来。
  // 归到 RECHARGE 就成了「账上还有钱却被告知去充值」，正是本次测试报的那个 bug。
  CoworkErrorI18nKey.InsufficientBalanceForModelCost,
]);

/**
 * 这一组错误该归到哪一类动作上。
 *
 * 优先级**认证 > 欠费 > 模型**，与标题那条链（上面 resolveErrorTitle 里
 * ModelUnavailable 压过全组）刻意不同：标题回答「这是什么问题」，动作回答
 * 「该往哪条路上想」。凭证失效或余额为零的时候，换哪个模型都一样跑不动 ——
 * 整组里这两类命中就先归到它名下。反过来，模型类错误几乎不会和这两类同组，
 * 实际冲突的场景基本不存在。
 *
 * 2026-10-08 起它的消费方只剩一个：**反复失败提醒的归类**（同一类错误 ≥3 轮时
 * 在技术详情末尾补一句提醒，见 withRepeatHint / countRepeatedActionErrors）。
 * 错误条主按钮已不再按它换文案 —— 按钮恒为重试（用户拍板「永远都是重试」）。
 *
 * 一条都没命中 = `'retry'`：原样重发有可能拿到不同结果（限流、超时、网络抖动、
 * 服务端 5xx、引擎瞬时重载…），这类反复出现不构成「走错了」的证据，所以
 * countRepeatedActionErrors 对 `'retry'` 直接返回 0。
 *
 * 2026-09-29 已知局限（用户反馈包 25de0e0b，暂未改）：对「产物已交付、只有收尾轮
 * 失败」的这类失败，落回「重试」**代价太大**。现场是模型已经把
 * /Users/fengyan/projects/product-radar/2026-09-29.html 写成功（46676 bytes），
 * 之后那一轮 LLM 调用失败 → 整轮被判失败 → 错误条给的是「重试」。而重试 =
 * 重发上一条用户消息（findRetrySourceIndex → retryPrompt），等于让用户把整个
 * 5 分钟的任务再跑一遍 —— 东西其实已经在他盘上了。
 *
 * 本函数判不了这件事，因为「本轮有没有成功产出产物」**不在渲染进程手里**：
 * 唯一来源是主进程那个 turn（toolResultIsErrorByToolCallId /
 * toolResultTextByToolCallId，openclawRuntimeAdapter 里已有按工具结果判本轮成败的
 * 先例，见 hasFileWriteFailureWithoutSuccessfulFollowup）。要做就得先在落终态时
 * 把「本轮已有产物」写进错误消息的 metadata，再在这里据此换动作。
 * 未做：换说什么（「继续收尾」？还是只把它降级成提示不给按钮）是产品语义，
 * 且这一步跨了 main/renderer 两侧，等用户定方向。
 */
const resolveErrorAction = (group: CoworkMessage[]): CoworkErrorActionKind => {
  const keys = new Set<string>();
  for (const entry of group) {
    const key = classifyErrorKey(messageErrorText(entry));
    if (key) keys.add(key);
  }
  const hits = (candidates: ReadonlySet<string>): boolean => {
    for (const key of candidates) if (keys.has(key)) return true;
    return false;
  };
  if (hits(RELOGIN_ERROR_KEYS)) return 'relogin';
  if (hits(RECHARGE_ERROR_KEYS)) return 'recharge';
  if (hits(SWITCH_MODEL_ERROR_KEYS)) return 'switchModel';
  // 输出上限（stopReason=length）也落在这里。action 现在只影响「同类错误反复出现」
  // 那句附注（见 withRepeatHint，'retry' 一律不提醒），按钮已改由 outputLimitStopped
  // 决定；而反复撞上限该做什么，错误条文案自己就写着（「老是这样，就分几次做」），
  // 不需要再补一层提醒。
  return 'retry';
};

/**
 * 同一类错误在整场会话里反复出现到这个次数，就在技术详情末尾补一句提醒。
 *
 * 2026-09-28 用户要求：「同一个错误重复多次就提醒他，肯定是这条路走错了」。
 * 三类动作（换模型 / 充值 / 重新登录）的共同点是**原样重发必然得到相同结果** ——
 * 它们反复出现，说明用户一直在用同一种做法撞同一堵墙，光靠错误条上一句判词不够，
 * 得有人把这件事挑明。可重试的那些（限流 / 超时 / 网络抖动 / 服务端 5xx）刻意
 * 不算：它们本来就可能下一次就过，反复出现不构成「走错了」的证据，硬提醒反而会
 * 让人在本该再试一次的时候放弃。
 */
const REPEAT_HINT_MIN_COUNT = 3;

/**
 * 会话里「按轮算」出现过几次该类动作的失败。
 *
 * 以 user 消息为轮边界分组，而不是数错误消息条数：一次失败常在一个 turn 里连落
 * 好几条错误（「模型不允许」+「模型请求失败」），按条数算会把一次失败记成两三次，
 * 一轮就够触发提醒了。
 */
const countRepeatedActionErrors = (
  messages: readonly CoworkMessage[],
  action: CoworkErrorActionKind,
): number => {
  if (action === 'retry') return 0;
  let count = 0;
  let group: CoworkMessage[] = [];
  const flush = (): void => {
    if (group.length > 0 && resolveErrorAction(group) === action) count += 1;
    group = [];
  };
  for (const message of messages) {
    if (message.type === 'user' && hasText(message.content)) {
      flush();
      continue;
    }
    if (isCoworkErrorBearingMessage(message)) group.push(message);
  }
  flush();
  return count;
};

/**
 * 反复失败时把提醒接到技术详情末尾。
 *
 * 挂在详情而不是标题上，是用户 2026-09-28 分配的落点：「一部分提醒，咱在 warning
 * 详情里面告诉他」。详情本来为空（这一组错误没有结构化 errorDetail）时提醒单独成段，
 * 否则错误条会连「技术详情」入口都不渲染，这句话就没地方露脸了。
 */
const withRepeatHint = (
  detailText: string | null,
  messages: readonly CoworkMessage[],
  action: CoworkErrorActionKind,
): string | null => {
  if (countRepeatedActionErrors(messages, action) < REPEAT_HINT_MIN_COUNT) return detailText;
  const hint = i18nService.t('coworkErrorRepeatedFailureHint');
  return detailText ? `${detailText}\n\n${hint}` : hint;
};

/**
 * 一段消息里的错误收敛成一份面向用户的呈现（对话流的历史轮次用）。
 *
 * 与输入框上方 warning 条（`resolveActiveCoworkError`）同源 —— 同一个失败，在对话流
 * 的历史轮次里和当时的 warning 上必须是同一句话。2026-09-26 用户实证：历史轮次那张
 * 报错卡片说的是「模型请求失败，请重试…」（该条消息自己的文案），而当时 warning 说的是
 * 带 errorDetail 判出来的「当前余额不足，请企业管理员充值后继续使用」，两处并排看
 * 像两个不同的报错。
 *
 * `messageIds` 按传入顺序给出组内错误消息 id：调用方只在第一条的位置渲染这一张卡片，
 * 组内其余错误消息不再各渲染一张（同一次失败的多条错误消息就是这么重复出来的）。
 *
 * `context.turnStart` 是**这一轮的起点**（那条 user 消息）—— 调用方
 *（AssistantTurnBlock）手里就有 `turn.userMessage`，必须显式传进来：本函数的
 * `messages` 参数是**筛过的错误消息集合**（见调用方），里面一条 user 消息都没有，
 * 想从数组里倒找轮次起点是找不到的（2026-10-10 自审发现，改前那版就是这么写错的 ——
 * 定时任务专属文案在这条路径上永远不生效）。没传时的兜底只对「传了整场会话消息」
 * 的调用方有意义。
 */
export interface CoworkErrorGroupDisplay {
  /** 整组收敛出的一句判词，等同于当时 warning 的标题。 */
  title: string;
  /** 技术详情该取自哪条消息：带 errorDetail 的优先，回落组尾。 */
  detailSource: CoworkMessage;
  /** 组内错误消息 id，按消息顺序。 */
  messageIds: readonly string[];
}

/**
 * 2026-09-29 说明：这张历史卡片**刻意不跟着 warning 条一起改**。
 *
 * 同一天 warning（resolveActiveCoworkError）删掉了两处兜底 —— 未归类、以及纯靠
 * session 状态硬造的那条，用户的要求是「引擎返回什么就展示什么」。但那回答的是
 * **当前要不要打扰用户**；历史轮次的卡片回答的是另一个问题：**那一轮当时发生了什么**。
 * 它是转录的一部分，本就该照实呈现（用户翻回去看时，那轮有没有报错、报的什么，
 * 是事实记录，不该因为「现在不想打扰」而被抹掉）。所以这里仍按原判据出卡片，
 * resolveErrorTitle 也照旧会给「模型请求失败…」这句兜底文案。
 *
 * 判别标准：**「现在要不要弹」看 warning，「当时发生了什么」看历史卡片。**
 *
 * 2026-10-10 例外：**定时任务专属报错**这张卡片要跟详情页对齐（用户拍板方向）。
 * 它不属于「引擎返回什么就展示什么」的范畴 —— 详情页早就把那句英文翻成了中文，
 * 两边不一致才是问题。
 */
export const resolveCoworkErrorGroupDisplay = (
  messages: readonly CoworkMessage[],
  context?: { turnStart?: CoworkMessage | null; isPostpaid?: boolean },
): CoworkErrorGroupDisplay | null => {
  const group = messages.filter(isCoworkErrorBearingMessage);
  if (group.length === 0) return null;
  const fallbackStartIndex = findRetrySourceIndex(messages, messages.indexOf(group[0]));
  const turnStart = context?.turnStart
    ?? (fallbackStartIndex >= 0 ? messages[fallbackStartIndex] : null);
  return {
    title: resolveErrorTitle(group, isScheduledTaskTurnStart(turnStart), context?.isPostpaid),
    detailSource: resolveTitleSourceMessage(group),
    messageIds: group.map(message => message.id),
  };
};

/**
 * 「成功回复」= 一轮 run 的交付边界：非思考、非错误、有正文的 assistant 消息。
 * 判据与 isHistoricizingMessage 的 assistant 半边同源（error fallback 那条被
 * isCoworkErrorBearingMessage 划到错误那边，不会到这里）。
 */
const isSuccessfulRunReplyBoundary = (message: CoworkMessage): boolean => (
  message.type === 'assistant'
  && message.metadata?.isThinking !== true
  && !isCoworkErrorBearingMessage(message)
  && hasText(message.content)
);

/**
 * 把一个 turn 里的错误按 **run 边界**切成多组呈现（每组一张卡片）。
 *
 * 为什么需要它（2026-11-18 用户报障「有的失败了，结果没显示报错信息」，微信镜像
 * 会话 931e5b01 现场实证）：IM 播报型（announce）镜像会话没有 user 唤醒条分轮 ——
 * 一次 user「你好」起的 turn 会把后续**所有**调度周期的产出装在一起。旧判据把
 * 整个 turn 的错误**并成一张卡**（只在第一条错误的位置渲染）：11-11 那个 turn 塞了
 * 14 条报错（跨 11-11 20:18 到 11-13 10:12 三个调度日），渲染出来的只有 20:18 那张，
 * 11-12 的「服务端出现错误」、11-13 的「任务已暂停」全部零渲染 —— 数据在库里、
 * 界面上一张卡都看不到。
 *
 * 「整组并卡」的原意是**同一次 run** 里主进程错误条 + 引擎兜底条不重复（2026-09-26
 * 拍板）；跨 run 并组是误伤。修法：错误之间隔着一条成功回复（= 上一轮 run 已交付，
 * 后面的错误属于**另一个 run**）就切段 —— 语义与 TERMINAL_RUN_ERROR_KEYS 同源
 * （run 死了/交付了，后续错误必属另一轮）。conversation-only 告知照旧不进组
 * （各自单独成卡，2026-10-19 拍板不变）。
 *
 * 输入是 turn 的**全量消息**（按顺序，含成功正文 —— 切段判据要看它们）；每段交给
 * resolveCoworkErrorGroupDisplay 收敛（判词/详情源/去重语义逐段不变）。
 */
export const resolveCoworkErrorGroupDisplaysByRun = (
  messages: readonly CoworkMessage[],
  context?: { turnStart?: CoworkMessage | null; isPostpaid?: boolean },
): CoworkErrorGroupDisplay[] => {
  const groups: CoworkErrorGroupDisplay[] = [];
  let segment: CoworkMessage[] = [];
  const flush = (): void => {
    if (segment.length === 0) return;
    const display = resolveCoworkErrorGroupDisplay(segment, context);
    segment = [];
    if (display) groups.push(display);
  };
  for (const message of messages) {
    if (isConversationOnlyError(message)) continue;
    if (isCoworkErrorBearingMessage(message)) {
      segment.push(message);
      continue;
    }
    if (isSuccessfulRunReplyBoundary(message)) flush();
  }
  flush();
  return groups;
};

/** 没有覆盖时的共享空集合（只读，调用方只做 `has` 查询）。 */
const EMPTY_ERROR_ID_SET: ReadonlySet<string> = new Set<string>();

/**
 * 本轮里「已经被同轮后续的成功回复覆盖」的错误消息 id 集合 —— 命中的整组错误
 * 在对话流里连普通系统气泡都不再渲染。
 *
 * 为什么需要这个出口（2026-09-28 用户实证，任务「[定时] 成语」/ 会话 1b57f2c2）：
 * **同一个 turn 里**引擎先因欠费失败落了两条「当前余额不足，请企业管理员充值后
 * 继续使用」（13:54:56，`rawErrorMessage: HTTP 403: 用户额度不足, 剩余额度: ¥0.000000`），
 * 账号充值后引擎在同一轮里继续跑，14:29:36 产出了正常的最终回复 —— 这轮的 user
 * 消息到最终回复之间只夹着那两条错误，于是错误卡片被画在了最终回复上方：一轮
 * 「既失败又成功」。用户问「定时任务执行过程中为啥还有之前的报错信息？我当前账号
 * 有钱了」。（同一 turn 的「已处理 34m 37s」也是这么来的：起点取轮内 user 消息、
 * 终点取最终回复，中间那段重试等待全被算进耗时。）
 *
 * 判据与 `resolveActiveCoworkError` 最后那条出口同源 —— 那边是「尾部遇到正常的
 * assistant 回复，说明错误已被后续对话覆盖，不再展示」，这里把同一句话用在
 * **轮内**：错误组之后只要还有一条非思考、非错误、有正文的助手消息，这一轮就是
 * 实际跑成了，残留的错误卡片只会误导用户 —— 明明已经跑完，却让人以为这一轮
 * 挂了、再去点一次重试。
 *
 * 刻意只看**错误组之后**的消息：错误之前的普通正文（「我先读一下文件」这类过程
 * 说明）是失败前的铺垫，不是覆盖信号。也刻意不认 user 消息 —— turn 内不该有，
 * 真有新 user 消息就是新一轮，错误自然归上一轮。
 */
/**
 * 这一条错误值不值得被「本轮后来跑成了」覆盖 —— 参与 superseded 判定的错误。
 *
 * 排除掉只在对话流里讲的那几条（CONVERSATION_ONLY_ERROR_KEYS 的「告知」族，如
 * 「限流重试额度用尽」）：上面那套语义说的是「**这一轮**后来又跑成了，那句『这轮
 * 失败』的判词已经过时」，而这条讲的根本不是这一轮 —— 它说的是「这个定时任务该
 * 换个模型了」。后面那条成功回复是用户在会话里另发的一句话，并没有把「任务该换
 * 模型」解决掉，凭什么把提示收走。
 *
 * 2026-10-19 调试面板上一眼看出（用户原话：「点击一个报错按钮，显示之前的末尾报错
 * 信息，这块是啥啊？」）：写入后界面什么都不显示。查库发现消息在，`sequence` 是 2，
 * 后面还跟着同轮的思考和最终回复 —— 正好落进上面那条覆盖规则，被整条吞掉。
 */
const isSupersedableCoworkError = (message: CoworkMessage): boolean => (
  isCoworkErrorBearingMessage(message) && !isConversationOnlyError(message)
);

/**
 * 「这一轮 run 已经死了」的错误族 —— **不存在**「同轮后来跑成了」的可能。
 *
 * CronRunNoResult（丢终态：客户端等满追踪窗口也没等到结局）与
 * CronRunInterruptedByRestart（应用重启把 run 打断）都是 run 的**终局**：
 * run 死了引擎不会再续跑它，错误之后出现的成功正文必然属于**另一个 run**
 * （下一次调度/手动重试）。它们不参与 superseded 判定 —— 否则 IM 播报型镜像
 * 会话里（没有 user 唤醒消息分轮，报错与投递交替在同一 turn），任何一条后续
 * 成功投递都会把历史报错判成「已被覆盖」整组吞掉：数据在库里、界面上一张卡
 * 都看不到（2026-11-11 微信镜像会话 931e5b01 现场，用户原话「好像被过滤了」）。
 *
 * 与瞬态错误（余额不足/限流）的分工：那几类在同轮内充值/恢复后引擎**确实会**
 * 续跑并产出最终回复（2026-09-28 欠费续跑现场），superseded 语义对它们成立。
 */
const TERMINAL_RUN_ERROR_KEYS: ReadonlySet<string> = new Set<string>([
  CoworkErrorI18nKey.CronRunNoResult,
  CoworkErrorI18nKey.CronRunInterruptedByRestart,
  // 2026-11-12 拍板移出 CONVERSATION_ONLY_ERROR_KEYS 后补进这里：暂停
  // （操作者亲手停用任务）是 run 的**终局** —— run 被取消后引擎不会再续跑它，
  // 之后 15 分钟窗内出现的任何成功投递必然属于**另一个 run**（下一次调度
  // 恢复后的产出）。不放进终局排除的实锤（钉钉私聊 b697a64e，job 3e2624f6
  // */15 任务）：17:30:08 暂停卡落库 → 17:35 那轮的产出 17:36:28 投递成功
  // （上一轮延迟投递）→ 相差 6 分 18 秒，落在 SUPERSEDED_SAME_RUN_WINDOW_MS
  // 窗内 → 暂停卡被整组吞掉，用户「还有一次任务暂停的错误提示没有了」。
  // 语义与 CronRunInterruptedByRestart 同族：run 死了，后续成功必属另一轮。
  CoworkErrorI18nKey.CronRunDisabledByOperator,
]);

const isTerminalRunError = (message: CoworkMessage): boolean => {
  const key = message.metadata?.errorKey;
  return typeof key === 'string' && TERMINAL_RUN_ERROR_KEYS.has(key);
};

const isSupersedeEligibleError = (message: CoworkMessage): boolean => (
  isSupersedableCoworkError(message) && !isTerminalRunError(message)
);

/**
 * 「覆盖信号（同轮成功正文）与错误的间隔」仍算同一轮 run 的窗宽。
 *
 * 取 15 分钟（与 scheduledTasks/utils.ts 的 RUNNING_STALE_MS、messageDisplayUtils
 * 的 CRON_RUN_ANCHOR_MAX_DRIFT_MS 同量级口径）：run 内重试/续跑成功（欠费充值后
 * 引擎接着跑，2026-09-28 现场）间隔在秒级到分钟级；任何两个调度周期之间至少
 * 隔 15 分钟（每 15 分钟跑一次的任务已是最小刻度）。窗宽取在两者之间，才能把「同轮跑成了」与
 * 「新一轮的成功投递」分开。判据用途与边界见 resolveSupersededCoworkErrorIds
 * 里 2026-11-11 的现场注释。
 */
const SUPERSEDED_SAME_RUN_WINDOW_MS = 15 * 60 * 1000;

export const resolveSupersededCoworkErrorIds = (
  messages: readonly CoworkMessage[],
): ReadonlySet<string> => {
  // 终局型错误（run 已死：丢终态/重启打断）排除在覆盖语义之外 —— run 不会续跑，
  // 后续成功必属另一轮（判据与现场见 isTerminalRunError 的注释）。
  const group = messages.filter(isSupersedeEligibleError);
  if (group.length === 0) return EMPTY_ERROR_ID_SET;

  let lastErrorIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (isSupersedeEligibleError(messages[index])) {
      lastErrorIndex = index;
      break;
    }
  }

  for (let index = lastErrorIndex + 1; index < messages.length; index += 1) {
    const message = messages[index];
    if (message.type !== 'assistant' || message.metadata?.isThinking === true) continue;
    if (isCoworkErrorBearingMessage(message) || !hasText(message.content)) continue;
    // [2026-11-11 微信镜像会话 931e5b01 实锤] 「覆盖信号必须与错误同轮」这道闸
    // 原先不存在，IM 播报型（announce）任务会把它整个踩穿：这类镜像会话没有 user
    // 唤醒消息分轮 —— 一次 user「你好」起的 turn 把后续**所有**投递产物装在一起，
    // 报错与成功投递按调度周期交替（20:18 报错 → 20:19 投递 → 20:39 报错 →
    // 20:43 投递）。旧判据按「位置」不按「轮」，20:43 那条成功投递把 20:18 与
    // 20:39 两条报错全判成 superseded 整组吞掉 —— 数据在库里（两条 system 行
    // 完好）、界面上却一张卡都看不到（用户原话：「好像被过滤了，你看都在这里了」）。
    // 而 20:43 那条投递讲的是**更晚一轮 run** 的结局，不是「同一轮里充值后跑成了」
    // —— 原语义（2026-09-28 欠费后同轮续跑成功）根本不覆盖这种形状。
    //
    // 修法：覆盖信号与错误之间的间隔必须仍在「一轮 run」的量级内 —— 同轮重试
    // 成功（含欠费充值后引擎续跑）间隔秒级到分钟级，而调度周期最小是分钟级
    // （每 15 分钟一次的任务两轮至少隔 15 分钟）。这里取 15 分钟窗（与 RUNNING_STALE_MS、
    // CRON_RUN_ANCHOR_MAX_DRIFT_MS 同量级口径）：错误之后 15 分钟内出现成功
    // 正文才可能是同轮覆盖；更晚的成功属于新一轮，历史报错照常渲染卡片。
    // timestamp 缺失/非法时无法判轮，保守起见**不吞**（宁多展示一张历史卡，
    // 不可让真实报错凭空消失）。
    const lastErrorTimestamp = messages[lastErrorIndex].timestamp;
    const supersederTimestamp = message.timestamp;
    const sameRunWindow = typeof lastErrorTimestamp === 'number'
      && typeof supersederTimestamp === 'number'
      && Number.isFinite(lastErrorTimestamp)
      && Number.isFinite(supersederTimestamp)
      && supersederTimestamp - lastErrorTimestamp <= SUPERSEDED_SAME_RUN_WINDOW_MS;
    if (!sameRunWindow) {
      return EMPTY_ERROR_ID_SET;
    }
    // 吞卡粒度同样按窗收窄（同一个现场的另一半）：覆盖信号只覆盖**与它同窗**
    // 的错误；组里更早、隔着调度周期的报错属于更早的轮，照常渲染。整组吞的
    // 旧形态只在「组内全部错误都在窗内」（原语义：同一轮里连落的几条错误）
    // 时才成立 —— 用窗过滤代替全组 map，正好保住那一形态。
    const superseded = group
      .filter(entry => typeof entry.timestamp === 'number'
        && Number.isFinite(entry.timestamp)
        && supersederTimestamp - entry.timestamp <= SUPERSEDED_SAME_RUN_WINDOW_MS)
      .map(entry => entry.id);
    return superseded.length > 0 ? new Set(superseded) : EMPTY_ERROR_ID_SET;
  }
  return EMPTY_ERROR_ID_SET;
};

/**
 * 「只留在对话流」的错误提示被**背靠背的后续错误**取代时，旧提示不再渲染。
 *
 * 2026-11-07 用户拍板（1106 报障「17:30 报了 2 次提示」定案后续）：一次 run 丢终态
 * 落下的 conversation-only 告知与**下一个调度周期**的失败播报（如
 * CronModelPreflightSkipped「模型服务暂时无响应」）常在同一 turn 尾部背靠背连挂
 * ——两次都是真实失败、无法按语义去重，但用户读到的就是「报了两遍」。拍板口径：
 * **展示最新的报错**——旧的那条讲的是更早一轮的结局，新失败出现的那一刻它就过时了。
 *
 * ⚠️ 2026-11-11 CronRunNoResult 移出 CONVERSATION_ONLY_ERROR_KEYS 后，它不再是
 * 这个去重的服务对象：它与后续错误背靠背时由错误组并卡（turnErrorDisplay 整组
 * 一张卡）+ activeError 的 suppressedMessageIds 接手，不会退回「报了两遍」。
 *
 * 判据（刻意收窄，只动 conversation-only 那一族）：
 *   - 消息 X 是 conversation-only 错误（限流、超时预算用尽 / 投递渠道未启用
 *     ——全是「告知」，不是待办）；
 *   - X 之后**下一条非噪声消息**也是错误（isCoworkErrorBearingMessage，不限 key）；
 *     「背靠背」是硬条件——中间隔过任何有内容的正常消息（成功回复、用户消息）都
 *     不算取代，历史提示照常保留（用户翻回去还能看清当时发生了什么）。
 *
 * 不收的情形（有测试钉着）：
 *   - 「引擎 429 错误在前 + 限流预算用尽告知在后」——conversation-only 在**后**，
 *     判据方向不命中；这正是 2026-10-19 保住的两条都要显示的形状。
 *   - 跨轮的新失败：旧提示与本轮错误之间隔着下一条 user 唤醒消息（新 turn），
 *     不背靠背，不收。
 */
export const resolveStaleConversationOnlyErrorIds = (
  messages: readonly CoworkMessage[],
): ReadonlySet<string> => {
  const staleIds = new Set<string>();
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (!isConversationOnlyError(message)) continue;
    for (let next = index + 1; next < messages.length; next += 1) {
      const nextMessage = messages[next];
      if (isStreamNoise(nextMessage)) continue;
      if (isCoworkErrorBearingMessage(nextMessage)) {
        staleIds.add(message.id);
      }
      break;
    }
  }
  return staleIds;
};

/**
 * 这条错误之后，对话是否已经**跑出过成功回复** —— 「点重试时暂时收起的报错卡片」
 * 该不该放回来，全看这一条。
 *
 * 2026-11-17 用户报障（诊断包 定时 减肥食谱推荐-533ca878，会话 533ca878）：定时任务
 * 暂停报错（「任务已暂停，正在执行的本次运行已取消。」16:14:17 落库）后点「重试」，
 * 16:17:52 重跑、16:18:13 成功产出正文 —— 对话记录里那条报错**彻底消失了**。
 *
 * **Why:** 重试点下去时把这条报错的 id 记进 `dismissedErrorGroupIds`
 *（CoworkSessionDetail.handleRerunScheduledTask / beginErrorBarResend），为的是
 * 2026-09-28 那条要求「重试过程不属于对话状态，要干净」—— 重试中挂着上一轮报错卡
 * 和刚点亮的加载行互相打架。可这个集合**只增不减**，重试跑完之后没人把卡片放出来，
 * 历史记录就缺了一块。2026-11-11 拍板「历史报错回到消息流原卡片」在这里同样适用：
 * 重试一旦跑成，那条报错就是纯历史，该留在对话流里给用户回翻。
 *
 * **判据**：只看**成功的 assistant 回复**（与 isHistoricizingMessage 的 assistant
 * 分支同源）。
 *   - 重试刚点下去、新一轮 user 消息刚落库时**不算**跑完 —— 卡片继续收着；
 *   - 重试**又失败**时也不算 —— 那时尾部是新的一条报错，旧的让位给新的
 *     （2026-11-07 拍板「展示最新的报错」）。
 *
 * 消息 id 找不到（分页窗口里没这条）时保守返回 false：宁可多收一张，也不让
 * 「重试中」的画面闪回报错卡。
 */
export const hasSuccessfulReplyAfter = (
  messages: readonly CoworkMessage[] | null | undefined,
  messageId: string,
): boolean => {
  if (!messages?.length) return false;
  const index = messages.findIndex(candidate => candidate.id === messageId);
  if (index < 0) return false;
  for (let next = index + 1; next < messages.length; next += 1) {
    const candidate = messages[next];
    if (candidate.type !== 'assistant' || candidate.metadata?.isThinking === true) continue;
    if (isEngineFailureFallbackMessage(candidate) || !hasText(candidate.content)) continue;
    return true;
  }
  return false;
};

/**
 * 这条错误之后，新一轮的 user 消息是否已经落库 —— **重试真正发出去**的判据。
 *
 * 2026-11-18 用户拍板（会话 f24ab248 现场）：报错条上点「重试」，重试轮一跑
 * 1m19s，期间对话流里上一轮的报错**零显示**（warning 已被 dismiss 收掉、卡片被
 * dismissedErrorGroupIds 压着等成功回复），跑完才冒出来 —— 用户原话「第二个任务
 * 都开始执行了，执行过程中第一个后面异常没有任何返回」「非要第二个任务执行完了，
 * 才显示第一个对话的报错信息」。修法：dismiss 收卡的窗口收缩到「点击重试 →
 * 重发消息落库」那一两秒的交接真空期；重试的 user 消息一落（= 新一轮已在执行），
 * 上一轮报错立即回到对话流卡片 —— 与 2026-11-11 拍板「历史报错（后有 user 消息）
 * 回到消息流原卡片」是同一条规则；2026-09-28「重试过程要干净」不再覆盖整个执行期。
 *
 * 与 hasSuccessfulReplyAfter 的分工：那个认「跑成了」（成功回复），本函数认
 * 「新一轮已开跑」（user 唤醒）。本函数触发更早；那个留着兜 IM 镜像这类没有
 * user 唤醒条的会话（cron 重跑的产出直接以 assistant 形态落库，见 1117 现场）。
 */
export const hasUserMessageAfter = (
  messages: readonly CoworkMessage[] | null | undefined,
  messageId: string,
): boolean => {
  if (!messages?.length) return false;
  const index = messages.findIndex(candidate => candidate.id === messageId);
  if (index < 0) return false;
  for (let next = index + 1; next < messages.length; next += 1) {
    const candidate = messages[next];
    if (candidate.type === 'user' && hasText(candidate.content)) return true;
  }
  return false;
};

const buildErrorDetailLine = (message: CoworkMessage): string | null => {
  const detail = parseCoworkErrorDetail(message.metadata?.errorDetail);
  if (!detail) return null;
  const rawLine = detail.providerErrorMessagePreview
    ?? detail.rawErrorPreview
    ?? detail.rawErrorMessage
    ?? '';
  // 副标题与「技术详情」展开区是同一份内容，一样走中文化 + 品牌名清洗
  //（模型名、HTTP 码这类标识保留原样）。
  const parts = [sanitizeCoworkErrorBrandText(detail.model ?? ''), localizeCoworkErrorDetailValue(rawLine)]
    .filter((part): part is string => hasText(part));
  if (parts.length === 0) return null;
  const line = parts.join(' | ');
  return line.length > DETAIL_LINE_MAX_CHARS ? `${line.slice(0, DETAIL_LINE_MAX_CHARS)}…` : line;
};

/**
 * 一条错误消息的技术详情块。
 */
interface ErrorDetailBlock {
  text: string;
  /**
   * 该块只是把我们自己的中文文案当成「原始错误」又摊了一遍 —— 消息上没有结构化
   * detail，原文本身就是写给用户看的那句话（「平台模型信息暂不可用，请刷新后重试。」）。
   * 它已经在错误条标题上出现过，对排查零增量，同一组里另有块可看时不该再复读。
   */
  plainCopy: boolean;
}

const buildErrorDetailText = (message: CoworkMessage): ErrorDetailBlock | null => {
  const detail = parseCoworkErrorDetail(message.metadata?.errorDetail);
  if (detail) {
    const text = formatCoworkErrorDetailText(detail);
    if (text.trim()) return { text, plainCopy: false };
  }
  // 没有结构化详情就回落到原始错误文本 —— 「模型不允许」这类本地落下的错误消息
  // 只有一句 error，不兜底的话错误条上的「技术详情」点开是空的。
  const rawError = typeof message.metadata?.error === 'string' && hasText(message.metadata.error)
    ? message.metadata.error
    : message.content;
  const fallback = formatCoworkRawErrorDetailText(rawError);
  if (!fallback.trim()) return null;
  return { text: fallback, plainCopy: looksLikeLocalizedErrorCopy(rawError ?? '') };
};

/**
 * 「这一轮挂了」留下的全部错误消息：从倒扫命中的那条起，往前一直收到这一轮的
 * 起点（最近一条用户消息）为止，中间夹着的工具调用/结果、正常提示都不影响。
 *
 * 不能只认「连着挂」的那几条：一次失败常落多条错误，带 errorDetail（模型、HTTP
 * 状态码、服务端原文）的往往不是最后那条 —— 只取尾部那条的话，错误条就成了
 * 光有标题、点开技术详情什么都没有的空壳。引擎的失败兜底 assistant 消息同样
 * 算在里面（`isEngineFailureFallbackMessage`），它和错误消息讲的是一件事，
 * 由错误条一处讲完，对话流里不再重复。
 */
const collectTurnErrorGroup = (
  messages: CoworkMessage[],
  startIndex: number,
  turnStartIndex: number,
): CoworkMessage[] => {
  const group: CoworkMessage[] = [];
  for (let index = startIndex; index > turnStartIndex; index -= 1) {
    const message = messages[index];
    if (isCoworkErrorBearingMessage(message)) group.unshift(message);
  }
  return group;
};

/** 一组错误合成一行技术摘要：取最早那条能给出摘要的（早→晚遍历）。 */
const mergeGroupErrorDetailLine = (group: CoworkMessage[]): string | null => {
  for (const message of group) {
    const line = buildErrorDetailLine(message);
    if (line) return line;
  }
  return null;
};

/**
 * 一组错误的技术详情全文：逐条格式化后去重拼接。只有尾部那条没有 errorDetail
 * 而更早那条有时（「模型不允许」+「模型请求失败」两连挂就是这个形状），
 * 展开技术详情才不会两手空空。
 *
 * 纯文案块（`plainCopy`）只在没有别的块可看时才留最后一条：否则技术详情就成了
 * 同一句话的复读 —— 2026-09-24 用户实证的「原始错误: 模型不可用: nextwork-server/
 * qwen3.6-flash」后面又跟一条「原始错误: 平台模型信息暂不可用，请刷新后重试。」，
 * 后者是错误条标题，摊在这里没有任何技术信息。
 */
const mergeGroupErrorDetailText = (group: CoworkMessage[]): string | null => {
  // 「模型不可用」整组走一句话出口：这一块的原文（`model not allowed:
  // nextwork-server/qwen3.6-flash`）对用户没有任何用处，摊出来只会在「原始错误:
  // 模型不可用: xxx」和标题之间来回复读。详情就直接给动作建议，和标题、模型
  // 选择器下面那句红字三处同款（2026-09-24 用户反复要求）。
  if (
    group.some(
      entry => classifyErrorKey(messageErrorText(entry)) === CoworkErrorI18nKey.ModelUnavailable,
    )
  ) {
    return sanitizeCoworkErrorBrandText(i18nService.t(CoworkErrorI18nKey.ModelUnavailable));
  }

  const blocks: ErrorDetailBlock[] = [];
  for (const message of group) {
    const block = buildErrorDetailText(message);
    if (block && !blocks.some(existing => existing.text === block.text)) blocks.push(block);
  }
  const informative = blocks.filter(block => !block.plainCopy);
  const kept = informative.length > 0 ? informative : blocks.slice(-1);
  return kept.length > 0 ? kept.map(block => block.text).join('\n\n') : null;
};

/**
 * 返回当前应当展示的错误（输入框上方 warning 的数据源）；没有要展示的错误时返回 null。
 *
 * ── 报错显示在哪：完整规则（2026-12-09 用户口径，按用户反复强调的原话整理）──
 *
 * 判断标准只有一条：**这条报错属不属于「当前这一轮」，以及这一轮最终成没成**。
 * 一轮对话会半路报错再继续跑，所以不能只看「最后一条是不是报错」。
 *
 * | 报错情况 | 显示在哪 |
 * |---|---|
 * | 一轮执行到一半报错 / 中断，还没有任何重试 | warning（它是最新的报错） |
 * | 重试一发起（系统自动重试 或 手动点重试） | 旧报错退到对话流，按 error 文本显示 |
 * | 重试后的新一轮又报错 | 新报错重新走 warning |
 * | 重试后的新一轮成功 | 不显示报错 |
 * | 这一轮有交付文件（文档 / 表格 / 演示文稿 / 图片 / 网页等，脚本不算） | 算成功：之后的报错走对话流文本 |
 * | 同一对话里之前轮次的报错（后面已发过新消息 / 有成功回复） | 对话流里的 error 文本 |
 * | 切到别的对话再切回来，最后一轮的报错 | 仍是 warning（用户可点重试） |
 * | 执行过程中 | 不显示 warning（见 isTranscriptTurnStillRunning，在 CoworkSessionDetail 里生效） |
 * | 「[模型未输出内容]」 | 不是报错；只在对话的执行记录里显示成文本 |
 *
 * 本函数负责其中「这条报错要不要作为当前错误交出去」；「执行中不显示」「重试发起后
 * 退回对话流」两项由 CoworkSessionDetail 结合会话状态处理（transcriptTurnStillRunning）。
 *
 * 从尾部倒扫，跳过噪声消息后：
 * - 报错之后对话已推进（新的用户消息 / 成功回复）→ 报错属于历史，返回 null；
 * - 遇到一条报错，且它所在的这一轮有交付文件 → 这一轮算成功，返回 null
 *   （见 turnHasDeliverableArtifactBeforeError）；
 * - 遇到一条报错 → 它就是当前错误，返回它。
 *   （2026-12-07 用户拍板：最新的报错不管什么类型都走 warning。此前「整组都没说出
 *   具体原因就不弹」的闸已取消。）
 *
 * 2026-09-29 起**不再有「靠会话状态兜底」的第三条出口**。原先「整场会话停在
 * error、尾部挂着一条没人回的用户消息」会给一条 coworkErrorUnknown + 重试，
 * 用户拍板取消：那种条没有任何错误证据，而项目里「执行中有一部分失败」「引擎结束了
 * 还有很多内容没执行完毕」这类情形多得是，状态不可能都兜住 —— 原来没有 warning
 * 组件的时候，引擎返回什么就展示什么，引擎会自己引导用户什么东西失败了。
 * 原先的 `sessionStatus` 参数已随那个出口一起删掉 —— 它只被那个出口用过。
 *
 * `context.sessionId` 只喂给下面那条「未弹条」日志（见 logUnnamedCauseSuppression），
 * 不参与任何判断：日志里不带上会话 id，下次回收就没法跟用户报的那次对上。
 * `context.artifacts` 是本会话的产出文件，只用于上面「这一轮有交付文件算成功」的判断。
 */
/**
 * 【2026-12-09 用户口径】报错所在的这一轮**成功**了 —— 报错属于历史，走对话流里的
 * 文本，不上输入框上方的 warning。
 *
 * 用户原话（同日多次强调）：「如果最终结果执行成功了，报错就走 error，在上下文里面
 * 显示」。一轮对话会半路报错再继续跑，所以不能只看「这一轮的最后一条是不是报错」，
 * 要看这一轮**最终有没有做成**。
 *
 * 成功的判断标准（用户选定）：这一轮里有**交付文件**。交付文件 = 文档、表格、演示
 * 文稿、图片、网页、视频、音频、Markdown、文本这类给用户的结果；模型为了抓数据等
 * 中途写的**脚本（code 类型）不算**。
 *
 * 现场（本机会话 0e435a77，kimi-k3.1-pro，14:25 那一轮）：模型查完数据写出了
 * spring-festival-data.md，之后画图表连续失败、被系统停止，最后一条是「已自动停止」。
 * 只看最后一条会判成失败，warning 一直挂在输入框上方；而用户已经拿到了调研结果，
 * 这一轮应当算成功。
 *
 * 判据：报错所在的那一轮（从本轮的用户消息之后算起）里，存在一个交付文件，它对应的
 * 消息不晚于这条报错。按 messageId 对到消息下标再比位置，找不到对应消息的文件不计。
 */
export const turnHasDeliverableArtifactBeforeError = (
  messages: readonly CoworkMessage[],
  turnStartIndex: number,
  errorIndex: number,
  artifacts: readonly { messageId: string; type: string }[],
): boolean => {
  const indexOfMessage = new Map<string, number>();
  for (let index = Math.max(0, turnStartIndex); index <= errorIndex; index += 1) {
    indexOfMessage.set(messages[index].id, index);
  }
  return artifacts.some((artifact) => (
    isDeliverableArtifactType(artifact.type)
    && indexOfMessage.has(artifact.messageId)
  ));
};

/** 这个产出文件是不是交付文件（脚本等中间产物不算，见 turnHasDeliverableArtifactBeforeError）。 */
const isDeliverableArtifactType = (type: string): boolean => (
  type !== 'code' && type !== 'generated_video'
);

/**
 * 这一轮失败对应的定时任务 jobId，没有则 null（见 ActiveCoworkError.cronJobId）。
 *
 * 先看错误消息自己带的 `metadata.cronJobId`（主进程 cron 失败出口写下的，最直接）；
 * 没有就回落到**这一轮入口那条 user 消息**的 `openclawCronRunSessionKey` ——
 * 引擎回灌的任务提示词带这个 key（`agent:<agentId>:cron:<jobId>:run:<runId>`），
 * 它覆盖的是「错误消息不是 cron 出口写的」那些形态（lifecycle 兜底、chat.error
 * 终态等），靠它才不至于漏掉后半段。
 */
const resolveCronJobId = (
  errorGroup: CoworkMessage[],
  retrySource: CoworkMessage | null,
): string | null => {
  for (const entry of errorGroup) {
    const jobId = entry.metadata?.cronJobId;
    if (typeof jobId === 'string' && jobId.trim()) return jobId.trim();
  }

  const cronSessionKey = retrySource?.metadata?.openclawCronRunSessionKey;
  if (typeof cronSessionKey === 'string' && cronSessionKey.trim()) {
    return parseOpenClawCronSessionKey(cronSessionKey.trim())?.scheduledTaskId ?? null;
  }

  return null;
};

export const resolveActiveCoworkError = (
  messages?: CoworkMessage[] | null,
  context?: {
    sessionId?: string;
    isPostpaid?: boolean;
    /**
     * 本会话的产出文件（2026-12-09 用户口径）。报错所在的这一轮里有交付文件时，这一轮
     * 算成功，报错走对话流文本、不上 warning —— 见 turnHasDeliverableArtifactBeforeError。
     * 不传 = 不做这项判断（既有调用方与存量用例的行为不变）。
     */
    artifacts?: readonly { messageId: string; type: string }[];
  },
): ActiveCoworkError | null => {
  if (!messages?.length) return null;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (isStreamNoise(message)) continue;

    if (!isCoworkErrorBearingMessage(message)) {
      // 2026-11-11 用户拍板（二次收敛）：**只看报错是不是最新的**。
      //   - 报错之后对话已推进（用户又发了消息 / 得到成功回复）→ 报错属于历史，
      //     warning 收掉，报错回到消息流里的卡片样式（否则旧报错挂着 warning 会
      //     把新对话拦在输入框上方）。
      //   - 尾部只跟着中性通知（「任务已暂停」）、thinking 流、tool 消息 → 报错
      //     仍是最新，warning 照挂（2026-11-11 测试反馈的余额现场正是这个形状：
      //     报错后跟一条暂停通知，原先被「尾部不是错误」整个吞掉）。
      // 2026-09-29 那条「不再兜底弹条」的拍板不受影响：这里仍只认转录里真实
      // 落下的报错消息，不靠 session 状态硬造。
      //
      // [2026-11-27 用户拍板] 模型不可用族的唯一豁免：静默完成条（Auto 过渡轮
      // 空产出落下的「无需回复，已正常完成」）压不掉「模型不可用」报错 ——
      // 现场（14:45「查询北京天气」）：恢复链换回原模型后，钉模型的报错与
      // 静默条交替出现，静默条算「推进」把 warning 收掉，「当前任务模型已不可
      // 用，请重新选择」永远挂不到输入框上方；而模型不可用**不是会被对话推进
      // 消化掉的问题**——任务还钉着那个模型，warning 就该一直在。判据：本条是
      // 静默完成 + 前面存在模型不可用类报错 → 不算推进（continue 让倒扫命中
      // 那条报错，warning 由它出面）。其它报错（限流/欠费/…）照旧被静默完成
      // 历史化；user / 成功 assistant 的推进语义原样保留。
      if (
        isHistoricizingMessage(message)
        && !(
          message.type === 'system'
          && message.metadata?.errorKey === CoworkErrorI18nKey.CronSilentCompletion
          && messages.some(earlier => isModelUnavailableErrorMessage(earlier))
        )
      ) {
        return null;
      }
      continue;
    }

    // 【2026-12-07 用户拍板，口径收敛】从这一行往下只有一个规则：
    //
    //     尾部倒扫遇到的第一条「这一轮失败了」的消息 = 最新的报错 → 上 warning。
    //
    // 报错**默认走 warning**，不再按类型区分（用户原话「报错组件默认走 warning；
    // err 跟 warning 互斥，历史的报错走 err，当前最新的报错走 warning」）。
    //
    // 此前这里还有三道闸会把报错拦在 warning 之外，每一道都制造过同一个现场
    //（warning 不弹 + 底部「任务执行失败」并排两条）：
    //   ① 只在对话流里讲的「告知族」—— 现在只剩真正的告知（不是这一轮的失败）；
    //   ② 系统级报错（引擎未就绪 / 网关重启…）—— 已取消，这类也上 warning；
    //   ③ 整组报错「说不出具体原因」就不弹 —— 已取消，原因说不清也是失败。
    // 决策史分别留在 CONVERSATION_ONLY_ERROR_KEYS / RETIRED_SYSTEM_LEVEL_ERROR_KEYS /
    // hasNamedCause 的注释里。
    //
    // 状态播报（Auto 介入提示、六连败自动关闭）不是报错：命中它就继续往前找真正的
    // 失败判词 —— 报错另有其人，由那一条上 warning（2026-11-24 拍板「warning 组件
    // 显示第一个的 error 内容」）。它们本身也不进对话流（见 AssistantTurnBlock）。
    if (isStatusBroadcastOnlyError(message)) {
      continue;
    }

    // 剩下的「只在对话流里讲」的告知（限流 / 超时预算用尽、投递渠道未启用、恢复
    // 受阻）：它们仍留在对话流里讲，不上 warning —— 理由见 CONVERSATION_ONLY_ERROR_KEYS。
    if (isConversationOnlyError(message)) {
      return null;
    }

    // 暂停通知是本轮的**收尾判词**（run 终局，TERMINAL_RUN_ERROR_KEYS 同族语义），
    // 只在「本轮没有别的判词」时才当当前错误出面（2026-11-13 报障现场：纯暂停收尾
    // 的尾部要挂暂停 warning）。本轮它之前若已有别的 error-bearing 错误，把 warning
    // 让给那条 —— 2026-11-11 用户原话钉过这个场景（「余额报错后跟任务已暂停通知，
    // 这条报错是最新的，应该走 warning」），让位后倒扫继续往前自然命中那条错误。
    // 两种落库形态统一适用：1112 起带 metadata.error 的新形态，与 1112 前只带
    // errorKey 的存量形态（isLegacyCronDisabledNotice 兜进 error-bearing）。
    if (isCronDisabledNotice(message)) {
      const pausedTurnStartIndex = findRetrySourceIndex(messages, index);
      let hasEarlierVerdict = false;
      for (let earlier = index - 1; earlier > pausedTurnStartIndex; earlier -= 1) {
        const candidate = messages[earlier];
        if (isCoworkErrorBearingMessage(candidate) && !isCronDisabledNotice(candidate)) {
          hasEarlierVerdict = true;
          break;
        }
      }
      if (hasEarlierVerdict) continue;
    }

    // 【2026-12-07】「系统级报错不上 warning」这道闸已取消（用户拍板：最新的报错不管
    // 什么类型都走 warning）。isSystemLevelCoworkError 现在恒为 false，这里不再拦。

    const retrySourceIndex = findRetrySourceIndex(messages, index);
    const retrySource = retrySourceIndex >= 0 ? messages[retrySourceIndex] : null;
    // 【2026-12-09 用户口径】
    // 报错情况：一轮对话**半路报错后继续跑，最终产出了交付文件**，但这一轮的最后一条
    // 仍是报错。典型现场：模型查完数据写出 spring-festival-data.md，之后画图表连续
    // 失败、被系统停止，最后一条是「已自动停止」（本机会话 0e435a77，14:25 那一轮）。
    // 处理：这一轮有交付文件 = 这一轮成功了。报错属于历史，走对话流里的文本，不上
    // 输入框上方的 warning。用户原话：「如果最终结果执行成功了，报错就走 error，在
    // 上下文里面显示」。
    // 放在这里而不是更早：上面「报错之后对话有没有推进」的判断原样保留，本条只补充
    // 「同一轮之内已经做成」这一种情形。判据见 turnHasDeliverableArtifactBeforeError。
    if (
      context?.artifacts
      && turnHasDeliverableArtifactBeforeError(messages, retrySourceIndex, index, context.artifacts)
    ) {
      return null;
    }
    const errorGroup = collectTurnErrorGroup(messages, index, retrySourceIndex);
    // 这一轮是不是定时任务跑出来的 —— 是的话标题与「说不说得清原因」都先走
    // 定时任务那张专属表，跟详情页说同一句话（2026-10-10 用户拍板方向）。
    const scheduledTaskTurn = isScheduledTaskTurnStart(retrySource);
    // 【2026-12-07 用户拍板】「整组报错都说不出具体原因就不弹」这道闸已取消。
    //
    // 此前（2026-09-29 拍板）引擎只回一句 GENERIC（"LLM request failed."）时错误条
    // 整个不弹，理由是「标题只能复读『模型请求失败』，是纯噪音」。但它是这一轮
    // **确实失败了**时唯一能告诉用户的东西 —— 不弹的后果是 warning 没有数据源、
    // 底部那行「任务执行失败」又照常显示，用户看到的是一句没有解释的失败。
    // 现在这类报错同样上 warning：标题是「模型请求失败…」，重试是合理出路。
    //
    // 「说不出原因」这件事本身仍然值得回收（引擎为什么没给原因），所以留痕日志照打。
    if (!errorGroup.some(entry => hasNamedCause(entry, scheduledTaskTurn))) {
      logUnnamedCauseSuppression(context?.sessionId, errorGroup, '已上抬 warning（标题为兜底文案）');
    }
    // 动作先算出来：它既喂给错误条（按钮换成该做的事），也决定技术详情末尾要不要
    // 补那句「这类问题已经反复出现」。
    const action = resolveErrorAction(errorGroup);
    return {
      messageId: message.id,
      title: resolveErrorTitle(errorGroup, scheduledTaskTurn, context?.isPostpaid),
      detailLine: mergeGroupErrorDetailLine(errorGroup),
      detailText: withRepeatHint(mergeGroupErrorDetailText(errorGroup), messages, action),
      suppressedMessageIds: errorGroup.map(grouped => grouped.id),
      action,
      outputLimitStopped: errorGroup.some(isOutputLimitStopMessage),
      outputLimitNoSpace: errorGroup.some(isOutputLimitNoSpaceMessage),
      modelNoVisibleReply: errorGroup.some(isModelNoVisibleReplyMessage),
      contextOverflow: errorGroup.some(isContextOverflowMessage),
      contentFiltered: errorGroup.some(isContentFilteredMessage),
      retryPrompt: retrySource && hasText(retrySource.content) ? retrySource.content : null,
      retryPayload: {
        skillIds: retrySource?.metadata?.skillIds,
        kitIds: retrySource?.metadata?.kitIds,
        imageAttachments: retrySource?.metadata?.imageAttachments,
        imageAttachmentPreviews: retrySource?.metadata?.imageAttachmentPreviews,
        selectedTextSnippets: retrySource?.metadata?.selectedTextSnippets,
        browserAnnotations: retrySource?.metadata?.browserAnnotations,
      },
      cronJobId: resolveCronJobId(errorGroup, retrySource),
      cronAgentDeleted: errorGroup.some(isCronAgentDeletedMessage),
    };
  }

  return null;
};

/**
 * 这一轮是否**还在执行** —— 执行中不显示输入框上方的 warning（2026-12-09 用户口径，
 * 原话「执行过程中，正在执行呢？结果 warning 一直显示？」）。
 *
 * warning 只属于「这一轮已经结束、并且是报错收场」的最新一轮。对话还在跑的时候，
 * 转录尾部即使躺着一条带报错标记的消息，也只按历史报错留在对话流里。
 *
 * 现场（本机会话 0e435a77，kimi-k3.1-pro）：自动重试发出后立刻拿到一个空的结束通知，
 * 客户端据此误写了「[模型未输出内容]」并把会话标成已完成；52 秒后引擎里还在跑的原轮
 * 被重新接收，界面回到「执行中」，可那条误报已经留在转录尾部 —— warning 就一直挂在
 * 输入框上方，与「正在处理工具结果…」并排了十分钟。误写的源头在主进程另修
 * （重驱前先停掉引擎里的原轮）；这里只负责「执行中别把它端上来」。
 *
 * 判据刻意用**会话自己的状态**（`sessionStatus === 'running'`），不直接用 isStreaming：
 * 后者是全局单例、不分会话，且有过残留史（CoworkSessionDetail 的 staleStreamingResetRef
 * 那段就是为它写的）。拿它当闸，会把「状态残留」误当成「还在执行」，warning 永远出不来。
 * 上下文整理中 / 子代理还在跑，仍算「还在执行」：引擎可能已经把父会话标成完成，
 * 但这一轮其实还在收尾，此时弹 warning 会出现「还在收尾、报错已经端上来」的空档。
 *
 * ⚠️ 只用于**由转录报错驱动**的那种 warning。模型切换失败、回复没写完撞满重试上限
 * 这两种是刚发生的操作的即时结果，与「这一轮是否在跑」无关，不经此闸。
 *
 * 2026-12-09 用户口径补充（原话「大模型自动重试，跟手动重试没区别……只要任务发出，
 * 那么就按照对话过程中处理」）：**重试一发起，旧报错就按对话过程中的报错处理** ——
 * 退到对话流里显示文本，不再挂在输入框上方；warning 留给之后最新的报错。
 * 手动点「重试」时界面会立刻把那条报错记成「已处理」，自动重试没有这一步，所以这里
 * 必须认「正在重试」。判据用活动时间线最后一条是不是 Retrying，而不是 isTurnRetrying：
 * 后者要求末条是 Failed，而自动重试发出的活动是 Retrying，对不上。
 * 不能只靠 sessionStatus === 'running'：自动重试**发起**的那一刻主进程只广播 Retrying，
 * 会话状态要等重试真正发出去才变成 running，中间这段等待期会漏掉。
 */
export const isTranscriptTurnStillRunning = (state: {
  sessionStatus?: string | null;
  isContextBusy?: boolean;
  hasRunningSubagents?: boolean;
  /** 活动时间线最后一条是不是「正在重试」（自动重试与手动重试发起时都会发出）。 */
  isRetrying?: boolean;
}): boolean => (
  state.sessionStatus === 'running'
  || state.isContextBusy === true
  || state.hasRunningSubagents === true
  || state.isRetrying === true
);
