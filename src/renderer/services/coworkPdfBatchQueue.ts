/**
 * PDF 分批续发的排队（2026-10-23）。
 *
 * 用户拖进来一份 50 页 PDF 时，第 1 批（前 10 页）随这一轮直接发出，其余批次
 * 在这里构造为 steer 队列项。投递靠既有的
 * `CoworkQueuedFollowUpCoordinator`：会话一轮 completed 之后它自动从队首取一条
 * 发出去（见 services/coworkQueuedFollowUpCoordinator.ts 与 services/cowork.ts
 * 里 onStreamComplete / status→completed 两处触发），所以「一批看完看下一批」不需要
 * 新造轮次驱动。
 *
 * 两个坑记在这里：
 * 1. 会话 id 可能还没稳定。home 页首条消息提交后，currentSession 会从 `temp-*`
 *    换成正式会话（coworkSlice.setCurrentSession），而队列是按 sessionId 键控的 ——
 *    用 temp id 入队会永远等不到投递（引擎事件里的 sessionId 是正式 id），表现就是
 *    「后续批次静默消失」。所以入队前必须等一个稳定 id（resolvePdfBatchSessionId）。
 * 2. 队列上限 COWORK_STEER_QUEUE_LIMIT = 20，且 addPendingSteer 在队列满时是
 *    静默 return 的。所以调用方要先算容量、满了就明确告诉用户，不能让它静默丢弃。
 */

import { type CoworkPendingSteer, CoworkSteerStatus } from '../../shared/cowork/steer';
import type { PdfVisionFollowUpBatch } from '../components/cowork/pdfVisionBatching';
import type { RootState } from '../store';
import type { CoworkPromptAttachment } from './coworkPromptPayload';
import { i18nService } from './i18n';

/** 等「提交后正式会话 id」的上限。超过就放弃排队并提示，不静默丢批次。 */
export const COWORK_PDF_BATCH_SESSION_WAIT_TIMEOUT_MS = 10_000;

const isStableSessionId = (sessionId: string | null | undefined): sessionId is string => (
  typeof sessionId === 'string'
  && sessionId.length > 0
  && !sessionId.startsWith('temp-')
);

/**
 * 取一个「会被引擎事件认得的」会话 id。
 *
 * 已知 id 非 temp 时直接返回（同一会话里继续发消息的常见情形）；否则等
 * currentSession 换成正式会话（home 首条消息、或直连会话提升为引擎会话）。
 * 超时返回 null —— 调用方据此提示用户「后续批次没能排队」，而不是假装成功。
 */
export const resolvePdfBatchSessionId = async (options: {
  getState: () => RootState;
  subscribe: (listener: () => void) => () => void;
  knownSessionId?: string | null;
  timeoutMs?: number;
}): Promise<string | null> => {
  if (isStableSessionId(options.knownSessionId)) return options.knownSessionId;

  const readSessionId = (): string | null => {
    const current = options.getState().cowork.currentSession?.id ?? null;
    return isStableSessionId(current) ? current : null;
  };

  const immediate = readSessionId();
  if (immediate) return immediate;

  const timeoutMs = options.timeoutMs ?? COWORK_PDF_BATCH_SESSION_WAIT_TIMEOUT_MS;
  return await new Promise<string | null>((resolve) => {
    let settled = false;
    let unsubscribe: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (value: string | null): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      unsubscribe?.();
      resolve(value);
    };

    timer = setTimeout(() => finish(null), timeoutMs);
    unsubscribe = options.subscribe(() => {
      const sessionId = readSessionId();
      if (sessionId) finish(sessionId);
    });
  });
};

/** 附件的逐页图搬进 steer 队列项（字段与 CoworkPromptInput 的排队跟进一致）。 */
export const toPdfBatchSteerAttachments = (
  attachments: readonly CoworkPromptAttachment[],
): CoworkPendingSteer['attachments'] => attachments.map(attachment => ({
  path: attachment.path,
  name: attachment.name,
  isImage: attachment.isImage,
  isDirectory: attachment.isDirectory,
  ...(attachment.dataUrls && attachment.dataUrls.length > 0 ? { dataUrls: attachment.dataUrls } : {}),
  ...(attachment.dataUrl ? { dataUrl: attachment.dataUrl } : {}),
}));

/**
 * 后续批次的提示文案。
 *
 * 必须点明三件事，否则模型会拿第 2 批当全文重新分析一遍、或者只在最后一批才干活：
 * 它是同一个 PDF 的续批、本批覆盖哪些页、以及最后一批到齐才给整体结论。
 */
export const buildPdfBatchFollowUpText = (batch: PdfVisionFollowUpBatch): string => {
  const isLast = batch.batchIndex >= batch.batchTotal;
  const template = i18nService.t(
    isLast ? 'coworkPdfBatchFollowUpLast' : 'coworkPdfBatchFollowUp',
  );
  return template
    .replace('{name}', batch.fileName)
    .replace('{index}', String(batch.batchIndex))
    .replace('{total}', String(batch.batchTotal))
    .replace('{from}', String(batch.pageFrom))
    .replace('{to}', String(batch.pageTo));
};

export interface PdfBatchFollowUpSteerOptions {
  batch: PdfVisionFollowUpBatch;
  sessionId: string;
  steerId: string;
  skillPrompt?: string;
  activeSkillIds?: string[];
  runtimeSkillIds?: string[];
  allowAutomaticSkillRouting?: boolean;
  modelSupportsImage?: boolean;
  createdAt: number;
}

/**
 * 构造一条批次队列项。
 *
 * 刻意**不带** selectedSkillIds / kitIds：coordinator 在投递成功后会按这两个字段
 * 重置用户的技能选择（见 coworkQueuedFollowUpCoordinator 里那段 setDraftSkillIds），
 * 自动批次不该动用户界面上选着的东西。技能上下文只通过 skillPrompt 与
 * activeSkillIds 继承，保证这一批和首批看到的是同一套能力。
 */
export const buildPdfBatchFollowUpSteer = (
  options: PdfBatchFollowUpSteerOptions,
): CoworkPendingSteer => ({
  id: options.steerId,
  sessionId: options.sessionId,
  text: buildPdfBatchFollowUpText(options.batch),
  attachments: toPdfBatchSteerAttachments(options.batch.attachments),
  modelSupportsImage: options.modelSupportsImage === true,
  skillPrompt: options.skillPrompt,
  activeSkillIds: options.activeSkillIds?.length ? [...options.activeSkillIds] : undefined,
  runtimeSkillIds: options.runtimeSkillIds?.length ? [...options.runtimeSkillIds] : undefined,
  allowAutomaticSkillRouting: options.allowAutomaticSkillRouting,
  status: CoworkSteerStatus.Pending,
  createdAt: options.createdAt,
  updatedAt: options.createdAt,
});