import { ChevronDownIcon, ChevronRightIcon, ChevronUpIcon, FolderIcon, LanguageIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { classifyErrorKey, CoworkErrorI18nKey, isCoworkErrorI18nKey } from '../../../common/coworkErrorClassify';
import { ContextCompactionStatus } from '../../../common/coworkSystemMessages';
import { getScheduledReminderDisplayText } from '../../../scheduledTask/reminderText';
import { hasCanvasEmbedMarker } from '../../../shared/canvas/constants';
import type { CoworkActivityTimelineEntry } from '../../../shared/cowork/constants';
import {
  type CoworkErrorDetail,
  CoworkErrorModelSource,
  formatCoworkErrorDetailText,
  parseCoworkErrorDetail,
  sanitizeCoworkErrorBrandText,
} from '../../../shared/cowork/errorDetail';
import type { CoworkGoal } from '../../../shared/cowork/goal';
import { dedupeArtifactsForDisplay } from '../../services/artifactParser';
import {
  classifyRateLimitDetail,
  hasCoworkBalanceEvidence,
  isEngineFailureFallbackText,
  localizeEngineFallbackAssistantText,
  resolveFriendlyCoworkErrorText,
} from '../../services/coworkErrorDisplay';
import { i18nService } from '../../services/i18n';
import {
  getSubagentWaitPhase,
  SubagentWaitPhase,
} from '../../services/subagentWaitState';
import { containsChinese, translateService } from '../../services/translate';
import type { Artifact } from '../../types/artifact';
import type {
  CoworkMessage,
  CoworkMessageMetadata,
  SubagentSessionSummary,
} from '../../types/cowork';
import { getAgentDisplayName } from '../../utils/agentDisplay';
import { stripInternalMediaOmissionLines } from '../../utils/internalMediaOmission';
import { revealLocalPathWithToast } from '../../utils/localFileActions';
import { needsChineseTranslation } from '../../utils/textLanguage';
import { ArtifactPreviewCard } from '../artifacts';
import InlineImageGallery from '../artifacts/imageEditor/InlineImageGallery';
import AbnormalIcon from '../icons/AbnormalIcon';
import ExecutionIcon from '../icons/ExecutionIcon';
import { ExecutionIconName } from '../icons/executionIconPaths';
import MarkdownContent from '../MarkdownContent';
import ActivityGroupBlock from './ActivityGroupBlock';
import AgentContextAvatar, { type AgentSelectorOption } from './AgentContextAvatar';
import AssistantMessageItem from './AssistantMessageItem';
import AssistantMessageMeta from './AssistantMessageMeta';
import CanvasWidgetCard from './CanvasWidgetCard';
import {
  type CoworkErrorGroupDisplay,
  isConversationOnlyError,
  isCoworkErrorBearingMessage,
  resolveCoworkErrorGroupDisplaysByRun,
  resolveStaleConversationOnlyErrorIds,
  resolveSupersededCoworkErrorIds,
} from './coworkActiveError';
import EncryptedSkillResult from './EncryptedSkillResult';
import EnginePreparingPanel from './EnginePreparingPanel';
import MediaPollingIndicator from './MediaPollingIndicator';
import { MessageCopyButton } from './MessageActionButton';
import {
  canvasPayloadKey,
  type CanvasWidgetPayload,
  type CanvasWidgetSource,
  chunkConsolidatedItemsForDisplay,
  collectMediaPollCounts,
  collectTurnFailureDisplayModel,
  collectTurnMediaDisplayModel,
  type ConsolidatedItem,
  consolidateMediaPolling,
  type ConversationTurn,
  COWORK_DETAIL_CONTENT_CLASS,
  COWORK_DETAIL_GUTTER_CLASS,
  formatElapsedDuration,
  getActivityLiveStatusText,
  getCanvasWidgetAliases,
  getContextCompactionMessageLabel,
  getMediaCompletionDisplayText,
  getRetainedMediaPollCount,
  getStreamingTextSignature,
  getToolResultDisplay,
  getToolResultLineCount,
  getToolResultLineCountSummary,
  getVideoPathArtifacts,
  getVisibleAssistantItems,
  hasText,
  hidePartialTrailingCanvasEmbed,
  isActivityConsolidatedItem,
  isActivityItemLive,
  isContextCompactionMessage,
  isCronThinkingRestatementSegment,
  isDuplicateGeneratedVideoAssistantMessage,
  isHiddenTurnItem,
  isScheduledTaskTurn,
  isSupersededAssistantMessage,
  parseCanvasWidgetPayload,
  resolveCanvasEmbedPayload,
  shouldHideContextCompactionMessage,
  splitAssistantContentByCanvasEmbeds,
  type ToolGroupItem,
} from './messageDisplayUtils';
import RuntimeActivityTimeline from './RuntimeActivityTimeline';
import ThinkingBlock from './ThinkingBlock';
import ToolCallGroup from './ToolCallGroup';
import { useStreamStall } from './useStreamStall';

/** 这一段是不是「思考」项（逐条成块在原位渲染，不参与活动分组）。 */
const isThinkingConsolidatedItem = (item: ConsolidatedItem): boolean => (
  item.type === 'assistant' && item.message.metadata?.isThinking === true
);

/** 尾部流式文本静默多久算「模型已走去调工具」。抄自上游 LobsterAI 同名常量。 */
const STREAM_STALL_MS = 3000;

// ── ContextCompressionIcon ───────────────────────────────────────────────────

const ContextCompressionIcon: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg viewBox="0 0 34 34" fill="none" aria-hidden="true" {...props}>
    <path
      d="M6 5V24C6 26.2091 7.79086 28 10 28H22.5M28 29V10C28 7.79086 26.2091 6 24 6H11.5"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
    />
    <path
      d="M11.5 13.5H21"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M11.5 19H17"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <circle cx="6" cy="5" r="2" fill="currentColor" />
    <circle cx="28" cy="29" r="2" fill="currentColor" />
  </svg>
);

// ── ContextCompactionDivider ─────────────────────────────────────────────────

const ContextCompactionDivider: React.FC<{ label: string; active?: boolean }> = ({
  label,
  active = false,
}) => (
  <div
    className="flex w-full items-center gap-3 py-3 text-secondary"
    role={active ? 'status' : undefined}
    aria-live={active ? 'polite' : undefined}
  >
    <div className="h-px min-w-0 flex-1 bg-border" />
    <div className="flex max-w-[min(100%,360px)] flex-col items-center gap-1.5 bg-background px-2">
      <div className="inline-flex max-w-full items-center gap-2 text-sm font-normal leading-[var(--lobster-leading-promptLarge)] text-foreground/95">
        <ContextCompressionIcon className={`h-3.5 w-3.5 flex-shrink-0 text-foreground/70 ${active ? 'animate-pulse' : ''}`} />
        <span className="truncate">{label}</span>
      </div>
      {active && (
        <div className="context-compaction-progress w-44 max-w-full" aria-hidden="true" />
      )}
    </div>
    <div className="h-px min-w-0 flex-1 bg-border" />
  </div>
);

const PendingActivityStatus: React.FC<{ label: string }> = ({ label }) => (
  <div
    className="flex min-h-7 items-center gap-2 py-1 pl-1"
    data-pending-activity-status
    role="status"
    aria-live="polite"
  >
    <span
      className="activity-indicator-dot ml-1 h-2 w-2 shrink-0 rounded-full bg-primary"
      aria-hidden="true"
    />
    <span className="min-w-0 flex-1 truncate text-[15px] text-[#868686]">
      {label}
    </span>
  </div>
);

const CommentaryBlock: React.FC<{
  message: CoworkMessage;
  mapDisplayText?: (value: string) => string;
  /** 本条消息的译文（已判定翻成功才传进来）；null/undefined = 显示原文。 */
  displayOverride?: string | null;
  resolveLocalFilePath?: (href: string, text: string) => string | null;
  renderCanvasEmbed?: (payload: CanvasWidgetPayload, key: string) => React.ReactNode;
}> = ({ message, mapDisplayText, displayOverride, resolveLocalFilePath, renderCanvasEmbed }) => {
  const mappedContent = displayOverride
    ?? (mapDisplayText ? mapDisplayText(message.content) : message.content);
  // 引擎的失败兜底文案是普通 assistant 消息，走哪条分支都可能，这里同样补一次。
  const fullContent = stripInternalMediaOmissionLines(localizeEngineFallbackAssistantText(mappedContent));
  // 流式中正文尾巴可能是还没写完的 `[embed …`，先不露原文（见 hidePartialTrailingCanvasEmbed）。
  const content = message.metadata?.isStreaming ? hidePartialTrailingCanvasEmbed(fullContent) : fullContent;
  if (!content.trim()) return null;
  // 2026-11-12 实测：`metadata.isCommentary` 为真的消息走这里，而本组件原先直接
  // `MarkdownContent` 渲染整段正文，**没做 `[embed ...]` 解析** —— 于是同一轮里
  // 只要有一条消息被标成 commentary，模型写的 `[embed ref="..." /]` 就会以原文
  // 露在界面上（截图里那行 `[embed ref="login_flow_main" ... /]` 就是）。而
  // AssistantMessageItem 那条路径是会解析的，两条路径行为不一致。
  // 修法：与 AssistantMessageItem 完全对齐，按段渲染「文字 → 卡片 → 文字」。
  const contentSegments = splitAssistantContentByCanvasEmbeds(content);
  const hasCanvasEmbeds = Boolean(renderCanvasEmbed)
    && contentSegments.some((segment) => segment.kind === 'canvas');
  return (
    <div
      className="py-1 text-[15px] leading-6 text-[#868686]"
      data-commentary-block
      aria-label={i18nService.t('coworkCommentary')}
    >
      {hasCanvasEmbeds ? (
        <div className="flex flex-col gap-3">
          {contentSegments.map((segment, segmentIndex) => (
            segment.kind === 'canvas' ? (
              <React.Fragment key={`commentary-canvas-${segmentIndex}`}>
                {renderCanvasEmbed?.(segment.payload, `${message.id}-embed-${segmentIndex}`)}
              </React.Fragment>
            ) : (
              <MarkdownContent
                key={`commentary-text-${segmentIndex}`}
                content={segment.text}
                resolveLocalFilePath={resolveLocalFilePath}
                className="[&_p]:!my-1 [&_p]:!leading-6 [&_ul]:!my-1 [&_ol]:!my-1"
              />
            )
          ))}
        </div>
      ) : (
        <MarkdownContent
          content={content}
          resolveLocalFilePath={resolveLocalFilePath}
          className="[&_p]:!my-1 [&_p]:!leading-6 [&_ul]:!my-1 [&_ol]:!my-1"
        />
      )}
    </div>
  );
};

const getSystemMessageDisplayContent = (message: CoworkMessage, content: string, isPostpaid: boolean): string => {
  const errorText = typeof message.metadata?.error === 'string' ? message.metadata.error : undefined;
  return resolveFriendlyCoworkErrorText({
    content,
    error: errorText,
    errorDetail: message.metadata?.errorDetail,
    isPostpaid,
    // Only error-bearing messages get the localized fallback. Ordinary system
    // messages (links, notices, English content) keep their text untouched.
    localizeUnclassified: message.metadata?.isError === true || Boolean(errorText?.trim()),
  });
};

const getSystemMessageErrorKey = (message: CoworkMessage, content: string): string | null => {
  // 落库时判定的 key 优先 —— 文本反推**不可靠**，因为多条余额文案共用同一句话。
  // 2026-10-13 `1f1ce103a` 把 QuotaExhausted / FreeQuotaExhausted / InsufficientBalance
  // 三族统一成「当前余额不足，请企业管理员充值后继续使用」，而 ERROR_RULES 的 billing
  // 规则里 `(?:余额|额度)不足` 排在前面，于是这条文本一律被反推成 InsufficientBalance，
  // 只认前两族的余额横幅再也不渲染（客户机 17:15 那次 cron 失败实证：消息 metadata 里
  // errorKey 明明是 coworkErrorQuotaExhausted，界面却什么都不出）。
  const stored = typeof message.metadata?.errorKey === 'string'
    ? message.metadata.errorKey.trim()
    : '';
  if (stored && isCoworkErrorI18nKey(stored)) return stored;

  const errorText = typeof message.metadata?.error === 'string' ? message.metadata.error : null;
  if (!errorText) return classifyErrorKey(content);
  return classifyErrorKey(errorText) ?? classifyErrorKey(content);
};

/**
 * 余额横幅的 key 判据 = 「余额不足，找管理员充值」这一族。
 *
 * 2026-11-11 二次收敛后的定位：**历史轮**的余额报错在消息流里渲染这条横幅（报错
 * 是最新的时候由输入框上方的 warning 接管、不在流内，见 renderSystemMessage 顶部
 * 注释与 renderConversationItem 的 suppressedMessageIds）；系统级报错不受影响。
 *
 * ⚠️ 调用方必须再拿 `classifyRateLimitDetail` 复核一遍：errorDetail 里的 429 /
 * 限流是硬证据，压过 key（见下面 call site）。
 */
const isCreditQuotaExhaustedKey = (key: string | null): boolean => (
  key === CoworkErrorI18nKey.QuotaExhausted
  || key === CoworkErrorI18nKey.FreeQuotaExhausted
  || key === CoworkErrorI18nKey.InsufficientBalance
);

/**
 * 余额用完时的会话内提示条（历史轮报错的流内形态）。
 *
 * **没有「去购买」按钮**（2026-10-12 用户拍板）：企业账号的余额由管理员充值，
 * 员工自己点了也买不了 —— 原先那颗按钮指向 portal 的定价页，文案还写着
 * 「积分已用尽，请及时充值」，两处都和产品口径对不上。现在只把「余额不足、
 * 找管理员」这件事说清楚；个人版的自助充值入口在设置/账号菜单里，不靠这条横幅。
 */
const CreditQuotaExhaustedBanner: React.FC<{ isPostpaid: boolean }> = ({ isPostpaid }) => {
  return (
    <div className="rounded-lg border border-border bg-background px-4 py-3 shadow-sm">
      <div className="flex items-center gap-3">
        <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-md bg-surface-raised text-secondary">
          <AbnormalIcon className="h-6 w-6" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold leading-5 text-foreground">
            {isPostpaid
              ? resolveFriendlyCoworkErrorText({ content: CoworkErrorI18nKey.QuotaExhausted, isPostpaid })
              : i18nService.t('coworkCreditQuotaBannerTitle')}
          </div>
          <div className="mt-1 text-xs leading-5 text-secondary">
            {i18nService.t(isPostpaid
              ? 'coworkEnterpriseCreditBannerDescription'
              : 'coworkCreditQuotaBannerDescription')}
          </div>
        </div>
      </div>
    </div>
  );
};

