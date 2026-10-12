import { ASK_USER_QUESTION_TOOL_NAME } from '../../../shared/cowork/constants';
import { i18nService } from '../../services/i18n';
import type { CoworkPermissionRequest, CoworkPermissionResult } from '../../types/cowork';
import type { ActiveCoworkError } from './coworkActiveError';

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
 */
export type OutputLimitPromptMode = 'contextFull' | 'replyTruncated' | 'compactionFailed';

/**
 * 活动错误 → 提问形态；都不沾就返回 null（照旧走错误条）。
 *
 * 顺序不能颠倒：`outputLimitNoSpace` 是 `outputLimitStopped` 的**子集**（两者都要求
 * stopReason=length），先判前者才不会把「窗口写满」当成「没写完」—— 它们的出路相反。
 *
 * `contextOverflow` 排在这两个之后：前两条是 stopReason 这条**机器判据**，它认的是
 * 引擎原文，机器判据更硬。真出现交集时（理论上不会：窗口写满那条的原文是
 * "Agent couldn't generate a response."，与 auto-compaction 那两句互不相干）
 * 也不吃亏 —— `contextFull` 与 `compactionFailed` 的主出路是同一条（先整理）。
 */
export const resolveOutputLimitPromptMode = (
  error: Pick<ActiveCoworkError, 'outputLimitNoSpace' | 'outputLimitStopped' | 'contextOverflow'>
    | null | undefined,
): OutputLimitPromptMode | null => {
  if (error?.outputLimitNoSpace) return 'contextFull';
  if (error?.outputLimitStopped) return 'replyTruncated';
  if (error?.contextOverflow) return 'compactionFailed';
  return null;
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
 *     不需要自由文本。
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