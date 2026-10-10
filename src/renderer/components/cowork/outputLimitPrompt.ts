import { ASK_USER_QUESTION_TOOL_NAME } from '../../../shared/cowork/constants';
import { i18nService } from '../../services/i18n';
import type { CoworkPermissionRequest, CoworkPermissionResult } from '../../types/cowork';
import type { ActiveCoworkError } from './coworkActiveError';

/**
 * 输出长度上限（`stopReason=length`）的两种形态 —— 处置不同，两条出路也不同：
 *
 *   - `contextFull`：上下文窗口写满（引擎一个字都没吐出来）。**先整理，再接着做**。
 *   - `replyTruncated`：输出额度够、只是这一轮一口气写不完（这一轮有可见输出）。
 *     接着往下写就行，不需要整理。
 */
export type OutputLimitPromptMode = 'contextFull' | 'replyTruncated';

/**
 * 活动错误 → 提问形态；不是输出长度上限就返回 null。
 *
 * 顺序不能颠倒：`outputLimitNoSpace` 是 `outputLimitStopped` 的**子集**（两者都要求
 * stopReason=length），先判前者才不会把「窗口写满」当成「没写完」—— 它们的出路相反。
 */
export const resolveOutputLimitPromptMode = (
  error: Pick<ActiveCoworkError, 'outputLimitNoSpace' | 'outputLimitStopped'> | null | undefined,
): OutputLimitPromptMode | null => {
  if (error?.outputLimitNoSpace) return 'contextFull';
  if (error?.outputLimitStopped) return 'replyTruncated';
  return null;
};

/** 问题 id —— 同时是判卷时在 `answers` 里取答案的键。 */
export const OUTPUT_LIMIT_QUESTION_ID = 'cowork-output-limit';

/** 主出路（整理后继续 / 直接继续）的选项文案。 */
export const outputLimitPrimaryLabel = (mode: OutputLimitPromptMode): string => i18nService.t(
  mode === 'contextFull' ? 'coworkContextOverflowCompactAndContinue' : 'coworkOutputLimitContinue',
);

/** 次出路（新建对话）的选项文案。 */
export const outputLimitNewChatLabel = (): string => i18nService.t('coworkOutputLimitNewChat');

/**
 * 把「撞到输出长度上限」拼成一次 **ask_user 形态的提问**。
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
  const isContextFull = mode === 'contextFull';
  return [
    {
      id: OUTPUT_LIMIT_QUESTION_ID,
      question: i18nService.t(
        isContextFull ? 'coworkContextOverflowCardTitle' : 'coworkReplyTruncatedCardTitle',
      ),
      subtitle: i18nService.t(
        isContextFull ? 'coworkContextOverflowCardDescription' : 'coworkReplyTruncatedCardDescription',
      ),
      options: [
        {
          label: outputLimitPrimaryLabel(mode),
          description: i18nService.t(
            isContextFull ? 'coworkContextOverflowCompactHint' : 'coworkOutputLimitContinueHint',
          ),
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
 * 这张卡片最终走哪条出路。**跳过 / 关掉卡片一律按主出路来**（2026-10-10 用户拍板：
 * 「他这块回头要是跳过就按照默认继续的来」）—— 主出路就是那个形态的默认处置：
 * 窗口写满先整理再继续，回复没写完直接续写。
 *
 * 理由有两层：①这一轮已经终态，用户不表态就不该把它就那么凉在输入框里 —— 默认往前
 * 推比停在原地更符合预期；②两条出路里「继续做」永远是安全的那条（「新建对话」只是
 * 把当前会话留在侧边栏，没有任何东西被销毁），所以拿它当默认没有代价。
 *
 * 认不出用户答复（答了别的）也按默认 —— 与跳过同一条路，不留第二种悬空状态。
 */
export const resolveOutputLimitChoice = (
  result: Pick<CoworkPermissionResult, 'behavior'> & { updatedInput?: Record<string, unknown> },
  mode: OutputLimitPromptMode,
): 'primary' | 'newChat' => {
  if (result.behavior !== 'allow') return 'primary';
  return matchOutputLimitAnswer(result.updatedInput, mode) ?? 'primary';
};