// ── SystemErrorTechnicalDetail ───────────────────────────────────────────────

/**
 * User-facing model source label. Two buckets by origin — the LobsterAI plan vs.
 * a model outside it; finer detail (provider name, Coding Plan, OAuth) goes into
 * the parenthesized qualifier.
 *
 * 2026-10-13：对外只有「套餐 vs 非套餐」两档，但非套餐那一档不能都叫「自定义模型」
 * —— 内置服务商（`builtin-provider`，deepseek / 智谱 / Anthropic …）不是用户自己加的
 * provider，而「自定义模型」在模型列表里已经有主（`modelGroupUser`，指用户自己配的
 * 非套餐模型）。现场用户看到「自定义模型（DeepSeek）」去那一组里找，找不到。
 * 按 `modelSource` 分流：builtin 两档说「内置服务商」，只有 `custom-provider`
 * 才是「自定义模型」。
 */
const buildErrorModelSourceLabel = (detail: CoworkErrorDetail): string | null => {
  if (!detail.modelSource) return null;
  if (detail.modelSource === CoworkErrorModelSource.LobsterAIPlan) {
    return null;
  }

  const qualifiers: string[] = [];
  if (detail.providerDisplayName) qualifiers.push(detail.providerDisplayName);
  if (detail.modelSource === CoworkErrorModelSource.CodingPlan) qualifiers.push('Coding Plan');
  if (detail.modelSource === CoworkErrorModelSource.BuiltinOAuth) qualifiers.push('OAuth');

  const isBuiltinProvider =
    detail.modelSource === CoworkErrorModelSource.BuiltinProvider
    || detail.modelSource === CoworkErrorModelSource.BuiltinOAuth;
  const base = i18nService.t(
    isBuiltinProvider
      ? 'coworkErrorModelSourceBuiltinProvider'
      : 'coworkErrorModelSourceCustomModel',
  );
  return qualifiers.length > 0 ? `${base} (${qualifiers.join(' · ')})` : base;
};

/** "Model: glm-5 · Custom model (Zhipu · Coding Plan)" line shown without expanding details. */
const buildErrorModelLine = (detail: CoworkErrorDetail): string | null => {
  const sourceLabel = buildErrorModelSourceLabel(detail);
  if (!detail.model && !sourceLabel) return null;

  const parts: string[] = [];
  if (detail.model) {
    parts.push(
      `${i18nService.t('coworkErrorModelLabel')}: ${sanitizeCoworkErrorBrandText(detail.model)}`,
    );
  }
  if (sourceLabel) {
    parts.push(sourceLabel);
  }
  return parts.join(' · ');
};

const SystemErrorTechnicalDetail: React.FC<{ detail: CoworkErrorDetail }> = ({ detail }) => {
  const [expanded, setExpanded] = useState(false);
  const detailText = useMemo(() => formatCoworkErrorDetailText(detail), [detail]);
  if (!detailText) return null;

  return (
    <div className="mt-1.5 pl-6">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        className="flex items-center gap-1 text-xs text-muted transition-colors hover:text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 rounded"
        aria-expanded={expanded}
      >
        {expanded
          ? <ChevronUpIcon className="h-3 w-3 flex-shrink-0" />
          : <ChevronDownIcon className="h-3 w-3 flex-shrink-0" />
        }
        <span>{i18nService.t('coworkErrorTechnicalDetails')}</span>
      </button>
      {expanded && (
        <div className="relative mt-1.5 rounded-md bg-surface-raised px-3 py-2">
          <div className="absolute right-1 top-1">
            <MessageCopyButton content={detailText} />
          </div>
          <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words pr-8 font-mono text-code text-secondary">
            {detailText}
          </pre>
        </div>
      )}
    </div>
  );
};

// ── VideoArtifactPathList ────────────────────────────────────────────────────

const VideoArtifactPathList: React.FC<{ artifacts: Artifact[] }> = ({ artifacts }) => {
  if (artifacts.length === 0) return null;

  const getDisplayPath = (filePath: string): string => {
    const lastSlash = filePath.lastIndexOf('/');
    return lastSlash >= 0 ? filePath.slice(lastSlash + 1) : filePath;
  };

  return (
    <div className="space-y-1">
      {artifacts.map(artifact => (
        <div
          key={artifact.id}
          className="flex items-center gap-2 text-xs text-secondary"
        >
          <span className="truncate">{getDisplayPath(artifact.filePath!)}</span>
          <button
            className="flex items-center gap-1 text-primary hover:underline flex-shrink-0"
            onClick={() => void revealLocalPathWithToast(artifact.filePath!)}
          >
            <FolderIcon className="h-3.5 w-3.5" />
            <span>{i18nService.t('showInFolder')}</span>
          </button>
        </div>
      ))}
    </div>
  );
};

// ── MediaImageInline ────────────────────────────────────────────────────────

const MediaImageInline: React.FC<{ artifacts: Artifact[] }> = ({ artifacts }) => {
  if (artifacts.length === 0) return null;
  return <InlineImageGallery artifacts={artifacts} />;
};

// ── AssistantTurnBlock ───────────────────────────────────────────────────────

/**
 * 本轮最后一条产出消息的时间戳 —— 「已处理 Xs」的终点。
 * 工具组的时间藏在 toolUse / toolResult 两条消息里，要一起算进来，
 * 否则会停在工具发起的那一刻，耗时被严重低估。取不到有效值时返回 null。
 */
const getTurnEndTimestamp = (turn: ConversationTurn): number | null => {
  let latest: number | null = null;
  const consider = (value: unknown): void => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return;
    if (latest === null || value > latest) latest = value;
  };
  for (const item of turn.assistantItems) {
    if (item.type === 'tool_group') {
      consider(item.group.toolUse.timestamp);
      if (item.group.toolResult) consider(item.group.toolResult.timestamp);
      continue;
    }
    consider(item.message.timestamp);
  }
  return latest;
};

/**
 * 回复区头部：第一行是头像 24×24 + 名字（行高 22）；第二行是本轮处理耗时
 * （15px / 行高 24 / #868686）—— 这一行同时是本轮「过程区」的折叠开关：
 * 还在跑时写「已处理 45s」并逐秒递增、过程始终展开；跑完写「已完成 · 45s」
 * 并自动收起过程（思考过程 + 工具调用），正文与产物照常可见（2026-09-24）。
 * 折叠箭头 2026-10-26 起常驻可见（原先要悬停才显形，用户反馈「没有折叠箭头」）；
 * 过程区里各段思考块自身另有一层折叠，见 ThinkingBlock。
 * 本轮那颗「译成中文」也挂在这一行右端，与耗时同一行。
 * 名字统一走 getAgentDisplayName：数字员工显示员工名，主 agent 显示侧边栏
 * 同一个名字（用户在设置里改过就用改后的，未改走 i18n 的「主 Agent」）。
 */
const AssistantTurnHeader: React.FC<{
  agent: AgentSelectorOption;
  /** 本轮净耗时（毫秒）。null = 算不出来，第二行整体不出现。 */
  processedMs?: number | null;
  /** 本轮还在跑：文案走「已处理 Xs」，过程不折叠。 */
  isStreaming?: boolean;
  /**
   * 本轮以「操作者暂停定时任务」收尾（判据是 system 消息带暂停的 errorKey，
   * 见 settleCronRunDisabledByOperator）。完成态文案不写「已完成 · Xs」，写
   * 「已暂停 · Xs」—— 2026-11-10 用户报障「关闭正在执行的定时任务后对话窗口提示
   * 不正确，与定时任务详情不统一」：详情页对同一动作显示的就是「已暂停」，同一屏里
   * turn 头说「已完成」、底下的暂停卡片说「任务已暂停」，两头打架。时长照旧保留
   *（含引擎空转，那是如实测量）。
   */
  isCronPausedTurn?: boolean;
  /**
   * 本轮以「失败」收尾（轮内有承载错误的 system 消息，且没有被同轮后续的成功
   * 回复覆盖）。完成态文案改写成「执行失败 · Xs」—— 2026-11-12 测试反馈「历史
   * 详情显示余额不足，点击进入里面显示已完成」：失败轮同样「跑完了」，旧的
   * `!isStreaming && processedMs > 0` 就写「已完成」，于是和错误卡同屏打架。
   *
   * 判据与 `turnErrorDisplay` 同源（system + isCoworkErrorBearingMessage，排除
   * conversation-only 与 superseded），暂停轮走 `isCronPausedTurn` 优先。
   */
  isFailedTurn?: boolean;
  /** 过程区当前是否收起（只在该轮跑完时有意义）。 */
  isProcessCollapsed?: boolean;
  /** 本轮有没有可折叠的过程；没有就不给箭头、不可点。 */
  canToggleProcess?: boolean;
  onToggleProcess?: () => void;
  /** 本轮那颗「译成中文」，与耗时同一行、右对齐。 */
  action?: React.ReactNode;
  /**
   * 本轮的起点 user 消息不在当前消息窗口里（orphan turn，见 summaryText 处的注释）。
   * 流式期间不写「已处理 0s」这种假数 —— 真实耗时是十几分钟，只是算不出来。
   */
  isOrphanTurn?: boolean;
}> = ({
  agent,
  processedMs,
  isStreaming = false,
  isCronPausedTurn = false,
  isFailedTurn = false,
  isProcessCollapsed = false,
  canToggleProcess = false,
  onToggleProcess,
  action,
  isOrphanTurn = false,
}) => {
  const name = getAgentDisplayName(agent);
  // 这行现在身兼三职（耗时 / 过程折叠开关 / 那颗「译成中文」），所以只要还有
  // 折叠入口或按钮在，它就得露面 —— 耗时算不出来（刚发出、引擎还没回第一句）
  // 时按 0s 起算，跑完却算不出来就只写「已完成」，别渲染成「已处理 」。
  const hasDuration = typeof processedMs === 'number';
  // 完成态还要多一道闸：**0ms 与「算不出来」等价**。
  // processedMs = turn 起点（user 消息 timestamp）→ 终点（turn 内最大 timestamp）相减，
  // 现实中一轮至少几百毫秒，**恰好差 0 只可能是两侧拿到了同一个时间戳**。最典型的
  // 来源是 coworkStore.replaceConversationMessages 的三级兜底
  //（`entry.timestamp ?? existingTimestamp ?? now`）：前两级都落空时，整批重插的消息
  // 会共用方法开头那一次 Date.now()，相减必然为 0 —— 那是「没数据」，不是「跑得快」。
  // 上面注释已经定了规矩「跑完却算不出来就只写『已完成』」，这里把 0 归进「算不出来」，
  // 别让界面写出「已完成 · 0s」这种等于没说的数字（2026-09-28 用户实机看到并报
  //「这块时间也不对」）。
  // ⚠️ 只加在完成态。isStreaming 分支下面那句 `hasDuration ? processedMs : 0` 是
  // **故意的** —— 刚发出、引擎还没回第一句时按 0s 起算，别顺手一起改掉。
  // 唯一的例外是 isOrphanTurn（起点消息不在窗口里），见下面 summaryText 处。
  //
  // 2026-09-29 已知问题（用户反馈包 25de0e0b，暂未改，等定文案）：这一行只看
  // 「跑完没跑完」，**不看本轮成没成** —— `!isStreaming && processedMs > 0` 就写
  // 「已完成」。而失败轮恰恰也是「跑完了」，于是界面同时出现「已完成 · 5m 7s」和
  // 「模型请求失败」错误条，用户当场问「这到底成没成」。
  // 现场：产物 /Users/fengyan/projects/product-radar/2026-09-29.html 已写成功
  //（46676 bytes，tool_result isError:false），之后那一轮收尾 LLM 调用失败 → 落
  // system 错误消息 → 整轮被判失败。所以「已完成」三个字本身没错，错在它和错误条
  // 同时出现时没人解释。
  // 可行的判据已经有了、不必新增信号：本轮 assistantItems 里若含
  // isCoworkErrorBearingMessage() 为真的消息（见 coworkActiveError.ts），本轮即为
  // 失败轮；本组件也已拿到 suppressedMessageIds（被错误条接管的错误 id 集合）。
  // 差的是**失败时这一行该说什么**（「已中断」？「已停止」？还是保留耗时、只把
  // 「已完成」换掉）—— 属展示层文案，等用户拍板再动。
  // 2026-11-12 拍板（用户报障「历史详情显示余额不足，点击进入里面显示已完成」）：
  // 失败轮这一行改说「执行失败 · Xs」。上面 2026-09-29 记的那个缺口等到了口径 ——
  // 保留耗时（如实测量，有信息量），只把谓词从「已完成」换成「执行失败」，与同屏
  // 的错误卡说的是同一件事。暂停轮优先级更高（它也是 system 消息，但结局是操作者
  // 主动暂停，不是失败）。
  const completedDurationText = isCronPausedTurn
    ? (hasDuration && processedMs > 0
      ? i18nService.t('coworkTurnPausedFor').replace('{duration}', formatElapsedDuration(processedMs))
      : i18nService.t('coworkTurnPaused'))
    : isFailedTurn
      ? (hasDuration && processedMs > 0
        ? i18nService.t('coworkTurnFailedFor').replace('{duration}', formatElapsedDuration(processedMs))
        : i18nService.t('coworkTurnFailed'))
      : hasDuration && processedMs > 0
        ? i18nService.t('coworkTurnCompletedFor').replace('{duration}', formatElapsedDuration(processedMs))
        : null;
  const summaryText = isStreaming
    ? (hasDuration || !isOrphanTurn
      ? i18nService.t('coworkTurnProcessedFor')
        .replace('{duration}', formatElapsedDuration(hasDuration ? processedMs : 0))
      : null)
    : completedDurationText ?? i18nService.t('coworkStatusCompleted');
  // 上面流式分支为什么多一道 isOrphanTurn 闸：
  // 【2026-11-27 诊断包 a65cb2a6】用户报「执行过程中偶现已处理 0s，一会又正常」。
  // 会话超过首屏窗口（30 条）后切走再切回，首屏只带最近 30 条，**不含这一轮的
  // user 消息** —— buildConversationTurns 把它们归成一个 userMessage=null 的
  // orphan turn。此刻若会话仍在跑（父会话 sessions_yield 后靠在跑的子任务
  // 撑住 isSessionBusy），流式分支那句 `hasDuration ? processedMs : 0` 把
  // 「起点不在窗口里」当成「刚发出」写出「已处理 0s」；约 0.5～1 秒后更早的
  // 消息补进来、turn 换成带 user 的真轮、组件按 turn.id 重挂，才跳回
  // 「18m 45s」这种真值。用户频繁切会话，于是「偶现」。
  // 起点**有** user 消息但时间戳坏了才是「算不出来按 0 起算」的原意，保留；
  // 起点根本不在窗口里（orphan）时不写数字 —— 这一行照常露面（折叠入口 /
  // 译成中文那颗还在），只把假 0 收掉。
  return (
    <div>
      <div className="flex items-center gap-2">
        <AgentContextAvatar
          agent={agent}
          className="h-6 w-6"
          iconClassName="h-4 w-4"
        />
        <span className="min-w-0 truncate text-sm font-medium leading-[22px] text-foreground">
          {name}
        </span>
      </div>
      {(isStreaming || hasDuration || canToggleProcess || Boolean(action)) && (
        <div className="mt-4 flex items-center gap-2 text-[15px] leading-[24px] text-secondary">
          <button
            type="button"
            onClick={canToggleProcess ? onToggleProcess : undefined}
            disabled={!canToggleProcess}
            aria-expanded={canToggleProcess ? !isProcessCollapsed : undefined}
            aria-label={canToggleProcess ? i18nService.t('coworkTurnToggleProcess') : undefined}
            className={`group/process-heading flex min-w-0 items-center gap-1 text-[15px] leading-[24px] text-[#868686] hover:text-foreground transition-colors ${
              canToggleProcess ? '' : 'cursor-default'
            }`}
          >
            <span className="truncate">{summaryText}</span>
            {canToggleProcess && (
              // 2026-10-26：箭头常驻可见（原先 opacity-0 + group-hover 才显形）。
              // 用户反馈「思考过程没有折叠箭头」—— 不悬停就看不出这行能点开。
              <ChevronRightIcon
                className={`h-3.5 w-3.5 flex-shrink-0 transition-transform duration-200 ${
                  isProcessCollapsed ? '' : 'rotate-90'
                }`}
              />
            )}
          </button>
          {action && <div className="ml-auto flex flex-shrink-0 items-center">{action}</div>}
        </div>
      )}
    </div>
  );
};

const AssistantTurnBlock: React.FC<{
  turn: ConversationTurn;
  isPostpaid?: boolean;
  artifacts?: Artifact[];
  resolveLocalFilePath?: (href: string, text: string) => string | null;
  mapDisplayText?: (value: string) => string;
  localServiceDirectory?: string;
  onOpenLocalService?: (artifact: Artifact) => void;
  onDeployLocalService?: (artifact: Artifact) => void;
  onOpenHtmlFile?: (artifact: Artifact) => void;
  onOpenArtifactPreview?: (artifact: Artifact) => void;
  onForkMessage?: (messageId: string) => void;
  renderToolGroupFooter?: (group: ToolGroupItem) => React.ReactNode;
  showTypingIndicator?: boolean;
  /**
   * 回复方（数字员工或默认主 agent）。传入即在该轮回复顶部渲染
   * 「头像 24×24 + 名字」头部行（名字与侧边栏同源，主 agent 未改名时为「主 Agent」）。
   */
  headerAgent?: AgentSelectorOption | null;
  /**
   * 引擎还在启动窗口期（消息正排队等引擎就绪）。此时把普通等待状态换成
   * "环境准备中"面板 —— 冷启动要 20～40 秒，只转圈会被当成卡死。
   */
  enginePreparing?: boolean;
  activityTimeline?: CoworkActivityTimelineEntry[];
  subagents?: SubagentSessionSummary[];
  showCopyButtons?: boolean;
  showActivityIndicator?: boolean;
  isStreamingTurn?: boolean;
  completedGoal?: CoworkGoal | null;
  /**
   * 已被输入框上方错误条接管的错误消息 id 集合。这些错误不在对话流里再重复
   * 一遍 —— 尾部连着挂多条（模型不允许 + 模型请求失败）时整组都收掉，错误
   * 文案与技术详情统一由错误条呈现；历史里的老错误不受影响，仍照常显示。
   */
  suppressedMessageIds?: ReadonlySet<string> | null;
  /**
   * [2026-11-26 方案 A]「已被成功回复超越」的错误消息 id 集合（会话级预计算，
   * 判据 = hasSuccessfulReplyAfter，来源见 CoworkSessionDetail）。余额族历史错误
   * 卡命中它时**不再渲染 CreditQuotaExhaustedBanner**（大横幅语义是「现在的余额
   * 状态」，而它已被后续成功轮超越——换账号/充值后重试成功，横幅对现在为假），
   * 落回普通灰色历史错误卡；正文、技术详情、落库数据不动。尾部最新失败不在
   * 集合里，横幅照常。现场与根因见
   * docs/2026-11-26-余额不足误报-换账号重试成功后旧错误卡残留-根因与改造方案.md。
   */
  supersededBalanceErrorIds?: ReadonlySet<string> | null;
  /** 这轮的失败已由错误条接管时，底部的「任务执行失败」行不再重复占位。 */
  suppressFailureActivity?: boolean;
  /**
   * 这轮失败之后又被跑起来了（定时任务的兜底换模型重跑）。底部状态行由
   * 「任务执行失败」换成进行中的「正在重试」，判据与来路见 RuntimeActivityTimeline
   * 的 retrying。
   */
  retryingActivity?: boolean;
  /** 透传给 AssistantMessageMeta：false 时不渲染消息时间戳（见其注释）。 */
  showTimestamp?: boolean;
}> = ({
  turn,
  isPostpaid = false,
  artifacts,
  resolveLocalFilePath,
  mapDisplayText,
  localServiceDirectory,
  onOpenLocalService,
  onDeployLocalService,
  onOpenHtmlFile,
  onOpenArtifactPreview,
  onForkMessage,
  renderToolGroupFooter,
  showTypingIndicator = false,
  headerAgent = null,
  enginePreparing = false,
  activityTimeline = [],
  subagents = [],
  showCopyButtons = true,
  showActivityIndicator = false,
  isStreamingTurn = false,
  completedGoal,
  suppressedMessageIds = null,
  supersededBalanceErrorIds = null,
  suppressFailureActivity = false,
  retryingActivity = false,
  showTimestamp = true,
}) => {
  const [artifactCardsExpanded, setArtifactCardsExpanded] = useState(false);
  // 过程区（思考过程 + 工具调用）收起状态：流式中恒展开，跑完自动收起一次。
  const [isProcessExpanded, setIsProcessExpanded] = useState(isStreamingTurn);
  useEffect(() => {
    setIsProcessExpanded(isStreamingTurn);
  }, [isStreamingTurn, turn.id]);
  // 流式中的「已处理 Xs」要逐秒走字，跑完定格 —— 所以跑的过程中按现在计时。
  const [liveNowMs, setLiveNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!isStreamingTurn) return;
    setLiveNowMs(Date.now());
    const timer = window.setInterval(() => setLiveNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isStreamingTurn]);
  // 本轮净耗时：从用户发出这条消息算到最后一条产出消息（工具往返都算在内）。
  // 跑到一半没有终点消息，就用当前时刻 —— 所以流式期间这行一直有数、且实时递增。
  const turnStartMs = turn.userMessage?.timestamp;
  // 定时任务轮：思考誊抄过滤（2026-11-09）只对 cron 轮开。判定用 isScheduledTaskTurn
  // 同源判据（userMessage 带 cron 唤醒标记），普通会话思考照常展示。
  const isCronTurn = isScheduledTaskTurn(turn);
  const processedMs = useMemo(() => {
    if (typeof turnStartMs !== 'number' || !Number.isFinite(turnStartMs)) return null;
    const endMs = isStreamingTurn ? liveNowMs : getTurnEndTimestamp(turn);
    if (endMs === null || !Number.isFinite(endMs)) return null;
    return Math.max(0, endMs - turnStartMs);
  }, [turn, turnStartMs, isStreamingTurn, liveNowMs]);
  const visibleAssistantItems = getVisibleAssistantItems(turn.assistantItems);
  // 本轮错误收敛成一份呈现（判词 + 技术详情），与输入框上方 warning 条同源 ——
  // `resolveCoworkErrorGroupDisplay` 和 `resolveActiveCoworkError` 用的是同一套判据，
  // 历史轮次里的报错卡片因此和当时的 warning 说的是同一句话。
  //
  // 一次失败常落两条错误消息（主进程带 errorDetail 的那条 + 引擎兜底/只有 error 的那条），
  // 对话流里原本两条各渲染一张卡片、文案还各不相同：2026-09-26 用户要求整组只在第一条的
  // 位置渲染一张卡片，组内其余消息不再重复（判词与详情都取整组收敛的结果）。
  //
  // 2026-11-18 改成**按 run 分组**（resolveCoworkErrorGroupDisplaysByRun）：「整组
  // 并卡」只对**同一次 run** 成立；IM 播报型镜像会话没有 user 唤醒条分轮，一个 turn
  // 会塞进多个调度周期的产出与报错，旧判据把它们并成一张卡 —— 第一条之后的所有报错
  // （跨好几轮的真实失败）零渲染，用户原话「有的失败了，结果没显示报错信息」
  // （微信镜像 931e5b01 现场：一个 turn 14 条报错只渲染 1 张）。错误之间隔着一条
  // 成功回复 = 上一轮 run 已交付，切段；同 run 内的并卡语义不变。
  //
  // `turnStart` 必须显式传：分组判据要看**整轮消息**（成功正文是切段信号），而定时
  // 任务专属文案（跟详情页对齐的那批）要先认出这是定时任务轮次才套得上（2026-10-10）。
  const turnErrorGroups = useMemo(() => resolveCoworkErrorGroupDisplaysByRun(
    turn.assistantItems.flatMap(item => ('message' in item ? [item.message] : [])),
    { turnStart: turn.userMessage, isPostpaid },
  ), [isPostpaid, turn.assistantItems, turn.userMessage]);
  // 错误消息 id → 它所在的那组（renderSystemMessage / renderConversationItem 查表用）。
  const turnErrorGroupByMessageId = useMemo(() => {
    const map = new Map<string, CoworkErrorGroupDisplay>();
    for (const group of turnErrorGroups) {
      for (const id of group.messageIds) map.set(id, group);
    }
    return map;
  }, [turnErrorGroups]);
  // 「这一轮后来又跑成了」时，错误整组连普通系统气泡都不再渲染 —— 否则同一轮里
  // 先欠费失败、账号充值后继续跑出最终回复的定时任务，会同时显示错误卡片和成功
  // 回复，用户看到一轮「既失败又成功」并问「执行过程中为啥还有之前的报错信息？
  // 我当前账号有钱了」（2026-09-28 实证，判据见 `resolveSupersededCoworkErrorIds`，
  // 与 `resolveActiveCoworkError` 的「错误已被后续对话覆盖」同源）。
  const supersededErrorIds = useMemo(
    () => resolveSupersededCoworkErrorIds(
      turn.assistantItems.flatMap(item => ('message' in item ? [item.message] : [])),
    ),
    [turn.assistantItems],
  );
  // conversation-only 告知被背靠背的后续错误取代（2026-11-07 拍板「展示最新的报错」）：
  // run 丢终态的「没有结果」提示 + 下一轮的失败播报在同一 turn 尾部连挂，用户读到
  // 「报了两遍」。旧的那条讲的是更早一轮的结局，新错误出现即过时，不再渲染。
  // 判据与不收的情形见 resolveStaleConversationOnlyErrorIds 的注释。
  const staleConversationOnlyErrorIds = useMemo(
    () => resolveStaleConversationOnlyErrorIds(
      turn.assistantItems.flatMap(item => ('message' in item ? [item.message] : [])),
    ),
    [turn.assistantItems],
  );
  /**
   * 本轮是不是「余额用完」那种失败。
   *
   * 余额用完**不是任务失败**：用户什么都没做错，只是账号没钱了。可失败行
   * （RuntimeActivityTimeline 底部那句「任务执行失败」）只看「跑完没跑成」，余额
   * 用完同样满足，于是会和充值提示同屏出现（2026-10-12 用户反馈的截图：会话里
   * 「积分已用尽」横幅下面紧跟着一行「任务执行失败」）。错误条已弹时这行本来就被
   * 收掉（suppressFailureActivity），但欠费走的是充值横幅那条路，错误条不一定弹 ——
   * 两种情况都要收。
   *
   * 判据与错误条/横幅同源，不另立一套：结构化余额证据（errorDetail 里的 402/403 +
   * 余额文案），或文案落进余额那三个 key（Quota/FreeQuota/InsufficientBalance）。
   * errorDetail 里的限流证据同样优先 —— 429 这一轮是真没跑成，「任务执行失败」该留着。
   */
  const turnHasQuotaExhaustion = useMemo(() => {
    const balanceKeys: ReadonlySet<string> = new Set([
      CoworkErrorI18nKey.QuotaExhausted,
      CoworkErrorI18nKey.FreeQuotaExhausted,
      CoworkErrorI18nKey.InsufficientBalance,
    ]);
    return turn.assistantItems.some((item) => {
      if (!('message' in item)) return false;
      const message = item.message;
      const errorDetail = message.metadata?.errorDetail;
      if (hasCoworkBalanceEvidence(errorDetail)) return true;
      if (classifyRateLimitDetail(errorDetail)) return false;
      const key = getSystemMessageErrorKey(message, message.content);
      return key !== null && balanceKeys.has(key);
    });
  }, [turn.assistantItems]);
  /**
   * 本轮已经落了一条「只在对话流里讲」的定时任务告知 → 底部那行「任务执行失败」
   * 不再重复占位。
   *
   * 2026-11-07 现场（诊断包 定时 小妙招分享 0c3b20f5 等三个任务）：任务跑着时用户
   * 退出并重启应用，本轮落的是 `CronRunNoResult`「这一轮没有跑完，也没有任何
   * 结果」。这条 key 当时在 CONVERSATION_ONLY_ERROR_KEYS 里 —— 它**不进错误条**
   * （错误条那颗「重试」会重跑整个任务，与「应用被关掉」毫无关系），于是
   * `suppressFailureActivity`（= Boolean(activeError)）为假；这一轮又没吐正文，
   * `hasAssistantOutput` 也为假 —— 两条收掉来路都不成立，界面上就是「系统消息卡
   * 说没跑完」+ 紧跟一行红叉「任务执行失败」，用户读成「报错里多了一句失败」。
   *
   * 2026-11-11 更新：CronRunNoResult 已移出 CONVERSATION_ONLY_ERROR_KEYS
   * （用户拍板「只看报错是不是最新的」）—— 它最新的那条现在上抬 warning，
   * 失败行改由 suppressFailureActivity 收掉，不再走这条来路；这条来路继续服务
   * 剩下的「告知」族（限流/超时预算用尽、投递渠道未启用、暂停告知）——它们仍然
   * 不进错误条，suppressFailureActivity 为假，需要第三条来路。
   *
   * 判据只认**本轮真的渲染出来**的那条告知：被后续错误取代（stale）或整组被
   * 成功回复覆盖（superseded）的都不算 —— 那种情况另有更新的消息负责讲清现状，
   * 不能因为一条看不见的消息就把失败痕迹一并抹掉。
   */
  const turnHasCronFailureNotice = useMemo(() => (
    turn.assistantItems.some((item) => {
      if (!('message' in item)) return false;
      const message = item.message;
      if (!isConversationOnlyError(message)) return false;
      return !supersededErrorIds.has(message.id) && !staleConversationOnlyErrorIds.has(message.id);
    })
  ), [staleConversationOnlyErrorIds, supersededErrorIds, turn.assistantItems]);
  /**
   * 【2026-12-07 用户拍板】「同一轮不要显示多个报错内容」—— 底部那行「任务执行失败」
   * 与本轮已经显示出来的报错**互斥**。
   *
   * 此前这行只看「输入框上方的 warning 有没有弹」（suppressFailureActivity）。可 warning
   * 上不上去是另一件事：任何一条报错因为任何原因没上 warning，这行就一定多出来，
   * 与对话流里的报错卡并排两条 —— 这个形状两个月里反复出现（每次的根因都不同，
   * 见 coworkActiveError.ts 顶部 2026-12-07 那段）。
   *
   * 所以这里不再绕道 warning，直接问：**这一轮有没有报错已经显示在别处**？
   *   - 已被 warning 接管的（suppressedMessageIds）→ 由 warning 讲，这里算「已显示」；
   *   - 留在对话流里的报错卡 / 失败提示 → 也算「已显示」；
   * 两者任一成立就收掉这行。这样即使将来再出现没上 warning 的报错类型，界面上也
   * 只有一处报错，不会再并排两条。
   *
   * 判据与「哪些消息算报错」同源：isCoworkErrorBearingMessage（它现在也认超时 /
   * 断网那两条不带 metadata.error 的中性提示，见 isFailureNoticeMessage）。
   * 被「同轮后续成功回复」覆盖掉的报错（supersededErrorIds）不算 —— 那一轮其实跑成了。
   */
  const turnHasVisibleFailure = useMemo(() => {
    const takenOverByWarning = suppressedMessageIds ?? null;
    return turn.assistantItems.some((item) => {
      if (!('message' in item)) return false;
      const current = item.message;
      if (!isCoworkErrorBearingMessage(current)) return false;
      if (supersededErrorIds.has(current.id)) return false;
      // 被 warning 接管的报错不在对话流里，但 warning 已经把「这一轮失败了」讲清楚了。
      if (takenOverByWarning?.has(current.id)) return true;
      // 其余报错：只要它在对话流里真的会渲染出一张卡，就算已显示。
      return !staleConversationOnlyErrorIds.has(current.id);
    });
  }, [staleConversationOnlyErrorIds, supersededErrorIds, suppressedMessageIds, turn.assistantItems]);
  const consolidatedItems = useMemo(
    () => consolidateMediaPolling(visibleAssistantItems),
    [visibleAssistantItems],
  );
  // 本轮的所有思考段。每段各自成块、在原位渲染（2026-10-19 改回逐条），这里
  // 只用来回答「本轮有没有思考内容」：过程区的折叠入口与那颗「译成中文」据此决定。
  // 一个话题只给一颗「译成中文」：本轮的思考内容一次性全翻，思考块内不再各出一个
  // （2026-09-23）。
  const thinkingMessages = useMemo(
    () => consolidatedItems.flatMap((item) => (
      item.type === 'assistant' && item.message.metadata?.isThinking ? [item.message] : []
    )),
    [consolidatedItems],
  );
  const [isTranslating, setIsTranslating] = useState(false);
  // 本轮以「操作者暂停定时任务」收尾：turn 头的完成态文案改写为「已暂停 · Xs」
  //（判据与理由见 AssistantTurnHeader 的 isCronPausedTurn 注释）。只认 errorKey：
  // 2026-11-12 起暂停通知也带 metadata.error（走 warning 组件），形态与旧错误条
  // 一致，key 仍是唯一的稳定判据。
  const isCronPausedTurn = useMemo(
    () => turn.assistantItems.some((item) => (
      item.type === 'system'
      && typeof item.message.metadata?.errorKey === 'string'
      && item.message.metadata.errorKey.trim() === CoworkErrorI18nKey.CronRunDisabledByOperator
    )),
    [turn.assistantItems],
  );
  /**
   * 本轮是不是「失败轮」—— turn 头的完成态文案据此改写（2026-11-12 用户拍板：
   * 运行历史里外都要说「余额不足」，详情里不能写「已完成」）。
   *
   * 判据直接复用 `turnErrorGroups`（整组错误收敛，与 warning 条同源），只多一道
   * superseded 闸：错误被同轮后续成功回复覆盖的轮次（先欠费失败、充值后同一轮
   * 里跑出最终回复），结局是**跑成了**，写「执行失败」同样是两句话打架。
   * conversation-only（限流重试额度用尽、投递未送达这类「告知」）本就不进
   * turnErrorGroups，天然不算失败轮。
   */
  const isFailedTurn = useMemo(() => (
    turnErrorGroups.some(group => group.messageIds.some(id => !supersededErrorIds.has(id)))
  ), [supersededErrorIds, turnErrorGroups]);
  // 消息 id → 译文。思考、正文、过程评论共用这一张表：一个话题一颗开关全翻。
  const [translations, setTranslations] = useState<Record<string, string>>({});
  const [showTranslation, setShowTranslation] = useState(false);
  // 本轮所有可翻文本：思考 + 正文 + 过程评论。旧实现只收思考 —— 用户盯着英文
  // 正文点「译成中文」时，翻的是已自动收起的思考块，正文纹丝不动，看起来就是
  // 「翻译没用」（2026-10-08 反馈）。
  const translatableMessages = useMemo(
    () => consolidatedItems.flatMap((item) => {
      if (item.type !== 'assistant') return [];
      // 作废总结不显示，也不进翻译（2026-11-17）：否则会白翻一段看不见的文本。
      if (isSupersededAssistantMessage(item.message)) return [];
      const raw = mapDisplayText ? mapDisplayText(item.message.content) : item.message.content;
      return raw.trim() ? [{ id: item.message.id, text: raw }] : [];
    }),
    [consolidatedItems, mapDisplayText],
  );
  // 判据用消息级 needsChineseTranslation：中英混排（整段中文为主、某行英文为主）
  // 也要翻 —— 旧口径 isMostlyChinese 会整条跳过，混排 thinking 里的英文句点了
  // 「译成中文」纹丝不动（2026-11-05 实证）。
  const canTranslate = translatableMessages.some((entry) => needsChineseTranslation(entry.text));

  const handleTranslate = async () => {
    if (isTranslating || !canTranslate) return;
    // 翻过之后再点就是整块切回原文。
    if (showTranslation) {
      setShowTranslation(false);
      return;
    }
    setIsTranslating(true);
    try {
      // 只送还没翻过、且有可翻英文的段（混排消息也送，服务层按行只翻英文行）；
      // 一次批量交给翻译服务（内部限并发，不堆积）。
      const pending = translatableMessages.filter(
        (entry) => needsChineseTranslation(entry.text) && !translations[entry.id],
      );
      if (pending.length === 0) {
        setShowTranslation(true);
        return;
      }
      const results = await translateService.translateBatch(pending.map((entry) => entry.text));
      const next = { ...translations };
      let succeeded = 0;
      for (let i = 0; i < pending.length; i += 1) {
        const source = pending[i].text;
        const translated = results[i];
        // 成功的判据是「译文含中文」，不是「中文占多数」—— 含大量代码/英文标识符的
        // 正文（如 300 行 Python）译文里中文只有个位数，按占比判会被误判成没翻成功，
        // 于是思考切了中文、正文不动（2026-10-10 实证，判据收在 translate.containsChinese）。
        if (translated && translated !== source && containsChinese(translated)) {
          next[pending[i].id] = translated;
          succeeded += 1;
        }
      }
      if (succeeded === 0) {
        window.dispatchEvent(new CustomEvent('app:showToast', {
          detail: i18nService.t('thinkingTranslateFailed'),
        }));
        return;
      }
      setTranslations(next);
      setShowTranslation(true);
    } finally {
      setIsTranslating(false);
    }
  };

  /** 某条消息当前该显示的译文（译文开关关着时为 null = 显示原文）。 */
  const resolveMessageTranslation = (messageId: string): string | null => (
    showTranslation ? (translations[messageId] ?? null) : null
  );

  // 流式期间不给翻：正文还在长，翻了也会被下一帧顶掉，只会白烧一次翻译。
  const translateAction = canTranslate && !isStreamingTurn ? (
    <button
      type="button"
      onClick={handleTranslate}
      className="inline-flex items-center gap-1 text-xs font-medium text-secondary/80 hover:text-foreground transition-colors px-1.5 py-1 rounded hover:bg-surface-raised/60"
    >
      {isTranslating ? (
        <span className="px-1.5 py-1 animate-pulse">{i18nService.t('thinkingTranslating')}</span>
      ) : showTranslation ? (
        i18nService.t('thinkingShowOriginal')
      ) : (
        <>
          <LanguageIcon className="h-3 w-3" />
          {i18nService.t('thinkingTranslate')}
        </>
      )}
    </button>
  ) : null;
  // 本轮有没有「真因 system 错误条」——客户端 settle 落库的那条（余额不足 / 限流 /
  // 超时…，metadata 带 error / isError）。引擎在失败轮还会把兜底文案（"The agent
  // run failed before producing a reply." 等）作为**普通 assistant 消息**写进转录，
  // 两者常在同轮并存（2026-11-11 诗词分享现场：system「当前余额不足」+ assistant
  // 兜底条，对话窗口的 warning 按 errorGroup 取真因说「余额不足」，运行历史弹窗
  // 直接渲染消息却把兜底条归一成「模型这一轮没有生成回复」——同一个失败两句话）。
  // 判据与 coworkActiveError.isCoworkErrorBearingMessage 的 system 半边同源，这里
  // 只认 system（真因卡由 renderSystemMessage 渲染），不把 assistant 兜底条自身算进来。
  const turnHasErrorBearingSystemMessage = useMemo(() => (
    turn.assistantItems.some((item) => {
      if (!('message' in item)) return false;
      const message = item.message;
      return message.type === 'system'
        && (message.metadata?.isError === true || hasText(message.metadata?.error));
    })
  ), [turn.assistantItems]);
  // 思考项不再从渲染列表里剔除：它按原顺序逐条成块、跟在它对应的步骤附近
  // （2026-10-19 用户要求还回 09-24 之前的逐条形态）。只丢掉内容为空的思考项 ——
  // 它渲染出来只是一行没有正文的「深度思考」，还会把前后两段工具调用切成两组。
  // 另外丢掉「与真因错误卡并存的引擎兜底 assistant 条」：错误一轮只说一次，以
  // settle 落库的真因为准（上面那段注释的修法）。没有真因卡的轮子照旧渲染兜底条
  // ——那种轮里它是唯一的错误信息，不能把话说没。
  // 被上面那条「让位给真因卡」规则真正剔掉的消息 id —— 错误组的渲染锚点要避开它们
  //（原因见 turnErrorGroupAnchorId 的注释）。
  const hiddenEngineFallbackIds = useMemo(() => {
    const ids = new Set<string>();
    if (!turnHasErrorBearingSystemMessage) return ids;
    for (const item of consolidatedItems) {
      if (
        item.type === 'assistant'
        && isEngineFailureFallbackText(item.message.content)
      ) {
        ids.add(item.message.id);
      }
    }
    return ids;
  }, [consolidatedItems, turnHasErrorBearingSystemMessage]);
  // 被自愈重驱作废的旧总结同样整条丢掉（2026-11-17）：它既不是答案也不是过程，
  // 放进过程区会被读成「思考里出现了总结」。
  const renderItems = useMemo(
    () => consolidatedItems.filter((item) => {
      if (isHiddenTurnItem(item)) return false;
      if (
        item.type === 'assistant'
        && hiddenEngineFallbackIds.has(item.message.id)
      ) {
        return false;
      }
      return true;
    }),
    [consolidatedItems, hiddenEngineFallbackIds],
  );
  // 每一组错误卡片的**渲染锚点**：组内第一条真的会被渲染的消息 id。
  //
  // 组内第一条不一定是能渲染的那条：引擎兜底 assistant 条（"The agent run failed
  // before producing a reply."）与客户端 settle 落库的真因 system 条同属一组，而前者
  // 在本轮已有真因卡时被整条剔掉（见上面的 hiddenEngineFallbackIds）。两者落库的先后
  // 顺序**不固定**（2026-11-19 微信镜像 2bd592a8 实证：seq 72 / 87 是 system 在前，
  // seq 102 / 108 / 112… 是兜底条在前）。旧判据 `itemMessageId !== group.messageIds[0]`
  // 撞上「兜底条在前」的轮次时，锚点被剔掉 → 整组一张卡都不渲染，用户看到本轮只剩
  // turn 头「执行失败 · 1s」、报错原因一个字都没有。
  //
  // 组内全部被剔掉时回落 messageIds[0]（那种轮里它本来就该照常渲染）。
  const turnErrorGroupAnchorId = useMemo(() => {
    const map = new Map<CoworkErrorGroupDisplay, string>();
    for (const group of turnErrorGroups) {
      map.set(
        group,
        group.messageIds.find(id => !hiddenEngineFallbackIds.has(id)) ?? group.messageIds[0],
      );
    }
    return map;
  }, [hiddenEngineFallbackIds, turnErrorGroups]);
  // 思考项不参与活动分组：并进组里会被组头收起来，得展开两层才看得到那一段思考，
  // 「每段思考跟在它对应的步骤附近」就没了。它自己成一个 chunk，穿插在组之间。
  // 其余项（工具调用 / 评论 / 正文 / 系统消息）照旧按活动阶段分组、照旧按原顺序渲染。
  const displayChunks = useMemo(
    () => chunkConsolidatedItemsForDisplay(
      renderItems,
      (item) => isActivityConsolidatedItem(item) && !isThinkingConsolidatedItem(item),
    ),
    [renderItems],
  );
  /**
   * 工具调用前模型吐的过渡正文（preamble）并入紧邻的「深度思考」折叠块
   * （2026-11-19 用户拍板）。
   *
   * 这些段落不是答复，是模型「先摆出标题/导语、再决定调工具」的过程文本。引擎把它
   * 和 thinking、toolCall 放在同一条 assistant 消息里（诊断包 cedc98da 的
   * `engine/transcript-events` seq=11：thinking + text + toolCall），客户端拆开后
   * preamble 落成一条普通 assistant 消息，前端原先按「中间汇报」常显 —— 用户折叠
   * 「深度思考」后这两句仍留在屏上，看起来就像思考内容漏出来了（截图现象）。
   *
   * 口径：能找到紧邻的前一段思考就并进去（折叠时一起收起、展开时一起显示）；
   * 找不到前置思考（模型没吐 thinking 就直接写导语再调工具）就把它自己渲染成一个
   * 同款的「深度思考」折叠块，仍然可折叠，不再常显。
   */
  /** 本轮所有 show_widget 的真实卡片，embed 的 ref 要映射回这里。 */
  const canvasSources = useMemo(() => {
    const sources: CanvasWidgetSource[] = [];
    for (const item of consolidatedItems) {
      if (item.type !== 'tool_group' || !item.group.toolResult) continue;
      const payload = parseCanvasWidgetPayload(item.group.toolResult);
      if (!payload) continue;
      sources.push({
        payload,
        aliases: getCanvasWidgetAliases(item.group.toolUse.metadata?.toolInput),
      });
    }
    return sources;
  }, [consolidatedItems]);
  /**
   * 正文里用 `[embed]` 引用了真实卡片的消息 id（2026-11-26，诊断包 27f550c7）。
   *
   * 这类消息即使后面还跟着工具组，也是**正文**而不是「工具调用前的过渡正文」：
   * `[embed]` 只能在 show_widget 返回后写，带着它说明这段是讲解 + 配图。原先按
   * hasToolGroupAfter 一律收进「深度思考」折叠块，ThinkingBlock 不解析 embed，
   * 而这些图又因「已被正文引用」不走工具结果路径出卡 —— 三张流程图只剩一张。
   */
  const canvasEmbedAnchorMessageIds = useMemo(() => {
    const ids = new Set<string>();
    for (const item of renderItems) {
      if (item.type !== 'assistant' || item.message.metadata?.isThinking) continue;
      const content = item.message.content ?? '';
      if (!hasCanvasEmbedMarker(content)) continue;
      const anchorsCanvas = splitAssistantContentByCanvasEmbeds(content).some((segment) => (
        segment.kind === 'canvas' && resolveCanvasEmbedPayload(segment.payload, canvasSources) !== null
      ));
      if (anchorsCanvas) ids.add(item.message.id);
    }
    return ids;
  }, [renderItems, canvasSources]);
  const preambleThinkingMerge = useMemo(() => {
    const appendedByThinkingId = new Map<string, string[]>();
    const mergedAwayMessageIds = new Set<string>();
    let lastThinking: CoworkMessage | null = null;
    renderItems.forEach((item, index) => {
      if (item.type === 'assistant' && item.message.metadata?.isThinking) {
        lastThinking = item.message;
        return;
      }
      if (item.type === 'assistant' && canvasEmbedAnchorMessageIds.has(item.message.id)) {
        // 引用了卡片的正文不是过渡正文，不并入思考块（见 canvasEmbedAnchorMessageIds）。
        lastThinking = null;
        return;
      }
      if (item.type !== 'assistant') {
        // 工具组 / 正文工具结果 / 系统消息都打断「紧邻思考」的判定。
        lastThinking = null;
        return;
      }
      const hasToolWorkAfter = renderItems
        .slice(index + 1)
        .some(laterItem => (
          laterItem.type === 'tool_group' || laterItem.type === 'media_polling_group'
        ));
      if (!hasToolWorkAfter) {
        lastThinking = null;
        return;
      }
      const text = item.message.content.trim();
      if (!text) return;
      if (lastThinking) {
        mergedAwayMessageIds.add(item.message.id);
        const bucket = appendedByThinkingId.get(lastThinking.id) ?? [];
        bucket.push(text);
        appendedByThinkingId.set(lastThinking.id, bucket);
      }
      lastThinking = null;
    });
    return { appendedByThinkingId, mergedAwayMessageIds };
  }, [renderItems, canvasEmbedAnchorMessageIds]);
  const inlineChunks = displayChunks.map((chunk, index) => ({ chunk, index }));
  // 一次 show_widget 可能同时留下「原始 tool_result」和「tool_call 代理包装」两条消息，
  // 解析出来其实是同一个 Canvas 文档。按 viewId/url 只保留第一次出现的位置，让卡片
  // 按真实时序穿插在过程项与正文之间，而不是统一顶到整轮最前面、和文字割裂。
  /**
   * 正文里已经用 `[embed ...]` 锚定过的卡片视图。这些卡片的渲染位置由模型在
   * 正文里指定，tool_result 那条路径就不能再出一张（否则同一张图会出现两次，
   * 且其中一张固定堆在整轮最上面）。
   */
  /**
   * 2026-11-12 实测：同一张图被模型 embed 两次（先用自起的 name 当 ref，拿到结果后
   * 又用 view.id 写一次），渲染出一张 404 + 一张正常的。这里把每个 embed 先映射到
   * 真实卡片，同一张卡片只让第一次出现的 embed 渲染。
   * `embedOwners`：卡片键 → 负责渲染它的 embed 位置键（`${messageId}-embed-${index}`）。
   */
  const { embeddedCanvasKeys, embedOwners, supersededCanvasKeys } = useMemo(() => {
    const keys = new Set<string>();
    const owners = new Map<string, string>();
    // 2026-11-16（会话 ca7155df）：被自愈重驱作废的正文里 embed 的卡片 —— 几何校验
    // 不过的旧版图。作废正文本身已从 renderItems 剔除（不显示），但它 embed 的卡片
    // 仍可能从 tool_result 那条路径冒出来，所以这里单独收集，渲染时整条跳过。
    // ⚠️ 遍历的是 consolidatedItems（含作废正文），不能改成 renderItems。
    const superseded = new Set<string>();
    for (const item of consolidatedItems) {
      if (item.type !== 'assistant' || item.message.metadata?.isThinking) continue;
      const content = item.message.content ?? '';
      if (!hasCanvasEmbedMarker(content)) continue;
      const isSuperseded = isSupersededAssistantMessage(item.message);
      splitAssistantContentByCanvasEmbeds(content).forEach((segment, segmentIndex) => {
        if (segment.kind !== 'canvas') return;
        const resolved = resolveCanvasEmbedPayload(segment.payload, canvasSources);
        if (!resolved) return;
        const key = canvasPayloadKey(resolved);
        if (isSuperseded) {
          superseded.add(key);
          return;
        }
        keys.add(key);
        if (!owners.has(key)) owners.set(key, `${item.message.id}-embed-${segmentIndex}`);
      });
    }
    // 同一张卡片既被作废正文又被有效正文引用时，以有效正文为准。
    for (const key of keys) superseded.delete(key);
    return { embeddedCanvasKeys: keys, embedOwners: owners, supersededCanvasKeys: superseded };
  }, [consolidatedItems, canvasSources]);
  const renderCanvasEmbed = useCallback((payload: CanvasWidgetPayload, embedKey: string) => {
    // 2026-11-25（会话 d9e0a3d6）：正文引用的卡片**流式中也渲染**。原先这里 `isStreamingTurn`
    // 直接 return null（11-16 为「思考中就冒出卡片」加的，顺带拦了引用路径），结果正文写到
    // 图的位置是空的，整轮（含几何重驱）结束才一起出来，约 1.5 分钟。引用的卡片锚定在正文
    // 那一行，跟着文字出现不打乱「讲解 → 图」顺序；`[embed]` 只能在 show_widget 返回后写，
    // 写出来时文档已就绪。没被引用的卡片（tool_result 路径）流式中仍不出。
    const resolved = resolveCanvasEmbedPayload(payload, canvasSources);
    if (!resolved) return null;
    const owner = embedOwners.get(canvasPayloadKey(resolved));
    if (owner && owner !== embedKey) return null;
    return <CanvasWidgetCard key={embedKey} payload={resolved} />;
  }, [canvasSources, embedOwners]);
  const canvasWidgetToolUseIds = useMemo(() => {
    const seen = new Set<string>();
    const ids = new Set<string>();
    // 2026-11-16（用户实测「一个窗口出三张一样的卡片」）：模型自检发现坐标偏差后
    // 在同一轮里连画三次（runId 相同、title 相同、viewId 各异）。旧卡片没有被撤回，
    // 三张全部渲染。这里按 title 做轮内去重：同 title 只保留**最新**一张 ——
    // 先收集同 title 的全部 toolUseId，再统一只放行最后一个。
    //
    // 2026-11-17（会话 9d8bbe22 泳道图轮）：被 embed 引用的最新版**也必须进表**。
    // 旧写法在收集时 `embeddedCanvasKeys.has(key) → continue`，把被 embed 的最新版
    // 跳过了 —— 同 title 表里只剩前几张，「放行最后一张」放行的是**第二版**；而最新版
    // 又走 embed 路径渲染，结果第二版 + 第三版两张同屏。修法：收集时不跳过被 embed
    // 引用的卡片（占位进表），放行阶段若最后一张已被 embed 引用则**整组一张都不放行**
    // —— embed 路径已负责渲染最新版，tool_result 路径不再出卡。
    const toolUseIdsByTitle = new Map<string, string[]>();
    const embeddedToolUseIds = new Set<string>();
    for (const chunk of displayChunks) {
      if (chunk.kind !== 'activity_group') continue;
      for (const entry of chunk.entries) {
        const item = entry.item;
        if (item.type !== 'tool_group' || !item.group.toolResult) continue;
        const payload = parseCanvasWidgetPayload(item.group.toolResult);
        if (!payload) continue;
        const key = canvasPayloadKey(payload);
        if (supersededCanvasKeys.has(key)) continue;
        if (seen.has(key)) continue;
        seen.add(key);
        if (embeddedCanvasKeys.has(key)) {
          embeddedToolUseIds.add(item.group.toolUse.id);
        }
        const titleKey = (payload.title ?? '').trim().toLowerCase();
        if (titleKey) {
          const list = toolUseIdsByTitle.get(titleKey) ?? [];
          list.push(item.group.toolUse.id);
          toolUseIdsByTitle.set(titleKey, list);
        } else {
          ids.add(item.group.toolUse.id);
        }
      }
    }
    // 同 title 多张：只放行最后一张（模型重画的最新版），旧版整条跳过。
    // 最后一张已被 embed 引用时整组不放行：embed 路径已渲染最新版，
    // tool_result 路径再出一张就是「同图两版同屏」（2026-11-17 泳道图现场）。
    for (const list of toolUseIdsByTitle.values()) {
      const latest = list[list.length - 1];
      if (latest && !embeddedToolUseIds.has(latest)) {
        ids.add(latest);
      }
    }
    return ids;
  }, [displayChunks, embeddedCanvasKeys, supersededCanvasKeys]);
  /**
   * 正文已经用 `[embed]` 锚定了部分卡片时，没被引用的卡片先不展示，只留在过程区
   * （2026-11-25 诊断包 a956a423 后改）。
   *
   * 现场：断网前正文只写到登录图的 `[embed]`，退款图的 embed 还没写出来，退款图按
   * tool_result 的时序排在正文上方 ——「先退款、后登录」。曾改为把漏引用的卡片挪到正文
   * 末尾，但正文没讲到的图孤零零挂在最后、和讲解对不上，用户要求去掉：正文没引用就不展示。
   * 正文一张都没 embed 时（模型不写 embed 的老形态）不动，仍按工具时序穿插。
   */
  const hidesUnembeddedCanvas = embeddedCanvasKeys.size > 0;
  const activityMessages = useMemo(() => consolidatedItems.flatMap((item) => (
    item.type === 'tool_group'
      ? [item.group.toolUse, ...(item.group.toolResult ? [item.group.toolResult] : [])]
      : item.type === 'assistant' || item.type === 'system' || item.type === 'tool_result'
        ? [item.message]
        : []
  )), [consolidatedItems]);
  const videoPathArtifacts = useMemo(
    () => getVideoPathArtifacts(artifacts),
    [artifacts],
  );
  const artifactCards = useMemo(
    () => !isStreamingTurn && artifacts
      ? dedupeArtifactsForDisplay(
          artifacts,
          { defaultProjectDirectory: localServiceDirectory },
        )
      : [],
    [artifacts, isStreamingTurn, localServiceDirectory],
  );
  const visibleArtifactCards = useMemo(() => {
    return artifactCardsExpanded ? artifactCards : artifactCards.slice(0, 3);
  }, [artifactCards, artifactCardsExpanded]);
  const hiddenArtifactCardCount = Math.max(0, artifactCards.length - visibleArtifactCards.length);
  // 本轮的 meta 行（复制 / 分叉 / 模型名 / 时间）不贴在正文下面 —— 设计上它排在整轮
  // 结果（正文、思考组、产物卡片）之后，因此轮到哪条消息承接就由这里定，正文里 defer 掉。
  const deferredMetaTarget = useMemo(() => {
    if (!showCopyButtons) return null;
    for (let index = consolidatedItems.length - 1; index >= 0; index -= 1) {
      const item = consolidatedItems[index];
      if (item.type !== 'assistant') continue;
      if (item.message.metadata?.isThinking || item.message.metadata?.isCommentary) continue;
      if (isSupersededAssistantMessage(item.message)) continue;
      if (isDuplicateGeneratedVideoAssistantMessage(item.message, videoPathArtifacts)) continue;
      const laterItems = consolidatedItems.slice(index + 1);
      // 后面还有工具组时正文归 CommentaryBlock，那条消息不承接 meta 行。
      if (laterItems.some((laterItem) => (
        laterItem.type === 'tool_group' || laterItem.type === 'media_polling_group'
      ))) continue;
      // 整条消息只有内联图片产出时走 MediaImageInline，同样没有 meta 行。
      const imageArtifacts = artifacts?.filter(artifact => (
        artifact.type === 'image' && artifact.messageId === item.message.id
      ));
      if (imageArtifacts && imageArtifacts.length > 0
        && !item.message.content.replace(/\s*MEDIA\s*/gi, '').trim()) continue;
      return {
        message: item.message,
        turnMetadata: item.message.metadata as CoworkMessageMetadata,
        hasAssistantAfter: laterItems.some((laterItem) => laterItem.type === 'assistant'),
      };
    }
    return null;
  }, [artifacts, consolidatedItems, showCopyButtons, videoPathArtifacts]);
  // 本轮的「真正干活的模型」：媒体生成轮取媒体工具结果里落下的 model（如 wan2.7-image-pro），
  // 让底部标签显示媒体模型而不是驱动这一轮的对话模型；非媒体轮为 null，回落 metadata.model。
  const turnMediaDisplayModel = useMemo(
    () => collectTurnMediaDisplayModel(consolidatedItems),
    [consolidatedItems],
  );
  // 【2026-12-03】失败收尾的回退模型名：这一轮只有思考段、没有正文时，最后一条助手
  // 消息不带 model，回合头部的模型名会是空的。取自轮内报错条上的 metadata.model。
  // 它是**最后**回退（媒体模型 > 消息自己的模型 > 本值），不改变既有优先级。
  const turnFailureDisplayModel = useMemo(
    () => collectTurnFailureDisplayModel(consolidatedItems),
    [consolidatedItems],
  );
  const retainedMediaPollCountsRef = useRef<Map<string, number>>(new Map());
  const currentMediaPollCounts = useMemo(
    () => collectMediaPollCounts(consolidatedItems),
    [consolidatedItems],
  );
  const retainedMediaPollCounts = useMemo(() => {
    const next = new Map(retainedMediaPollCountsRef.current);
    for (const [key, pollCount] of currentMediaPollCounts) {
      next.set(key, Math.max(next.get(key) ?? 0, pollCount));
    }
    return next;
  }, [currentMediaPollCounts]);

  useEffect(() => {
    retainedMediaPollCountsRef.current = retainedMediaPollCounts;
  }, [retainedMediaPollCounts]);

  // 2026-11-24 用户拍板「把 markdown-paragraph 放到 artifact-preview-card-row 下面」：
  // 最终答复正文（无后续工具组的 assistant 正文，即渲染成 AssistantMessageItem 的
  // 那条）不再按消息顺序内联，改为在产出文件卡片**之后**渲染。识别口径与正文
  // 分支的判定同源（hasToolGroupAfter / commentary / superseded / 重复视频条），
  // 只有本轮且非流式时才生效——流式期间正文照旧原位增长，跑完重排到卡片下面。
  // 2026-11-26 翻案（用户看图拍板「生成的文件放到文本的下面」）：顺序对调为
  // 正文**在前**、文件卡片在后（正文 → 文件卡片 → 仲裁提示行 → meta 行）。
  // 判据（哪条正文被摘出）不动，只换渲染位置；流式期正文照旧原位增长，跑完重排。
  // ⚠️ 扫 renderItems 而非 consolidatedItems：已让位给真因错误卡的引擎兜底条
  // （hiddenEngineFallbackIds）不捞回来（否则错误一轮两句话，2026-11-11 拍板回归）。
  // ⚠️ 2026-12-09：**报错消息一律不当最终正文**。「已自动停止：…」这类系统中止提示是
  // assistant 类型的消息，此前会被这里挑成最终正文、在文件卡片前单独渲染一遍，绕过了
  // renderConversationItem 开头那句隐藏检查 —— 它已被输入框上方 warning 接管时，对话里
  // 仍多出一句；它已是历史报错时，报错卡片之外也多出一句（本机会话 0e435a77 现场）。
  // 报错由报错卡片或 warning 讲，判据与「哪些消息算报错」同源。
  const deferredFinalAssistantItem = useMemo(() => {
    if (isStreamingTurn) return null;
    for (let index = renderItems.length - 1; index >= 0; index -= 1) {
      const item = renderItems[index];
      if (item.type !== 'assistant') continue;
      const { metadata } = item.message;
      if (metadata?.isThinking || metadata?.isCommentary) continue;
      if (isSupersededAssistantMessage(item.message)) continue;
      if (isCoworkErrorBearingMessage(item.message)) continue;
      if (isDuplicateGeneratedVideoAssistantMessage(item.message, videoPathArtifacts)) continue;
      const hasToolGroupAfter = renderItems
        .slice(index + 1)
        .some(laterItem => laterItem.type === 'tool_group' || laterItem.type === 'media_polling_group');
      if (hasToolGroupAfter) continue;
      if (!item.message.content.trim()) continue;
      return item;
    }
    return null;
  }, [renderItems, isStreamingTurn, videoPathArtifacts]);
  // 2026-11-24 点名技能仲裁：本轮最终 assistant 消息上的 skillRouteNotice。
  // 独立于 deferredMetaTarget（后者只在 showCopyButtons 时才有值——提示行不该
  // 跟着复制按钮的有无消失）。有 deferredFinalAssistantItem 时以它为准（与正文
  // 重排同一条消息），否则按同口径挑最后一条正文。
  const skillRouteNotice = useMemo(() => {
    const source = deferredFinalAssistantItem?.message ?? null;
    if (source) return source.metadata?.skillRouteNotice ?? null;
    for (let index = renderItems.length - 1; index >= 0; index -= 1) {
      const item = renderItems[index];
      if (item.type !== 'assistant') continue;
      if (item.message.metadata?.isThinking || item.message.metadata?.isCommentary) continue;
      if (isSupersededAssistantMessage(item.message)) continue;
      return item.message.metadata?.skillRouteNotice ?? null;
    }
    return null;
  }, [renderItems, deferredFinalAssistantItem]);
  // 提示行本体：有产出文件时放进 artifacts 容器最底（用户拍板），没有时单独渲染
  // 在 meta 行之前。流式期间不渲染（notice 只随最终消息落库，流式期拿不到）。
  const skillRouteNoticeLine = !isStreamingTurn && skillRouteNotice ? (
    <div className="px-1 pt-2 text-xs leading-5 text-muted">
      {i18nService.t('skillRouteNoticeHint')
        .replace('{named}', skillRouteNotice.namedDisplayName)
        .replace('{routed}', skillRouteNotice.routedDisplayName)}
    </div>
  ) : null;

  useEffect(() => {
    setArtifactCardsExpanded(false);
  }, [turn.id]);

  const renderSystemMessage = (message: CoworkMessage) => {
    // 本轮错误已被同轮后续的成功回复覆盖（`supersededErrorIds`）：整条不渲染 ——
    // 既不出错误卡片（含技术详情），也不退化成普通系统气泡。这轮的用户可见结果
    // 就是那条最终回复。
    if (supersededErrorIds.has(message.id)) return null;
    // conversation-only 告知被背靠背的后续错误取代（`staleConversationOnlyErrorIds`）：
    // 旧的不再渲染，最新的那条错误负责讲清现状（2026-11-07 拍板「展示最新的报错」）。
    if (staleConversationOnlyErrorIds.has(message.id)) return null;
    // 「上下文压缩未完成」这条内部分隔线整条不展示（判据与理由见
    // shouldHideContextCompactionMessage）：压缩成没成是引擎的事，用户手里没有动作可做，
    // 2026-10-15 用户口径「这块其他的报错不要展示」。
    if (shouldHideContextCompactionMessage(message)) return null;
    // 2026-11-11 用户拍板（二次收敛，**只看报错是不是最新的**）：
    //   - 报错是会话里最新的（尾部之后没有新的 user 消息 / 成功回复）→ 由输入框
    //     上方的 warning（CoworkModelErrorNotice）承接，消息流里不再渲染 —— 这条
    //     收敛由 renderConversationItem 的 suppressedMessageIds（= activeError 接管
    //     的那组 id）完成，**不在这里整条判**。
    //   - 报错已属于历史（对话已推进）→ warning 收掉，报错在这里照常渲染卡片
    //     （红卡 / 灰卡 / 余额横幅，见下面各分支）—— 历史报错不能再挂 warning，
    //     否则新对话会被旧报错拦在输入框上方。
    // 系统级报错（引擎启动 / 网关 / 基础设施，isSystemLevelCoworkError）无论新旧都
    // 不上抬 warning，一律在这里渲染卡片。
    // 本轮的报错走整组收敛的判词与详情源，与输入框上方的 warning 条同源
    //（`turnErrorGroups` 与 `resolveActiveCoworkError` 共用一套判据）。按消息 id
    // 查它所在的那组（同 run 并卡、跨 run 分卡，2026-11-18）。
    const groupError = isCoworkErrorBearingMessage(message)
      ? (turnErrorGroupByMessageId.get(message.id) ?? null)
      : null;
    const isError = !hasText(message.content) && typeof message.metadata?.error === 'string';
    const rawContent = hasText(message.content)
      ? message.content
      : (typeof message.metadata?.error === 'string' ? message.metadata.error : '');
    if (getMediaCompletionDisplayText(message, rawContent)) {
      return null;
    }
    const normalizedContent = getScheduledReminderDisplayText(rawContent) ?? rawContent;
    const errorKey = getSystemMessageErrorKey(message, normalizedContent);
    // [2026-11-24] Auto 兜底介入提示不进对话流（用户拍板「对话里面不要显示这个」）：
    // 「已连续失败 N 次，接下来会自动换其他模型运行…」是状态转变的播报，它的
    // 展示位在定时任务详情面板的黄色横幅（「已连续失败 3 次，任务正在自动更换模型
    // 重试（3/6）…」—— 只在详情里，不是对话的报错信息）；对话里再落一张卡只会
    // 与输入框上方的 warning 并排两条报错。当前失败由 warning 承接
    //（resolveActiveCoworkError 对这个 key 让位倒扫，见 coworkActiveError 那段注释）。
    //
    // [2026-11-26 用户反馈] 六连败自动关闭（CronAutoFallbackExhausted）同理不进
    // 对话流：用户原话「这个是消息提示不是报错信息，就展示报错信息就行了」。
    // 主进程同日已停止落这条（openclawRuntimeAdapter 的 surface 方法删除），这里
    // 再按 errorKey 过滤，是为了把**存量会话**里已经落在库里的那条一并隐藏 ——
    // 结论本身在定时任务详情页的黄条（「已连续失败 N 次，任务已自动关闭」）。
    // 恢复受阻（CronAutoFallbackModelUnavailable）仍留在对话流：它带「去改配置」
    // 的待办，详情面板之外对话流是唯一出口。
    //
    // [2026-11-30 用户要求] 「这张图的排版可能还有问题…可以让我重新画一版」
    //（CanvasGeometryUnresolvedNotice）去掉：主进程同日停止落库，这里隐藏存量。
    if (
      errorKey === CoworkErrorI18nKey.CronAutoFallbackEngaged
      || errorKey === CoworkErrorI18nKey.CronAutoFallbackExhausted
      || errorKey === CoworkErrorI18nKey.CanvasGeometryUnresolvedNotice
    ) return null;
    // 定时任务「静默完成」是一条**成功**告知（模型回了 NO_REPLY，run 正常结束），落库
    // 形态却是 system 消息 → 走了非错误分支的提示图标（icon-NC_icon_tishiL 视觉上是
    // 警示形状），2026-11-06 用户报障「执行正常为啥展示 warning 的状态」。换成用户
    // 钦定的绿勾（icon-NC_icon_tianjiawancheng + #06BC64，同 Toast.tsx 那颗）。其余
    // 非错误 system 消息保持提示图标不动。
    const isSilentCompletionNotice = !isError
      && errorKey === CoworkErrorI18nKey.CronSilentCompletion;
    // 错误卡的红图标/红字不再跟着 isError（=「content 碰巧为空」）走：主进程多数错误
    // 出口落库时带友好文案（content 与 metadata.error 同句），isError 判成 false，真实
    // 失败（cron 失败、限流/超时预算用尽、投递未送达、丢终态——后四条被
    // CONVERSATION_ONLY_ERROR_KEYS 挡在错误条之外，但仍是失败判词）全部渲染成灰色
    // 提示卡，与中性通知无差别；2026-11-06 静默完成换绿勾后更是「失败比成功还不显眼」。
    // 判据改与错误条/错误组同源：isCoworkErrorBearingMessage（metadata.isError 或
    // metadata.error），只认「这条消息承载错误」，不认落库时 content 填没填。
    //
    // 2026-11-12 用户拍板「我要求这块的报错走 warning」：暂停那一轮不再退灰
    // —— 主进程落的暂停通知改带 metadata.error（走 warning 组件），卡片与其它
    // 失败判词一样按错误样式渲染（原先 2026-11-07 的 isLegacyCronPausedErrorMessage
    // 退灰例外随这次拍板一并撤掉）。
    //
    // 同日再拍板（用户原话「上下文对话报错，这块从红色，改成默认的灰色」）：这张
    // 系统消息卡的**文字与图标**一律用 `text-secondary`（浅色 #6B7280 / 深色
    // #8B8FA3，走主题 token 不写死 hex），不再走红色。styledAsError 判据保留，
    // 只决定挂哪颗图标（错误叉 / 绿勾 / 提示感叹号）—— 失败与中性通知的区分
    // 交给图标形状和输入框上方的 warning 条，不再靠红字。
    const styledAsError = isCoworkErrorBearingMessage(message);
    // 429/限流是 errorDetail 里的硬证据：文案或 key 说是余额不足也不认，
    // 交给下面的系统消息渲染走限流那条路（2026-08-10 起由测试钉住）。
    //
    // [2026-11-26 方案 A] 追加降级闸：错误已在**后续成功回复**之前（被超越——
    // 换账号 / 充值后重试当场跑成的现场形态）时不再渲染横幅，落回下面的普通
    // 灰色历史错误卡。横幅语义是「现在的余额状态」，对已超越的历史轮为假——
    // 现场用户换到 ¥95,643 的账号重试成功后，旧卡仍以大横幅 + 充值指引杵在
    // 成功回复旁边，被读成「重试还是失败」。判据集合由会话级
    // hasSuccessfulReplyAfter 预计算（见 CoworkSessionDetail），与 1117「重试
    // 跑成后放回报错卡」同源；消息正文 / 技术详情 / 落库数据不动。尾部最新
    // 失败（之后没有成功回复）不命中，横幅照常。根因与方案见
    // docs/2026-11-26-余额不足误报-换账号重试成功后旧错误卡残留-根因与改造方案.md。
    if (
      isCreditQuotaExhaustedKey(errorKey)
      && !classifyRateLimitDetail(message.metadata?.errorDetail)
      && !supersededBalanceErrorIds?.has(message.id)
    ) {
      // 2026-11-20 三次拍板收口：定时任务会话里余额族报错**直接用既有的
      // CreditQuotaExhaustedBanner 组件**（用户原话「根据这块的文案给我找这个组件
      // 调用不要新造」——标题 + 「如需继续使用，请联系企业管理员充值。」副标题 +
      // 异常图标那张卡），cron 与普通对话一视同仁，不做任何特殊分支。首版闸
      // （cron 落库不渲染）与中间版的灰字行都已撤掉。最新轮由输入框上方的
      // warning 接管（标题同为原文）；运行历史弹窗 / 任务列表照旧显示真因。
      return <CreditQuotaExhaustedBanner isPostpaid={isPostpaid} />;
    }
    const displayContent = groupError
      ? groupError.title
      : getSystemMessageDisplayContent(message, normalizedContent, isPostpaid);
    const content = mapDisplayText ? mapDisplayText(displayContent) : displayContent;
    if (!content.trim() && !isContextCompactionMessage(message)) return null;

    if (isContextCompactionMessage(message)) {
      const status = message.metadata?.status;
      return (
        <ContextCompactionDivider
          label={getContextCompactionMessageLabel(message, content)}
          active={status === ContextCompactionStatus.Running}
        />
      );
    }

    // 报错的技术详情取自整组收敛时选中的那条（带 errorDetail 的优先）；非错误消息取自己。
    const detailSource = groupError ? groupError.detailSource : message;
    const errorDetail = parseCoworkErrorDetail(detailSource.metadata?.errorDetail);
    const errorModelLine = errorDetail ? buildErrorModelLine(errorDetail) : null;

    return (
      <div className="rounded-lg border border-border bg-background px-3 py-2">
        <div className="flex items-center gap-2">
          {styledAsError
            ? <i
              className="iconfont icon-ico_error flex-shrink-0 text-[16px] text-secondary"
              style={{ lineHeight: 1 }}
              aria-hidden="true"
            />
            : isSilentCompletionNotice
              ? <i
                className="iconfont icon-NC_icon_tianjiawancheng flex-shrink-0 text-[16px] text-[#06BC64]"
                style={{ lineHeight: 1 }}
                aria-hidden="true"
              />
              : <i
                className="iconfont icon-NC_icon_tishiL flex-shrink-0 text-[16px] text-secondary"
                style={{ lineHeight: 1 }}
                aria-hidden="true"
              />
          }
          {/* 2026-11-12 用户拍板：报错卡的文字与图标统一退成 `text-secondary`
              （浅色 #6B7280），不再走红字。此前 2026-09-22 曾要求「与模型选择器
              下面的 agentModelInvalidHint 一致」，那条红字要求随之作废。 */}
          <div className="min-w-0 text-xs text-secondary">
            <MarkdownContent
              content={content}
              className="!text-xs !leading-5 [&_a]:!text-primary [&_p]:!my-0 [&_p]:!leading-5 [&_p]:!text-secondary"
              resolveLocalFilePath={resolveLocalFilePath}
              showRevealInFolderAction
            />
          </div>
        </div>
        {errorModelLine && (
          <div className="mt-1 pl-6 text-xs text-muted">{errorModelLine}</div>
        )}
        {errorDetail && <SystemErrorTechnicalDetail detail={errorDetail} />}
      </div>
    );
  };

  const renderOrphanToolResult = (message: CoworkMessage) => {
    if (message.metadata?.isEncryptedSkillContent === true) {
      return (
        <div className="py-1">
          <EncryptedSkillResult />
        </div>
      );
    }
    const toolResultDisplayRaw = getToolResultDisplay(message);
    const toolResultDisplay = mapDisplayText ? mapDisplayText(toolResultDisplayRaw) : toolResultDisplayRaw;
    const isToolError = Boolean(message.metadata?.isError || message.metadata?.error);
    const hasToolResultText = hasText(toolResultDisplay);
    const resultLineCount = hasToolResultText ? getToolResultLineCount(toolResultDisplay) : 0;
    const showNoDetailError = isToolError && !hasToolResultText;
    const fallbackText = showNoDetailError ? i18nService.t('coworkToolNoErrorDetail') : '';
    const displayText = hasToolResultText ? toolResultDisplay : fallbackText;
    return (
      <div className="py-1">
        <div className="flex items-start gap-2">
          {/* 与工具行同构：语义图标 + 状态圆点，孤儿结果行也不留空位。 */}
          <ExecutionIcon name={ExecutionIconName.Default} className="-mr-0.5 mt-0.5 text-secondary" />
          <span className={`mt-1.5 w-2 h-2 rounded-full flex-shrink-0 ${
            isToolError ? 'bg-red-500' : 'bg-surface-raised'
          }`} />
          <div className="flex-1 min-w-0">
            <div className="text-sm font-medium text-secondary">
              {i18nService.t('coworkToolResult')}
            </div>
            {resultLineCount > 0 && (
              <div className="text-xs text-muted mt-0.5">
                {getToolResultLineCountSummary(resultLineCount)}
              </div>
            )}
            {resultLineCount === 0 && showNoDetailError && (
              <div className={`text-xs mt-0.5 ${
                isToolError
                  ? 'text-red-500/80'
                  : 'text-muted'
              }`}>
                {fallbackText}
              </div>
            )}
            {(hasToolResultText || showNoDetailError) && (
              <div className="mt-2 px-3 py-2 rounded-lg bg-surface-raised max-h-64 overflow-y-auto">
                <pre className={`text-code whitespace-pre-wrap break-words font-mono ${
                  isToolError
                    ? 'text-red-500'
                    : hasToolResultText
                      ? 'text-foreground'
                      : 'text-secondary italic'
                }`}>
                  {displayText}
                </pre>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderConversationItem = (
    item: typeof consolidatedItems[number],
    index: number,
    items: typeof consolidatedItems,
    options: { initiallyExpanded?: boolean; compact?: boolean; repeatBadge?: React.ReactNode } = {},
  ) => {
    // 已被输入框上方的错误条接管的错误消息，不在对话流里重复渲染。
    const itemMessageId = 'message' in item && item.message ? item.message.id : null;
    if (itemMessageId && suppressedMessageIds?.has(itemMessageId)) return null;

    // 本轮的报错：组内只在**锚点**那条的位置渲染一张卡片，判词与技术详情取整组收敛的
    // 结果（`turnErrorGroups`，与警告条同源）。其余同组错误消息不重复渲染 —— 引擎兜底
    // 消息即使落在 assistant 分支，也并到这张卡片里讲。同 run 的错误并成一组（2026-09-26
    // 拍板）；跨 run（中间隔着成功回复）各归各的组、各出各的卡（2026-11-18，见
    // resolveCoworkErrorGroupDisplaysByRun 的注释）。
    //
    // ⚠️ 锚点不能取 messageIds[0]：组首可能是引擎兜底条，而它在「本轮已有真因 system
    // 条」时被整条剔掉（hiddenEngineFallbackIds），取组首就成了「锚点永远渲染不到」→
    // 整组零渲染（2026-11-19 微信镜像 2bd592a8 现场）。锚点定义见 turnErrorGroupAnchorId。
    //
    // 「只在对话流里讲」的那条不并组、单独成卡（`!isConversationOnlyError`）：限流重试
    // 额度用尽时，引擎那轮早落过一条 429 错误，两条若并成一组就只剩第一条渲染 —— 这条
    // 提示会连影子都没有（2026-10-19）。它落到下面 `item.type === 'system'` 的分支。
    if (
      itemMessageId
      && 'message' in item
      && isCoworkErrorBearingMessage(item.message)
      && !isConversationOnlyError(item.message)
    ) {
      const group = turnErrorGroupByMessageId.get(itemMessageId) ?? null;
      if (group) {
        if (itemMessageId !== turnErrorGroupAnchorId.get(group)) return null;
        const errorCard = renderSystemMessage(item.message);
        return errorCard ? <div key={itemMessageId}>{errorCard}</div> : null;
      }
    }

    if (item.type === 'media_polling_group') {
      const nextItem = items[index + 1];
      const isLastInSequence = !nextItem || (nextItem.type !== 'tool_group' && nextItem.type !== 'media_polling_group');
      const retainedPollCount = getRetainedMediaPollCount(
        { taskId: item.group.taskId, upstreamTaskId: item.group.upstreamTaskId },
        retainedMediaPollCounts,
      );
      return (
        <MediaPollingIndicator
          key={`media-poll-${item.group.taskId}-${index}`}
          group={{
            ...item.group,
            pollCount: retainedPollCount ?? item.group.pollCount,
          }}
          isLastInSequence={isLastInSequence}
        />
      );
    }

    if (item.type === 'assistant') {
      // 每一段思考各自一行，落在它原本的顺序位置上（2026-10-19 改回逐条）。
      // 译文由本轮那颗「译成中文」统一下发：翻哪一段由消息 id 查表决定，
      // 没译文（本来就是中文）的段照旧显示原文。
      if (item.message.metadata?.isThinking) {
        // 定时任务轮的「清单誊抄段」整段不渲染（2026-11-09）：cron 回灌块把已发
        // 清单注入 user 消息后，qwen3.6-plus 在 thinking 里反复整段重抄（引擎侧
        // FOOTER 禁令 b70b46879 实测拦不住），誊抄内容与唤醒消息里的清单完全冗余。
        // 判据对**原始**文本算（isCronThinkingRestatementSegment），翻译与否不影响；
        // 落库不动，只过滤展示。普通会话思考不走这条闸。
        // 2026-11-12：必须把本轮唤醒消息原文一起传下去 —— 判据靠它做内容闸，
        // 只数编号行形状会把「模型自己列候选主题」当成誊抄整段吞掉（265809a7 会话
        // 11/01 起 8 轮误杀，11-12 11:27 那轮 10/21 行全灭）。
        if (
          isCronTurn
          && isCronThinkingRestatementSegment(item.message.content, turn.userMessage?.content)
        ) {
          return null;
        }
        // 展开与否按「本轮在跑 且 这一段还在长」算，不直接信消息自带的 isStreaming：
        // 逐条渲染后，任何一段残留 true 都会让它在跑完后仍摊开着（原来合并块用的是
        // 整轮标记，跑完必收起，所以没这问题）。判据与 turnHasSelfIndicatingActivity 同源。
        const isSegmentStreaming = isStreamingTurn
          && item.message.metadata?.isStreaming === true;
        return (
          <ThinkingBlock
            key={item.message.id}
            message={{
              ...item.message,
              metadata: { ...item.message.metadata, isStreaming: isSegmentStreaming },
            }}
            mapDisplayText={mapDisplayText}
            externalTranslation={resolveMessageTranslation(item.message.id)}
            externalShowTranslation={showTranslation}
            appendedText={(preambleThinkingMerge.appendedByThinkingId.get(item.message.id) ?? []).join('\n\n')}
          />
        );
      }

      if (isDuplicateGeneratedVideoAssistantMessage(item.message, videoPathArtifacts)) {
        return null;
      }

      const imageArtifacts = artifacts?.filter(a =>
        a.type === 'image' && a.messageId === item.message.id,
      );
      if (imageArtifacts && imageArtifacts.length > 0 && !item.message.content.replace(/\s*MEDIA\s*/gi, '').trim()) {
        return (
          <MediaImageInline key={item.message.id} artifacts={imageArtifacts} />
        );
      }

      const hasToolGroupAfter = items
        .slice(index + 1)
        .some(laterItem => laterItem.type === 'tool_group' || laterItem.type === 'media_polling_group');
      // 一轮只出一行 meta（复制 / 分叉 / 模型名 / 时间），只归 deferredMetaTarget。
      // 不能只看「后面没有工具组」：收尾补回的前段正文（restoreLostPreToolAssistantSegment，
      // 带 embed 时插在最终正文之前）与最终正文之间没有工具组，两条都会各出一行 meta ——
      // 2026-11-26 诊断包 98cb1889「登录 / 支付 / 退款三张流程图」同一轮两行模型栏。
      const isLastAssistant = showCopyButtons
        && !hasToolGroupAfter
        && deferredMetaTarget?.message.id === item.message.id;
      const hasAssistantAfter = items
        .slice(index + 1)
        .some(laterItem => laterItem.type === 'assistant');
      // 承接本轮 meta 行的那条消息：正文里不渲染，改由末尾统一输出（排在产物卡片后）。
      const defersMeta = deferredMetaTarget?.message.id === item.message.id;

      // 2026-11-24 拍板「正文挪到产出文件卡片下面」，2026-11-26 翻案对调（正文在前、
      // 文件卡片在后）：最终正文不在此处内联渲染，摘出去在该轮块内统一输出
      // （见 deferredFinalAssistantItem）。
      if (
        !item.message.metadata?.isCommentary
        && !hasToolGroupAfter
        && deferredFinalAssistantItem?.message.id === item.message.id
      ) {
        return null;
      }

      // 后面还有工具组的正文默认是「工具调用前的过渡正文」；但引用了卡片的正文是讲解 +
      // 配图，照常按正文渲染（见 canvasEmbedAnchorMessageIds，2026-11-26）。
      const isPreToolPreamble = hasToolGroupAfter
        && !canvasEmbedAnchorMessageIds.has(item.message.id);

      return (
        isPreToolPreamble ? (
          // 工具调用前的过渡正文：已并入紧邻思考块的那条不再单独渲染；没有前置
          // 思考的，自己也收成一个同款「深度思考」折叠块（2026-11-19 用户拍板，
          // 口径与判据见 preambleThinkingMerge 的注释）。
          preambleThinkingMerge.mergedAwayMessageIds.has(item.message.id) ? null : (
            <ThinkingBlock
              key={item.message.id}
              message={{
                ...item.message,
                metadata: { ...item.message.metadata, isThinking: true },
              }}
              mapDisplayText={mapDisplayText}
              externalTranslation={resolveMessageTranslation(item.message.id)}
              externalShowTranslation={showTranslation}
            />
          )
        ) : item.message.metadata?.isCommentary ? (
          <CommentaryBlock
            key={item.message.id}
            message={item.message}
            mapDisplayText={mapDisplayText}
            displayOverride={resolveMessageTranslation(item.message.id)}
            resolveLocalFilePath={resolveLocalFilePath}
            renderCanvasEmbed={renderCanvasEmbed}
          />
        ) : (
          <AssistantMessageItem
            key={item.message.id}
            message={item.message}
            resolveLocalFilePath={resolveLocalFilePath}
            mapDisplayText={mapDisplayText}
            displayOverride={resolveMessageTranslation(item.message.id)}
            showCopyButton={isLastAssistant}
            onFork={isLastAssistant ? onForkMessage : undefined}
            turnMetadata={isLastAssistant ? (item.message.metadata as CoworkMessageMetadata) : undefined}
            modelOverride={isLastAssistant ? turnMediaDisplayModel : null}
            failureModelFallback={isLastAssistant ? turnFailureDisplayModel : null}
            completedGoal={isLastAssistant && !hasAssistantAfter ? completedGoal : null}
            deferMeta={defersMeta}
            renderCanvasEmbed={renderCanvasEmbed}
          />
        )
      );
    }

    if (item.type === 'tool_group') {
      const nextItem = items[index + 1];
      const isLastInSequence = !nextItem || (nextItem.type !== 'tool_group' && nextItem.type !== 'media_polling_group');
      // A Canvas widget is a deliverable, not an execution step. It is rendered
      // outside the collapsible process area in the turn body below, so hiding
      // the process after a run never hides the widget itself.
      if (item.group.toolResult && parseCanvasWidgetPayload(item.group.toolResult)) {
        return null;
      }
      return (
        <ToolCallGroup
          key={`tool-${item.group.toolUse.id}`}
          group={item.group}
          isLastInSequence={isLastInSequence}
          mapDisplayText={mapDisplayText}
          retainedMediaPollCounts={retainedMediaPollCounts}
          footer={renderToolGroupFooter?.(item.group)}
          initiallyExpanded={options.initiallyExpanded}
          compact={options.compact}
          repeatBadge={options.repeatBadge}
        />
      );
    }

    if (item.type === 'system') {
      const systemMessage = renderSystemMessage(item.message);
      if (!systemMessage) {
        return null;
      }
      return (
        <div key={item.message.id}>
          {systemMessage}
        </div>
      );
    }

    return (
      <div key={item.message.id}>
        {renderOrphanToolResult(item.message)}
      </div>
    );
  };

  // 运行中 turn 的最后一个工作项；状态行与尾步描述它眼下在干什么。
  // runtime 会把一段思考/回复开着直到下一个工具开始，而工具调用的参数
  // 不流到 UI——所以尾部文本停止增长 = 模型已经走去调工具。此时尾步
  // 不再按 live 读。抄自上游 LobsterAI（STREAM_STALL_MS 同值）。
  const liveTailItem = isStreamingTurn && consolidatedItems.length > 0
    ? consolidatedItems[consolidatedItems.length - 1]
    : null;
  const isTailTextStalled = useStreamStall(getStreamingTextSignature(liveTailItem), STREAM_STALL_MS);

  // 流式状态行的文案：正在跑的步骤眼下在干什么（「正在运行命令」），卡顿
  // 或静默段不硬撑；其后退到「等子代理」——spawn 后模型把控制权交出去的那
  // 段长静默，此前只能显示静态的「正在准备请求」。抄自上游 LobsterAI 的
  // liveStatusText + getSubagentWaitPhase 组合。
  const liveStatusText = liveTailItem && isActivityItemLive(liveTailItem) && !isTailTextStalled
    ? getActivityLiveStatusText(liveTailItem)
    : null;
  const subagentWaitPhase = isStreamingTurn && subagents.length > 0
    ? getSubagentWaitPhase(activityMessages, subagents)
    : null;
  const streamStatusLabel = liveStatusText
    ?? (subagentWaitPhase === SubagentWaitPhase.Children
      ? i18nService.t('coworkActivityLiveWaitSubagents')
      : subagentWaitPhase === SubagentWaitPhase.Summary
        ? i18nService.t('coworkActivityWaitSubagentSummary')
        : null);

  const renderActivityGroupChunk = (
    chunk: Extract<typeof displayChunks[number], { kind: 'activity_group' }>,
    chunkIndex: number,
  ): React.ReactNode => (
    <ActivityGroupBlock
      key={`activity-group-${chunk.entries[0]?.index ?? chunkIndex}`}
      entries={chunk.entries}
      isStreamingTail={isStreamingTurn && chunkIndex === displayChunks.length - 1}
      isTailStalled={isTailTextStalled}
      renderEntry={(entry, options) => renderConversationItem(
        entry.item,
        entry.index,
        renderItems,
        options,
      )}
    />
  );

  // 过程区 = 逐条思考块 + 所有活动组（工具调用 / 评论）。跑完自动收起，
  // 点顶部「已完成 · Xs」这行展开；流式中过程区整体仍展开，但**每条思考块自身默认收起**
  //（2026-10-26 用户反馈「对话过程中思考内容直接输出出来了」，收在 ThinkingBlock 那一层）。
  // 正文、系统消息与产物不受影响。
  // 折叠入口挂在头像名字下面那行上 —— 没有那行（headerAgent 缺省）时不许折叠，
  // 否则内容会被收起来却找不到展开的地方。
  const hasThinkingContent = thinkingMessages.some((msg) => hasText(msg.content));
  const hasProcessContent = hasThinkingContent
    || displayChunks.some((chunk) => chunk.kind === 'activity_group');
  const canToggleProcess = Boolean(headerAgent) && !isStreamingTurn && hasProcessContent;
  const isProcessCollapsed = canToggleProcess && !isProcessExpanded;
  const showProcessContent = hasProcessContent && !isProcessCollapsed;

  return (
    <div className={`py-2 ${COWORK_DETAIL_GUTTER_CLASS}`}>
      <div className={COWORK_DETAIL_CONTENT_CLASS}>
        <div className="flex items-start gap-3">
          <div className={`flex-1 min-w-0 ${turn.userMessage ? 'pt-6 pb-3' : 'py-3'}`}>
            {headerAgent ? (
              <AssistantTurnHeader
                agent={headerAgent}
                processedMs={processedMs}
                isStreaming={isStreamingTurn}
                isCronPausedTurn={isCronPausedTurn}
                isFailedTurn={isFailedTurn}
                isProcessCollapsed={isProcessCollapsed}
                canToggleProcess={canToggleProcess}
                onToggleProcess={() => setIsProcessExpanded((value) => !value)}
                action={translateAction}
                isOrphanTurn={!turn.userMessage}
              />
            ) : null}
            <div className={`flex flex-col gap-[10px] [&>.cowork-assistant-message-meta]:mt-1.5${headerAgent ? ' mt-4' : ''}`}>
            {!headerAgent && translateAction && (
              <div className="flex items-center justify-end">{translateAction}</div>
            )}
            {inlineChunks.map(({ chunk, index: chunkIndex }) => {
              if (chunk.kind === 'activity_group') {
                const nodes: React.ReactNode[] = [];
                let processRun: typeof chunk.entries = [];
                let processSegment = 0;
                const flushProcessRun = () => {
                  if (processRun.length === 0) return;
                  if (showProcessContent) {
                    const entries = processRun;
                    nodes.push(
                      <React.Fragment key={`process-${chunkIndex}-${processSegment++}`}>
                        {renderActivityGroupChunk({ ...chunk, entries }, chunkIndex)}
                      </React.Fragment>,
                    );
                  }
                  processRun = [];
                };
                for (const entry of chunk.entries) {
                  const item = entry.item;
                  if (item.type !== 'tool_group' || !item.group.toolResult) {
                    processRun.push(entry);
                    continue;
                  }
                  const payload = parseCanvasWidgetPayload(item.group.toolResult);
                  // 正文里已用 `[embed ...]` 锚定这张图：卡片在正文那个位置渲染，
                  // 这条工具调用整条跳过，不进过程区、也不再出一张卡。
                  if (payload && embeddedCanvasKeys.has(canvasPayloadKey(payload))) {
                    continue;
                  }
                  // 作废正文 embed 过的旧版图（几何校验重驱前那张）：同样整条跳过。
                  if (payload && supersededCanvasKeys.has(canvasPayloadKey(payload))) {
                    continue;
                  }
                  if (!payload || !canvasWidgetToolUseIds.has(item.group.toolUse.id)) {
                    processRun.push(entry);
                    continue;
                  }
                  flushProcessRun();
                  // 2026-11-16（用户反馈「思考过程中就展示卡片」）：流式中不渲染卡片
                  // 本体——模型还在思考/写正文，卡片提前出现会打断「讲解→图」的阅读
                  // 顺序。轮次结束（isStreamingTurn=false）后这里自然恢复渲染，卡片
                  // 按真实时序与正文一起按顺序展示。流式期间该工具调用仍进过程区
                  // （上面 processRun 的路径），用户能看到「正在生成图表」的过程项。
                  // 正文已锚定其他卡片、却没引用这张：先不展示，只留在过程区（见 hidesUnembeddedCanvas）。
                  if (isStreamingTurn || hidesUnembeddedCanvas) {
                    processRun.push(entry);
                    continue;
                  }
                  nodes.push(
                    <CanvasWidgetCard
                      key={`widget-${item.group.toolUse.id}`}
                      payload={payload}
                    />,
                  );
                }
                flushProcessRun();
                return (
                  <React.Fragment key={`activity-group-${chunk.entries[0]?.index ?? chunkIndex}`}>
                    {nodes}
                  </React.Fragment>
                );
              }
              // 思考块跟活动组一样属于过程区：跑完一起收起，展开这行才重新看到。
              if (isThinkingConsolidatedItem(chunk.item)) {
                return showProcessContent
                  ? renderConversationItem(chunk.item, chunk.index, renderItems)
                  : null;
              }
              return renderConversationItem(chunk.item, chunk.index, renderItems);
            })}
            {/* 2026-11-26 翻案（用户看图拍板「生成的文件放到文本的下面」）：最终答复
                正文仍从消息顺序流摘出，但改在产出文件卡片**之前**渲染——11-24 那版
                「卡片在上、正文在下」作废。渲染结构与正文分支的 AssistantMessageItem
                完全同款（复制/分叉/meta 行仍走原 defersMeta 链路，此处不带 meta——
                deferredMetaTarget 已统一在末尾输出）。渲染顺序：正文 → 文件卡片 →
                仲裁提示行 → meta 行。流式期间不摘出（见 deferredFinalAssistantItem
                的 isStreamingTurn 闸），正文原位增长、卡片也不出。 */}
            {deferredFinalAssistantItem && (() => {
              const item = deferredFinalAssistantItem;
              const items = renderItems;
              const index = items.indexOf(item);
              const hasAssistantAfter = items
                .slice(index + 1)
                .some(laterItem => laterItem.type === 'assistant');
              // 2026-11-26 同步 97fc6293e：一轮只出一行 meta，只归 deferredMetaTarget
              // （卡片下方那版的同款条件，挪位置时一并带过来）。
              const isLastAssistant = showCopyButtons
                && index >= 0
                && deferredMetaTarget?.message.id === item.message.id;
              return (
                <AssistantMessageItem
                  key={item.message.id}
                  message={item.message}
                  resolveLocalFilePath={resolveLocalFilePath}
                  mapDisplayText={mapDisplayText}
                  displayOverride={resolveMessageTranslation(item.message.id)}
                  showCopyButton={isLastAssistant}
                  onFork={isLastAssistant ? onForkMessage : undefined}
                  turnMetadata={isLastAssistant ? (item.message.metadata as CoworkMessageMetadata) : undefined}
                  modelOverride={isLastAssistant ? turnMediaDisplayModel : null}
                  failureModelFallback={isLastAssistant ? turnFailureDisplayModel : null}
                  completedGoal={isLastAssistant && !hasAssistantAfter ? completedGoal : null}
                  deferMeta={deferredMetaTarget?.message.id === item.message.id}
                  renderCanvasEmbed={renderCanvasEmbed}
                />
              );
            })()}
            {artifacts && artifacts.length > 0 && (
              <div className="space-y-2 pt-1">
                <VideoArtifactPathList artifacts={videoPathArtifacts} />
                <div className="artifact-preview-card-group w-full overflow-hidden rounded-xl">
                  <div className="flex flex-col gap-4">
                    {visibleArtifactCards.map(artifact => (
                      <ArtifactPreviewCard
                        key={artifact.id}
                        artifact={artifact}
                        localServiceDirectory={localServiceDirectory}
                        onOpenLocalService={onOpenLocalService}
                        onDeployLocalService={onDeployLocalService}
                        onOpenHtmlFile={onOpenHtmlFile}
                        onOpenPreview={onOpenArtifactPreview}
                      />
                    ))}
                  </div>
                  {(hiddenArtifactCardCount > 0 || (artifactCardsExpanded && artifactCards.length > 3)) && (
                    <div className="px-4 py-2 text-center">
                      {hiddenArtifactCardCount > 0 ? (
                        <button
                          type="button"
                          onClick={() => setArtifactCardsExpanded(true)}
                          className="inline-flex items-center justify-center gap-1 rounded-md px-2 py-1 text-sm font-medium text-secondary hover:bg-surface-raised hover:text-foreground  transition-colors"
                        >
                          <span>{i18nService.t('artifactPreviewCardShowMore').replace('{count}', String(hiddenArtifactCardCount))}</span>
                          <ChevronDownIcon className="h-3 w-3" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setArtifactCardsExpanded(false)}
                          className="inline-flex items-center justify-center gap-1 rounded-md px-2 py-1 text-sm font-medium text-secondary hover:bg-surface-raised hover:text-foreground  transition-colors"
                        >
                          <span>{i18nService.t('artifactPreviewCardShowLess')}</span>
                          <ChevronUpIcon className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
            {/* 2026-11-24 文字点名技能仲裁（用户拍板「提示信息在产出文件下方、正文
                再往下」；2026-11-26 正文与卡片对调后提示行位置不变）：路由赢过用户点名
                时画一行小灰字，顺序=正文 → 文件卡片 → 提示行 → meta 行。notice 随
                最终 assistant 消息的 metadata 下发
                （skillRouteNotice）；正文里模型可能仍按提示词带一句说明，两处口径
                一致不冲突。 */}
            {skillRouteNoticeLine}
            {/* 整轮结果的收尾：复制 / 分叉 / 模型名 / 时间，排在产物卡片之后。 */}
            {deferredMetaTarget && (
              <AssistantMessageMeta
                message={deferredMetaTarget.message}
                turnMetadata={deferredMetaTarget.turnMetadata}
                modelOverride={turnMediaDisplayModel}
                failureModelFallback={turnFailureDisplayModel}
                completedGoal={deferredMetaTarget.hasAssistantAfter ? null : completedGoal}
                mapDisplayText={mapDisplayText}
                displayOverride={resolveMessageTranslation(deferredMetaTarget.message.id)}
                onFork={onForkMessage}
                withTopMargin={false}
                showTimestamp={showTimestamp}
              />
            )}
            {activityTimeline.length > 0 ? (
              <RuntimeActivityTimeline
                entries={activityTimeline}
                messages={activityMessages}
                subagents={subagents}
                suppressFailure={suppressFailureActivity || turnHasQuotaExhaustion || turnHasCronFailureNotice || turnHasVisibleFailure}
                retrying={retryingActivity}
                streamStatusLabel={streamStatusLabel}
              />
            ) : enginePreparing ? (
              <EnginePreparingPanel />
            ) : (showTypingIndicator || showActivityIndicator || isStreamingTurn) ? (
              <PendingActivityStatus
                label={streamStatusLabel ?? i18nService.t('coworkActivityPreparingRequest')}
              />
            ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export { ContextCompactionDivider };

/**
 * Streaming activity indicator for a turn/btw entry that has not produced
 * content yet. Rendered by CoworkBtwFloatingPanel while a pending entry waits
 * for the first streamed chunk.
 */
export const ActivityIndicator: React.FC<{
  fingerprint: string;
  hasContent: boolean;
  startTimestamp?: number;
}> = ({ hasContent }) => {
  if (hasContent) return null;
  return (
    <div data-activity-indicator>
      <PendingActivityStatus label={i18nService.t('coworkActivityWaitingForModel')} />
    </div>
  );
};

export default AssistantTurnBlock;
