import {
  ArchiveBoxArrowDownIcon,
  ArrowDownIcon,
  ComputerDesktopIcon,
  DocumentArrowDownIcon,
  DocumentArrowUpIcon,
  PhotoIcon,
} from '@heroicons/react/24/outline';
import { AgentId } from '@shared/agent';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { shallowEqual, useDispatch, useSelector } from 'react-redux';

import { stripGoalCommandPrefixForDisplay } from '../../../common/sessionTitle';
import {
  BrowserDisplayMode,
  normalizeBrowserWebAccessConfig,
} from '../../../shared/browserWebAccess/constants';
import {
  buildCoworkBtwComposerQuestion,
  buildCoworkBtwContextualQuestion,
  createCoworkBtwRunId,
  normalizeCoworkBtwQuestion,
  resolveCoworkBtwSelectedTextSnippets,
} from '../../../shared/cowork/btw';
import {
  ASK_USER_QUESTION_TOOL_NAME,
  CoworkActivityStage,
  CoworkOnboardingMessageKind,
} from '../../../shared/cowork/constants';
import { CoworkGoalStatus } from '../../../shared/cowork/goal';
import { extractPastedTextBlocks } from '../../../shared/cowork/pastedText';
import {
  COWORK_RAIL_TOOLTIP_PREVIEW_MAX_LENGTH,
  type CoworkMessageRailIndexItem,
} from '../../../shared/cowork/rail';
import {
  type CoworkSelectedTextSnippet,
  CoworkSelectedTextSource,
  type CoworkSelectedTextValidationError,
  normalizeCoworkSelectedTextSnippets,
} from '../../../shared/cowork/selectedText';
import type { CoworkSkillPlacement } from '../../../shared/cowork/skillPlacement';
import { ShareDeploymentCandidateSource } from '../../../shared/shareDeployment/constants';
import { resolveArtifactAutoPreviewEnabled } from '../../config';
import { selectIsPostpaidEnterpriseAccount } from '../../features/enterpriseAccount/selectors';
import {
  LocalFileRescueProvider,
  useLocalFileRescueResolver,
} from '../../providers/LocalFileRescueProvider';
import { agentService } from '../../services/agent';
import {
  collectSessionArtifacts,
  isOpenClawWorkspaceArtifactPath,
  loadDetectedFileArtifact,
} from '../../services/artifactDetection';
import { fetchRestoredArtifacts } from '../../services/artifactLibraryRestore';
import {
  dedupeArtifactsForDisplay,
  normalizeFilePathForDedup,
  normalizeLocalServiceOrigin,
  normalizeProjectDirectoryForDedup,
  parseMediaTokensFromText,
} from '../../services/artifactParser';
import {
  collectListingPathReceipts,
  collectRescueSourcePaths,
  parseWrittenPathReceipts,
} from '../../services/artifactPathRescue';
import { copyTextToClipboard } from '../../services/clipboard';
import { configService, ConfigServiceEvent } from '../../services/config';
import { coworkService } from '../../services/cowork';
import { localizeEngineFallbackAssistantText } from '../../services/coworkErrorDisplay';
import { i18nService } from '../../services/i18n';
import { getInstalledKitSkillIds } from '../../services/kitCapability';
import { readLocalServiceProjectDirectoryCandidate } from '../../services/localServiceProjectDirectoryCache';
import {
  type OutputLimitPromptResolution,
  readOutputLimitPromptResolutions,
  writeOutputLimitPromptResolution,
} from '../../services/outputLimitPromptPreference';
import { scheduledTaskService } from '../../services/scheduledTask';
import {
  markSubagentPanelDismissed,
  shouldAutoOpenSubagentPanel,
} from '../../services/subagentAutoOpenPreference';
import { RootState } from '../../store';
import {
  selectCoworkConfig,
  selectCurrentActivity,
  selectCurrentActivityTimeline,
  selectCurrentMessagesLength,
  selectCurrentSession,
  selectFirstCurrentSessionPendingPermission,
  selectIsStreaming,
  selectLastMessageContent,
  selectRemoteManaged,
} from '../../store/selectors/coworkSelectors';
import {
  activateArtifactAgentBrowserTab,
  activateArtifactBrowserTab,
  activateArtifactFileListTab,
  activateArtifactPreviewTab,
  activateArtifactSubagentTab,
  activateArtifactUserAttachmentTab,
  addArtifact,
  type ArtifactPreviewTab,
  ArtifactSpecialTab,
  closeArtifactPreviewTab,
  closePanel,
  MAX_PANEL_WIDTH,
  MIN_PANEL_WIDTH,
  openArtifactPreviewTab,
  selectActivePreviewTab,
  selectIsPanelOpen,
  selectPanelWidth,
  togglePanel,
  updateLocalServiceProjectMetadata,
} from '../../store/slices/artifactSlice';
import {
  addDraftSelectedTextSnippet,
  clearBtwEntries,
  closeBtwThread,
  openBtwThread,
  PlanConfirmationState,
  setActivity,
  setBtwDraft,
  setBtwSelectedTextSnippets,
  setDraftCollaborationMode,
  setPlanConfirmationAwaiting,
  setPlanConfirmationHandled,
  setStreaming,
} from '../../store/slices/coworkSlice';
import { setActiveKitIds } from '../../store/slices/kitSlice';
import { setActiveSkillIds } from '../../store/slices/skillSlice';
import type { Artifact } from '../../types/artifact';
import { ArtifactTypeValue, PREVIEWABLE_ARTIFACT_TYPES } from '../../types/artifact';
import type {
  CoworkImageAttachment,
  CoworkMessage,
  CoworkMessageMetadata,
  CoworkPermissionResult,
  SubagentSessionSummary,
} from '../../types/cowork';
import {
  CoworkCollaborationMode,
  type CoworkCollaborationMode as CoworkCollaborationModeType,
  CoworkSessionStatusValue,
} from '../../types/cowork';
import type { MediaAttachmentRef } from '../../types/mediaGeneration';
import { isDefaultAgentId } from '../../utils/agentDisplay';
import { formatAssistantDisplayText } from '../../utils/assistantDisplayText';
import { stripInternalMediaOmissionLines } from '../../utils/internalMediaOmission';
import { parseUserMessageForDisplay } from '../../utils/userMessageDisplay';
import { useAutoHideScrollbar } from '../agent/useAutoHideScrollbar';
import {
  AgentBrowserInAppPanel,
  ArtifactPanel,
  type LocalServiceDeploymentRequest,
  SubagentPanelContent,
  UserAttachmentPanelContent,
  type UserAttachmentPreviewPayload,
} from '../artifacts';
// 分享已切自研 nextclaw-server(见《分享功能切换自研服务端-前端对接文档》),重新挂载 Provider 放开分享入口。
import { ArtifactFileShareProvider } from '../artifacts/ArtifactFileShareController';
import {
  ArtifactAutoPreviewOpenTarget,
  getAutoPreviewOpenTarget,
  selectAutoPreviewArtifact,
} from '../artifacts/autoPreviewPolicy';
import ImageStudioHost from '../artifacts/imageEditor/ImageStudioHost';
import { localizeArtifactErrorText } from '../artifacts/renderers/errorText';
import FileTypeIcon from '../icons/fileTypes/FileTypeIcon';
import SidebarMenuIcon, { SidebarMenuIconName } from '../icons/SidebarMenuIcon';
import SidebarToggleIcon from '../icons/SidebarToggleIcon';
import SubagentIcon from '../icons/SubagentIcon';
import MarkdownContent from '../MarkdownContent';
import type { AgentSelectorOption } from './AgentContextAvatar';
import { resolveFileListPreviewTabOpen } from './artifactPreviewTabRestore';
import AssistantTurnBlock, { ContextCompactionDivider } from './AssistantTurnBlock';
import { type CoworkOpenShareOptionsEventDetail, CoworkUiEvent } from './constants';
import ContextUsageIndicator from './ContextUsageIndicator';
import {
  canScrollElementInWheelDirection,
  isWheelScrollingAwayFromBottom,
  shouldAutoScrollForPosition,
  shouldLoadNewerConversationMessages,
  shouldSettleScrollToBottomIntent,
  shouldShowConversationScrollFade,
} from './conversationScrollPolicy';
import { type ActiveCoworkError,hasSuccessfulReplyAfter,hasUserMessageAfter,isCoworkErrorBearingMessage,isTranscriptTurnStillRunning,resolveActiveCoworkError } from './coworkActiveError';
import CoworkBtwFloatingPanel from './CoworkBtwFloatingPanel';
import CoworkModelErrorNotice from './CoworkModelErrorNotice';
import CoworkPermissionCard from './CoworkPermissionCard';
import CoworkPromptInput, { type CoworkPromptInputRef } from './CoworkPromptInput';
import CoworkQuestionWizard, { parseQuestionItems } from './CoworkQuestionWizard';
import LazyRenderTurn, { clearHeightCache } from './LazyRenderTurn';
import {
  buildConversationTurns,
  buildDisplayItems,
  type ConversationTurn,
  COWORK_DETAIL_CONTENT_CLASS,
  COWORK_DETAIL_GUTTER_CLASS,
  dropDuplicateCronRunPrompts,
  getTurnMessageIds,
  hasRenderableAssistantContent,
  MEDIA_TOKEN_DISPLAY_RE,
  type ToolGroupItem,
} from './messageDisplayUtils';
import {
  buildOutputLimitPermission,
  resolveOutputLimitChoice,
  resolveOutputLimitPromptMode,
} from './outputLimitPrompt';
import PlanConfirmationCard from './PlanConfirmationCard';
import RequirementsConfirmationCard from './RequirementsConfirmationCard';
import { parseProposedPlanBlock } from './proposedPlanParser';
import { restoreImageAttachmentsFromMessage } from './restoreImageAttachments';
import {
  probeScrollJitter,
  probeScrollJitterThrottled,
  resetScrollJitterThrottle,
} from './scrollJitterProbe';
import { buildSelectedKitContextPrompt } from './selectedKitContextPrompt';
import { buildSelectedSkillRoutingPrompt } from './selectedSkillRoutingPrompt';
import SelectedTextActionToolbar from './SelectedTextActionToolbar';
import {
  buildCoworkSessionJSON,
  buildCoworkSessionMarkdown,
  CoworkTextExportFormat,
  type CoworkTextExportFormat as CoworkTextExportFormatValue,
  mergeCoworkTextExportMessages,
} from './sessionExport';
import SessionHandoffCard from './SessionHandoffCard';
import SubagentTurnLinks from './SubagentTurnLinks';
import UserMessageContent from './UserMessageContent';
import UserMessageItem from './UserMessageItem';
interface CoworkCapabilitySelectionOverride {
  skillIds: string[];
  kitIds: string[];
}

interface CoworkSessionDetailProps {
  onManageSkills?: () => void;
  onManageKits?: () => void;
  onContinue: (
    prompt: string,
    skillPrompt?: string,
    imageAttachments?: CoworkImageAttachment[],
    mediaReferences?: MediaAttachmentRef[],
    selectedTextSnippets?: CoworkSelectedTextSnippet[],
    browserAnnotations?: import('@shared/cowork/browserAnnotations').CoworkBrowserAnnotationMessageBatch[],
    collaborationMode?: CoworkCollaborationModeType,
    capabilitySelectionOverride?: CoworkCapabilitySelectionOverride,
    skillPlacements?: CoworkSkillPlacement[],
    /**
     * 这一轮打在哪个会话上。省略 = 当前视图那个。
     *
     * 只有「刚 fork 出新会话、当场就要在里面续跑」那条路需要显式给 —— 那一刻 React
     * 还没重渲染，CoworkView 闭包里的 currentSession 仍是**源会话**（见
     * handleOutputLimitNewChat）。
     */
    targetSessionId?: string,
  ) => boolean | void | Promise<boolean | void>;
  onStop: () => void;
  isSidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onNewChat?: () => void;
  updateBadge?: React.ReactNode;
  /**
   * 引擎还在启动窗口期、消息正排队等它就绪。为真时把等待指示器换成
   * "环境准备中"面板（冷启动 20～40 秒，只转圈会被当成卡死）。
   */
  enginePreparing?: boolean;
}

const VISIBLE_ACTIVITY_STAGES = new Set<CoworkActivityStage>([
  CoworkActivityStage.PreparingRequest,
  CoworkActivityStage.ConnectingService,
  CoworkActivityStage.PreparingSession,
  CoworkActivityStage.BuildingContext,
  CoworkActivityStage.SendingRequest,
  CoworkActivityStage.WaitingForModel,
  CoworkActivityStage.ProcessingToolResult,
]);

interface BrowserLocalServiceContext {
  artifactId?: string;
  url: string;
  origin: string;
  projectDirectory?: string;
  projectCandidates?: NonNullable<Artifact['localService']>['projectCandidates'];
}

const LOCAL_SERVICE_RESOLVED_CANDIDATE_SOURCES = new Set<string>([
  ShareDeploymentCandidateSource.Process,
  ShareDeploymentCandidateSource.ProcessCwd,
  ShareDeploymentCandidateSource.Cache,
  ShareDeploymentCandidateSource.Workspace,
  ShareDeploymentCandidateSource.WorkspaceChild,
]);

const getLocalServiceContextCandidates = (artifact: Artifact) => (
  artifact.localService?.projectCandidates?.filter(candidate =>
    !LOCAL_SERVICE_RESOLVED_CANDIDATE_SOURCES.has(candidate.source)
  ) ?? []
);

const getLocalServiceProjectResolutionInputKey = (
  artifact: Artifact,
  workingDirectory?: string,
  cachedProjectDirectory?: string,
): string => {
  const candidates = getLocalServiceContextCandidates(artifact)
    .map(candidate => [
      candidate.source,
      normalizeProjectDirectoryForDedup(candidate.directory),
      candidate.messageId || '',
      candidate.confidence,
    ].join(':'));
  return [
    artifact.url || artifact.content,
    normalizeProjectDirectoryForDedup(workingDirectory || ''),
    normalizeProjectDirectoryForDedup(cachedProjectDirectory || ''),
    ...candidates,
  ].join('|');
};

const getLocalServiceProjectMetadataKey = (
  projectDirectory: string | undefined,
  projectCandidates: NonNullable<Artifact['localService']>['projectCandidates'] | undefined,
): string => [
  normalizeProjectDirectoryForDedup(projectDirectory || ''),
  ...(projectCandidates ?? []).map(candidate =>
    `${candidate.source}:${normalizeProjectDirectoryForDedup(candidate.directory)}`
  ),
].join('|');
const NAV_SCROLL_LOCK_DURATION = 800;
const NAV_BOTTOM_SNAP_THRESHOLD = 20;
const WHEEL_DELTA_LINE_HEIGHT = 16;
const SCROLL_TO_BOTTOM_FALLBACK_DELAY_MS = 800;
const AutoScrollDetachSource = {
  ConversationWheel: 'conversation_wheel',
  ScrollToBottomControlWheel: 'scroll_to_bottom_control_wheel',
} as const;
type AutoScrollDetachSource = typeof AutoScrollDetachSource[keyof typeof AutoScrollDetachSource];
const AUTO_PREVIEW_ARTIFACT_SETTLE_MS = 600;
const MAX_AUTO_PREVIEW_HANDLED_TURNS = 128;
const LOCAL_SERVICE_PROCESS_DIRECTORY_RETRY_DELAY_MS = 900;
const ARTIFACT_PANEL_TRANSITION_MS = 200;
const ARTIFACT_PANEL_RESIZE_HANDLE_WIDTH = 4;
const COWORK_DETAIL_MIN_WIDTH = 480;
const ARTIFACT_PANEL_MIN_WIDTH_RATIO = 1 / 6;
const SUBAGENT_PANEL_POLL_INTERVAL_MS = 5_000;
const INVALID_FILE_NAME_PATTERN = /[<>:"/\\|?*\u0000-\u001F]/g;

/**
 * 让出一次事件循环。
 *
 * 产物批量加载这条链每一步都是「读大文件 → 解码 → dispatch → 整树重渲染」，
 * 顺序跑完中间没有任何间隙，主线程会一直被占着：界面不响应点击（切会话、滚动
 * 都排不上队）。每处理一个产物让出一帧，UI 至少能喘气，也避免和流式 delta 一起
 * 把主线程彻底堵死。
 */
function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => {
    window.setTimeout(resolve, 0);
  });
}
const SELECTED_TEXT_ACTION_HALF_WIDTH = 150;
const SELECTED_TEXT_ACTION_SUPPRESS_MS = 250;
const SECONDARY_POINTER_BUTTON = 2;
const EXPANDED_CONVERSATION_PREVIEW_COLLAPSED_MAX_LENGTH = 140;
const EXPANDED_CONVERSATION_PREVIEW_ITEM_MAX_LENGTH = 520;
const EXPANDED_CONVERSATION_PREVIEW_ITEM_LIMIT = 8;
const RAIL_LONG_JUMP_VIEWPORT_MULTIPLIER = 2.5;
const RAIL_LINE_DEFAULT_WIDTH = 8;
const RAIL_LINE_ACTIVE_WIDTH = 28;
const RAIL_LINE_HOVER_STEPS = [28, 18, 13, 10] as const;
const RAIL_LINE_HEIGHT = 3;
// 轨道上下各留一个箭头位：h-5(20px) + mb-2 / mt-2(8px) = 28px。
// 按比例滑块的可滑动区间要与「线区」完全重合，改箭头尺寸时这里要跟着改。
const RAIL_EDGE_INSET = 28;
const RAIL_THUMB_WIDTH = 4;
const RAIL_THUMB_HEIGHT = 28;
const RAIL_TARGET_RENDER_RELEASE_DELAY = 2400;
const RAIL_TARGET_SCROLL_RETRY_LIMIT = 6;

const getRailLineWidth = (
  index: number,
  activeIndex: number,
  hoveredIndex: number | null,
): number => {
  if (hoveredIndex !== null) {
    const hoverDistance = Math.abs(index - hoveredIndex);
    if (hoverDistance < RAIL_LINE_HOVER_STEPS.length) {
      return RAIL_LINE_HOVER_STEPS[hoverDistance];
    }
    return RAIL_LINE_DEFAULT_WIDTH;
  }

  return index === activeIndex ? RAIL_LINE_ACTIVE_WIDTH : RAIL_LINE_DEFAULT_WIDTH;
};

interface LatestProposedPlan {
  messageId: string;
  planTextHash: string;
  /** 计划正文，给输入框槽位的计划确认卡片做埋点参数用。 */
  planText: string;
}

const hashProposedPlanText = (value: string): string => {
  let hash = 5381;
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) + hash) ^ value.charCodeAt(index);
  }
  return `${value.length}:${(hash >>> 0).toString(36)}`;
};

const findLatestProposedPlan = (messages: CoworkMessage[]): LatestProposedPlan | null => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.type !== 'assistant' || !message.content.trim()) continue;
    const proposedPlan = parseProposedPlanBlock(message.content);
    if (!proposedPlan.planText?.trim()) continue;
    return {
      messageId: message.id,
      planTextHash: hashProposedPlanText(proposedPlan.planText),
      planText: proposedPlan.planText,
    };
  }
  return null;
};

/**
 * 「这次回复还没写完」（`replyTruncated`）连续**自动重试**的上限。
 *
 * 2026-10-19 用户拍板：这个形态不再弹「继续 / 新建对话」的二选一卡片（原话：「为什么要
 * 展示这块的选择？默认走重试，不要走新建对话」）；同一天连「补发一句『继续』」那版也被
 * 否掉 ——「我们三次重试要能直接类似人家手动重试的效果懂么？而不是直接重新调用，那没有
 * 意义」。所以自动发出去的就是**重试载荷**（上一条用户消息 + 技能 / 附件 / 选文，整轮
 * 重跑）。详见 autoContinueState 的说明。
 *
 * 上限的用处是**防死循环**：整轮重跑、又撞上限、又落一条新的超限错误（新 messageId），
 * 照单全收就是无限自动重跑下去、静默烧 token。撞满这么多次之后停手，改由 **warning
 * 错误条**接手，按钮是同一个「重试」—— 要不要再跑一遍，交回给用户决定。
 */
const REPLY_TRUNCATED_AUTO_CONTINUE_LIMIT = 3;

/** 小结里每条素材的截断长度。 */
const HANDOFF_SUMMARY_CLIP = 160;

/** 压成一行再截断 —— 原文里的换行会把小结撑成一大块，看着就不像「一句概括」。 */
const clipForHandoffSummary = (text: string): string => {
  const flattened = text.replace(/\s+/g, ' ').trim();
  return flattened.length > HANDOFF_SUMMARY_CLIP
    ? `${flattened.slice(0, HANDOFF_SUMMARY_CLIP)}…`
    : flattened;
};

/**
 * 「新建对话」之后摆在新对话里的那段小结：把上一段对话的落点摘出来，再问一句要不要
 * 接着做。
 *
 * 新对话是**空的** —— capsule-only 交接只搬连续性胶囊、不搬转录，用户切过去如果只见
 * 一片空白，还得自己回忆「刚才做到哪了、接下来要干什么」。这条小结就是替他回忆那一下
 *（2026-10-12 用户要求：「开新对话的时候要给用户发一个概括的信息，问是否继续」）。
 *
 * 取材只取尾部两条：最后一条用户消息（最近的诉求）与最后一条有正文的 assistant 消息
 *（做到哪了）。**必须截断** —— 这个会话走到这里本来就是因为内容太长，原样搬过去只会
 * 把新对话也顶穿，那就白开这个新对话了。
 */
const buildOutputLimitHandoffSummary = (messages?: readonly CoworkMessage[] | null): string => {
  const list = messages ?? [];
  const findLast = (predicate: (message: CoworkMessage) => boolean): CoworkMessage | null => {
    for (let index = list.length - 1; index >= 0; index -= 1) {
      if (predicate(list[index])) return list[index];
    }
    return null;
  };
  const lastRequest = findLast(message => message.type === 'user' && Boolean(message.content?.trim()));
  // 门槛 10 个字不是随手取的：转录尾部常常挂着「用户」「好的」这类两个字的消息
  //（标题行、被拆碎的片段），摘进去会变成「我已经做到的：用户」，比不写还难看。
  const lastWork = findLast(
    message => message.type === 'assistant'
      && !message.metadata?.errorDetail
      && (message.content?.trim().length ?? 0) >= 10,
  );

  const lines = [i18nService.t('coworkHandoffSummaryIntro'), ''];
  if (lastRequest) {
    lines.push(`- ${i18nService.t('coworkHandoffSummaryLastRequest')}${clipForHandoffSummary(lastRequest.content)}`);
  }
  if (lastWork) {
    lines.push(`- ${i18nService.t('coworkHandoffSummaryLastWork')}${clipForHandoffSummary(lastWork.content)}`);
  }
  lines.push('', i18nService.t('coworkHandoffSummaryAsk'));
  return lines.join('\n');
};

type RailItem = {
  key: string;
  messageId: string | null;
  turnIndex: number;
  absoluteIndex: number;
  label: string;
  summary: string;
  contentLen: number;
  isUser: boolean;
  isLoaded: boolean;
  isPlaceholder?: boolean;
};

type RailNavigationDecision = {
  behavior: ScrollBehavior;
  distance: number;
  threshold: number;
  reason: 'long_distance' | 'nearby' | 'reduced_motion';
};

type ExpandedConversationPreviewItem = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  summary: string;
};

type ExpandedConversationPreview = {
  latest: ExpandedConversationPreviewItem;
  items: ExpandedConversationPreviewItem[];
};

const findLatestAssistantTurn = (turns: ConversationTurn[]): ConversationTurn | null => {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    if (turn.assistantItems.length > 0) return turn;
  }
  return null;
};

const stripRailLabelMarkdown = (value: string): string => value
  .replace(MEDIA_TOKEN_DISPLAY_RE, ' ')
  .replace(/^#+\s+/gm, '')
  .replace(/```[\s\S]*?```/g, ' ')
  .replace(/`[^`]*`/g, ' ')
  .replace(/<\/?proposed_?plan\b[^>]*>/gi, ' ')
  .replace(/<\/?proposed_?plan\b\s*/gi, ' ')
  .replace(/[*_~>]/g, '')
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/\s+/g, ' ')
  .trim()
  .replace(
    /^(?:#{1,6}\s*)?(?:Summary|Implementation Approach|Key Changes|Validation|Assumptions or Questions)(?:\s*:|\s+)/i,
    '',
  )
  .trim();

const getRailLabel = (content: string, fallback: string, maxLength = 50): string => {
  const proposedPlan = parseProposedPlanBlock(content);
  const labelSource = [proposedPlan.visibleText, proposedPlan.planText]
    .filter((part): part is string => Boolean(part?.trim()))
    .join('\n');
  const stripped = stripRailLabelMarkdown(formatAssistantDisplayText(labelSource || content));
  return stripped.slice(0, maxLength) || fallback;
};

const getSessionTitleForDisplay = (title: string | null | undefined): string => {
  return stripGoalCommandPrefixForDisplay(title ?? '').trim();
};

const isAssistantRailContentMessage = (message: CoworkMessage): boolean => (
  message.type === 'assistant'
  && !message.metadata?.isThinking
  && Boolean(message.content)
);

const getAssistantRailMessageId = (turn: ConversationTurn): string | null => {
  for (const item of turn.assistantItems) {
    if (item.type === 'assistant' && isAssistantRailContentMessage(item.message)) {
      return item.message.id;
    }
  }
  return null;
};

const buildRailItems = (
  turns: ConversationTurn[],
  messageOffsetById: Map<string, number>,
): RailItem[] => {
  const items: RailItem[] = [];

  for (let index = 0; index < turns.length; index += 1) {
    const turn = turns[index];
    let assistantContent = '';
    for (const item of turn.assistantItems) {
      if (item.type === 'assistant' && isAssistantRailContentMessage(item.message)) {
        assistantContent += item.message.content;
      }
    }

    const assistantMessageId = getAssistantRailMessageId(turn);
    const primaryMessageId = turn.userMessage?.id ?? assistantMessageId;
    if (!primaryMessageId) continue;

    const userContent = turn.userMessage?.content ?? '';
    items.push({
      key: `${turn.id}-turn`,
      messageId: primaryMessageId,
      turnIndex: index,
      absoluteIndex: messageOffsetById.get(primaryMessageId) ?? items.length,
      label: turn.userMessage ? getRailLabel(userContent, `Turn ${index + 1}`) : 'KoniKoni',
      summary: assistantContent
        ? getRailLabel(assistantContent, 'KoniKoni', COWORK_RAIL_TOOLTIP_PREVIEW_MAX_LENGTH)
        : '',
      contentLen: userContent.length + assistantContent.length,
      isUser: false,
      isLoaded: true,
    });
  }

  return items;
};

const buildLoadedRailTurnMap = (turns: ConversationTurn[]): Map<string, number> => {
  const map = new Map<string, number>();
  turns.forEach((turn, index) => {
    if (turn.userMessage) {
      map.set(turn.userMessage.id, index);
    }
    const assistantMessageId = getAssistantRailMessageId(turn);
    if (assistantMessageId) {
      map.set(assistantMessageId, index);
    }
  });
  return map;
};

const buildRailItemsFromIndex = (
  indexItems: CoworkMessageRailIndexItem[],
  loadedTurnByMessageId: Map<string, number>,
): RailItem[] => {
  const items: RailItem[] = [];
  let index = 0;

  while (index < indexItems.length) {
    const current = indexItems[index];

    if (current.type === 'user') {
      const assistantItems: CoworkMessageRailIndexItem[] = [];
      let nextIndex = index + 1;
      while (nextIndex < indexItems.length && indexItems[nextIndex].type === 'assistant') {
        assistantItems.push(indexItems[nextIndex]);
        nextIndex += 1;
      }

      const loadedAssistantTurnIndex = assistantItems
        .map(item => loadedTurnByMessageId.get(item.messageId))
        .find((turnIndex): turnIndex is number => turnIndex !== undefined);
      const loadedTurnIndex = loadedTurnByMessageId.get(current.messageId) ?? loadedAssistantTurnIndex ?? -1;
      items.push({
        key: [current.messageId, ...assistantItems.map(item => item.messageId)].join(':'),
        messageId: current.messageId,
        turnIndex: loadedTurnIndex,
        absoluteIndex: current.messageOffset,
        label: current.preview,
        summary: assistantItems.map(item => item.preview).join(' '),
        contentLen: current.contentLen + assistantItems.reduce((acc, item) => acc + item.contentLen, 0),
        isUser: false,
        isLoaded: loadedTurnIndex >= 0,
      });
      index = nextIndex;
      continue;
    }

    const loadedTurnIndex = loadedTurnByMessageId.get(current.messageId) ?? -1;
    items.push({
      key: current.messageId,
      messageId: current.messageId,
      turnIndex: loadedTurnIndex,
      absoluteIndex: current.messageOffset,
      label: 'KoniKoni',
      summary: current.preview,
      contentLen: current.contentLen,
      isUser: false,
      isLoaded: loadedTurnIndex >= 0,
    });
    index += 1;
  }

  return items;
};

const buildPlaceholderRailItems = (
  totalMessages: number,
  localItems: RailItem[],
): RailItem[] => {
  const count = Math.max(0, Math.floor(totalMessages));
  if (count <= localItems.length) return localItems;
  const estimatedTurnCount = Math.max(localItems.length, Math.ceil(count / 2));

  const localByRailIndex = new Map<number, RailItem>();
  localItems.forEach((item) => {
    localByRailIndex.set(Math.floor(item.absoluteIndex / 2), item);
  });

  return Array.from({ length: estimatedTurnCount }, (_, index) => {
    const localItem = localByRailIndex.get(index);
    if (localItem) {
      return localItem;
    }

    return {
      key: `placeholder-${index}`,
      messageId: null,
      turnIndex: -1,
      absoluteIndex: Math.min(Math.max(0, count - 1), index * 2),
      label: `Turn ${index + 1}`,
      summary: '',
      contentLen: 1,
      isUser: false,
      isLoaded: false,
      isPlaceholder: true,
    };
  });
};

const buildTurnToRailRange = (railItems: RailItem[]): { first: number; last: number }[] => {
  const rangeMap: { first: number; last: number }[] = [];
  for (let index = 0; index < railItems.length; index += 1) {
    const turnIndex = railItems[index].turnIndex;
    if (turnIndex < 0) continue;
    if (!rangeMap[turnIndex]) {
      rangeMap[turnIndex] = { first: index, last: index };
    } else {
      rangeMap[turnIndex].last = index;
    }
  }
  return rangeMap;
};

const prefersReducedMotion = (): boolean => (
  typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
);

const getRailNavigationDecision = (
  container: HTMLDivElement,
  targetElement: HTMLElement,
): RailNavigationDecision => {
  const containerRect = container.getBoundingClientRect();
  const targetRect = targetElement.getBoundingClientRect();
  const targetScrollTop = container.scrollTop + targetRect.top - containerRect.top;
  const distance = Math.abs(targetScrollTop - container.scrollTop);
  const threshold = Math.max(1, container.clientHeight) * RAIL_LONG_JUMP_VIEWPORT_MULTIPLIER;
  if (prefersReducedMotion()) {
    return {
      behavior: 'auto',
      distance,
      threshold,
      reason: 'reduced_motion',
    };
  }
  if (distance > threshold) {
    return {
      behavior: 'auto',
      distance,
      threshold,
      reason: 'long_distance',
    };
  }
  return {
    behavior: 'smooth',
    distance,
    threshold,
    reason: 'nearby',
  };
};

function normalizeExpandedConversationPreviewText(value: string): string {
  return formatAssistantDisplayText(value)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#>*_~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateExpandedConversationPreviewText(value: string, maxLength: number): string {
  const characters = Array.from(value);
  if (characters.length <= maxLength) return value;
  return `${characters.slice(0, maxLength).join('')}...`;
}

function getExpandedConversationPreview(messages: CoworkMessage[]): ExpandedConversationPreview | null {
  const items: ExpandedConversationPreviewItem[] = [];

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.type !== 'user' && message.type !== 'assistant') continue;
    if (message.metadata?.isThinking) continue;

    const content = message.type === 'user'
      ? parseUserMessageForDisplay(message.content || '')
      : localizeEngineFallbackAssistantText(formatAssistantDisplayText(message.content));
    const text = normalizeExpandedConversationPreviewText(content);
    if (!text) continue;

    items.push({
      id: message.id,
      role: message.type,
      content,
      summary: truncateExpandedConversationPreviewText(text, EXPANDED_CONVERSATION_PREVIEW_ITEM_MAX_LENGTH),
    });

    if (items.length >= EXPANDED_CONVERSATION_PREVIEW_ITEM_LIMIT) break;
  }

  if (items.length === 0) return null;

  const orderedItems = items.reverse();
  const latestItem = orderedItems[orderedItems.length - 1];

  return {
    latest: {
      ...latestItem,
      summary: truncateExpandedConversationPreviewText(
        latestItem.summary,
        EXPANDED_CONVERSATION_PREVIEW_COLLAPSED_MAX_LENGTH,
      ),
    },
    items: orderedItems,
  };
}

function normalizeBrowserPreviewUrlForMatch(value: string): string {
  try {
    const url = new URL(value);
    url.hash = '';
    return url.toString();
  } catch {
    return value;
  }
}

function isSameBrowserPreviewUrl(value: string, previewUrl: string): boolean {
  if (!value || !previewUrl) return false;
  return normalizeBrowserPreviewUrlForMatch(value) === normalizeBrowserPreviewUrlForMatch(previewUrl);
}

type SelectedAssistantTextRange = {
  text: string;
  sourceMessageId: string;
  rect: DOMRect;
};
const SELECTED_TEXT_ERROR_I18N_KEYS: Record<CoworkSelectedTextValidationError, string> = {
  empty: 'coworkSelectedTextInvalid',
  invalid: 'coworkSelectedTextInvalid',
  too_long: 'coworkSelectedTextTooLong',
  too_many: 'coworkSelectedTextTooMany',
  total_too_long: 'coworkSelectedTextTotalTooLong',
  duplicate: 'coworkSelectedTextDuplicate',
};

const showToast = (message: string): void => {
  window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
};

const sanitizeExportFileName = (value: string): string => {
  const sanitized = value.replace(INVALID_FILE_NAME_PATTERN, ' ').replace(/\s+/g, ' ').trim();
  return sanitized || 'cowork-session';
};

const formatExportTimestamp = (value: Date): string => {
  const pad = (num: number): string => String(num).padStart(2, '0');
  return `${value.getFullYear()}${pad(value.getMonth() + 1)}${pad(value.getDate())}-${pad(value.getHours())}${pad(value.getMinutes())}${pad(value.getSeconds())}`;
};

const logDetailDiagnostic = (message: string): void => {
  console.log(`[CoworkSessionDetail] ${message}`);
  window.electron?.log?.fromRenderer?.('info', 'CoworkSessionDetail', message);
};

const logRailNavigationDiagnostic = (message: string): void => {
  console.debug(`[CoworkSessionDetail] ${message}`);
  window.electron?.log?.fromRenderer?.('debug', 'CoworkSessionDetail', message);
};

const logAutoScrollDiagnostic = (message: string): void => {
  console.debug(`[CoworkSessionDetail] ${message}`);
  window.electron?.log?.fromRenderer?.('debug', 'CoworkSessionDetail', message);
};

const logSelectedTextDiagnostic = (message: string): void => {
  console.debug(`[CoworkSessionDetail] ${message}`);
  window.electron?.log?.fromRenderer?.('debug', 'CoworkSessionDetail', message);
};

const getSelectionAnchorRect = (range: Range): DOMRect => {
  const lineRects = Array.from(range.getClientRects())
    .filter(rect => rect.width > 0 && rect.height > 0);
  return lineRects[0] ?? range.getBoundingClientRect();
};

const isWheelHandledByNestedScroller = (
  target: EventTarget | null,
  conversationContainer: HTMLElement,
  deltaY: number,
): boolean => {
  let element = target instanceof HTMLElement ? target : null;
  while (element && element !== conversationContainer) {
    const style = window.getComputedStyle(element);
    const hasScrollableOverflow = style.overflowY === 'auto' || style.overflowY === 'scroll';
    if (hasScrollableOverflow && element.scrollHeight > element.clientHeight) {
      if (style.overscrollBehaviorY === 'contain' || style.overscrollBehaviorY === 'none') {
        return true;
      }
      if (canScrollElementInWheelDirection(
        element.scrollTop,
        element.scrollHeight,
        element.clientHeight,
        deltaY,
      )) {
        return true;
      }
    }
    element = element.parentElement;
  }
  return false;
};

const getSelectedAssistantTextRange = (): SelectedAssistantTextRange | null => {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null;
  }
  const range = selection.getRangeAt(0);
  const startElement = range.startContainer.parentElement;
  const endElement = range.endContainer.parentElement;
  const startMessage = startElement?.closest<HTMLElement>('[data-cowork-assistant-message-id]');
  const endMessage = endElement?.closest<HTMLElement>('[data-cowork-assistant-message-id]');
  const sourceMessageId = startMessage?.dataset.coworkAssistantMessageId;
  const text = selection.toString().trim();
  if (!sourceMessageId || startMessage !== endMessage || !text) {
    return null;
  }
  return {
    text,
    sourceMessageId,
    rect: getSelectionAnchorRect(range),
  };
};

const getSelectedTextActionLeft = (rect: DOMRect, container: HTMLDivElement): number => {
  const containerRect = container.getBoundingClientRect();
  const selectionCenterX = rect.left - containerRect.left + rect.width / 2;
  const availableHalfWidth = Math.max(0, (container.clientWidth - 16) / 2);
  const actionHalfWidth = Math.min(
    SELECTED_TEXT_ACTION_HALF_WIDTH,
    availableHalfWidth,
  );
  return Math.min(
    container.clientWidth - actionHalfWidth,
    Math.max(actionHalfWidth, selectionCenterX),
  );
};

const getSelectedTextActionTop = (
  rect: DOMRect,
  container: HTMLDivElement,
): number => {
  const containerRect = container.getBoundingClientRect();
  const rawTop = container.scrollTop + rect.top - containerRect.top - 42;
  const minTop = container.scrollTop + 8;
  const maxTop = container.scrollTop + container.clientHeight - 48;
  return Math.min(maxTop, Math.max(minTop, rawTop));
};

type CaptureRect = { x: number; y: number; width: number; height: number };

const MAX_EXPORT_CANVAS_HEIGHT = 32760;
const MAX_EXPORT_SEGMENTS = 240;

const waitForNextFrame = (): Promise<void> =>
  new Promise((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });

const loadImageFromBase64 = (pngBase64: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode captured image'));
    img.src = `data:image/png;base64,${pngBase64}`;
  });

const domRectToCaptureRect = (rect: DOMRect): CaptureRect => ({
  x: Math.max(0, Math.round(rect.x)),
  y: Math.max(0, Math.round(rect.y)),
  width: Math.max(0, Math.round(rect.width)),
  height: Math.max(0, Math.round(rect.height)),
});

/** Format a date as "YYYY骞碝M鏈圖D鏃? for the export header. */
const formatExportDate = (ts: number): string => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Draw a rounded-rectangle path (for card clipping / filling). */
const roundRectPath = (
  ctx: CanvasRenderingContext2D,
  x: number, y: number, w: number, h: number, r: number,
) => {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
};

/**
 * Compose a final export canvas with a rounded-card layout:
 *   outer background 鈫?rounded card 鈫?header (title + date) 鈫?content 鈫?footer (logo + tagline)
 */
const composeExportCanvas = async (
  contentCanvas: HTMLCanvasElement,
  title: string,
  createdAt: number,
): Promise<HTMLCanvasElement> => {
  const isDark = document.documentElement.classList.contains('dark');
  const dpr = window.devicePixelRatio || 1;
  const fontStack = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", sans-serif';

  const contentW = contentCanvas.width;   // CSS px
  const contentH = contentCanvas.height;  // CSS px

  // 鈹€鈹€ Layout constants (CSS px) 鈹€鈹€
  const outerPadX = 24;          // horizontal breathing room around card
  const outerPadTop = 28;        // top breathing room
  const outerPadBottom = 28;     // bottom breathing room
  const cardRadius = 16;         // card corner radius
  const cardInnerPadX = 28;      // text indent inside card
  const headerHeight = 80;       // header area inside card
  const footerHeight = 80;       // footer area inside card
  const dividerThick = 1;
  const logoCssSize = 34;

  // 鈹€鈹€ Colors 鈹€鈹€
  const outerBg = isDark ? '#111111' : '#f0f0f0';
  const cardBg = isDark ? '#1e1e1e' : '#ffffff';
  const cardShadowColor = isDark ? 'rgba(0,0,0,0.5)' : 'rgba(0,0,0,0.08)';
  const titleColor = isDark ? '#eeeeee' : '#1a1a1a';
  const dateColor = isDark ? '#888888' : '#999999';
  const dividerColor = isDark ? '#2a2a2a' : '#ebebeb';
  const brandColor = isDark ? '#e0e0e0' : '#1a1a1a';
  const subtitleColor = isDark ? '#888888' : '#888888';

  // 鈹€鈹€ Compute dimensions 鈹€鈹€
  const cardW = contentW;
  const cardH = headerHeight + dividerThick + contentH + dividerThick + footerHeight;
  const totalW = cardW + outerPadX * 2;
  const totalH = cardH + outerPadTop + outerPadBottom;

  const final = document.createElement('canvas');
  final.width = Math.round(totalW * dpr);
  final.height = Math.round(totalH * dpr);
  const ctx = final.getContext('2d');
  if (!ctx) throw new Error('Canvas context unavailable');
  ctx.scale(dpr, dpr);

  // 鈹€鈹€ Outer background 鈹€鈹€
  ctx.fillStyle = outerBg;
  ctx.fillRect(0, 0, totalW, totalH);

  // 鈹€鈹€ Card shadow 鈹€鈹€
  ctx.save();
  ctx.shadowColor = cardShadowColor;
  ctx.shadowBlur = 24;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 4;
  ctx.fillStyle = cardBg;
  roundRectPath(ctx, outerPadX, outerPadTop, cardW, cardH, cardRadius);
  ctx.fill();
  ctx.restore();

  // 鈹€鈹€ Clip to card bounds so content doesn't bleed past rounded corners 鈹€鈹€
  ctx.save();
  roundRectPath(ctx, outerPadX, outerPadTop, cardW, cardH, cardRadius);
  ctx.clip();

  // card-local origin helpers
  const cx = outerPadX;           // card left
  const cy = outerPadTop;         // card top

  // 鈹€鈹€ Header 鈹€鈹€
  const titleFontSize = 17;
  const dateFontSize = 12;
  ctx.textBaseline = 'middle';

  // Title
  ctx.fillStyle = titleColor;
  ctx.font = `600 ${titleFontSize}px ${fontStack}`;
  const maxTitleW = cardW - cardInnerPadX * 2;
  let displayTitle = title || 'Cowork Session';
  if (ctx.measureText(displayTitle).width > maxTitleW) {
    while (displayTitle.length > 1 && ctx.measureText(`${displayTitle}...`).width > maxTitleW) {
      displayTitle = displayTitle.slice(0, -1);
    }
    displayTitle += '...';
  }
  const headerCenterY = cy + headerHeight / 2;
  ctx.fillText(displayTitle, cx + cardInnerPadX, headerCenterY - dateFontSize / 2 - 3);

  // Date
  ctx.fillStyle = dateColor;
  ctx.font = `400 ${dateFontSize}px ${fontStack}`;
  ctx.fillText(formatExportDate(createdAt), cx + cardInnerPadX, headerCenterY + titleFontSize / 2 + 3);

  // 鈹€鈹€ Top divider 鈹€鈹€
  ctx.fillStyle = dividerColor;
  ctx.fillRect(cx + cardInnerPadX, cy + headerHeight, cardW - cardInnerPadX * 2, dividerThick);

  // 鈹€鈹€ Content 鈹€鈹€
  const contentY = cy + headerHeight + dividerThick;
  ctx.drawImage(contentCanvas, cx, contentY, contentW, contentH);

  // 鈹€鈹€ Bottom divider 鈹€鈹€
  const bottomDivY = contentY + contentH;
  ctx.fillStyle = dividerColor;
  ctx.fillRect(cx + cardInnerPadX, bottomDivY, cardW - cardInnerPadX * 2, dividerThick);

  // 鈹€鈹€ Footer 鈹€鈹€
  const footerTop = bottomDivY + dividerThick;
  const footerCenterY = footerTop + footerHeight / 2;

  // Load logo
  const logoImg = await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load logo'));
    img.src = 'logo.png';
  });

  // Logo with rounded clipping
  const logoX = cx + cardInnerPadX;
  const logoY = footerCenterY - logoCssSize / 2;
  const logoRadius = 8;
  ctx.save();
  roundRectPath(ctx, logoX, logoY, logoCssSize, logoCssSize, logoRadius);
  ctx.clip();
  ctx.drawImage(logoImg, logoX, logoY, logoCssSize, logoCssSize);
  ctx.restore();

  // Re-clip to card (previous clip was consumed by logo)
  ctx.save();
  roundRectPath(ctx, outerPadX, outerPadTop, cardW, cardH, cardRadius);
  ctx.clip();

  // Brand text
  const textX = logoX + logoCssSize + 12;
  const brandFontSize = 13;
  const taglineFontSize = 11;

  ctx.fillStyle = brandColor;
  ctx.font = `600 ${brandFontSize}px ${fontStack}`;
  ctx.fillText(i18nService.t('coworkExportBrandTitle'), textX, footerCenterY - taglineFontSize / 2 - 2);

  ctx.fillStyle = subtitleColor;
  ctx.font = `400 ${taglineFontSize}px ${fontStack}`;
  ctx.fillText(i18nService.t('coworkExportBrandSubtitle'), textX, footerCenterY + brandFontSize / 2 + 3);

  ctx.restore(); // card clip

  return final;
};

const ArtifactPanelIcon: React.FC<React.SVGProps<SVGSVGElement> & { open?: boolean }> = ({ open, ...props }) => {
  const dividerX = open ? 10.5 : 12.5;
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="1.5" y="2" width="13" height="12" rx="2" />
      <line x1={dividerX} y1="2" x2={dividerX} y2="14" />
    </svg>
  );
};

const PanelExpandIcon: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
    <path d="M10 3h3v3" />
    <path d="M6 13H3v-3" />
    <path d="M9 7l4-4" />
    <path d="M7 9l-4 4" />
  </svg>
);

const PanelRestoreIcon: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
    <path d="M13.25 2.75l-4 4" />
    <path d="M9.25 3.75v3h3" />
    <path d="M2.75 13.25l4-4" />
    <path d="M3.75 9.25h3v3" />
  </svg>
);

const PromptInputCollapseIcon: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" {...props}>
    <path d="M4.5 6.25L8 9.75l3.5-3.5" />
  </svg>
);

const PromptInputExpandIcon: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" {...props}>
    <path d="M4.5 9.75L8 6.25l3.5 3.5" />
  </svg>
);

const ArtifactTabCloseIcon: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" {...props}>
    <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
  </svg>
);

const ArtifactTabPlusIcon: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" {...props}>
    <path d="M8 3.5v9M3.5 8h9" />
  </svg>
);

const artifactTabCloseButtonClassName =
  'mr-1 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full text-transparent transition-colors group-hover:bg-muted group-hover:text-background hover:!bg-foreground hover:!text-background';

const ArtifactBrowserTabIcon: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" {...props}>
    <circle cx="8" cy="8" r="6" />
    <ellipse cx="8" cy="8" rx="2.5" ry="6" />
    <path d="M2 8h12" />
  </svg>
);

class ArtifactPanelErrorBoundary extends React.Component<
  { children: React.ReactNode; onClose: () => void },
  { hasError: boolean; error: Error | null }
> {
  constructor(props: { children: React.ReactNode; onClose: () => void }) {
    super(props);
    this.state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }
  componentDidCatch(error: Error) {
    console.error('[ArtifactPanel] render error:', error);
  }
  render() {
    if (this.state.hasError) {
      return (
        <aside className="w-[420px] shrink-0 border-l border-border bg-background flex flex-col h-full items-center justify-center p-4">
          <p className="text-sm text-red-500 mb-2">Artifact panel error</p>
          <pre className="text-xs text-muted whitespace-pre-wrap max-w-full overflow-auto mb-3">
            {this.state.error?.message}
          </pre>
          <button
            onClick={() => { this.setState({ hasError: false, error: null }); this.props.onClose(); }}
            className="px-3 py-1.5 text-xs rounded-lg bg-surface hover:bg-surface-hover text-foreground"
          >
            Close
          </button>
        </aside>
      );
    }
    return this.props.children;
  }
}

// 鈹€鈹€ Path resolution utilities (used by resolveLocalFilePath) 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€

const safeDecodeURIComponent = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const stripHashAndQuery = (value: string): string => value.split('#')[0].split('?')[0];

const stripFileProtocol = (value: string): string => {
  let cleaned = value.replace(/^file:\/\//i, '');
  if (/^\/[A-Za-z]:/.test(cleaned)) {
    cleaned = cleaned.slice(1);
  }
  return cleaned;
};

const hasScheme = (value: string): boolean => /^[a-z][a-z0-9+.-]*:/i.test(value);

const isAbsolutePath = (value: string): boolean => (
  value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)
);

const isRelativePath = (value: string): boolean => !isAbsolutePath(value) && !hasScheme(value);

const parseRootRelativePath = (value: string): string | null => {
  const trimmed = value.trim();
  if (!/^file:\/\//i.test(trimmed)) return null;
  const separatorIndex = trimmed.indexOf('::');
  if (separatorIndex < 0) return null;

  const rootPart = trimmed.slice(0, separatorIndex);
  const relativePart = trimmed.slice(separatorIndex + 2);
  if (!relativePart.trim()) return null;

  const rootPath = safeDecodeURIComponent(stripFileProtocol(stripHashAndQuery(rootPart)));
  const relativePath = safeDecodeURIComponent(stripHashAndQuery(relativePart));
  if (!rootPath || !relativePath) return null;

  const normalizedRoot = rootPath.replace(/[\\/]+$/, '');
  const normalizedRelative = relativePath.replace(/^[\\/]+/, '');
  if (!normalizedRelative) return null;

  return `${normalizedRoot}/${normalizedRelative}`;
};

const normalizeLocalPath = (
  value: string
): { path: string; isRelative: boolean; isAbsolute: boolean } | null => {
  const trimmed = value.trim();
  if (!trimmed) return null;

  const fileScheme = /^file:\/\//i.test(trimmed);
  const schemePresent = hasScheme(trimmed);
  if (schemePresent && !fileScheme && !isAbsolutePath(trimmed)) return null;

  let raw = trimmed;
  if (fileScheme) {
    raw = stripFileProtocol(raw);
  }
  raw = stripHashAndQuery(raw);
  const decoded = safeDecodeURIComponent(raw);
  const path = decoded || raw;
  if (!path) return null;

  const isAbsolute = isAbsolutePath(path);
  const isRelative = isRelativePath(path);
  return { path, isRelative, isAbsolute };
};

const toAbsolutePathFromCwd = (filePath: string, cwd: string): string => {
  if (isAbsolutePath(filePath)) {
    return filePath;
  }
  return `${cwd.replace(/\/$/, '')}/${filePath.replace(/^\.\//, '')}`;
};

const EMPTY_ARTIFACTS: Artifact[] = [];
const EMPTY_PREVIEW_TABS: ArtifactPreviewTab[] = [];
const ARTIFACT_FILE_LOAD_RETRY_DELAY_MS = 1_000;
const ARTIFACT_FILE_LOAD_RETRY_LIMIT = 5;
const POST_PARENT_SUBAGENT_REFRESH_DELAYS_MS = [500, 2_000, 5_000] as const;

// 内置浏览器支持多标签页：每个标签页各自保留地址、URL、本地服务上下文与 HTML 预览会话，
// 面板侧那份单例状态始终是"当前激活标签页"的镜像。
type CoworkBrowserTabSnapshot = {
  address: string;
  url: string;
  title: string;
  localServiceContext: BrowserLocalServiceContext | null;
  htmlPreviewArtifactId: string | null;
  htmlPreviewSessionId: string | null;
  htmlPreviewUrl: string | null;
};

type CoworkBrowserTab = {
  id: string;
  snapshot: CoworkBrowserTabSnapshot;
};

const createEmptyBrowserTabSnapshot = (): CoworkBrowserTabSnapshot => ({
  address: '',
  url: '',
  title: '',
  localServiceContext: null,
  htmlPreviewArtifactId: null,
  htmlPreviewSessionId: null,
  htmlPreviewUrl: null,
});

let browserTabSequence = 0;
const createBrowserTabId = (): string => {
  browserTabSequence += 1;
  return `browser-tab-${browserTabSequence}`;
};

const CoworkSessionDetail: React.FC<CoworkSessionDetailProps> = ({
  onManageSkills,
  onManageKits,
  onContinue,
  onStop,
  isSidebarCollapsed,
  onToggleSidebar,
  onNewChat,
  updateBadge,
  enginePreparing = false,
}) => {
  const handleAutoHideScrollbar = useAutoHideScrollbar();
  const dispatch = useDispatch();
  const isMac = window.electron?.platform === 'darwin';
  const isWindows = window.electron?.platform === 'win32';
  const currentSession = useSelector(selectCurrentSession);
  const isStreaming = useSelector(selectIsStreaming);
  const isPostpaid = useSelector(selectIsPostpaidEnterpriseAccount);
  const currentActivity = useSelector(selectCurrentActivity);
  const currentActivityTimeline = useSelector(selectCurrentActivityTimeline);
  // 「需要用户确认」的三类系统交互（提问 / 执行权限 / 计划确认）统一内联在
  // 输入框槽位（见下面的 Input Area）：待答期间输入框本体让位，答完卡片消失。
  // 挂起权限按 toolName 分流 —— 提问类走 CoworkQuestionWizard，其余（Bash 审批
  // 那类）走 CoworkPermissionCard。
  const pendingPermission = useSelector(selectFirstCurrentSessionPendingPermission);
  const questionPermission =
    pendingPermission?.toolName === ASK_USER_QUESTION_TOOL_NAME ? pendingPermission : null;
  const inlinePermission = questionPermission ? null : pendingPermission;
  const [subagents, setSubagents] = useState<SubagentSessionSummary[]>([]);
  const [subagentsLoading, setSubagentsLoading] = useState(false);
  const [selectedSubagent, setSelectedSubagent] = useState<SubagentSessionSummary | null>(null);
  const previousParentSessionStatusRef = useRef(currentSession?.status);
  const remoteManaged = useSelector(selectRemoteManaged);
  const lastMessageContent = useSelector(selectLastMessageContent);
  const messagesLength = useSelector(selectCurrentMessagesLength);
  const agents = useSelector((state: RootState) => state.agent.agents);
  const sessionAgent = currentSession?.agentId ? agents.find(a => a.id === currentSession.agentId) : undefined;
  // 回复区头部行：数字员工会话显示员工名+头像，主 agent 显示侧边栏同名（未改名时「主 Agent」）+主头像。
  // agents 未加载完成时短暂落到默认名，加载完成后随 redux 更新自动纠正。
  const assistantHeaderAgent: AgentSelectorOption = sessionAgent
    ?? { id: AgentId.Main, name: '', icon: '', enabled: true };
  const coworkConfig = useSelector(selectCoworkConfig);
  // 回显规则与首页一致（口径见 CoworkView.tsx 首页工作目录注释，2026-11-19 用户拍板）：
  //  - 本会话历史选中的目录(cwd)最高优先，回切对话能闭环回显之前选的文件；
  //  - 没有 cwd 的会话：数字员工带出该 agent 配的默认文件夹(workingDirectory)，
  //    空时用全局默认目录(cowork_config.workingDirectory)兜底；
  //  - 主 agent **不读** agents.working_directory，一律全局默认目录。
  //    ⚠️ 2026-11-27 测试机现场：主 agent 那行存着旧首页逻辑留下的 D:\app，
  //    这里照旧回退到它 ⇒ cwd 为空的主 agent 会话回显成 D:\app。
  const sessionCwd = currentSession?.cwd?.trim() || '';
  const isMainAgentSession = isDefaultAgentId(currentSession?.agentId);
  const agentWorkingDirectoryFallback = (
    isMainAgentSession ? '' : (sessionAgent?.workingDirectory?.trim() || '')
  ) || coworkConfig.workingDirectory || '';
  const sessionWorkingDirectory = sessionCwd || agentWorkingDirectoryFallback;
  // 用户在会话内新选的文件夹：本地覆盖态保证即时回显，同时落库以便闭环。
  const [pickedWorkingDirectory, setPickedWorkingDirectory] = useState<string | null>(null);
  useEffect(() => {
    setPickedWorkingDirectory(null);
  }, [currentSession?.id]);
  const effectiveWorkingDirectory = pickedWorkingDirectory ?? sessionWorkingDirectory;
  const handleSessionWorkingDirectoryChange = useCallback(
    (dir: string) => {
      console.warn('[CoworkSessionDetail] workingDirectory changed', {
        dir,
        agentId: currentSession?.agentId ?? null,
      });
      setPickedWorkingDirectory(dir);
      const rawAgentId = currentSession?.agentId;
      const agentId = rawAgentId?.trim() || AgentId.Main;
      const sessionId = currentSession?.id;
      if (agentId === AgentId.Main) {
        // 主 agent：会话内改文件夹只落在当前会话本身（回切/继续都读会话 cwd），
        // 不回写 agent 的默认工作目录，避免设置面板的默认被会话改动覆盖。
        if (sessionId) {
          void coworkService.updateSessionCwd(sessionId, dir);
        }
      } else if (agentId) {
        // 数字员工保持原行为：写回各自库里的 working_directory。
        void agentService.updateAgent(agentId, { workingDirectory: dir });
      }
    },
    [currentSession?.agentId, currentSession?.id],
  );

  const skills = useSelector((state: RootState) => state.skill.skills);
  const activeSkillIds = useSelector((state: RootState) => state.skill.activeSkillIds);
  const activeKitIds = useSelector((state: RootState) => state.kit.activeKitIds);
  const installedKits = useSelector((state: RootState) => state.kit.installedKits);
  const marketplaceKits = useSelector((state: RootState) => state.kit.marketplaceKits);
  const selectedDraftSnippets = useSelector(
    (state: RootState) =>
      currentSession?.id ? state.cowork.draftSelectedTextSnippets[currentSession.id] ?? [] : [],
    shallowEqual,
  );
  const contextUsage = useSelector((state: RootState) =>
    currentSession?.id ? state.cowork.contextUsageBySessionId[currentSession.id] : undefined
  );
  const draftCollaborationMode = useSelector((state: RootState) =>
    currentSession?.id
      ? state.cowork.draftCollaborationModes[currentSession.id] || CoworkCollaborationMode.Default
      : CoworkCollaborationMode.Default
  );
  const planConfirmation = useSelector((state: RootState) =>
    currentSession?.id ? state.cowork.planConfirmations[currentSession.id] : undefined
  );
  const btwThread = useSelector((state: RootState) =>
    currentSession?.id ? state.cowork.btwThreadsBySessionId[currentSession.id] : undefined
  );
  const queuedSteerCount = useSelector((state: RootState) => {
    if (!currentSession?.id) return 0;
    return (
      (state.cowork.pendingSteers[currentSession.id]?.length ?? 0)
      + (state.cowork.rejectedSteers[currentSession.id]?.length ?? 0)
    );
  });
  const messageRailIndex = useSelector(
    (state: RootState) =>
      currentSession?.id ? state.cowork.messageRailIndexBySessionId[currentSession.id] ?? [] : [],
    shallowEqual,
  );
  const isContextCompacting = useSelector((state: RootState) =>
    currentSession?.id ? state.cowork.compactingSessionIds.includes(currentSession.id) : false
  );
  const isContextMaintenance = useSelector((state: RootState) =>
    currentSession?.id ? state.cowork.contextMaintenanceSessionIds.includes(currentSession.id) : false
  );
  // 「压缩后占用仍偏高 → 建议开新任务」卡片。判定与去重都在 coworkService 里，
  // 这里只读结果（切到新任务后 id 变了，卡片自然消失）。
  const sessionHandoff = useSelector((state: RootState) =>
    currentSession?.id ? state.cowork.sessionHandoffBySessionId[currentSession.id] : undefined
  );
  const isContextBusy = isContextCompacting || isContextMaintenance;
  const hasRunningSubagents = subagents.some(subagent => subagent.status === 'running');
  // OpenClaw can complete the parent session after sessions_yield while a
  // delegated subagent is still working. Keep the UI active until that child
  // reaches a terminal state, without changing the persisted parent status.
  const isSessionBusy = isStreaming || isContextMaintenance || hasRunningSubagents;
  /**
   * 这一轮的失败**正在被重跑**（定时任务的同模型自动重试 / 用户手点重跑）。
   *
   * 定时任务超时失败后主进程会同模型重跑（onRunTimeoutFailure，最多 3 次），
   * 用户也可以手点重跑 —— 两种都会让引擎随即广播新一轮的 cron started，会话
   * 回到「执行中」，可活动时间线还停在上一条 Failed 上（定时任务的轮次不走
   * cowork 的活动事件通道，coworkSlice 的 setActivity 又有「上一轮已终态」守
   * 卫）。不认这个窗口，用户看到的就是「明明在加载、底下却写着任务执行失败」，
   * 以为又挂了一次（2026-10-13 用户实证）。
   *
   * 两个判据都由权威来源给出，不靠猜：
   *   - 会话 running：引擎 cron started 事件推来的状态（openclawRuntimeAdapter 的
   *     markCronSessionRunning），不是「看起来像在跑」；
   *   - 活动时间线末条是 Failed：本会话最近一次的终态。
   * 重试跑完（成功或再失败）会话都会离开 running，这条自然失效；成功后正文落下来，
   * 失败行本来就由 RuntimeActivityTimeline 的 hasAssistantOutput 收掉。
   */
  const isTurnRetrying = currentSession?.status === CoworkSessionStatusValue.Running
    && currentActivityTimeline[currentActivityTimeline.length - 1]?.stage === CoworkActivityStage.Failed;
  const detailRootRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const promptInputRef = useRef<CoworkPromptInputRef>(null);
  const compactConfirmRef = useRef<HTMLDivElement>(null);
  const [shouldAutoScroll, setShouldAutoScroll] = useState(true);
  const [showConversationScrollFade, setShowConversationScrollFade] = useState(false);
  const shouldAutoScrollRef = useRef(true);
  const userDetachedFromBottomRef = useRef(false);
  const [isLoadingMoreMessages, setIsLoadingMoreMessages] = useState(false);
  const [showCompactConfirm, setShowCompactConfirm] = useState(false);
  /** 「开启新任务」正在创建中：两个按钮一起禁用，避免连点造出两个新任务。 */
  const [isSessionHandoffBusy, setIsSessionHandoffBusy] = useState(false);
  const [selectedTextAction, setSelectedTextAction] = useState<{
    text: string;
    sourceMessageId: string;
    left: number;
    top: number;
  } | null>(null);
  const isLoadingMoreMessagesRef = useRef(false);
  /** 尾部补页的防重入闸（与 isLoadingMoreMessagesRef 对称，见 loadNewerMessages）。 */
  const isLoadingNewerMessagesRef = useRef(false);
  const prevScrollHeightRef = useRef<number | null>(null);
  const scrollToBottomIntentRef = useRef(false);
  const scrollToBottomSettleTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  /**
   * 贴底 effect 的空转闸签名（`${sessionId}:${scrollHeight}`）：
   * 上一次贴底写入时的会话与内容高度。已贴底且签名未变时跳过重复写
   * scrollTop 与探针落盘（2026-11-19 线上流式收尾卡住时空转 60-80ms/次的修复）。
   */
  const lastForceBottomSignatureRef = useRef<string | null>(null);
  const suppressSelectedTextActionUntilRef = useRef(0);
  const clearScrollToBottomSettleTimers = useCallback(() => {
    scrollToBottomSettleTimersRef.current.forEach(timer => clearTimeout(timer));
    scrollToBottomSettleTimersRef.current = [];
  }, []);

  // 系统交互卡片的回执。
  const respondToPendingInteraction = useCallback(async (
    requestId: string,
    result: CoworkPermissionResult,
  ) => coworkService.respondToPermission(requestId, result), []);

  const sessionIdForQuestionStop = currentSession?.id;

  const handleQuestionPermissionResponse = useCallback(
    async (result: CoworkPermissionResult) => {
      if (!questionPermission) return false;
      const responded = await respondToPendingInteraction(questionPermission.requestId, result);
      // 关闭提问卡片 = 用户不想回答 = 本轮到此为止。
      //
      // 引擎侧已经这么认了：ask_user 的 cancelled 分支带 terminate（见
      // scripts/patches/v2026.8.1/openclaw-ask-user-cancel-ends-turn.patch），模型
      // 不会再自己拍板把活干完。但那条路径仍放模型说一句收尾，界面上的活动占位也要
      // 等 run 结束事件才落——用户看到的是「卡片没了、任务还挂着」。这里补一刀
      // stopSession，把「关闭卡片」变成字面意义的立即中止，顺带把「正在处理工具结果」
      // 那类占位收干净（stopSession 会落 Completed 活动并置会话为 idle）。
      //
      // 只对提问卡片做：权限卡片的 deny 是「这一次操作别做」，模型换个方式继续即可，
      // 停掉整轮是另一回事。
      if (
        responded
        && sessionIdForQuestionStop
        && result.behavior === 'deny'
      ) {
        await coworkService.stopSession(sessionIdForQuestionStop);
      }
      return responded;
    },
    [questionPermission, respondToPendingInteraction, sessionIdForQuestionStop],
  );

  const handleInlinePermissionResponse = useCallback(
    async (result: CoworkPermissionResult) => (
      inlinePermission
        ? respondToPendingInteraction(inlinePermission.requestId, result)
        : false
    ),
    [inlinePermission, respondToPendingInteraction],
  );

  const updateShouldAutoScroll = useCallback((enabled: boolean) => {
    shouldAutoScrollRef.current = enabled;
    setShouldAutoScroll((current) => (current === enabled ? current : enabled));
  }, []);

  const detachAutoScrollForUserIntent = useCallback((source: AutoScrollDetachSource) => {
    const hadScrollToBottomIntent = scrollToBottomIntentRef.current;
    if (userDetachedFromBottomRef.current && !hadScrollToBottomIntent) return;

    userDetachedFromBottomRef.current = true;
    scrollToBottomIntentRef.current = false;
    clearScrollToBottomSettleTimers();
    updateShouldAutoScroll(false);

    const container = scrollContainerRef.current;
    const distanceToBottom = container
      ? Math.max(0, Math.round(container.scrollHeight - container.scrollTop - container.clientHeight))
      : -1;
    logAutoScrollDiagnostic(
      `Auto-scroll detached by user input; session=${currentSession?.id ?? 'unknown'}; source=${source}; distanceToBottom=${distanceToBottom}; cancelledScrollToBottom=${hadScrollToBottomIntent}.`,
    );
  }, [clearScrollToBottomSettleTimers, currentSession?.id, updateShouldAutoScroll]);

  const closeSelectedTextAction = useCallback((options: {
    clearSelection?: boolean;
    suppressNextMouseUp?: boolean;
  } = {}) => {
    if (options.suppressNextMouseUp) {
      suppressSelectedTextActionUntilRef.current = Date.now() + SELECTED_TEXT_ACTION_SUPPRESS_MS;
    }
    if (options.clearSelection) {
      window.getSelection()?.removeAllRanges();
    }
    setSelectedTextAction(null);
  }, []);

  const syncSelectedTextActionPosition = useCallback((options: {
    closeWhenMissing?: boolean;
  } = {}) => {
    const selectedRange = getSelectedAssistantTextRange();
    if (!selectedRange) {
      if (options.closeWhenMissing) {
        closeSelectedTextAction();
      }
      return;
    }
    const container = scrollContainerRef.current;
    if (!container) {
      closeSelectedTextAction();
      return;
    }
    setSelectedTextAction({
      text: selectedRange.text,
      sourceMessageId: selectedRange.sourceMessageId,
      left: getSelectedTextActionLeft(selectedRange.rect, container),
      top: getSelectedTextActionTop(selectedRange.rect, container),
    });
  }, [closeSelectedTextAction]);

  // Clear lazy-render height cache when session changes
  const sessionId = currentSession?.id;
  const handleGoalCommand = useCallback((command: string) => {
    if (!currentSession?.id) return Promise.resolve(false);
    const goalAction = command.split(/\s+/, 2)[1] ?? 'unknown';
    console.debug(`[CoworkGoal] dispatching goal command action=${goalAction} for session ${currentSession.id}.`);
    return coworkService.runGoalCommand({
      sessionId: currentSession.id,
      command,
    }).catch((error) => {
      console.warn(`[CoworkGoal] goal command action=${goalAction} failed for session ${currentSession.id}.`, error);
      return false;
    }).finally(() => {
      if (currentSession.id) {
        void coworkService.refreshContextUsage(currentSession.id, { notifyCompaction: false });
      }
    });
  }, [currentSession?.id]);
  const latestProposedPlan = useMemo(
    () => currentSession ? findLatestProposedPlan(currentSession.messages) : null,
    [currentSession],
  );
  const confirmExecutionSkillPrompt = useMemo(() => {
    const kitSkillIds = activeKitIds.flatMap(kitId => getInstalledKitSkillIds(installedKits[kitId]));
    const allSkillIds = [...new Set([...activeSkillIds, ...kitSkillIds])];
    const activeSkills = allSkillIds
      .map(id => skills.find(skill => skill.skillKey === id))
      .filter((skill): skill is NonNullable<typeof skill> => skill !== undefined);
    return [
      buildSelectedKitContextPrompt(activeKitIds, marketplaceKits, installedKits),
      buildSelectedSkillRoutingPrompt(activeSkills),
    ].filter(Boolean).join('\n\n') || undefined;
  }, [activeKitIds, activeSkillIds, installedKits, marketplaceKits, skills]);
  useEffect(() => {
    clearHeightCache();
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId || !latestProposedPlan) return;
    if (draftCollaborationMode !== CoworkCollaborationMode.Plan) return;
    if (isSessionBusy || currentSession?.status === CoworkSessionStatusValue.Running) return;
    const isSamePlan = planConfirmation?.messageId === latestProposedPlan.messageId
      && planConfirmation.planTextHash === latestProposedPlan.planTextHash;
    if (isSamePlan) return;
    dispatch(setPlanConfirmationAwaiting({
      sessionId,
      messageId: latestProposedPlan.messageId,
      planTextHash: latestProposedPlan.planTextHash,
    }));
    window.electron?.log?.fromRenderer?.(
      'debug',
      'CoworkSessionDetail',
      `Latest proposed plan is awaiting confirmation for session ${sessionId}.`,
    );
  }, [
    currentSession?.status,
    dispatch,
    draftCollaborationMode,
    isSessionBusy,
    latestProposedPlan,
    planConfirmation?.messageId,
    planConfirmation?.planTextHash,
    sessionId,
  ]);

  useEffect(() => {
    setShowCompactConfirm(false);
    closeSelectedTextAction({ clearSelection: true });
  }, [closeSelectedTextAction, sessionId]);

  useEffect(() => {
    if (!selectedTextAction) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      const isSecondaryPointer = event.button === SECONDARY_POINTER_BUTTON;
      const isMacContextClick = isMac && event.button === 0 && event.ctrlKey;
      if (isSecondaryPointer || isMacContextClick) {
        logSelectedTextDiagnostic(
          `Preserved assistant selected text for context menu; sourceMessageId=${selectedTextAction.sourceMessageId}; selectedLength=${selectedTextAction.text.length}.`,
        );
        return;
      }
      const target = event.target;
      if (target instanceof Element && target.closest('[data-cowork-selected-text-action]')) {
        return;
      }
      closeSelectedTextAction({ clearSelection: true, suppressNextMouseUp: true });
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeSelectedTextAction({ clearSelection: true });
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [closeSelectedTextAction, isMac, selectedTextAction]);

  useEffect(() => {
    if (!showCompactConfirm) return undefined;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && compactConfirmRef.current?.contains(target)) {
        return;
      }
      setShowCompactConfirm(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShowCompactConfirm(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showCompactConfirm]);

  // Rail navigation states
  const [currentRailIndex, setCurrentRailIndex] = useState(-1);
  const currentRailIndexRef = useRef(-1);
  const railItemsRef = useRef<RailItem[]>([]);
  const railItemCountRef = useRef(0);
  // Mapping: turnIndex 鈫?{ first: firstRailIdx, last: lastRailIdx }
  const turnToRailRangeRef = useRef<{ first: number; last: number }[]>([]);
  const loadedRailRangeRef = useRef<{ first: number; last: number } | null>(null);
  const isNavigatingRef = useRef(false);
  const navigatingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isLoadingRailTargetRef = useRef(false);
  const turnElsCacheRef = useRef<HTMLElement[]>([]);
  const railLinesRef = useRef<HTMLDivElement>(null);
  const railThumbRef = useRef<HTMLDivElement>(null);
  const [isScrollable, setIsScrollable] = useState(false);
  const [forcedRailTurnIndex, setForcedRailTurnIndex] = useState<number | null>(null);
  const forcedRailTurnReleaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [hoveredRailIndex, setHoveredRailIndex] = useState<number | null>(null);
  const [isRailHovered, setIsRailHovered] = useState(false);
  const [railTooltip, setRailTooltip] = useState<{
    railIndex: number;
    top: number;
    right: number;
  } | null>(null);

  // Export states
  const [isExportingImage, setIsExportingImage] = useState(false);
  const [isExportingText, setIsExportingText] = useState(false);
  // The diagnostics package now bundles whole-machine logs and raw engine
  // evidence, so it runs for up to a minute after the save dialog closes. An
  // unmarked minute invites a second click.
  const [isExportingDiagnostics, setIsExportingDiagnostics] = useState(false);
  const [showExportOptions, setShowExportOptions] = useState(false);

  useEffect(() => {
    resetScrollJitterThrottle();
    userDetachedFromBottomRef.current = false;
    updateShouldAutoScroll(true);
    probeScrollJitter(`session-switch session=${currentSession?.id ?? 'unknown'}`);
  }, [currentSession?.id, updateShouldAutoScroll]);

  const handleCompactContext = useCallback(() => {
    if (!currentSession?.id) {
      console.warn('[CoworkSessionDetail] manual context compaction was ignored because no session is selected.');
      return;
    }
    if (isContextBusy) {
      console.debug('[CoworkSessionDetail] manual context compaction was ignored because compaction is already running.');
      return;
    }
    if (isSessionBusy || currentSession.status === CoworkSessionStatusValue.Running) {
      console.debug('[CoworkSessionDetail] manual context compaction was ignored because the session is still running.');
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkContextCompactBlockedRunning'),
      }));
      return;
    }
    console.debug('[CoworkSessionDetail] manual context compaction confirmation toggled.');
    setShowCompactConfirm(prev => !prev);
  }, [
    currentSession?.id,
    currentSession?.status,
    isContextBusy,
    isSessionBusy,
  ]);

  const handleCancelCompactContext = useCallback(() => {
    console.debug('[CoworkSessionDetail] manual context compaction was canceled by the user.');
    setShowCompactConfirm(false);
  }, []);

  const handleConfirmCompactContext = useCallback(() => {
    if (!currentSession?.id) {
      setShowCompactConfirm(false);
      console.warn('[CoworkSessionDetail] manual context compaction confirmation was ignored because no session is selected.');
      return;
    }
    console.log(`[CoworkSessionDetail] manual context compaction confirmed for session ${currentSession.id}.`);
    setShowCompactConfirm(false);
    void coworkService.compactContext(currentSession.id);
  }, [currentSession?.id]);

  const handleForkMessage = useCallback((messageId: string) => {
    if (!currentSession?.id) {
      console.warn('[CoworkFork] message fork was ignored because no session is selected');
      return;
    }
    if (isStreaming || currentSession.status === CoworkSessionStatusValue.Running) {
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkForkRunningBlocked'),
      }));
      console.warn('[CoworkFork] message fork was rejected because the session is still running');
      return;
    }

    console.log(`[CoworkFork] requesting a fork from assistant message ${messageId} in session ${currentSession.id}`);
    void coworkService.forkSession({
      sessionId: currentSession.id,
      forkedFromMessageId: messageId,
    });
  }, [currentSession?.id, currentSession?.status, isStreaming]);

  const handleAcceptSessionHandoff = useCallback(() => {
    if (!currentSession?.id || !sessionHandoff) return;
    // 与「从此处分叉」同一道前置闸：源任务还在跑时引擎会拒绝 fork。
    // 这里提前拦下并给出专门文案 —— 卡片**不关**，用户等任务结束还能再点。
    if (isStreaming || currentSession.status === CoworkSessionStatusValue.Running) {
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkSessionHandoffRunningBlocked'),
      }));
      return;
    }
    setIsSessionHandoffBusy(true);
    void coworkService
      .handleSessionHandoff({
        sessionId: currentSession.id,
        compactionCount: sessionHandoff.compactionCount,
        accepted: true,
      })
      .finally(() => setIsSessionHandoffBusy(false));
  }, [currentSession?.id, currentSession?.status, isStreaming, sessionHandoff]);

  const handleDeclineSessionHandoff = useCallback(() => {
    if (!currentSession?.id || !sessionHandoff) return;
    void coworkService.handleSessionHandoff({
      sessionId: currentSession.id,
      compactionCount: sessionHandoff.compactionCount,
      accepted: false,
    });
  }, [currentSession?.id, sessionHandoff]);

  const handleConfirmPlan = useCallback(async (messageId: string) => {
    if (!currentSession?.id || !latestProposedPlan || latestProposedPlan.messageId !== messageId) return;
    if (isSessionBusy || currentSession.status === CoworkSessionStatusValue.Running) {
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkSessionStillRunning'),
      }));
      return;
    }
    window.electron?.log?.fromRenderer?.(
      'debug',
      'CoworkSessionDetail',
      `Confirmed proposed plan ${messageId} for session ${currentSession.id}.`,
    );
    dispatch(setDraftCollaborationMode({
      draftKey: currentSession.id,
      mode: CoworkCollaborationMode.Default,
    }));
    const result = await onContinue(
      i18nService.t('coworkPlanConfirmExecutionPrompt'),
      confirmExecutionSkillPrompt,
      undefined,
      undefined,
      undefined,
      undefined,
      CoworkCollaborationMode.Default,
    );
    if (result === false) {
      dispatch(setDraftCollaborationMode({
        draftKey: currentSession.id,
        mode: CoworkCollaborationMode.Plan,
      }));
      return;
    }
    dispatch(setPlanConfirmationHandled({
      sessionId: currentSession.id,
      messageId,
    }));
  }, [confirmExecutionSkillPrompt, currentSession?.id, currentSession?.status, dispatch, isSessionBusy, latestProposedPlan, onContinue]);

  const handleAdjustPlan = useCallback((messageId: string) => {
    if (!currentSession?.id || !latestProposedPlan || latestProposedPlan.messageId !== messageId) return;
    dispatch(setPlanConfirmationHandled({
      sessionId: currentSession.id,
      messageId,
    }));
    dispatch(setDraftCollaborationMode({
      draftKey: currentSession.id,
      mode: CoworkCollaborationMode.Plan,
    }));
    promptInputRef.current?.focus();
    window.electron?.log?.fromRenderer?.(
      'debug',
      'CoworkSessionDetail',
      `User chose to adjust proposed plan ${messageId} for session ${currentSession.id}.`,
    );
  }, [currentSession?.id, dispatch, latestProposedPlan]);

  const handleAssistantTextSelection = useCallback(() => {
    if (remoteManaged) return;
    if (Date.now() < suppressSelectedTextActionUntilRef.current) {
      return;
    }
    suppressSelectedTextActionUntilRef.current = 0;
    syncSelectedTextActionPosition({ closeWhenMissing: true });
  }, [remoteManaged, syncSelectedTextActionPosition]);

  const addSelectedTextSnippetToDraft = useCallback((snippet: CoworkSelectedTextSnippet) => {
    if (!currentSession?.id) return;
    const sourceType = snippet.sourceType ?? snippet.sourceMessageType ?? 'unknown';
    const sourceLabel = snippet.sourceTitle?.trim()
      || snippet.sourceId
      || snippet.sourceMessageId
      || 'unknown source';
    const result = normalizeCoworkSelectedTextSnippets([...selectedDraftSnippets, snippet]);
    if (result.success === false) {
      logDetailDiagnostic(
        `rejected a selected text excerpt for session ${currentSession.id}; `
        + `source type is ${sourceType}, source is ${sourceLabel}, and reason is ${result.error}`,
      );
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t(SELECTED_TEXT_ERROR_I18N_KEYS[result.error]),
      }));
      return;
    }
    dispatch(addDraftSelectedTextSnippet({ draftKey: currentSession.id, snippet }));
    logDetailDiagnostic(
      `added a selected text excerpt to the draft for session ${currentSession.id}; `
      + `source type is ${sourceType}, source is ${sourceLabel}; `
      + `${result.snippets.length} excerpts now contain ${result.snippets.reduce((total, item) => total + item.text.length, 0)} characters`,
    );
    promptInputRef.current?.focus();
  }, [currentSession?.id, dispatch, selectedDraftSnippets]);

  const handleAddSelectedText = useCallback(() => {
    if (!selectedTextAction) return;
    addSelectedTextSnippetToDraft({
      id: `selected-text-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      text: selectedTextAction.text,
      sourceMessageId: selectedTextAction.sourceMessageId,
      sourceMessageType: CoworkSelectedTextSource.AssistantMessage,
      sourceId: selectedTextAction.sourceMessageId,
      sourceType: CoworkSelectedTextSource.AssistantMessage,
      createdAt: Date.now(),
    });
    closeSelectedTextAction({ clearSelection: true });
  }, [addSelectedTextSnippetToDraft, closeSelectedTextAction, selectedTextAction]);

  const handleCopySelectedText = useCallback(async () => {
    if (!selectedTextAction) return;
    await copyTextToClipboard(selectedTextAction.text);
    closeSelectedTextAction({ clearSelection: true });
  }, [closeSelectedTextAction, selectedTextAction]);

  const handleOpenSelectedTextInSideChat = useCallback(() => {
    if (!selectedTextAction || !currentSession?.id) return;
    const sourceMessageId = selectedTextAction.sourceMessageId;
    const sessionId = currentSession.id;
    const selectedTextSnippet: CoworkSelectedTextSnippet = {
      id: `btw-selected-text-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      text: selectedTextAction.text,
      sourceMessageId,
      sourceMessageType: CoworkSelectedTextSource.AssistantMessage,
      sourceId: sourceMessageId,
      sourceType: CoworkSelectedTextSource.AssistantMessage,
      createdAt: Date.now(),
    };
    const shouldAppendToOpenThread = btwThread?.isOpen === true;
    const normalized = resolveCoworkBtwSelectedTextSnippets(
      btwThread?.selectedTextSnippets ?? [],
      [selectedTextSnippet],
      shouldAppendToOpenThread,
    );
    closeSelectedTextAction({ clearSelection: true });
    if (!normalized.success) {
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t(SELECTED_TEXT_ERROR_I18N_KEYS[normalized.error]),
      }));
      logDetailDiagnostic(
        `rejected selected assistant text for side chat in session ${sessionId}; `
        + `source is ${sourceMessageId}; reason=${normalized.error}`,
      );
      return;
    }

    dispatch(openBtwThread({
      sessionId,
      selectedTextSnippets: normalized.snippets,
    }));
    logDetailDiagnostic(
      `opened side chat from selected assistant text for session ${sessionId}; `
      + `source is ${sourceMessageId}; mode=${shouldAppendToOpenThread ? 'append' : 'replace'}; `
      + `selected excerpts=${normalized.snippets.length}; `
      + `characters=${normalized.snippets.reduce((total, snippet) => total + snippet.text.length, 0)}`,
    );
  }, [
    btwThread?.isOpen,
    btwThread?.selectedTextSnippets,
    closeSelectedTextAction,
    currentSession?.id,
    dispatch,
    selectedTextAction,
  ]);

  const handleSubmitBtwDraft = useCallback(() => {
    if (!btwThread || !currentSession?.id) return;
    const selectedTextSnippets = btwThread.selectedTextSnippets ?? [];
    const displayQuestion = normalizeCoworkBtwQuestion(btwThread.draft);
    const composerQuestion = buildCoworkBtwComposerQuestion(
      displayQuestion,
      selectedTextSnippets,
    );
    if (!composerQuestion) {
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkBtwEmptyQuestion'),
      }));
      return;
    }

    const requestQuestion = buildCoworkBtwContextualQuestion(
      btwThread.entries,
      composerQuestion,
    );
    const sessionId = currentSession.id;
    const runId = createCoworkBtwRunId();
    logDetailDiagnostic(
      `submitted side-chat draft for session ${sessionId}; run is ${runId}; `
      + `display characters=${displayQuestion.length}; request characters=${requestQuestion.length}; `
      + `selected excerpts=${selectedTextSnippets.length}; `
      + `previous entries=${btwThread.entries.length}`,
    );
    void coworkService.submitBtw({
      sessionId,
      question: requestQuestion,
      displayQuestion,
      selectedTextSnippets,
      runId,
      // 清除交给 service，在问题落进浮窗气泡之后执行：引擎侧拒绝（网关未就绪、
      // 会话不可用、run 冲突）时同样要清，挂在 accepted 上会让草稿与胶囊滞留。
      composerSnapshot: {
        draft: btwThread.draft,
        selectedTextSnippetIds: selectedTextSnippets.map(snippet => snippet.id),
      },
    });
  }, [btwThread, currentSession?.id]);

  const handleLocateSelectedText = useCallback((sourceMessageId: string) => {
    const container = scrollContainerRef.current;
    const element = Array.from(
      container?.querySelectorAll<HTMLElement>('[data-cowork-assistant-message-id]') ?? [],
    ).find(candidate => candidate.dataset.coworkAssistantMessageId === sourceMessageId);
    if (!element) {
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkSelectedTextSourceUnavailable'),
      }));
      return;
    }
    element.scrollIntoView({ behavior: 'smooth', block: 'center' });
    element.classList.add('ring-2', 'ring-primary/50', 'rounded-lg');
    window.setTimeout(() => {
      element.classList.remove('ring-2', 'ring-primary/50', 'rounded-lg');
    }, 1600);
  }, []);

  // 鈹€鈹€鈹€ Artifact detection 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
  const isPanelOpen = useSelector((state: RootState) => selectIsPanelOpen(state, sessionId));
  const panelWidth = useSelector(selectPanelWidth);
  const [shouldRenderArtifactPanel, setShouldRenderArtifactPanel] = useState(isPanelOpen);
  const [isArtifactPanelVisible, setIsArtifactPanelVisible] = useState(isPanelOpen);
  const [isArtifactPanelTransitioning, setIsArtifactPanelTransitioning] = useState(false);
  const [isFileListPreviewTabOpen, setIsFileListPreviewTabOpen] = useState(isPanelOpen);
  const [isBrowserPreviewTabOpen, setIsBrowserPreviewTabOpen] = useState(false);
  const [browserPreviewTabs, setBrowserPreviewTabs] = useState<CoworkBrowserTab[]>([]);
  const [activeBrowserPreviewTabId, setActiveBrowserPreviewTabId] = useState<string | null>(null);
  const [isAgentBrowserPreviewTabOpen, setIsAgentBrowserPreviewTabOpen] = useState(false);
  const [browserDisplayMode, setBrowserDisplayMode] = useState(
    () => normalizeBrowserWebAccessConfig(
      configService.getConfig().browserWebAccess,
    ).displayMode,
  );
  const [hasUnreadAgentBrowserActivity, setHasUnreadAgentBrowserActivity] = useState(false);
  const [isSubagentPreviewTabOpen, setIsSubagentPreviewTabOpen] = useState(false);
  const [isUserAttachmentPreviewTabOpen, setIsUserAttachmentPreviewTabOpen] = useState(false);
  const [userAttachmentPreview, setUserAttachmentPreview] = useState<UserAttachmentPreviewPayload | null>(null);
  const [activeSpecialPreviewTab, setActiveSpecialPreviewTab] = useState<ArtifactSpecialTab>(ArtifactSpecialTab.FileList);
  const [browserPreviewAddress, setBrowserPreviewAddress] = useState('');
  const [browserPreviewUrl, setBrowserPreviewUrl] = useState('');
  const [, setBrowserPreviewTitle] = useState('');
  const [browserLocalServiceContext, setBrowserLocalServiceContext] =
    useState<BrowserLocalServiceContext | null>(null);
  const [localServiceDeploymentRequest, setLocalServiceDeploymentRequest] =
    useState<LocalServiceDeploymentRequest | null>(null);
  const [browserHtmlPreviewArtifactId, setBrowserHtmlPreviewArtifactId] = useState<string | null>(null);
  const [showArtifactAddMenu, setShowArtifactAddMenu] = useState(false);
  const [artifactAddMenuPosition, setArtifactAddMenuPosition] = useState<{ left: number; top: number } | null>(null);
  const [artifactTabsCanScrollLeft, setArtifactTabsCanScrollLeft] = useState(false);
  const [artifactTabsCanScrollRight, setArtifactTabsCanScrollRight] = useState(false);
  const [artifactTabsIsOverflowing, setArtifactTabsIsOverflowing] = useState(false);
  const [artifactPanelMinWidth, setArtifactPanelMinWidth] = useState(MIN_PANEL_WIDTH);
  const [artifactPanelMaxWidth, setArtifactPanelMaxWidth] = useState(MAX_PANEL_WIDTH);
  const [contentRowWidth, setContentRowWidth] = useState(0);
  const [promptInputAreaHeight, setPromptInputAreaHeight] = useState(0);
  const [isArtifactPanelExpanded, setIsArtifactPanelExpanded] = useState(false);
  const [isExpandedPromptInputHidden, setIsExpandedPromptInputHidden] = useState(false);
  const [isExpandedConversationPreviewOpen, setIsExpandedConversationPreviewOpen] = useState(false);
  const [goalStatusBarPortalTarget, setGoalStatusBarPortalTarget] = useState<HTMLDivElement | null>(null);
  const [steerPreviewPortalTarget, setSteerPreviewPortalTarget] = useState<HTMLDivElement | null>(null);
  const previousArtifactPanelOpenRef = useRef(isPanelOpen);
  const fileListPreviewTabOpenBySessionRef = useRef<Record<string, boolean>>({});
  const browserPreviewTabsBySessionRef = useRef<Record<string, CoworkBrowserTab[]>>({});
  const activeBrowserPreviewTabIdBySessionRef = useRef<Record<string, string | null>>({});
  const activeBrowserPreviewTabIdRef = useRef<string | null>(null);
  const agentBrowserPreviewTabOpenBySessionRef = useRef<Record<string, boolean>>({});
  const unreadAgentBrowserActivityBySessionRef = useRef<Record<string, boolean>>({});
  const subagentPreviewTabOpenBySessionRef = useRef<Record<string, boolean>>({});
  const userAttachmentPreviewTabOpenBySessionRef = useRef<Record<string, boolean>>({});
  const userAttachmentPreviewBySessionRef = useRef<Record<string, UserAttachmentPreviewPayload>>({});
  const activeSpecialPreviewTabBySessionRef = useRef<Record<string, ArtifactSpecialTab>>({});
  const browserPreviewAddressBySessionRef = useRef<Record<string, string>>({});
  const browserPreviewUrlBySessionRef = useRef<Record<string, string>>({});
  const browserPreviewTitleBySessionRef = useRef<Record<string, string>>({});
  const browserLocalServiceContextBySessionRef = useRef<Record<string, BrowserLocalServiceContext>>({});
  const browserHtmlPreviewArtifactIdByTabRef = useRef<Record<string, string>>({});
  const browserHtmlPreviewSessionIdByTabRef = useRef<Record<string, string>>({});
  const browserHtmlPreviewUrlByTabRef = useRef<Record<string, string>>({});
  const browserHtmlPreviewRequestIdRef = useRef(0);
  const localServiceDeploymentRequestIdRef = useRef(0);
  const artifactAddButtonRef = useRef<HTMLButtonElement>(null);
  const artifactAddMenuRef = useRef<HTMLDivElement>(null);
  const artifactTabsScrollRef = useRef<HTMLDivElement>(null);
  const contentRowRef = useRef<HTMLDivElement>(null);
  const promptInputAreaRef = useRef<HTMLDivElement>(null);
  const promptContentAnchorRef = useRef<HTMLDivElement>(null);
  const rawSessionArtifacts = useSelector((state: RootState) =>
    sessionId ? state.artifact.artifactsBySession[sessionId] ?? EMPTY_ARTIFACTS : EMPTY_ARTIFACTS
  );
  const sessionArtifacts = useMemo(
    () => dedupeArtifactsForDisplay(
      rawSessionArtifacts,
      { defaultProjectDirectory: currentSession?.cwd },
    ),
    [currentSession?.cwd, rawSessionArtifacts],
  );
  const artifactPreviewTabs = useSelector((state: RootState) =>
    sessionId ? state.artifact.previewTabsBySession[sessionId] ?? EMPTY_PREVIEW_TABS : EMPTY_PREVIEW_TABS
  );
  const activeArtifactPreviewTab = useSelector((state: RootState) =>
    sessionId ? selectActivePreviewTab(state, sessionId) : null
  );
  const artifactTabsWithArtifacts = useMemo(() => {
    const artifactsById = new Map(sessionArtifacts.map(artifact => [artifact.id, artifact]));
    return artifactPreviewTabs
      .map(tab => ({ tab, artifact: artifactsById.get(tab.artifactId) }))
      .filter((item): item is { tab: typeof artifactPreviewTabs[number]; artifact: Artifact } => Boolean(item.artifact));
  }, [artifactPreviewTabs, sessionArtifacts]);
  const shouldPinArtifactAddTab = artifactTabsIsOverflowing || artifactTabsCanScrollLeft || artifactTabsCanScrollRight;
  const fetchSubagents = useCallback(async (targetSessionId: string, options: { showLoading?: boolean } = {}) => {
    if (!targetSessionId) return;
    if (options.showLoading) {
      setSubagentsLoading(true);
    }
    try {
      const result = await window.electron?.cowork?.listSubagentSessions(targetSessionId);
      if (targetSessionId !== currentSession?.id) return;
      if (!result?.success || !result.runs) {
        setSubagents([]);
        return;
      }
      setSubagents(result.runs.map((run) => ({
        id: run.id,
        agentId: run.agentId,
        task: run.task,
        label: run.label,
        sessionKey: run.sessionKey,
        childCoworkSessionId: run.childCoworkSessionId,
        parentSessionId: targetSessionId,
        status: run.status,
        createdAt: run.createdAt,
        endedAt: run.endedAt,
      })));
    } catch {
      if (targetSessionId === currentSession?.id) {
        setSubagents([]);
      }
    } finally {
      if (targetSessionId === currentSession?.id) {
        setSubagentsLoading(false);
      }
    }
  }, [currentSession?.id]);

  useEffect(() => {
    const previousStatus = previousParentSessionStatusRef.current;
    const currentStatus = currentSession?.status;
    previousParentSessionStatusRef.current = currentStatus;

    if (
      previousStatus === CoworkSessionStatusValue.Running
      && currentStatus !== CoworkSessionStatusValue.Running
      && sessionId
    ) {
      // The child run can be persisted just after the parent emits completed.
      // Refresh a few times during that handoff so the running state cannot
      // disappear merely because the events arrived in the other order.
      const timers = POST_PARENT_SUBAGENT_REFRESH_DELAYS_MS.map(delayMs => window.setTimeout(() => {
        void fetchSubagents(sessionId);
      }, delayMs));
      return () => timers.forEach(timer => window.clearTimeout(timer));
    }
    return undefined;
  }, [currentSession?.status, fetchSubagents, sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    void fetchSubagents(sessionId, { showLoading: subagents.length === 0 });
  }, [fetchSubagents, messagesLength, sessionId, subagents.length]);

  useEffect(() => {
    if (!sessionId) return undefined;
    const hasRunningSubagents = subagents.some(subagent => subagent.status === 'running');
    const shouldPoll = isSubagentPreviewTabOpen ||
      hasRunningSubagents ||
      currentSession?.status === CoworkSessionStatusValue.Running;
    if (!shouldPoll) return undefined;
    const timer = window.setInterval(() => {
      void fetchSubagents(sessionId);
    }, SUBAGENT_PANEL_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [
    currentSession?.status,
    fetchSubagents,
    isSubagentPreviewTabOpen,
    sessionId,
    subagents,
  ]);

  const subagentsByRunId = useMemo(() => new Map(
    subagents.map(subagent => [subagent.id, subagent]),
  ), [subagents]);
  const selectedSubagentForPanel = useMemo(() => (
    selectedSubagent
      ? subagents.find(subagent => subagent.id === selectedSubagent.id) ?? selectedSubagent
      : null
  ), [selectedSubagent, subagents]);

  const getToolGroupSubagents = useCallback((group: ToolGroupItem): SubagentSessionSummary[] => {
    const seen = new Set<string>();
    const result: SubagentSessionSummary[] = [];
    const candidateIds = [
      group.toolUse.id,
      group.toolUse.metadata?.toolUseId,
    ].filter((value): value is string => typeof value === 'string' && value.length > 0);
    for (const candidateId of candidateIds) {
      if (seen.has(candidateId)) continue;
      const subagent = subagentsByRunId.get(candidateId);
      if (!subagent) continue;
      seen.add(candidateId);
      result.push(subagent);
    }
    return result;
  }, [subagentsByRunId]);

  const loadedFileIdsRef = useRef<Set<string>>(new Set());
  const localServiceProjectResolutionKeysRef = useRef<Map<string, string>>(new Map());
  const localServiceProjectRetryTimersRef = useRef<Map<string, number>>(new Map());
  const artifactLoadRetryCountsRef = useRef<Map<string, number>>(new Map());
  const artifactLoadRetryTimersRef = useRef<Set<number>>(new Set());
  const autoPreviewHandledTurnIdsRef = useRef<Record<string, Set<string>>>({});
  const autoPreviewArtifactSettleTimerRef = useRef<number | null>(null);
  const previousAutoPreviewSessionIdRef = useRef<string | undefined>(sessionId);
  const previousAutoPreviewStreamingRef = useRef(isStreaming);
  const previousAutoPreviewMessagesLengthRef = useRef(messagesLength);
  const previousAutoPreviewLatestTurnIdRef = useRef<string | null>(null);
  const [autoPreviewPendingTurnId, setAutoPreviewPendingTurnId] = useState<string | null>(null);
  const [artifactAutoPreviewEnabled, setArtifactAutoPreviewEnabled] = useState(
    () => resolveArtifactAutoPreviewEnabled(
      configService.getConfig().artifactAutoPreviewEnabled,
    ),
  );
  const [artifactDetectionRetryTick, setArtifactDetectionRetryTick] = useState(0);

  const scheduleArtifactFileLoadRetry = useCallback((artifactId: string) => {
    const count = artifactLoadRetryCountsRef.current.get(artifactId) ?? 0;
    if (count >= ARTIFACT_FILE_LOAD_RETRY_LIMIT) {
      loadedFileIdsRef.current.add(artifactId);
      return;
    }

    artifactLoadRetryCountsRef.current.set(artifactId, count + 1);
    const timer = window.setTimeout(() => {
      artifactLoadRetryTimersRef.current.delete(timer);
      setArtifactDetectionRetryTick(value => value + 1);
    }, ARTIFACT_FILE_LOAD_RETRY_DELAY_MS);
    artifactLoadRetryTimersRef.current.add(timer);
  }, []);

  const getAutoPreviewHandledTurnIds = useCallback((targetSessionId: string): Set<string> => {
    let handled = autoPreviewHandledTurnIdsRef.current[targetSessionId];
    if (!handled) {
      handled = new Set<string>();
      autoPreviewHandledTurnIdsRef.current[targetSessionId] = handled;
    }
    return handled;
  }, []);

  const clearAutoPreviewArtifactSettleTimer = useCallback(() => {
    if (autoPreviewArtifactSettleTimerRef.current !== null) {
      window.clearTimeout(autoPreviewArtifactSettleTimerRef.current);
      autoPreviewArtifactSettleTimerRef.current = null;
    }
  }, []);

  const setCurrentAutoPreviewPendingTurnId = useCallback((turnId: string | null) => {
    setAutoPreviewPendingTurnId(turnId);
  }, []);

  const markAutoPreviewTurnHandled = useCallback((targetSessionId: string, turnId: string) => {
    clearAutoPreviewArtifactSettleTimer();
    const handledTurnIds = getAutoPreviewHandledTurnIds(targetSessionId);
    handledTurnIds.add(turnId);
    while (handledTurnIds.size > MAX_AUTO_PREVIEW_HANDLED_TURNS) {
      const oldestTurnId = handledTurnIds.values().next().value;
      if (!oldestTurnId) break;
      handledTurnIds.delete(oldestTurnId);
    }
    if (targetSessionId === sessionId && autoPreviewPendingTurnId === turnId) {
      setAutoPreviewPendingTurnId(null);
    }
  }, [
    autoPreviewPendingTurnId,
    clearAutoPreviewArtifactSettleTimer,
    getAutoPreviewHandledTurnIds,
    sessionId,
  ]);

  useEffect(() => {
    const syncArtifactAutoPreviewSetting = () => {
      const enabled = resolveArtifactAutoPreviewEnabled(
        configService.getConfig().artifactAutoPreviewEnabled,
      );
      if (!enabled) {
        const canceledPendingPreview = autoPreviewArtifactSettleTimerRef.current !== null;
        clearAutoPreviewArtifactSettleTimer();
        setAutoPreviewPendingTurnId(null);
        if (canceledPendingPreview) {
          console.debug('[ArtifactPreview] canceled pending automatic preview: preference disabled.');
        }
      }
      setArtifactAutoPreviewEnabled(enabled);
    };
    window.addEventListener(ConfigServiceEvent.Updated, syncArtifactAutoPreviewSetting);
    return () => {
      window.removeEventListener(ConfigServiceEvent.Updated, syncArtifactAutoPreviewSetting);
    };
  }, [clearAutoPreviewArtifactSettleTimer]);

  useEffect(() => {
    let animationFrame: number | undefined;
    let transitionTimeout: number | undefined;
    const wasOpen = previousArtifactPanelOpenRef.current;

    previousArtifactPanelOpenRef.current = isPanelOpen;

    if (wasOpen === isPanelOpen) {
      return undefined;
    }

    if (isPanelOpen) {
      setShouldRenderArtifactPanel(true);
      setIsArtifactPanelVisible(false);
      setIsArtifactPanelTransitioning(true);
      animationFrame = window.requestAnimationFrame(() => {
        animationFrame = window.requestAnimationFrame(() => {
          setIsArtifactPanelVisible(true);
          transitionTimeout = window.setTimeout(() => {
            setIsArtifactPanelTransitioning(false);
          }, ARTIFACT_PANEL_TRANSITION_MS);
        });
      });
    } else {
      setIsArtifactPanelTransitioning(true);
      setIsArtifactPanelVisible(false);
      transitionTimeout = window.setTimeout(() => {
        setShouldRenderArtifactPanel(false);
        setIsArtifactPanelTransitioning(false);
      }, ARTIFACT_PANEL_TRANSITION_MS);
    }

    return () => {
      if (animationFrame !== undefined) {
        window.cancelAnimationFrame(animationFrame);
      }
      if (transitionTimeout !== undefined) {
        window.clearTimeout(transitionTimeout);
      }
    };
  }, [isPanelOpen]);

  const updateArtifactPanelMaxWidth = useCallback(() => {
    const contentWidth = contentRowRef.current?.clientWidth ?? 0;
    if (contentWidth <= 0) return;
    setContentRowWidth(contentWidth);
    const availablePanelWidth = contentWidth - COWORK_DETAIL_MIN_WIDTH - ARTIFACT_PANEL_RESIZE_HANDLE_WIDTH;
    const nextMaxWidth = Math.min(MAX_PANEL_WIDTH, Math.max(MIN_PANEL_WIDTH, availablePanelWidth));
    const proportionalMinWidth = Math.floor(contentWidth * ARTIFACT_PANEL_MIN_WIDTH_RATIO);
    const nextMinWidth = Math.min(nextMaxWidth, Math.max(MIN_PANEL_WIDTH, proportionalMinWidth));
    setArtifactPanelMinWidth(nextMinWidth);
    setArtifactPanelMaxWidth(nextMaxWidth);
  }, []);

  // 右上角产物区块的 border-l 竖线需要与下方产物面板左侧边缘对齐；
  // 窗口缩小导致宽度计算漂移时隐藏竖线，重新对齐后再显示。
  const artifactHeaderRef = useRef<HTMLDivElement | null>(null);
  const artifactPanelFrameRef = useRef<HTMLDivElement | null>(null);
  const [isArtifactHeaderAligned, setIsArtifactHeaderAligned] = useState(false);

  const updateArtifactHeaderAlignment = useCallback(() => {
    const headerEl = artifactHeaderRef.current;
    const frameEl = artifactPanelFrameRef.current;
    if (!headerEl || !frameEl || !isArtifactPanelVisible) return;
    const headerRect = headerEl.getBoundingClientRect();
    const frameRect = frameEl.getBoundingClientRect();
    // 折叠态下产物面板外侧还有 4px 拖拽手柄，面板内容区从 handle 之后开始
    const targetLeft = isArtifactPanelExpanded
      ? frameRect.left
      : frameRect.left + ARTIFACT_PANEL_RESIZE_HANDLE_WIDTH;
    const aligned = Math.abs(headerRect.left - targetLeft) <= 1;
    setIsArtifactHeaderAligned(aligned);
  }, [isArtifactPanelVisible, isArtifactPanelExpanded]);

  useEffect(() => {
    updateArtifactHeaderAlignment();
    window.addEventListener('resize', updateArtifactHeaderAlignment);
    if (typeof ResizeObserver === 'undefined') {
      return () => window.removeEventListener('resize', updateArtifactHeaderAlignment);
    }
    const observer = new ResizeObserver(updateArtifactHeaderAlignment);
    if (artifactPanelFrameRef.current) observer.observe(artifactPanelFrameRef.current);
    if (artifactHeaderRef.current) observer.observe(artifactHeaderRef.current);
    const resetId = window.setTimeout(updateArtifactHeaderAlignment, 250);
    return () => {
      window.removeEventListener('resize', updateArtifactHeaderAlignment);
      window.clearTimeout(resetId);
      observer.disconnect();
    };
  }, [updateArtifactHeaderAlignment, isArtifactPanelVisible, shouldRenderArtifactPanel, currentSession?.id]);

  useLayoutEffect(() => {
    updateArtifactPanelMaxWidth();
    const container = contentRowRef.current;
    window.addEventListener('resize', updateArtifactPanelMaxWidth);

    if (typeof ResizeObserver === 'undefined' || !container) {
      return () => {
        window.removeEventListener('resize', updateArtifactPanelMaxWidth);
      };
    }

    const resizeObserver = new ResizeObserver(updateArtifactPanelMaxWidth);
    resizeObserver.observe(container);
    return () => {
      resizeObserver.disconnect();
      window.removeEventListener('resize', updateArtifactPanelMaxWidth);
    };
  }, [currentSession?.id, updateArtifactPanelMaxWidth]);

  const updatePromptInputAreaHeight = useCallback(() => {
    setPromptInputAreaHeight(promptInputAreaRef.current?.offsetHeight ?? 0);
  }, []);

  // Keep the prompt and expanded preview overlay in the same pre-paint layout pass.
  useLayoutEffect(() => {
    updatePromptInputAreaHeight();
  }, [
    currentSession?.id,
    isArtifactPanelExpanded,
    isExpandedConversationPreviewOpen,
    isExpandedPromptInputHidden,
    updatePromptInputAreaHeight,
  ]);

  useLayoutEffect(() => {
    const element = promptInputAreaRef.current;
    window.addEventListener('resize', updatePromptInputAreaHeight);

    if (typeof ResizeObserver === 'undefined' || !element) {
      return () => {
        window.removeEventListener('resize', updatePromptInputAreaHeight);
      };
    }

    const resizeObserver = new ResizeObserver(updatePromptInputAreaHeight);
    resizeObserver.observe(element);
    return () => {
      resizeObserver.disconnect();
      window.removeEventListener('resize', updatePromptInputAreaHeight);
    };
  }, [currentSession?.id, updatePromptInputAreaHeight]);

  useEffect(() => {
    if (isPanelOpen) return;
    setIsArtifactPanelExpanded(false);
    setIsExpandedPromptInputHidden(false);
    setIsExpandedConversationPreviewOpen(false);
  }, [isPanelOpen]);

  useEffect(() => {
    const storedFileListPreviewTabOpen = sessionId
      ? fileListPreviewTabOpenBySessionRef.current[sessionId]
      : undefined;
    setIsFileListPreviewTabOpen(resolveFileListPreviewTabOpen({
      isPanelOpen,
      storedOpen: storedFileListPreviewTabOpen,
      hasArtifactPreviewTabs: artifactTabsWithArtifacts.length > 0,
    }));
    const restoredBrowserTabs = sessionId ? browserPreviewTabsBySessionRef.current[sessionId] ?? [] : [];
    const restoredActiveBrowserTab = restoredBrowserTabs.find(
      tab => tab.id === (sessionId ? activeBrowserPreviewTabIdBySessionRef.current[sessionId] : null),
    ) ?? restoredBrowserTabs[0] ?? null;
    activeBrowserPreviewTabIdRef.current = restoredActiveBrowserTab?.id ?? null;
    setBrowserPreviewTabs(restoredBrowserTabs);
    setActiveBrowserPreviewTabId(restoredActiveBrowserTab?.id ?? null);
    setIsBrowserPreviewTabOpen(restoredBrowserTabs.length > 0);
    setIsAgentBrowserPreviewTabOpen(sessionId
      ? agentBrowserPreviewTabOpenBySessionRef.current[sessionId] ?? false
      : false);
    setHasUnreadAgentBrowserActivity(sessionId
      ? unreadAgentBrowserActivityBySessionRef.current[sessionId] ?? false
      : false);
    setIsSubagentPreviewTabOpen(sessionId ? subagentPreviewTabOpenBySessionRef.current[sessionId] ?? false : false);
    setIsUserAttachmentPreviewTabOpen(sessionId ? userAttachmentPreviewTabOpenBySessionRef.current[sessionId] ?? false : false);
    setUserAttachmentPreview(sessionId ? userAttachmentPreviewBySessionRef.current[sessionId] ?? null : null);
    setActiveSpecialPreviewTab(sessionId
      ? activeSpecialPreviewTabBySessionRef.current[sessionId] ?? ArtifactSpecialTab.FileList
      : ArtifactSpecialTab.FileList);
    setBrowserPreviewAddress(restoredActiveBrowserTab?.snapshot.address ?? '');
    setBrowserPreviewUrl(restoredActiveBrowserTab?.snapshot.url ?? '');
    setBrowserPreviewTitle(restoredActiveBrowserTab?.snapshot.title ?? '');
    setBrowserLocalServiceContext(restoredActiveBrowserTab?.snapshot.localServiceContext ?? null);
    setBrowserHtmlPreviewArtifactId(restoredActiveBrowserTab?.snapshot.htmlPreviewArtifactId ?? null);
    setIsArtifactPanelExpanded(false);
    setIsExpandedPromptInputHidden(false);
    setIsExpandedConversationPreviewOpen(false);
    setShowArtifactAddMenu(false);
    setSubagents([]);
    setSubagentsLoading(false);
    setSelectedSubagent(null);
    loadedFileIdsRef.current = new Set();
    restoredSessionIdsRef.current = new Set();
    localServiceProjectResolutionKeysRef.current = new Map();
    for (const timer of localServiceProjectRetryTimersRef.current.values()) {
      window.clearTimeout(timer);
    }
    localServiceProjectRetryTimersRef.current.clear();
    artifactLoadRetryCountsRef.current = new Map();
    artifactLoadRetryTimersRef.current.forEach(timer => window.clearTimeout(timer));
    artifactLoadRetryTimersRef.current = new Set();
    setAutoPreviewPendingTurnId(null);
    // Restore this component-local snapshot only when the session changes. Later
    // tab changes are explicit user choices and must not replay the snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  useEffect(() => (
    () => {
      for (const previewSessionId of Object.values(browserHtmlPreviewSessionIdByTabRef.current)) {
        void window.electron?.artifact?.destroyPreviewSession(previewSessionId);
      }
      browserHtmlPreviewSessionIdByTabRef.current = {};
      browserHtmlPreviewUrlByTabRef.current = {};
      browserHtmlPreviewArtifactIdByTabRef.current = {};
      for (const timer of localServiceProjectRetryTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      localServiceProjectRetryTimersRef.current.clear();
    }
  ), []);

  const setSessionFileListPreviewTabOpen = useCallback((open: boolean) => {
    setIsFileListPreviewTabOpen(open);
    if (sessionId) {
      fileListPreviewTabOpenBySessionRef.current[sessionId] = open;
    }
  }, [sessionId]);

  // 浏览器标签页集合的统一提交入口：同步 state 与 per-session ref，并维护 isBrowserPreviewTabOpen。
  const commitBrowserTabs = useCallback((
    updater: (tabs: CoworkBrowserTab[]) => CoworkBrowserTab[],
  ): CoworkBrowserTab[] => {
    const current = sessionId ? browserPreviewTabsBySessionRef.current[sessionId] ?? [] : [];
    const next = updater(current);
    if (sessionId) {
      browserPreviewTabsBySessionRef.current[sessionId] = next;
    }
    setBrowserPreviewTabs(next);
    setIsBrowserPreviewTabOpen(next.length > 0);
    return next;
  }, [sessionId]);

  // 面板每次改动浏览器视图状态都写回"当前激活标签页"的快照，切换标签页时才能还原。
  const patchActiveBrowserTabSnapshot = useCallback((patch: Partial<CoworkBrowserTabSnapshot>) => {
    const tabId = activeBrowserPreviewTabIdRef.current;
    if (!tabId) return;
    commitBrowserTabs(tabs => tabs.map(tab => (
      tab.id === tabId ? { ...tab, snapshot: { ...tab.snapshot, ...patch } } : tab
    )));
  }, [commitBrowserTabs]);

  // 新建一个空白浏览器标签页并激活（不触碰已存在的标签页）。
  const createBrowserPreviewTab = useCallback((): string => {
    const tab: CoworkBrowserTab = { id: createBrowserTabId(), snapshot: createEmptyBrowserTabSnapshot() };
    activeBrowserPreviewTabIdRef.current = tab.id;
    setActiveBrowserPreviewTabId(tab.id);
    if (sessionId) {
      activeBrowserPreviewTabIdBySessionRef.current[sessionId] = tab.id;
    }
    commitBrowserTabs(tabs => [...tabs, tab]);
    setBrowserPreviewAddress('');
    setBrowserPreviewUrl('');
    setBrowserPreviewTitle('');
    setBrowserLocalServiceContext(null);
    setBrowserHtmlPreviewArtifactId(null);
    return tab.id;
  }, [commitBrowserTabs, sessionId]);

  // 切换激活的浏览器标签页：面板那份单例状态换成目标标签页的快照。
  const activateBrowserPreviewTabById = useCallback((tabId: string) => {
    if (tabId === activeBrowserPreviewTabIdRef.current) return;
    const tabs = sessionId ? browserPreviewTabsBySessionRef.current[sessionId] ?? [] : [];
    const target = tabs.find(tab => tab.id === tabId);
    if (!target) return;
    activeBrowserPreviewTabIdRef.current = tabId;
    setActiveBrowserPreviewTabId(tabId);
    if (sessionId) {
      activeBrowserPreviewTabIdBySessionRef.current[sessionId] = tabId;
    }
    setBrowserPreviewAddress(target.snapshot.address);
    setBrowserPreviewUrl(target.snapshot.url);
    setBrowserPreviewTitle(target.snapshot.title);
    setBrowserLocalServiceContext(target.snapshot.localServiceContext);
    setBrowserHtmlPreviewArtifactId(target.snapshot.htmlPreviewArtifactId);
  }, [sessionId]);

  const setSessionAgentBrowserPreviewTabOpen = useCallback((open: boolean) => {
    setIsAgentBrowserPreviewTabOpen(open);
    if (sessionId) {
      agentBrowserPreviewTabOpenBySessionRef.current[sessionId] = open;
    }
  }, [sessionId]);

  const setSessionAgentBrowserUnread = useCallback((unread: boolean) => {
    setHasUnreadAgentBrowserActivity(unread);
    if (sessionId) {
      unreadAgentBrowserActivityBySessionRef.current[sessionId] = unread;
    }
  }, [sessionId]);

  const setSessionSubagentPreviewTabOpen = useCallback((open: boolean) => {
    setIsSubagentPreviewTabOpen(open);
    if (sessionId) {
      subagentPreviewTabOpenBySessionRef.current[sessionId] = open;
    }
  }, [sessionId]);

  const setSessionActiveSpecialPreviewTab = useCallback((tab: ArtifactSpecialTab) => {
    setActiveSpecialPreviewTab(tab);
    if (sessionId) {
      activeSpecialPreviewTabBySessionRef.current[sessionId] = tab;
    }
  }, [sessionId]);

  /**
   * 派发子智能体时自动掀开右侧「子智能体」面板（2026-10-19 用户反馈：子任务页面
   * 入口太深 —— 要么从产物面板的「+」菜单里翻，要么展开工具组点底部那个名字胶囊，
   * 用户根本找不到）。
   *
   * 这里的职责只有「掀面板」；判据（每条会话一个 notBefore 时间戳）收在
   * shouldAutoOpenSubagentPanel 里。它为什么必须落 localStorage、为什么存的不是
   * 「已弹过的 run id」，见 subagentAutoOpenPreference.ts 顶部注释。
   *
   * 那个判断有副作用（首次见到本会话时会写下基线），所以只能放在 effect 里，不能在
   * render 里调。面板已经开着就直接返回 —— 用户看得见，不必再 dispatch 一次。
   *
   * 用户亲手关掉面板会把 notBefore 推到当下（见 handleCloseArtifactSubagentTab），
   * 所以关掉之后不会立刻又被掀开；但晚于 notBefore 的新派发 run 照旧会弹。
   *
   * 切会话的那一帧 subagents 还是上一个会话的数组（清空是 setState，要到下一轮 render 才
   * 生效），所以归属校验收在 shouldAutoOpenSubagentPanel 里，别在这里绕开它直接判数组。
   */
  useEffect(() => {
    if (!sessionId) return;

    if (!shouldAutoOpenSubagentPanel(sessionId, subagents)) return;

    if (isSubagentPreviewTabOpen) return;
    setSelectedSubagent(null);
    setSessionSubagentPreviewTabOpen(true);
    setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.Subagents);
    dispatch(activateArtifactSubagentTab({ sessionId }));
  }, [
    dispatch,
    isSubagentPreviewTabOpen,
    sessionId,
    setSessionActiveSpecialPreviewTab,
    setSessionSubagentPreviewTabOpen,
    subagents,
  ]);

  useEffect(() => {
    const syncBrowserDisplayMode = () => {
      const mode = normalizeBrowserWebAccessConfig(
        configService.getConfig().browserWebAccess,
      ).displayMode;
      setBrowserDisplayMode(mode);
      if (mode === BrowserDisplayMode.External) {
        agentBrowserPreviewTabOpenBySessionRef.current = {};
        unreadAgentBrowserActivityBySessionRef.current = {};
        setIsAgentBrowserPreviewTabOpen(false);
        setHasUnreadAgentBrowserActivity(false);
      }
    };
    window.addEventListener(ConfigServiceEvent.Updated, syncBrowserDisplayMode);
    return () => window.removeEventListener(ConfigServiceEvent.Updated, syncBrowserDisplayMode);
  }, []);

  useEffect(() => {
    if (browserDisplayMode !== BrowserDisplayMode.InApp) return undefined;
    const browserApi = window.electron?.openclaw?.browser;
    if (!browserApi) return undefined;
    return browserApi.onHostState(event => {
      if (!event.sessionId || event.state.tabs.length === 0) return;
      const wasOpen = agentBrowserPreviewTabOpenBySessionRef.current[event.sessionId] === true;
      agentBrowserPreviewTabOpenBySessionRef.current[event.sessionId] = true;
      if (event.sessionId !== sessionId) {
        unreadAgentBrowserActivityBySessionRef.current[event.sessionId] = true;
        return;
      }
      if (!wasOpen) {
        unreadAgentBrowserActivityBySessionRef.current[event.sessionId] = false;
        setIsAgentBrowserPreviewTabOpen(true);
        setHasUnreadAgentBrowserActivity(false);
        setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.AgentBrowser);
        dispatch(activateArtifactAgentBrowserTab({ sessionId: event.sessionId }));
        return;
      }
      const isActivelyViewing = isPanelOpen
        && !activeArtifactPreviewTab
        && activeSpecialPreviewTab === ArtifactSpecialTab.AgentBrowser;
      unreadAgentBrowserActivityBySessionRef.current[event.sessionId] = !isActivelyViewing;
      setIsAgentBrowserPreviewTabOpen(true);
      setHasUnreadAgentBrowserActivity(!isActivelyViewing);
    });
  }, [
    activeArtifactPreviewTab,
    activeSpecialPreviewTab,
    browserDisplayMode,
    dispatch,
    isPanelOpen,
    sessionId,
    setSessionActiveSpecialPreviewTab,
  ]);

  const handleBrowserPreviewAddressChange = useCallback((value: string) => {
    setBrowserPreviewAddress(value);
    patchActiveBrowserTabSnapshot({ address: value });
    if (sessionId) {
      browserPreviewAddressBySessionRef.current[sessionId] = value;
    }
  }, [patchActiveBrowserTabSnapshot, sessionId]);

  const setSessionBrowserLocalServiceContext = useCallback((context: BrowserLocalServiceContext | null) => {
    setBrowserLocalServiceContext(context);
    patchActiveBrowserTabSnapshot({ localServiceContext: context });
    if (!sessionId) return;
    if (context) {
      browserLocalServiceContextBySessionRef.current[sessionId] = context;
    } else {
      delete browserLocalServiceContextBySessionRef.current[sessionId];
    }
  }, [patchActiveBrowserTabSnapshot, sessionId]);

  useEffect(() => {
    const artifactId = browserLocalServiceContext?.artifactId;
    if (!artifactId) return;
    const artifact = rawSessionArtifacts.find(item => item.id === artifactId);
    if (artifact?.type !== ArtifactTypeValue.LocalService || !artifact.localService) return;
    const nextMetadataKey = getLocalServiceProjectMetadataKey(
      artifact.localService.projectDirectory,
      artifact.localService.projectCandidates,
    );
    const currentMetadataKey = getLocalServiceProjectMetadataKey(
      browserLocalServiceContext.projectDirectory,
      browserLocalServiceContext.projectCandidates,
    );
    if (nextMetadataKey === currentMetadataKey) return;
    setSessionBrowserLocalServiceContext({
      ...browserLocalServiceContext,
      projectDirectory: artifact.localService.projectDirectory,
      projectCandidates: artifact.localService.projectCandidates,
    });
  }, [
    browserLocalServiceContext,
    rawSessionArtifacts,
    setSessionBrowserLocalServiceContext,
  ]);

  const clearBrowserHtmlPreviewState = useCallback((targetTabId = activeBrowserPreviewTabIdRef.current) => {
    if (!targetTabId) return;
    const previewSessionId = browserHtmlPreviewSessionIdByTabRef.current[targetTabId];
    if (previewSessionId) {
      void window.electron?.artifact?.destroyPreviewSession(previewSessionId);
    }
    delete browserHtmlPreviewSessionIdByTabRef.current[targetTabId];
    delete browserHtmlPreviewUrlByTabRef.current[targetTabId];
    delete browserHtmlPreviewArtifactIdByTabRef.current[targetTabId];
    if (targetTabId === activeBrowserPreviewTabIdRef.current) {
      patchActiveBrowserTabSnapshot({
        htmlPreviewArtifactId: null,
        htmlPreviewSessionId: null,
        htmlPreviewUrl: null,
      });
      setBrowserHtmlPreviewArtifactId(null);
    }
  }, [patchActiveBrowserTabSnapshot]);

  const handleBrowserPreviewUrlChange = useCallback((value: string) => {
    setBrowserPreviewUrl(value);
    patchActiveBrowserTabSnapshot({ url: value });
    if (sessionId) {
      browserPreviewUrlBySessionRef.current[sessionId] = value;
      const tabId = activeBrowserPreviewTabIdRef.current;
      const htmlPreviewUrl = tabId ? browserHtmlPreviewUrlByTabRef.current[tabId] : undefined;
      if (htmlPreviewUrl && !isSameBrowserPreviewUrl(value, htmlPreviewUrl)) {
        clearBrowserHtmlPreviewState(tabId);
      }
    }
    setBrowserLocalServiceContext(current => {
      if (!current || !value.trim()) return current;
      if (normalizeLocalServiceOrigin(value) === current.origin) return current;
      if (sessionId) {
        delete browserLocalServiceContextBySessionRef.current[sessionId];
      }
      return null;
    });
  }, [clearBrowserHtmlPreviewState, patchActiveBrowserTabSnapshot, sessionId]);

  const handleBrowserPreviewTitleChange = useCallback((value: string) => {
    const nextTitle = value.trim();
    setBrowserPreviewTitle(nextTitle);
    patchActiveBrowserTabSnapshot({ title: nextTitle });
    if (sessionId) {
      if (nextTitle) {
        browserPreviewTitleBySessionRef.current[sessionId] = nextTitle;
      } else {
        delete browserPreviewTitleBySessionRef.current[sessionId];
      }
    }
  }, [patchActiveBrowserTabSnapshot, sessionId]);

  const handleOpenArtifactFileListTab = useCallback(() => {
    setSessionFileListPreviewTabOpen(true);
    setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.FileList);
    if (sessionId) {
      dispatch(activateArtifactFileListTab({ sessionId }));
    }
  }, [dispatch, sessionId, setSessionActiveSpecialPreviewTab, setSessionFileListPreviewTabOpen]);

  const handleActivateArtifactFileListTab = useCallback(() => {
    if (!sessionId) return;
    setSessionFileListPreviewTabOpen(true);
    setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.FileList);
    dispatch(activateArtifactFileListTab({ sessionId }));
  }, [dispatch, sessionId, setSessionActiveSpecialPreviewTab, setSessionFileListPreviewTabOpen]);

  const handleOpenArtifactBrowserTab = useCallback(() => {
    // 「+」是新建标签页语义：在已有标签页之外新开一张空白标签页，绝不覆盖原来的。
    createBrowserPreviewTab();
    setShowArtifactAddMenu(false);
    setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.Browser);
    if (!sessionId) {
      return;
    }
    dispatch(activateArtifactBrowserTab({ sessionId }));
  }, [createBrowserPreviewTab, dispatch, sessionId, setSessionActiveSpecialPreviewTab]);

  const handleOpenArtifactSubagentTab = useCallback(() => {
    setShowArtifactAddMenu(false);
    setSelectedSubagent(null);
    setSessionSubagentPreviewTabOpen(true);
    setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.Subagents);
    if (!sessionId) return;
    dispatch(activateArtifactSubagentTab({ sessionId }));
    void fetchSubagents(sessionId, { showLoading: subagents.length === 0 });
  }, [
    dispatch,
    fetchSubagents,
    sessionId,
    setSessionActiveSpecialPreviewTab,
    setSessionSubagentPreviewTabOpen,
    subagents.length,
  ]);

  const handleSelectSubagent = useCallback((subagent: SubagentSessionSummary) => {
    if (!sessionId) return;
    setSelectedSubagent(subagent);
    setSessionSubagentPreviewTabOpen(true);
    setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.Subagents);
    dispatch(activateArtifactSubagentTab({ sessionId }));
    void fetchSubagents(sessionId, { showLoading: subagents.length === 0 });
  }, [
    dispatch,
    fetchSubagents,
    sessionId,
    setSessionActiveSpecialPreviewTab,
    setSessionSubagentPreviewTabOpen,
    subagents.length,
  ]);

  useEffect(() => {
    const handleSelectSubagentEvent = (event: Event) => {
      const detail = (event as CustomEvent<SubagentSessionSummary | null>).detail;
      if (!detail) {
        setSelectedSubagent(null);
        return;
      }
      if (!sessionId || detail.parentSessionId !== sessionId) return;
      setSelectedSubagent(detail);
      setSessionSubagentPreviewTabOpen(true);
      setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.Subagents);
      dispatch(activateArtifactSubagentTab({ sessionId }));
      void fetchSubagents(sessionId, { showLoading: subagents.length === 0 });
    };

    window.addEventListener(CoworkUiEvent.SelectSubagent, handleSelectSubagentEvent);
    return () => {
      window.removeEventListener(CoworkUiEvent.SelectSubagent, handleSelectSubagentEvent);
    };
  }, [
    dispatch,
    fetchSubagents,
    sessionId,
    setSessionActiveSpecialPreviewTab,
    setSessionSubagentPreviewTabOpen,
    subagents.length,
  ]);

  const handleToggleArtifactPanelExpanded = useCallback(() => {
    setIsArtifactPanelExpanded(value => {
      const nextValue = !value;
      if (!nextValue) {
        setIsExpandedPromptInputHidden(false);
        setIsExpandedConversationPreviewOpen(false);
      }
      return nextValue;
    });
  }, []);

  const handleToggleExpandedPromptInput = useCallback(() => {
    setIsExpandedPromptInputHidden(value => {
      const nextValue = !value;
      if (nextValue) {
        setIsExpandedConversationPreviewOpen(false);
      }
      return nextValue;
    });
  }, []);

  const handleOpenHtmlFileInBrowser = useCallback(async (artifact: Artifact) => {
    if (!sessionId || artifact.type !== ArtifactTypeValue.Html || !artifact.filePath) return;

    setShowArtifactAddMenu(false);
    // 每个 HTML 产物单独开一个浏览器标签页：互不覆盖，也互不销毁对方的预览会话
    const targetTabId = createBrowserPreviewTab();
    setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.Browser);
    setSessionBrowserLocalServiceContext(null);
    dispatch(activateArtifactBrowserTab({ sessionId }));

    const requestId = browserHtmlPreviewRequestIdRef.current + 1;
    browserHtmlPreviewRequestIdRef.current = requestId;
    const previousPreviewSessionId = browserHtmlPreviewSessionIdByTabRef.current[targetTabId];
    try {
      const result = await window.electron?.artifact?.createPreviewSession(artifact.filePath);
      if (
        browserHtmlPreviewRequestIdRef.current !== requestId ||
        currentSession?.id !== sessionId
      ) {
        if (result?.success && result.sessionId) {
          void window.electron?.artifact?.destroyPreviewSession(result.sessionId);
        }
        return;
      }
      if (!result?.success || !result.url || !result.sessionId) {
        // Backing file is missing or unreadable (e.g. a stale or cross-platform
        // path that doesn't resolve on this machine). Fall back to the inline
        // content captured from the write tool so the user can still open the
        // generated HTML instead of seeing a raw ENOENT.
        if (
          artifact.content
          && browserHtmlPreviewRequestIdRef.current === requestId
          && currentSession?.id === sessionId
        ) {
          if (!previousPreviewSessionId) {
            clearBrowserHtmlPreviewState();
          }
          void window.electron?.shell?.openHtmlInBrowser(artifact.content);
          return;
        }
        throw new Error(result?.error || i18nService.t('artifactSourceLoadFailed'));
      }
      if (previousPreviewSessionId && previousPreviewSessionId !== result.sessionId) {
        void window.electron?.artifact?.destroyPreviewSession(previousPreviewSessionId);
      }
      const resolvedPreviewSessionId = result.sessionId;
      const resolvedPreviewUrl = result.url;
      if (targetTabId) {
        browserHtmlPreviewArtifactIdByTabRef.current[targetTabId] = artifact.id;
        browserHtmlPreviewSessionIdByTabRef.current[targetTabId] = resolvedPreviewSessionId;
        browserHtmlPreviewUrlByTabRef.current[targetTabId] = resolvedPreviewUrl;
        commitBrowserTabs(tabs => tabs.map(tab => (
          tab.id === targetTabId
            ? {
                ...tab,
                snapshot: {
                  ...tab.snapshot,
                  htmlPreviewArtifactId: artifact.id,
                  htmlPreviewSessionId: resolvedPreviewSessionId,
                  htmlPreviewUrl: resolvedPreviewUrl,
                },
              }
            : tab
        )));
      }
      setBrowserHtmlPreviewArtifactId(artifact.id);
      handleBrowserPreviewAddressChange(artifact.filePath);
      handleBrowserPreviewUrlChange(result.url);
      handleBrowserPreviewTitleChange('');
    } catch (error) {
      if (!previousPreviewSessionId) {
        clearBrowserHtmlPreviewState();
      }
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: localizeArtifactErrorText(error instanceof Error ? error.message : null) || i18nService.t('artifactSourceLoadFailed'),
      }));
    }
  }, [
    clearBrowserHtmlPreviewState,
    commitBrowserTabs,
    createBrowserPreviewTab,
    currentSession?.id,
    dispatch,
    handleBrowserPreviewAddressChange,
    handleBrowserPreviewTitleChange,
    handleBrowserPreviewUrlChange,
    sessionId,
    setSessionActiveSpecialPreviewTab,
    setSessionBrowserLocalServiceContext,
  ]);

  const handleOpenLocalServiceArtifact = useCallback((artifact: Artifact) => {
    const url = artifact.url || artifact.content;
    if (!url) return;
    const origin = artifact.localService?.origin || normalizeLocalServiceOrigin(url);
    const projectDirectory = artifact.localService?.projectDirectory?.trim();
    handleOpenArtifactBrowserTab();
    setSessionBrowserLocalServiceContext({
      artifactId: artifact.id,
      url,
      origin,
      ...(projectDirectory ? { projectDirectory } : {}),
      ...(artifact.localService?.projectCandidates?.length
        ? { projectCandidates: artifact.localService.projectCandidates }
        : {}),
    });
    handleBrowserPreviewAddressChange(url);
    handleBrowserPreviewUrlChange(url);
    handleBrowserPreviewTitleChange('');
  }, [
    handleBrowserPreviewAddressChange,
    handleBrowserPreviewTitleChange,
    handleBrowserPreviewUrlChange,
    handleOpenArtifactBrowserTab,
    setSessionBrowserLocalServiceContext,
  ]);

  const handleDeployLocalServiceArtifact = useCallback((artifact: Artifact) => {
    if (!sessionId || artifact.type !== ArtifactTypeValue.LocalService) return;
    const url = (artifact.url || artifact.content || '').trim();

    const requestId = localServiceDeploymentRequestIdRef.current + 1;
    localServiceDeploymentRequestIdRef.current = requestId;
    setLocalServiceDeploymentRequest({
      requestId,
      sessionId,
      artifactId: artifact.id,
      url,
      title: artifact.title,
      projectDirectory: artifact.localService?.projectDirectory,
      projectCandidates: artifact.localService?.projectCandidates,
    });
  }, [sessionId]);

  const handleLocalServiceDeploymentRequestConsumed = useCallback((requestId: number) => {
    setLocalServiceDeploymentRequest(current =>
      current?.requestId === requestId ? null : current,
    );
  }, []);

  useEffect(() => {
    setLocalServiceDeploymentRequest(null);
  }, [sessionId]);

  const handleOpenArtifactFileListFromMenu = useCallback(() => {
    setShowArtifactAddMenu(false);
    handleOpenArtifactFileListTab();
  }, [handleOpenArtifactFileListTab]);

  const handleCloseArtifactFileListTab = useCallback(() => {
    const wasActive = !activeArtifactPreviewTab && activeSpecialPreviewTab === ArtifactSpecialTab.FileList;
    setSessionFileListPreviewTabOpen(false);
    if (!sessionId) {
      dispatch(closePanel(undefined));
      return;
    }

    if (!wasActive) return;

    const nextTabId = artifactTabsWithArtifacts[0]?.tab.id;
    if (nextTabId) {
      dispatch(activateArtifactPreviewTab({ sessionId, tabId: nextTabId }));
      return;
    }

    if (isBrowserPreviewTabOpen) {
      setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.Browser);
      dispatch(activateArtifactBrowserTab({ sessionId }));
      return;
    }

    if (isAgentBrowserPreviewTabOpen) {
      setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.AgentBrowser);
      dispatch(activateArtifactAgentBrowserTab({ sessionId }));
      return;
    }

    if (isSubagentPreviewTabOpen) {
      setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.Subagents);
      dispatch(activateArtifactSubagentTab({ sessionId }));
      return;
    }

    dispatch(closePanel({ sessionId }));
  }, [
    activeArtifactPreviewTab,
    activeSpecialPreviewTab,
    artifactTabsWithArtifacts,
    dispatch,
    isAgentBrowserPreviewTabOpen,
    isBrowserPreviewTabOpen,
    isSubagentPreviewTabOpen,
    sessionId,
    setSessionActiveSpecialPreviewTab,
    setSessionFileListPreviewTabOpen,
  ]);

  const handleActivateArtifactBrowserTab = useCallback((targetTabId: string) => {
    if (!sessionId) return;
    activateBrowserPreviewTabById(targetTabId);
    setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.Browser);
    dispatch(activateArtifactBrowserTab({ sessionId }));
  }, [activateBrowserPreviewTabById, dispatch, sessionId, setSessionActiveSpecialPreviewTab]);

  const handleActivateArtifactAgentBrowserTab = useCallback(() => {
    if (!sessionId) return;
    setSessionAgentBrowserPreviewTabOpen(true);
    setSessionAgentBrowserUnread(false);
    setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.AgentBrowser);
    dispatch(activateArtifactAgentBrowserTab({ sessionId }));
  }, [
    dispatch,
    sessionId,
    setSessionActiveSpecialPreviewTab,
    setSessionAgentBrowserPreviewTabOpen,
    setSessionAgentBrowserUnread,
  ]);

  const handleActivateArtifactSubagentTab = useCallback(() => {
    if (!sessionId) return;
    setSessionSubagentPreviewTabOpen(true);
    setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.Subagents);
    dispatch(activateArtifactSubagentTab({ sessionId }));
    void fetchSubagents(sessionId, { showLoading: subagents.length === 0 });
  }, [
    dispatch,
    fetchSubagents,
    sessionId,
    setSessionActiveSpecialPreviewTab,
    setSessionSubagentPreviewTabOpen,
    subagents.length,
  ]);

  const handleCloseArtifactBrowserTab = useCallback((targetTabId: string) => {
    const wasActive = !activeArtifactPreviewTab
      && activeSpecialPreviewTab === ArtifactSpecialTab.Browser
      && targetTabId === activeBrowserPreviewTabIdRef.current;
    // 只关掉这一个标签页，其余浏览器标签页原样保留。
    const closingTab = (sessionId ? browserPreviewTabsBySessionRef.current[sessionId] ?? [] : [])
      .find(tab => tab.id === targetTabId);
    if (closingTab?.snapshot.htmlPreviewSessionId) {
      void window.electron?.artifact?.destroyPreviewSession(closingTab.snapshot.htmlPreviewSessionId);
    }
    delete browserHtmlPreviewSessionIdByTabRef.current[targetTabId];
    delete browserHtmlPreviewUrlByTabRef.current[targetTabId];
    delete browserHtmlPreviewArtifactIdByTabRef.current[targetTabId];
    const remainingBrowserTabs = commitBrowserTabs(tabs => tabs.filter(tab => tab.id !== targetTabId));

    if (!sessionId) {
      dispatch(closePanel(undefined));
      return;
    }

    if (!wasActive) return;

    // 关掉的是当前标签页：优先落到相邻的浏览器标签页
    const nextBrowserTab = remainingBrowserTabs[remainingBrowserTabs.length - 1];
    if (nextBrowserTab) {
      activeBrowserPreviewTabIdRef.current = nextBrowserTab.id;
      setActiveBrowserPreviewTabId(nextBrowserTab.id);
      activeBrowserPreviewTabIdBySessionRef.current[sessionId] = nextBrowserTab.id;
      setBrowserPreviewAddress(nextBrowserTab.snapshot.address);
      setBrowserPreviewUrl(nextBrowserTab.snapshot.url);
      setBrowserPreviewTitle(nextBrowserTab.snapshot.title);
      setBrowserLocalServiceContext(nextBrowserTab.snapshot.localServiceContext);
      setBrowserHtmlPreviewArtifactId(nextBrowserTab.snapshot.htmlPreviewArtifactId);
      setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.Browser);
      dispatch(activateArtifactBrowserTab({ sessionId }));
      return;
    }

    const nextTabId = artifactTabsWithArtifacts[0]?.tab.id;
    if (nextTabId) {
      dispatch(activateArtifactPreviewTab({ sessionId, tabId: nextTabId }));
      return;
    }

    if (isFileListPreviewTabOpen) {
      setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.FileList);
      dispatch(activateArtifactFileListTab({ sessionId }));
      return;
    }

    if (isAgentBrowserPreviewTabOpen) {
      setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.AgentBrowser);
      dispatch(activateArtifactAgentBrowserTab({ sessionId }));
      return;
    }

    if (isSubagentPreviewTabOpen) {
      setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.Subagents);
      dispatch(activateArtifactSubagentTab({ sessionId }));
      return;
    }

    dispatch(closePanel({ sessionId }));
  }, [
    activeArtifactPreviewTab,
    activeSpecialPreviewTab,
    artifactTabsWithArtifacts,
    commitBrowserTabs,
    dispatch,
    isAgentBrowserPreviewTabOpen,
    isFileListPreviewTabOpen,
    isSubagentPreviewTabOpen,
    sessionId,
    setSessionActiveSpecialPreviewTab,
  ]);

  const handleCloseArtifactAgentBrowserTab = useCallback(() => {
    const wasActive = !activeArtifactPreviewTab
      && activeSpecialPreviewTab === ArtifactSpecialTab.AgentBrowser;
    setSessionAgentBrowserPreviewTabOpen(false);
    setSessionAgentBrowserUnread(false);
    if (!sessionId) {
      dispatch(closePanel(undefined));
      return;
    }
    if (!wasActive) return;

    const nextTabId = artifactTabsWithArtifacts[0]?.tab.id;
    if (nextTabId) {
      dispatch(activateArtifactPreviewTab({ sessionId, tabId: nextTabId }));
      return;
    }
    if (isBrowserPreviewTabOpen) {
      setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.Browser);
      dispatch(activateArtifactBrowserTab({ sessionId }));
      return;
    }
    if (isFileListPreviewTabOpen) {
      setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.FileList);
      dispatch(activateArtifactFileListTab({ sessionId }));
      return;
    }
    if (isSubagentPreviewTabOpen) {
      setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.Subagents);
      dispatch(activateArtifactSubagentTab({ sessionId }));
      return;
    }
    if (isUserAttachmentPreviewTabOpen) {
      setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.UserAttachment);
      dispatch(activateArtifactUserAttachmentTab({ sessionId }));
      return;
    }
    dispatch(closePanel({ sessionId }));
  }, [
    activeArtifactPreviewTab,
    activeSpecialPreviewTab,
    artifactTabsWithArtifacts,
    dispatch,
    isBrowserPreviewTabOpen,
    isFileListPreviewTabOpen,
    isSubagentPreviewTabOpen,
    isUserAttachmentPreviewTabOpen,
    sessionId,
    setSessionActiveSpecialPreviewTab,
    setSessionAgentBrowserPreviewTabOpen,
    setSessionAgentBrowserUnread,
  ]);

  const handleCloseArtifactSubagentTab = useCallback(() => {
    const wasActive = !activeArtifactPreviewTab && activeSpecialPreviewTab === ArtifactSpecialTab.Subagents;
    // 用户亲手关掉 —— 把 notBefore 推到当下，此刻之前的 run 别再自动跳出来。
    markSubagentPanelDismissed(sessionId);
    setSessionSubagentPreviewTabOpen(false);
    setSelectedSubagent(null);
    if (!sessionId) {
      dispatch(closePanel(undefined));
      return;
    }

    if (!wasActive) return;

    const nextTabId = artifactTabsWithArtifacts[0]?.tab.id;
    if (nextTabId) {
      dispatch(activateArtifactPreviewTab({ sessionId, tabId: nextTabId }));
      return;
    }

    if (isBrowserPreviewTabOpen) {
      setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.Browser);
      dispatch(activateArtifactBrowserTab({ sessionId }));
      return;
    }

    if (isFileListPreviewTabOpen) {
      setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.FileList);
      dispatch(activateArtifactFileListTab({ sessionId }));
      return;
    }

if (isAgentBrowserPreviewTabOpen) {
      setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.AgentBrowser);
      dispatch(activateArtifactAgentBrowserTab({ sessionId }));
      return;
    }

    if (isUserAttachmentPreviewTabOpen) {
      setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.UserAttachment);
      dispatch(activateArtifactUserAttachmentTab({ sessionId }));
      return;
    }

    dispatch(closePanel({ sessionId }));
  }, [
    activeArtifactPreviewTab,
    activeSpecialPreviewTab,
    artifactTabsWithArtifacts,
    dispatch,
    isAgentBrowserPreviewTabOpen,
    isBrowserPreviewTabOpen,
    isFileListPreviewTabOpen,
    isUserAttachmentPreviewTabOpen,
    sessionId,
    setSessionActiveSpecialPreviewTab,
    setSessionSubagentPreviewTabOpen,
  ]);

  const handleActivateArtifactTab = useCallback((tabId: string) => {
    if (!sessionId) return;
    dispatch(activateArtifactPreviewTab({ sessionId, tabId }));
  }, [dispatch, sessionId]);

  const handleCloseArtifactTab = useCallback((tabId: string) => {
    if (!sessionId) return;
    const remainingTabs = artifactTabsWithArtifacts.filter(({ tab }) => tab.id !== tabId);
    dispatch(closeArtifactPreviewTab({ sessionId, tabId }));
    if (
      remainingTabs.length === 0
      && !isFileListPreviewTabOpen
      && !isBrowserPreviewTabOpen
      && !isAgentBrowserPreviewTabOpen
      && !isSubagentPreviewTabOpen
    ) {
      dispatch(closePanel({ sessionId }));
    }
  }, [
    artifactTabsWithArtifacts,
    dispatch,
    isAgentBrowserPreviewTabOpen,
    isBrowserPreviewTabOpen,
    isFileListPreviewTabOpen,
    isSubagentPreviewTabOpen,
    sessionId,
  ]);

  const handleToggleArtifactPanel = useCallback(() => {
    if (isPanelOpen) {
      setShowArtifactAddMenu(false);
      if (sessionId && autoPreviewPendingTurnId) {
        markAutoPreviewTurnHandled(sessionId, autoPreviewPendingTurnId);
      }
      dispatch(closePanel(sessionId ? { sessionId } : undefined));
      return;
    }

    if (!sessionId) {
      dispatch(togglePanel(undefined));
      return;
    }

    if (hasUnreadAgentBrowserActivity && isAgentBrowserPreviewTabOpen) {
      handleActivateArtifactAgentBrowserTab();
      return;
    }

    if (
      artifactTabsWithArtifacts.length === 0
      && !isFileListPreviewTabOpen
      && !isBrowserPreviewTabOpen
      && !isAgentBrowserPreviewTabOpen
      && !isSubagentPreviewTabOpen
    ) {
      setSessionFileListPreviewTabOpen(true);
      setSessionActiveSpecialPreviewTab(ArtifactSpecialTab.FileList);
      dispatch(activateArtifactFileListTab({ sessionId }));
      return;
    }

    dispatch(togglePanel({ sessionId }));
  }, [
    artifactTabsWithArtifacts.length,
    autoPreviewPendingTurnId,
    dispatch,
    handleActivateArtifactAgentBrowserTab,
    hasUnreadAgentBrowserActivity,
    isAgentBrowserPreviewTabOpen,
    isBrowserPreviewTabOpen,
    isFileListPreviewTabOpen,
    isSubagentPreviewTabOpen,
    isPanelOpen,
    markAutoPreviewTurnHandled,
    sessionId,
    setSessionActiveSpecialPreviewTab,
    setSessionFileListPreviewTabOpen,
  ]);

  useEffect(() => {
    window.addEventListener(CoworkUiEvent.ShortcutToggleArtifacts, handleToggleArtifactPanel);
    return () => {
      window.removeEventListener(CoworkUiEvent.ShortcutToggleArtifacts, handleToggleArtifactPanel);
    };
  }, [handleToggleArtifactPanel]);

  const handleToggleArtifactAddMenu = useCallback(() => {
    setShowArtifactAddMenu(open => !open);
  }, []);

  useLayoutEffect(() => {
    if (!showArtifactAddMenu) {
      setArtifactAddMenuPosition(null);
      return undefined;
    }

    const updateMenuPosition = () => {
      const rect = artifactAddButtonRef.current?.getBoundingClientRect();
      if (!rect) return;
      setArtifactAddMenuPosition({
        left: Math.round(Math.max(8, Math.min(window.innerWidth - 184, rect.right - 176))),
        top: Math.round(rect.bottom + 6),
      });
    };

    updateMenuPosition();
    window.addEventListener('resize', updateMenuPosition);
    window.addEventListener('scroll', updateMenuPosition, true);
    return () => {
      window.removeEventListener('resize', updateMenuPosition);
      window.removeEventListener('scroll', updateMenuPosition, true);
    };
  }, [showArtifactAddMenu]);

  const updateArtifactTabsScrollState = useCallback(() => {
    const element = artifactTabsScrollRef.current;
    if (!element) {
      setArtifactTabsCanScrollLeft(false);
      setArtifactTabsCanScrollRight(false);
      setArtifactTabsIsOverflowing(false);
      return;
    }

    const maxScrollLeft = Math.max(0, element.scrollWidth - element.clientWidth);
    setArtifactTabsCanScrollLeft(element.scrollLeft > 1);
    setArtifactTabsCanScrollRight(element.scrollLeft < maxScrollLeft - 1);
    setArtifactTabsIsOverflowing(element.scrollWidth > element.clientWidth + 1);
  }, []);

  useLayoutEffect(() => {
    const container = artifactTabsScrollRef.current;
    if (!container || !isArtifactPanelVisible) return undefined;

    const animationFrame = window.requestAnimationFrame(() => {
      const activeTab = container.querySelector<HTMLElement>('[data-artifact-preview-active="true"]');
      if (!activeTab) {
        updateArtifactTabsScrollState();
        return;
      }

      const containerRect = container.getBoundingClientRect();
      const activeRect = activeTab.getBoundingClientRect();
      const visibleLeft = containerRect.left;
      const visibleRight = containerRect.right - (shouldPinArtifactAddTab ? 36 : 0);
      const padding = 8;

      if (activeRect.left < visibleLeft + padding) {
        container.scrollLeft -= visibleLeft + padding - activeRect.left;
      } else if (activeRect.right > visibleRight - padding) {
        container.scrollLeft += activeRect.right - visibleRight + padding;
      }

      updateArtifactTabsScrollState();
    });

    return () => {
      window.cancelAnimationFrame(animationFrame);
    };
  }, [
    activeArtifactPreviewTab?.id,
    activeSpecialPreviewTab,
    isArtifactPanelVisible,
    isAgentBrowserPreviewTabOpen,
    isBrowserPreviewTabOpen,
    isFileListPreviewTabOpen,
    shouldPinArtifactAddTab,
    updateArtifactTabsScrollState,
  ]);

  useLayoutEffect(() => {
    const element = artifactTabsScrollRef.current;
    if (!element || !isArtifactPanelVisible) {
      setArtifactTabsCanScrollLeft(false);
      setArtifactTabsCanScrollRight(false);
      setArtifactTabsIsOverflowing(false);
      return undefined;
    }

    updateArtifactTabsScrollState();
    const animationFrame = window.requestAnimationFrame(updateArtifactTabsScrollState);
    element.addEventListener('scroll', updateArtifactTabsScrollState, { passive: true });

    const resizeObserver = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(updateArtifactTabsScrollState)
      : null;
    resizeObserver?.observe(element);

    return () => {
      window.cancelAnimationFrame(animationFrame);
      element.removeEventListener('scroll', updateArtifactTabsScrollState);
      resizeObserver?.disconnect();
    };
  }, [
    activeArtifactPreviewTab?.id,
    activeSpecialPreviewTab,
    artifactPanelMaxWidth,
    artifactPanelMinWidth,
    artifactTabsWithArtifacts.length,
    isArtifactPanelVisible,
    isAgentBrowserPreviewTabOpen,
    isBrowserPreviewTabOpen,
    isFileListPreviewTabOpen,
    panelWidth,
    updateArtifactTabsScrollState,
  ]);

  useEffect(() => {
    if (!showArtifactAddMenu) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (artifactAddMenuRef.current?.contains(target) || artifactAddButtonRef.current?.contains(target)) {
        return;
      }
      setShowArtifactAddMenu(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShowArtifactAddMenu(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showArtifactAddMenu]);

  // content of the tail message(s) changes on every streaming delta, while
  // messagesLength stays flat once the assistant message object exists — so
  // key detection off the actual content, not the array length.
  const firstVisibleMessageId = currentSession?.messages?.[0]?.id;
  const messageContentSignature = useMemo(() => {
    const msgs = currentSession?.messages;
    if (!msgs?.length) return '';
    return msgs
      .slice(-3)
      .map(m => `${m.id}:${m.content?.length ?? 0}:${m.content?.slice(-160) ?? ''}`)
      .join('|');
  }, [currentSession?.messages]);

  // ── 会话产物恢复（library hydrate，2026-11-25 ae60e4c8 治本） ─────────────
  //
  // 重扫 effect 只能扫到当前消息窗口（首屏仅最近 COWORK_MESSAGE_PAGE_SIZE 条）
  // 内的产物锚点；会话早期的产物锚点不在窗口里就恢复不出来，重启后消息流
  // 的产物卡片整体消失，只能靠「我的文件 → 定位到会话」换窗触发重扫才回来。
  // 这里在会话打开时从 library 持久层拉回该会话登记过的全部产物，读盘
  // hydrate 后灌回 redux；窗口重扫继续做增量补充（addArtifact 按同消息
  // 归一化 filePath 去重，两路不会双卡）。
  //
  // 每个会话只拉一次（restoredSessionIdsRef），流式期间不跑 —— 恢复的是
  // 历史存量，不赶在飞轮的时效。
  const restoredSessionIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!sessionId || isStreaming) return;
    if (restoredSessionIdsRef.current.has(sessionId)) return;
    // 进门即标记：effect 依赖 isStreaming，每轮跑完（true→false）都会重进；
    // 不先标记的话每个轮次都会向 library 重复拉一遍。库行在会话存续期不会
    // 变（新产物走重扫/recordCandidates 的增量链路），一次拉取即可。
    restoredSessionIdsRef.current.add(sessionId);

    let cancelled = false;
    const restore = async () => {
      const restored = await fetchRestoredArtifacts(sessionId);
      if (cancelled || restored.length === 0) return;
      const cwd = currentSession?.cwd;
      for (const artifact of restored) {
        if (cancelled) return;
        if (loadedFileIdsRef.current.has(artifact.id)) continue;
        try {
          const loaded = await loadDetectedFileArtifact(artifact, cwd);
          if (cancelled) return;
          if (loaded) {
            loadedFileIdsRef.current.add(artifact.id);
            dispatch(addArtifact({ sessionId, artifact: loaded, defaultProjectDirectory: cwd }));
          } else {
            // 文件读不出来（missing/被移动）：库行 availability 是 available
            // 但盘上已不在。不灌死卡、不重试 —— 下一次会话重开时库侧
            // verifyAvailability 会把它洗成 missing，这条恢复自然消失。
          }
        } catch {
          // 单个产物读盘失败不阻断其余恢复。
        }
        // 与重扫 effect 同一条纪律：批量读盘之间让出一帧，别锁死主线程。
        await yieldToEventLoop();
      }
    };
    void restore();
    return () => {
      // 会话切走时中止在途读盘；标记保留（切回来不重拉，与 loadedFileIdsRef
      // 同生命周期 —— 切会话 effect 会统一重置两者）。
      cancelled = true;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 每会话一次的存量恢复；currentSession?.cwd 只在首跑时读
  }, [sessionId, isStreaming, dispatch]);

  useEffect(() => {
    if (!sessionId || !currentSession?.messages?.length) return;

    try {
      const cwd = currentSession.cwd;
      const detected = collectSessionArtifacts(currentSession.messages, sessionId, cwd);

      for (const artifact of detected) {
        if (artifact.type === ArtifactTypeValue.LocalService) {
          dispatch(addArtifact({ sessionId, artifact, defaultProjectDirectory: cwd }));
        }
      }

      // Keep ordinary file artifacts private until the turn is complete. A
      // write tool can create a readable but incomplete document long before
      // the agent finishes validating and revising it. Live media progress is
      // handled separately by the tool-result effect below.
      const toLoad = isStreaming
        ? []
        : detected.filter(a => a.filePath && !loadedFileIdsRef.current.has(a.id));
      if (toLoad.length === 0) return;

      const loadFiles = async () => {
        for (const artifact of toLoad) {
          try {
            let artifactToLoad = artifact;
            const shouldArchive =
              currentSession.agentId !== 'main'
              && artifact.id.startsWith('artifact-media-')
              && Boolean(artifact.filePath)
              && isOpenClawWorkspaceArtifactPath(artifact.filePath || '');
            if (shouldArchive && window.electron.cowork.archiveWorkspaceArtifact) {
              const archived = await window.electron.cowork.archiveWorkspaceArtifact({
                sessionId,
                sourcePath: artifact.filePath || '',
              });
              if (archived.success && archived.path) {
                artifactToLoad = { ...artifact, filePath: archived.path };
              } else if (!archived.success) {
                console.warn('[ArtifactDetection] failed to archive workspace artifact:', archived.error);
              }
            }
            const loaded = await loadDetectedFileArtifact(artifactToLoad, cwd);
            if (loaded) {
              artifactLoadRetryCountsRef.current.delete(artifact.id);
              loadedFileIdsRef.current.add(artifact.id);
              dispatch(addArtifact({ sessionId, artifact: loaded }));
            } else {
              scheduleArtifactFileLoadRetry(artifact.id);
            }
          } catch {
            scheduleArtifactFileLoadRetry(artifact.id);
          }
          // 每个产物之间让出一帧：一次切会话可能要把整个会话的产物全部读完，
          // 连着跑会把主线程锁死（见 yieldToEventLoop 的注释）。
          await yieldToEventLoop();
        }
      };
      loadFiles();
    } catch (err) {
      console.error('[ArtifactDetection] failed:', err);
    }
  // messagesOffset/尾部消息 id：向上翻历史（prependMessages）只动窗口头部、
  // 尾部 3 条不变，messageContentSignature 不触发 —— 窗口边界进 deps 才能让
  // 新进窗口的历史产物锚点也被扫到（2026-11-25 ae60e4c8：翻历史/定位换窗
  // 之后产物卡片不出现）。尾部首条 id 与 offset 双保险：换窗到相同 offset
  // 但内容不同的场景（分页页长不同）也能触发。
  // eslint-disable-next-line react-hooks/exhaustive-deps -- message content drives re-detection on streaming deltas; dispatch/load are idempotent
  }, [
    sessionId,
    messageContentSignature,
    isStreaming,
    artifactDetectionRetryTick,
    dispatch,
    scheduleArtifactFileLoadRetry,
    currentSession?.messagesOffset,
    firstVisibleMessageId,
  ]);

  useEffect(() => {
    const detectProjectCandidates = window.electron?.shareDeployment?.detectProjectCandidates;
    if (!sessionId || !detectProjectCandidates) return;
    const workingDirectory = currentSession?.cwd || '';
    type DetectProjectCandidatesInput = Parameters<typeof detectProjectCandidates>[0];
    interface PendingResolutionGroup {
      inputKey: string;
      artifactIds: string[];
      request: DetectProjectCandidatesInput;
    }
    const pendingGroups = new Map<string, PendingResolutionGroup>();

    for (const artifact of rawSessionArtifacts) {
      if (artifact.type !== ArtifactTypeValue.LocalService) continue;
      const localServiceUrl = artifact.url || artifact.content;
      if (!localServiceUrl) continue;
      const cachedCandidate = readLocalServiceProjectDirectoryCandidate(sessionId, localServiceUrl);
      const inputKey = getLocalServiceProjectResolutionInputKey(
        artifact,
        workingDirectory,
        cachedCandidate?.directory,
      );
      if (localServiceProjectResolutionKeysRef.current.get(artifact.id) === inputKey) continue;
      localServiceProjectResolutionKeysRef.current.set(artifact.id, inputKey);
      const existingGroup = pendingGroups.get(inputKey);
      if (existingGroup) {
        existingGroup.artifactIds.push(artifact.id);
        continue;
      }
      pendingGroups.set(inputKey, {
        inputKey,
        artifactIds: [artifact.id],
        request: {
          localServiceUrl,
          workingDirectory,
          projectCandidates: getLocalServiceContextCandidates(artifact),
          ...(cachedCandidate?.directory
            ? { cachedProjectDirectory: cachedCandidate.directory }
            : {}),
        },
      });
    }
    if (!pendingGroups.size) return;

    const applyResolution = (
      group: PendingResolutionGroup,
      result: Awaited<ReturnType<typeof detectProjectCandidates>>,
    ) => {
      if (!result?.success || !result.candidates[0]) return;
      for (const artifactId of group.artifactIds) {
        if (localServiceProjectResolutionKeysRef.current.get(artifactId) !== group.inputKey) {
          continue;
        }
        dispatch(updateLocalServiceProjectMetadata({
          sessionId,
          artifactId,
          projectDirectory: result.candidates[0].directory,
          projectCandidates: result.candidates,
        }));
      }
    };

    const scheduleProcessDirectoryRetry = (group: PendingResolutionGroup) => {
      const timerKey = `${sessionId}:${group.inputKey}`;
      if (localServiceProjectRetryTimersRef.current.has(timerKey)) return;
      const timer = window.setTimeout(() => {
        localServiceProjectRetryTimersRef.current.delete(timerKey);
        const hasActiveArtifact = group.artifactIds.some(artifactId =>
          localServiceProjectResolutionKeysRef.current.get(artifactId) === group.inputKey
        );
        if (!hasActiveArtifact) return;
        void detectProjectCandidates(group.request)
          .then(result => {
            applyResolution(group, result);
            if (result?.success && result.candidates[0]) return;
            for (const artifactId of group.artifactIds) {
              if (localServiceProjectResolutionKeysRef.current.get(artifactId) === group.inputKey) {
                localServiceProjectResolutionKeysRef.current.delete(artifactId);
              }
            }
          })
          .catch(() => {
            for (const artifactId of group.artifactIds) {
              if (localServiceProjectResolutionKeysRef.current.get(artifactId) === group.inputKey) {
                localServiceProjectResolutionKeysRef.current.delete(artifactId);
              }
            }
          });
      }, LOCAL_SERVICE_PROCESS_DIRECTORY_RETRY_DELAY_MS);
      localServiceProjectRetryTimersRef.current.set(timerKey, timer);
    };

    void Promise.all(Array.from(pendingGroups.values()).map(async group => {
      try {
        const result = await detectProjectCandidates(group.request);
        return { group, result };
      } catch {
        return { group, result: null };
      }
    })).then(resolutions => {
      for (const { group, result } of resolutions) {
        if (result) applyResolution(group, result);
        const hasProcessDirectory = result?.success && result.candidates.some(candidate =>
          candidate.source === ShareDeploymentCandidateSource.Process ||
          candidate.source === ShareDeploymentCandidateSource.ProcessCwd
        );
        if (!hasProcessDirectory) {
          scheduleProcessDirectoryRetry(group);
        }
      }
    });
  }, [currentSession?.cwd, dispatch, rawSessionArtifacts, sessionId]);

  // Mid-turn artifact detection: detect MEDIA/file artifacts from backfilled tool results
  // while still streaming. The main effect above runs on message content changes with no
  // streaming gate, but only detects from tool_use/link/markdown signals; backfilled
  // tool_result MEDIA tokens are additionally handled here during the turn.
  useEffect(() => {
    if (!sessionId || !isStreaming || !currentSession?.messages?.length) return;

    try {
      const messages = currentSession.messages;
      const cwd = currentSession.cwd;
      const toLoad: Artifact[] = [];

      for (const msg of messages) {
        if (msg.type !== 'tool_result' || !msg.content || !msg.metadata?.isFinal) continue;
        if (loadedFileIdsRef.current.has(msg.id)) continue;

        // Only detect explicit MEDIA: tokens in tool results 鈥?do NOT parse bare file paths
        // here, because tool output (e.g. `ls`) may contain many irrelevant file paths.
        const seenFilePaths = new Set<string>();
        const mediaArtifacts = parseMediaTokensFromText(msg.content, msg.id, sessionId);
        for (const ma of mediaArtifacts) {
          const normalized = ma.filePath ? normalizeFilePathForDedup(ma.filePath) : '';
          if (ma.filePath && !seenFilePaths.has(normalized) && !loadedFileIdsRef.current.has(ma.id)) {
            seenFilePaths.add(normalized);
            toLoad.push(ma);
          }
        }
      }

      if (toLoad.length === 0) return;

      const loadFiles = async () => {
        for (const artifact of toLoad) {
          if (loadedFileIdsRef.current.has(artifact.id)) continue;
          try {
            const loaded = await loadDetectedFileArtifact(artifact, cwd);
            if (loaded) {
              artifactLoadRetryCountsRef.current.delete(artifact.id);
              loadedFileIdsRef.current.add(artifact.id);
              dispatch(addArtifact({ sessionId, artifact: loaded }));
            } else {
              scheduleArtifactFileLoadRetry(artifact.id);
            }
          } catch {
            scheduleArtifactFileLoadRetry(artifact.id);
          }
        }
      };
      loadFiles();
    } catch (err) {
      console.error('[ArtifactDetection:midTurn] failed:', err);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- mid-turn artifact detection for backfilled tool results
  }, [sessionId, messagesLength, isStreaming, artifactDetectionRetryTick, dispatch, scheduleArtifactFileLoadRetry]);
  // Cleanup nav timers on unmount
  useEffect(() => {
    return () => {
      if (navigatingTimerRef.current) clearTimeout(navigatingTimerRef.current);
      if (forcedRailTurnReleaseTimerRef.current) clearTimeout(forcedRailTurnReleaseTimerRef.current);
      artifactLoadRetryTimersRef.current.forEach(timer => window.clearTimeout(timer));
      artifactLoadRetryTimersRef.current = new Set();
      clearScrollToBottomSettleTimers();
    };
  }, [clearScrollToBottomSettleTimers]);

  // Reset nav state when session changes
  useEffect(() => {
    setIsScrollable(false);
    setCurrentRailIndex(-1);
    currentRailIndexRef.current = -1;
    isNavigatingRef.current = false;
    scrollToBottomIntentRef.current = false;
    userDetachedFromBottomRef.current = false;
    clearScrollToBottomSettleTimers();
    turnElsCacheRef.current = [];
    loadedRailRangeRef.current = null;
    isLoadingRailTargetRef.current = false;
    if (navigatingTimerRef.current) clearTimeout(navigatingTimerRef.current);
    if (forcedRailTurnReleaseTimerRef.current) clearTimeout(forcedRailTurnReleaseTimerRef.current);
    forcedRailTurnReleaseTimerRef.current = null;
    setForcedRailTurnIndex(null);
    setHoveredRailIndex(null);
  }, [clearScrollToBottomSettleTimers, currentSession?.id]);

  useEffect(() => {
    const handleOpenShareOptions = (event: Event) => {
      const detail = (event as CustomEvent<CoworkOpenShareOptionsEventDetail>).detail;
      if (!detail?.sessionId || detail.sessionId !== currentSession?.id) return;
      setShowExportOptions(true);
    };

    window.addEventListener(CoworkUiEvent.OpenShareOptions, handleOpenShareOptions);
    return () => {
      window.removeEventListener(CoworkUiEvent.OpenShareOptions, handleOpenShareOptions);
    };
  }, [currentSession?.id]);

  useEffect(() => {
    if (!currentSession?.id || messageRailIndex.length > 0) return;
    void coworkService.loadSessionMessageRailIndex(currentSession.id);
  }, [currentSession?.id, messageRailIndex.length]);

  const loadTextExportMessages = useCallback(async (): Promise<CoworkMessage[]> => {
    if (!currentSession) return [];

    const loadedMessages = currentSession.messages;
    const totalMessages = Math.max(currentSession.totalMessages ?? 0, loadedMessages.length);
    const hasLoadedFullHistory = (currentSession.messagesOffset ?? 0) <= 0 && loadedMessages.length >= totalMessages;
    if (hasLoadedFullHistory) {
      return loadedMessages;
    }

    const result = await window.electron.cowork.getSessionMessages({
      sessionId: currentSession.id,
      limit: Math.max(totalMessages, 1),
      offset: 0,
    });
    if (!result.success || !result.messages) {
      throw new Error(result.error || 'Failed to load session messages for export');
    }

    let storedMessages = result.messages;
    const returnedTotal = result.total ?? totalMessages;
    if (returnedTotal > storedMessages.length) {
      const retryResult = await window.electron.cowork.getSessionMessages({
        sessionId: currentSession.id,
        limit: returnedTotal,
        offset: 0,
      });
      if (retryResult.success && retryResult.messages) {
        storedMessages = retryResult.messages;
      }
    }

    return mergeCoworkTextExportMessages(storedMessages, loadedMessages);
  }, [currentSession]);

  const handleExportText = useCallback(async (format: CoworkTextExportFormatValue) => {
    if (!currentSession || isExportingText) return;
    setIsExportingText(true);
    const timestamp = new Date().toISOString().slice(0, 10);
    const fileName = sanitizeExportFileName(`${currentSession.title}-${timestamp}.${format}`);
    try {
      const messages = await loadTextExportMessages();
      const content = format === CoworkTextExportFormat.Markdown
        ? buildCoworkSessionMarkdown(currentSession, messages, i18nService.t.bind(i18nService))
        : buildCoworkSessionJSON(currentSession, messages);
      const result = await window.electron.cowork.exportSessionText({
        content,
        defaultFileName: fileName,
        fileExtension: format,
      });
      if (result.success && !result.canceled) {
        window.dispatchEvent(new CustomEvent('app:showToast', {
          detail: { message: i18nService.t('coworkExportTextSuccess'), success: true },
        }));
      } else if (!result.canceled) {
        throw new Error(result.error || 'Export failed');
      }
    } catch (error) {
      console.error('Failed to export session text:', error);
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkExportTextFailed'),
      }));
    } finally {
      setIsExportingText(false);
    }
  }, [currentSession, isExportingText, loadTextExportMessages]);

  const handleExportDiagnostics = useCallback(async () => {
    if (!currentSession?.id || isExportingDiagnostics) return;

    setIsExportingDiagnostics(true);
    // Announced up front: the export keeps running for up to a minute after the
    // save dialog closes, and an unannounced wait is what produces repeat clicks.
    window.dispatchEvent(new CustomEvent('app:showToast', {
      detail: i18nService.t('coworkExportDiagnosticsInProgress'),
    }));

    try {
      const result = await coworkService.exportSessionDiagnostics({ sessionId: currentSession.id });
      if (result.canceled) return;

      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: result.success
          ? i18nService.t('coworkExportDiagnosticsSuccess')
          : result.error || i18nService.t('coworkExportDiagnosticsFailed'),
      }));
    } finally {
      setIsExportingDiagnostics(false);
    }
  }, [currentSession?.id, isExportingDiagnostics]);

  const handleShareClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!currentSession || isExportingImage) return;
    const initialScrollTop = scrollContainerRef.current?.scrollTop ?? 0;
    setIsExportingImage(true);

    window.requestAnimationFrame(() => {
      void (async () => {
        try {
          const scrollContainer = scrollContainerRef.current;
          if (!scrollContainer) {
            throw new Error('Capture target not found');
          }
          try {
            const scrollRect = domRectToCaptureRect(scrollContainer.getBoundingClientRect());
            if (scrollRect.width <= 0 || scrollRect.height <= 0) {
              throw new Error('Invalid capture area');
            }

            const scrollContentHeight = Math.max(scrollContainer.scrollHeight, scrollContainer.clientHeight);
            if (scrollContentHeight <= 0) {
              throw new Error('Invalid content height');
            }

            const toContentY = (viewportY: number): number => {
              const y = scrollContainer.scrollTop + (viewportY - scrollRect.y);
              return Math.max(0, Math.min(scrollContentHeight, y));
            };

            const userAnchors = scrollContainer.querySelectorAll<HTMLElement>('[data-export-role="user-message"]');
            const assistantAnchors = scrollContainer.querySelectorAll<HTMLElement>('[data-export-role="assistant-block"]');

            let contentStart = 0;
            let contentEnd = scrollContentHeight;

            if (userAnchors.length > 0) {
              contentStart = toContentY(userAnchors[0].getBoundingClientRect().top);
            } else if (assistantAnchors.length > 0) {
              contentStart = toContentY(assistantAnchors[0].getBoundingClientRect().top);
            }

            if (assistantAnchors.length > 0) {
              const lastAssistant = assistantAnchors[assistantAnchors.length - 1];
              contentEnd = toContentY(lastAssistant.getBoundingClientRect().bottom);
            } else if (userAnchors.length > 0) {
              const lastUser = userAnchors[userAnchors.length - 1];
              contentEnd = toContentY(lastUser.getBoundingClientRect().bottom);
            }

            const maxStart = Math.max(0, scrollContentHeight - 1);
            contentStart = Math.max(0, Math.min(maxStart, Math.round(contentStart)));
            contentEnd = Math.max(contentStart + 1, Math.min(scrollContentHeight, Math.round(contentEnd)));

            const outputHeight = contentEnd - contentStart;

            if (outputHeight > MAX_EXPORT_CANVAS_HEIGHT) {
              throw new Error(`Export image is too tall (${outputHeight}px)`);
            }

            const segmentsEstimate = Math.ceil(outputHeight / Math.max(1, scrollRect.height)) + 1;
            if (segmentsEstimate > MAX_EXPORT_SEGMENTS) {
              throw new Error('Export image is too long');
            }

            const canvas = document.createElement('canvas');
            canvas.width = scrollRect.width;
            canvas.height = outputHeight;
            const context = canvas.getContext('2d');
            if (!context) {
              throw new Error('Canvas context unavailable');
            }

            const captureAndLoad = async (rect: CaptureRect): Promise<HTMLImageElement> => {
              const chunk = await coworkService.captureSessionImageChunk({ rect });
              if (!chunk.success || !chunk.pngBase64) {
                throw new Error(chunk.error || 'Failed to capture image chunk');
              }
              return loadImageFromBase64(chunk.pngBase64);
            };

            scrollContainer.scrollTop = Math.min(contentStart, Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight));
            await waitForNextFrame();
            await waitForNextFrame();

            const maxScrollTop = Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight);
            let contentOffset = contentStart;
            while (contentOffset < contentEnd) {
              const targetScrollTop = Math.min(contentOffset, maxScrollTop);
              scrollContainer.scrollTop = targetScrollTop;
              await waitForNextFrame();
              await waitForNextFrame();

              const chunkImage = await captureAndLoad(scrollRect);
              const sourceYOffset = Math.max(0, contentOffset - targetScrollTop);
              const drawableHeight = Math.min(scrollRect.height - sourceYOffset, contentEnd - contentOffset);
              if (drawableHeight <= 0) {
                throw new Error('Failed to stitch export image');
              }
              const scaleY = chunkImage.naturalHeight / scrollRect.height;
              const sourceYInImage = Math.max(0, Math.round(sourceYOffset * scaleY));
              const sourceHeightInImage = Math.max(1, Math.min(
                chunkImage.naturalHeight - sourceYInImage,
                Math.round(drawableHeight * scaleY),
              ));

              context.drawImage(
                chunkImage,
                0,
                sourceYInImage,
                chunkImage.naturalWidth,
                sourceHeightInImage,
                0,
                contentOffset - contentStart,
                scrollRect.width,
                drawableHeight,
              );

              contentOffset += drawableHeight;
            }

            // Compose final canvas with branded header and footer
            const finalCanvas = await composeExportCanvas(
              canvas,
              currentSession.title,
              currentSession.createdAt,
            );

            const pngDataUrl = finalCanvas.toDataURL('image/png');
            const base64Index = pngDataUrl.indexOf(',');
            if (base64Index < 0) {
              throw new Error('Failed to encode export image');
            }

            const timestamp = formatExportTimestamp(new Date());
            const saveResult = await coworkService.saveSessionResultImage({
              pngBase64: pngDataUrl.slice(base64Index + 1),
              defaultFileName: sanitizeExportFileName(`${currentSession.title}-${timestamp}.png`),
            });
            if (saveResult.success && !saveResult.canceled) {
              window.dispatchEvent(new CustomEvent('app:showToast', {
                detail: { message: i18nService.t('coworkExportImageSuccess'), success: true },
              }));
              return;
            }
            if (!saveResult.success) {
              throw new Error(saveResult.error || 'Failed to export image');
            }
          } finally {
            scrollContainer.scrollTop = initialScrollTop;
          }
        } catch (error) {
          console.error('Failed to export session image:', error);
          window.dispatchEvent(new CustomEvent('app:showToast', {
            detail: i18nService.t('coworkExportImageFailed'),
          }));
        } finally {
          setIsExportingImage(false);
          window.requestAnimationFrame(() => {
            if (scrollContainerRef.current) {
              scrollContainerRef.current.scrollTop = initialScrollTop;
            }
          });
        }
      })();
    });
  };

  // 按比例的滚动位置滑块（贴在轨道左侧）：滚一点动一点。
  // 直接写 DOM —— 每次滚动都要更新，走 state 会让整棵会话树跟着每帧重渲染。
  const syncRailThumb = useCallback((container: HTMLElement | null) => {
    const thumb = railThumbRef.current;
    if (!thumb || !container) return;
    const maxScrollTop = container.scrollHeight - container.clientHeight;
    const fraction = maxScrollTop > 0
      ? Math.min(1, Math.max(0, container.scrollTop / maxScrollTop))
      : 0;
    thumb.style.top = `calc(${fraction} * (100% - ${RAIL_THUMB_HEIGHT}px))`;
  }, []);

  const syncConversationScrollFade = useCallback(() => {
    const container = scrollContainerRef.current;
    const visible = Boolean(container && shouldShowConversationScrollFade(
      container.scrollHeight,
      container.scrollTop,
      container.clientHeight,
    ));
    setShowConversationScrollFade(previous => previous === visible ? previous : visible);
  }, []);

  const handleMessagesScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container || isExportingImage) return;
    probeScrollJitterThrottled(
      'conversation-scroll',
      () => `scroll session=${currentSession?.id ?? 'unknown'} top=${Math.round(container.scrollTop)} height=${container.scrollHeight} client=${container.clientHeight} distance=${Math.round(container.scrollHeight - container.scrollTop - container.clientHeight)} autoScroll=${shouldAutoScrollRef.current} userDetached=${userDetachedFromBottomRef.current} domChildren=${container.children.length}`,
    );
    syncRailThumb(container);
    syncConversationScrollFade();
    const distanceToBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    const scrollToBottomSettled = scrollToBottomIntentRef.current
      && shouldSettleScrollToBottomIntent(distanceToBottom);
    if (scrollToBottomSettled) {
      scrollToBottomIntentRef.current = false;
      clearScrollToBottomSettleTimers();
      userDetachedFromBottomRef.current = false;
      updateShouldAutoScroll(true);
    }
    const nextShouldAutoScroll = shouldAutoScrollForPosition(
      distanceToBottom,
      userDetachedFromBottomRef.current,
      scrollToBottomIntentRef.current,
    );
    if (!scrollToBottomSettled && userDetachedFromBottomRef.current && nextShouldAutoScroll) {
      userDetachedFromBottomRef.current = false;
      logAutoScrollDiagnostic(
        `Auto-scroll reattached at conversation bottom; session=${currentSession?.id ?? 'unknown'}; distanceToBottom=${Math.max(0, Math.round(distanceToBottom))}.`,
      );
    }
    if (!scrollToBottomSettled) {
      updateShouldAutoScroll(nextShouldAutoScroll);
    }

    // Check if content overflows the container (use functional updater to avoid redundant re-renders)
    const scrollable = container.scrollHeight > container.clientHeight;
    setIsScrollable((prev) => (prev === scrollable ? prev : scrollable));
    if (!scrollable) return;

    // Load older messages when scrolled near the top
    if (container.scrollTop <= 80 && !isLoadingMoreMessagesRef.current) {
      const sessionId = currentSession?.id;
      const offset = currentSession?.messagesOffset ?? 0;
      if (sessionId && offset > 0) {
        isLoadingMoreMessagesRef.current = true;
        setIsLoadingMoreMessages(true);
        prevScrollHeightRef.current = container.scrollHeight;
        probeScrollJitter(
          `load-older[trigger] session=${sessionId} offset=${offset} beforeHeight=${container.scrollHeight} client=${container.clientHeight} top=${Math.round(container.scrollTop)}`,
        );
        logDetailDiagnostic(`loading older messages after scrolling near the top for session ${sessionId}; current offset is ${offset}.`);
        coworkService.loadMoreMessages(sessionId).catch(() => {
          prevScrollHeightRef.current = null;
          isLoadingMoreMessagesRef.current = false;
          setIsLoadingMoreMessages(false);
        });
      }
    }


    // Load newer messages when scrolled past the loaded window's bottom.
    // 与上面「加载更老」对称。rail 第一条 / 搜索定位走 loadMessageWindowAroundIndex，
    // 会把窗口整个换到会话前一段（日志里就是 skipped item 0 ... 之后那次 2575px 跳转），
    // 那之后往下滚到底本该继续补消息 —— 但此前从 store 到 service 都没有往「更新」方向
    // 的入口（shouldLoadNewerConversationMessages 写好了却零引用），用户滚到窗口底部就
    // 再也下不来。2026-10-12 接上这条路径。
    if (!isLoadingNewerMessagesRef.current) {
      const newerSessionId = currentSession?.id;
      const loadedCount = currentSession?.messages.length ?? 0;
      const windowOffset = currentSession?.messagesOffset ?? 0;
      const totalCount = currentSession?.totalMessages ?? loadedCount;
      if (
        newerSessionId
        && shouldLoadNewerConversationMessages(
          windowOffset,
          loadedCount,
          totalCount,
          distanceToBottom,
          false,
        )
      ) {
        isLoadingNewerMessagesRef.current = true;
        logDetailDiagnostic(`loading newer messages after scrolling past the loaded window bottom for session ${newerSessionId}; window has ${loadedCount} of ${totalCount} messages from offset ${windowOffset}.`);
        coworkService.loadNewerMessages(newerSessionId).catch(() => false).finally(() => {
          isLoadingNewerMessagesRef.current = false;
        });
      }
    }

    // Skip index recalculation during programmatic navigation
    if (isNavigatingRef.current) return;

    // Use turn-level elements (always in DOM, even for lazy-rendered turns) for scroll detection
    const turnEls = turnElsCacheRef.current;
    const railCount = railItemCountRef.current;
    if (turnEls.length === 0 || railCount === 0) return;

    const loadedMessageCount = currentSession?.messages.length ?? 0;
    const loadedMessageOffset = currentSession?.messagesOffset ?? 0;
    const totalMessageCount = currentSession?.totalMessages ?? loadedMessageCount;
    const hasLoadedSessionEnd = loadedMessageOffset + loadedMessageCount >= totalMessageCount;

    // Only snap to the final rail item when the loaded window includes the real
    // session end. Middle windows can also reach their local bottom, and snapping
    // there would highlight the window's last rail item instead of the visible turn.
    if (hasLoadedSessionEnd && distanceToBottom <= NAV_BOTTOM_SNAP_THRESHOLD) {
      const lastRail = railCount - 1;
      if (currentRailIndexRef.current !== lastRail) {
        logRailNavigationDiagnostic(
          `rail highlight snapped to final item ${lastRail} at session bottom; offset=${loadedMessageOffset}; loaded=${loadedMessageCount}; total=${totalMessageCount}.`,
        );
        currentRailIndexRef.current = lastRail;
        setCurrentRailIndex(lastRail);
      }
      return;
    }

    // Find current turn based on turn element offsetTop
    const scrollTop = container.scrollTop;
    let currentTurn = 0;
    for (let i = 0; i < turnEls.length; i++) {
      if (turnEls[i].offsetTop <= scrollTop + 80) {
        currentTurn = i;
      } else {
        break;
      }
    }

    // Map turn to rail index: check if scrolled past the midpoint of the turn
    // (first half 鈫?user message = first rail item, second half 鈫?assistant = last rail item)
    const range = turnToRailRangeRef.current[currentTurn];
    if (!range) return;
    let railIdx = range.first;
    if (range.first !== range.last) {
      const turnEl = turnEls[currentTurn];
      const nextTurnTop = currentTurn + 1 < turnEls.length
        ? turnEls[currentTurn + 1].offsetTop
        : container.scrollHeight;
      const turnMid = turnEl.offsetTop + (nextTurnTop - turnEl.offsetTop) / 2;
      if (scrollTop + 80 >= turnMid) {
        railIdx = range.last;
      }
    }

    if (currentRailIndexRef.current !== railIdx) {
      currentRailIndexRef.current = railIdx;
      setCurrentRailIndex(railIdx);
    }
  }, [
    clearScrollToBottomSettleTimers,
    currentSession?.id,
    currentSession?.messages.length,
    currentSession?.messagesOffset,
    currentSession?.totalMessages,
    isExportingImage,
    syncRailThumb,
    syncConversationScrollFade,
    updateShouldAutoScroll,
  ]);

  const handleMessagesWheel = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
    if (!isWheelScrollingAwayFromBottom(event.deltaY)) return;
    if (userDetachedFromBottomRef.current && !scrollToBottomIntentRef.current) return;
    if (isWheelHandledByNestedScroller(event.target, event.currentTarget, event.deltaY)) return;
    detachAutoScrollForUserIntent(AutoScrollDetachSource.ConversationWheel);
  }, [detachAutoScrollForUserIntent]);

  const handleScrollToBottom = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const distanceToBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    const prefersReducedMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const scrollLogMessage = `Scroll to bottom requested for session ${currentSession?.id ?? 'unknown'}; distance was ${Math.max(0, Math.round(distanceToBottom))}px.`;
    console.debug(`[CoworkSessionDetail] ${scrollLogMessage}`);
    window.electron?.log?.fromRenderer?.('debug', 'CoworkSessionDetail', scrollLogMessage);
    clearScrollToBottomSettleTimers();
    userDetachedFromBottomRef.current = false;
    scrollToBottomIntentRef.current = true;
    updateShouldAutoScroll(false);
    container.scrollTo({
      top: container.scrollHeight,
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
    });
    const lastRail = railItemCountRef.current > 0 ? railItemCountRef.current - 1 : -1;
    currentRailIndexRef.current = lastRail;
    setCurrentRailIndex(lastRail);
    const timer = setTimeout(() => {
      if (!scrollToBottomIntentRef.current) return;
      const latestContainer = scrollContainerRef.current;
      if (!latestContainer) return;
      latestContainer.scrollTo({
        top: latestContainer.scrollHeight,
        behavior: 'auto',
      });
      scrollToBottomIntentRef.current = false;
      clearScrollToBottomSettleTimers();
      userDetachedFromBottomRef.current = false;
      updateShouldAutoScroll(true);
    }, SCROLL_TO_BOTTOM_FALLBACK_DELAY_MS);
    scrollToBottomSettleTimersRef.current.push(timer);
  }, [clearScrollToBottomSettleTimers, currentSession?.id, updateShouldAutoScroll]);

  const handleScrollToBottomWheel = useCallback((event: React.WheelEvent<HTMLButtonElement>) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    if (isWheelScrollingAwayFromBottom(event.deltaY)) {
      detachAutoScrollForUserIntent(AutoScrollDetachSource.ScrollToBottomControlWheel);
    }
    const deltaMultiplier = event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? WHEEL_DELTA_LINE_HEIGHT
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? container.clientHeight
        : 1;
    event.preventDefault();
    container.scrollBy({
      left: event.deltaX * deltaMultiplier,
      top: event.deltaY * deltaMultiplier,
      behavior: 'auto',
    });
  }, [detachAutoScrollForUserIntent]);

  const handleRailWheel = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
    const container = railLinesRef.current;
    if (!container) return;

    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
    if (maxScrollTop <= 1) return;

    const deltaMultiplier = event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? WHEEL_DELTA_LINE_HEIGHT
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? container.clientHeight
        : 1;
    const nextScrollTop = Math.max(
      0,
      Math.min(maxScrollTop, container.scrollTop + event.deltaY * deltaMultiplier),
    );
    if (nextScrollTop === container.scrollTop) return;

    event.stopPropagation();
    container.scrollTop = nextScrollTop;
  }, []);

  // Auto-load older messages if content doesn't fill the container (no scrollbar = onScroll never fires)
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || isLoadingMoreMessagesRef.current) return;
    const sessionId = currentSession?.id;
    const offset = currentSession?.messagesOffset ?? 0;
    if (!sessionId || offset <= 0) return;
    if (container.scrollHeight <= container.clientHeight) {
      isLoadingMoreMessagesRef.current = true;
      setIsLoadingMoreMessages(true);
      prevScrollHeightRef.current = container.scrollHeight;
      logDetailDiagnostic(
        `auto-loading older messages because session ${sessionId} content height ${container.scrollHeight} does not exceed viewport height ${container.clientHeight}; current offset is ${offset}.`,
      );
      coworkService.loadMoreMessages(sessionId).catch(() => {
        prevScrollHeightRef.current = null;
        isLoadingMoreMessagesRef.current = false;
        setIsLoadingMoreMessages(false);
      });
    }
  }, [currentSession?.id, currentSession?.messagesOffset, currentSession?.messages.length]);

  // Restore scroll position synchronously before browser paint when messages are prepended
  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || prevScrollHeightRef.current === null) return;
    const newScrollHeight = container.scrollHeight;
    const beforeTop = container.scrollTop;
    container.scrollTop += newScrollHeight - prevScrollHeightRef.current;
    probeScrollJitter(
      `prepend-compensate prevHeight=${prevScrollHeightRef.current} newHeight=${newScrollHeight} delta=${newScrollHeight - prevScrollHeightRef.current} beforeTop=${Math.round(beforeTop)} afterTop=${Math.round(container.scrollTop)} children=${container.children.length}`,
    );
    prevScrollHeightRef.current = null;
    isLoadingMoreMessagesRef.current = false;
    setIsLoadingMoreMessages(false);
    if (scrollToBottomIntentRef.current) {
      requestAnimationFrame(() => {
        const latestContainer = scrollContainerRef.current;
        if (!latestContainer || !scrollToBottomIntentRef.current) return;
        latestContainer.scrollTo({
          top: latestContainer.scrollHeight,
          behavior: 'auto',
        });
      });
    }
  }, [currentSession?.messages.length]);

  const navigateToRailItem = useCallback((
    railIndex: number,
  ) => {
    if (railIndex < 0 || railIndex >= railItemCountRef.current) return;
    const item = railItemsRef.current[railIndex];
    if (!item) return;

    const isNavigatingToLastRailItem = railIndex >= railItemCountRef.current - 1;
    if (!isNavigatingToLastRailItem) {
      scrollToBottomIntentRef.current = false;
      updateShouldAutoScroll(false);
    }

    const container = scrollContainerRef.current;
    const forceRenderRailTurn = (turnIndex: number): void => {
      if (turnIndex < 0) return;
      setForcedRailTurnIndex(turnIndex);
      if (forcedRailTurnReleaseTimerRef.current) {
        clearTimeout(forcedRailTurnReleaseTimerRef.current);
      }
      forcedRailTurnReleaseTimerRef.current = setTimeout(() => {
        forcedRailTurnReleaseTimerRef.current = null;
        setForcedRailTurnIndex(current => (current === turnIndex ? null : current));
      }, RAIL_TARGET_RENDER_RELEASE_DELAY);
    };

    const scrollToRailTarget = (targetRailIndex: number, targetItem: RailItem, requireMessageTarget = false): boolean => {
      const latestContainer = scrollContainerRef.current;
      if (!latestContainer) return false;

      const messageEl = targetItem.messageId
        ? latestContainer.querySelector<HTMLElement>(`[data-rail-message-id="${CSS.escape(targetItem.messageId)}"]`)
        : null;
      if (messageEl) {
        const decision = getRailNavigationDecision(latestContainer, messageEl);
        if (decision.behavior === 'auto') {
          logRailNavigationDiagnostic(
            `rail navigation used instant scroll for item ${targetRailIndex}; reason=${decision.reason}; distance=${Math.round(decision.distance)}px; threshold=${Math.round(decision.threshold)}px.`,
          );
        }
        messageEl.scrollIntoView({ behavior: decision.behavior, block: 'start' });
        return true;
      }

      if (requireMessageTarget) {
        return false;
      }

      const el = messageEl
        ?? latestContainer.querySelector<HTMLElement>(`[data-rail-index="${targetRailIndex}"]`);
      if (el) {
        const decision = getRailNavigationDecision(latestContainer, el);
        if (decision.behavior === 'auto') {
          logRailNavigationDiagnostic(
            `rail navigation used instant scroll for item ${targetRailIndex}; reason=${decision.reason}; distance=${Math.round(decision.distance)}px; threshold=${Math.round(decision.threshold)}px.`,
          );
        }
        el.scrollIntoView({ behavior: decision.behavior, block: 'start' });
        return true;
      }

      const targetTurnIdx = targetItem.turnIndex;
      if (targetTurnIdx >= 0) {
        // Fallback: scroll to the turn element (always in DOM)
        const turnEls = turnElsCacheRef.current;
        if (targetTurnIdx < turnEls.length) {
          const targetEl = turnEls[targetTurnIdx];
          const decision = getRailNavigationDecision(latestContainer, targetEl);
          if (decision.behavior === 'auto') {
            logRailNavigationDiagnostic(
              `rail navigation used instant fallback scroll for item ${targetRailIndex}; reason=${decision.reason}; distance=${Math.round(decision.distance)}px; threshold=${Math.round(decision.threshold)}px.`,
            );
          }
          targetEl.scrollIntoView({ behavior: decision.behavior, block: 'start' });
          return true;
        } else {
          logRailNavigationDiagnostic(`rail navigation skipped item ${targetRailIndex} because target turn ${targetTurnIdx} is not mounted.`);
        }
      } else {
        logRailNavigationDiagnostic(`rail navigation skipped item ${targetRailIndex} because no loaded target was found.`);
      }
      return false;
    };

    const scrollToRenderedRailTarget = (targetRailIndex: number, fallbackItem: RailItem, attempt = 0): void => {
      const latestRailItems = railItemsRef.current;
      const latestItem = latestRailItems[targetRailIndex] ?? fallbackItem;
      if (latestItem.turnIndex >= 0) {
        forceRenderRailTurn(latestItem.turnIndex);
      }

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (scrollToRailTarget(targetRailIndex, latestItem, true)) return;
          if (attempt < RAIL_TARGET_SCROLL_RETRY_LIMIT) {
            scrollToRenderedRailTarget(targetRailIndex, latestItem, attempt + 1);
            return;
          }
          logRailNavigationDiagnostic(
            `rail navigation could not find rendered message for item ${targetRailIndex} after ${attempt + 1} attempts; falling back to turn container.`,
          );
          scrollToRailTarget(targetRailIndex, latestItem);
        });
      });
    };

    isNavigatingRef.current = true;
    if (navigatingTimerRef.current) clearTimeout(navigatingTimerRef.current);
    navigatingTimerRef.current = setTimeout(() => { isNavigatingRef.current = false; }, NAV_SCROLL_LOCK_DURATION);

    if (container && scrollToRailTarget(railIndex, item, true)) {
      currentRailIndexRef.current = railIndex;
      setCurrentRailIndex(railIndex);
      return;
    }

    if (container && item.turnIndex >= 0) {
      scrollToRenderedRailTarget(railIndex, item);
      currentRailIndexRef.current = railIndex;
      setCurrentRailIndex(railIndex);
      return;
    }

    if (container && scrollToRailTarget(railIndex, item)) {
      currentRailIndexRef.current = railIndex;
      setCurrentRailIndex(railIndex);
      return;
    }

    if (!currentSession?.id || isLoadingRailTargetRef.current) return;

    isLoadingRailTargetRef.current = true;
    void coworkService.loadMessageWindowAroundIndex(currentSession.id, item.absoluteIndex).then((loaded) => {
      if (!loaded) return;
      scrollToRenderedRailTarget(railIndex, item);
    }).finally(() => {
      isLoadingRailTargetRef.current = false;
    });

    currentRailIndexRef.current = railIndex;
    setCurrentRailIndex(railIndex);
  }, [currentSession?.id, updateShouldAutoScroll]);

  // lastMessageContent and messagesLength are now sourced from memoized
  // selectors (selectLastMessageContent / selectCurrentMessagesLength)
  // so there is no need to derive them from currentSession here.

  const resolveLocalFilePath = useCallback((href: string, text: string) => {
    const hrefValue = typeof href === 'string' ? href.trim() : '';
    const textValue = typeof text === 'string' ? text.trim() : '';
    if (!hrefValue && !textValue) return null;

    const hrefRootRelative = hrefValue ? parseRootRelativePath(hrefValue) : null;
    if (hrefRootRelative) {
      return hrefRootRelative;
    }

    const hrefPath = hrefValue ? normalizeLocalPath(hrefValue) : null;
    if (hrefPath) {
      if (hrefPath.isRelative && currentSession?.cwd) {
        return toAbsolutePathFromCwd(hrefPath.path, currentSession.cwd);
      }
      if (hrefPath.isAbsolute) {
        return hrefPath.path;
      }
    }

    const textRootRelative = textValue ? parseRootRelativePath(textValue) : null;
    if (textRootRelative) {
      return textRootRelative;
    }

    const textPath = textValue ? normalizeLocalPath(textValue) : null;
    if (textPath) {
      if (textPath.isRelative && currentSession?.cwd) {
        return toAbsolutePathFromCwd(textPath.path, currentSession.cwd);
      }
      if (textPath.isAbsolute) {
        return textPath.path;
      }
    }

    return null;
  }, [currentSession?.cwd]);

  const mapDisplayText = useCallback((value: string): string => {
    return formatAssistantDisplayText(value);
  }, []);

  /**
   * 同名文件兜底的源路径（2026-11-04 会话 0969db78 现场）：模型在最终回复里手写
   * Markdown 链接时把中文目录「龙虾」percent-encode 成了「螃蟹」，文件明明写好了，
   * 客户点开却只得到「文件不存在」。兜底索引只认**模型没参与拼写**的两路证据：
   * 1) 工具写盘回执（`Successfully wrote … to <path>` / `written: <path> … bytes`）；
   * 2) 渲染端从工具入参解析出的产物路径（sessionArtifacts）。
   * 正文里的 markdown 链接**不进**索引 —— 它正是被弄坏的那一路。
   * 3) exec 里跑脚本后的 `ls -l` 行 + 配对命令开头的 `cd` 目录（2026-12-07 会话 b629f77c：
   *    回执只有相对文件名，上面两路一条都收不到）。
   */
  const localFileRescuePaths = useMemo(() => {
    const messages = currentSession?.messages ?? [];
    const receiptPaths: string[] = [];
    for (const message of messages) {
      if (message.type !== 'tool_result' || !message.content) continue;
      receiptPaths.push(...parseWrittenPathReceipts(message.content));
    }
    receiptPaths.push(...collectListingPathReceipts(messages));
    return collectRescueSourcePaths(sessionArtifacts, receiptPaths);
  }, [currentSession?.messages, sessionArtifacts]);
  const localFileRescueResolver = useLocalFileRescueResolver(localFileRescuePaths);

  const handleReEdit = useCallback((message: CoworkMessage) => {
    const ref = promptInputRef.current;
    if (!ref) return;
    void (async () => {
      const metadata = message.metadata as CoworkMessageMetadata | undefined;
      // 落库的消息里只有预览图（metadata.imageAttachments 不入库），原图按预览图带的
      // localPath 读回来 —— 与重试/重发共用同一套还原逻辑，见 restoreImageAttachments。
      const restored = await restoreImageAttachmentsFromMessage(metadata);
      if (!restored.ok) {
        showToast(i18nService.t('coworkImageAttachmentOriginalMissing'));
        return;
      }
      const imageAttachments = restored.attachments as CoworkImageAttachment[];

      // Restore plain text and large-paste cards separately so internal
      // <pasted_text> transport markers never appear in the composer.
      // 2026-11-04 用户报:对话里点「重新编辑」编辑定时任务题目,输入框回填的是
      // 引擎回灌条的原始 content —— `[cron:<id> <name>]` 编号、时间块、近史注入
      // 块和历轮回复全文一大串。回填用气泡同款清洗(parseUserMessageForDisplay
      // 剥掉全部机器包装),编辑所见 = 气泡所见;普通消息该函数原样返回。
      const { text: reEditText, blocks: pastedTexts } = extractPastedTextBlocks(message.content || '');
      const editContent = parseUserMessageForDisplay(reEditText);
      if (message.content?.trim()) {
        ref.setValue(editContent);
      }
      // Restore image attachments (always call to clear previous attachments)
      ref.setImageAttachments(imageAttachments);
      ref.addPastedTexts(pastedTexts);
      const selectedTextSnippets = (metadata?.selectedTextSnippets ?? []) as CoworkSelectedTextSnippet[];
      ref.setSelectedTextSnippets(selectedTextSnippets);
      // Restore active skills
      const skillIds = metadata?.skillIds ?? [];
      dispatch(setActiveSkillIds(skillIds));
      const kitIds = metadata?.kitIds ?? [];
      dispatch(setActiveKitIds(kitIds));
      // Focus the input
      ref.focus();
    })();
  }, [dispatch]);


  const messages = currentSession?.messages;
  const isNewUserWelcomeSession = useMemo(() => (
    messages?.some(message => message.metadata?.kind === CoworkOnboardingMessageKind.NewUserWelcome) ?? false
  ), [messages]);
  // 主会话视图与 ConversationTurnsView 同口径：先过 dropDuplicateCronRunPrompts。
  // cron 会话每轮落两条 user——app 起跑时表面的唤醒条（pendingScheduledTaskRun）
  // + 引擎回灌条（openclawCronRunSessionKey，带 [cron:] 包装/近史/前言），气泡
  // 渲染链（parseUserMessageForDisplay）把后者剥成与前者一模一样的裸 prompt，
  // 不去重时用户看到「任务消息发两遍」（2026-11-27 测试机 93bc8d6d 实锤：
  // 「每日重点新闻简报」每轮双条）。运行历史弹窗（RunSessionModal 的
  // cleanRunMessages）与子代理视图早已各自去重，唯独主视图漏接。
  const displayItems = useMemo(
    () => messages ? buildDisplayItems(dropDuplicateCronRunPrompts(messages)) : [],
    [messages],
  );
  const turns = useMemo(() => buildConversationTurns(displayItems), [displayItems]);
  // 输入框上方错误条的当前状态：会话尾部最新一条有内容的对话消息是错误时才非空。
  // 「重试」点下去要先把当前这条收起来：重试是乐观的，新一轮跑起来之前会话尾部
  // 还挂着那条旧错误，不排除掉的话错误条会一直杵在那儿（2026-09-22 用户反馈：
  // 点重试半天不关闭）。重试若再失败会落一条**新**的错误消息（新的 messageId），
  // 错误条照常弹出来；换会话时这条排除记录作废。
  const [dismissedErrorMessageId, setDismissedErrorMessageId] = useState<string | null>(null);
  // 点重试时那组错误的 id：错误条收起的同时，对话流里那块报错卡片也得跟着退场。
  // 不记的话，对话流里错误卡片的去留还挂在错误条上（`suppressedErrorIds` 只认
  // 当前错误条），错误条一收，用户点完重试反而看见报错卡片从对话里冒回来 ——
  // 「重试中」的画面里挂着上一轮的报错，和底下那条刚点亮的加载行互相打架
  //（2026-09-28 用户要求：重试过程不属于对话状态，要干净）。
  // 只增不减：重试可能连点多次、每次的组不一样，旧的也该一直藏着。
  const [dismissedErrorGroupIds, setDismissedErrorGroupIds] = useState<readonly string[]>([]);
  // 「上下文写满」那张提问卡片已经处理过的记录（点过 ❌ 或「新建对话」）。
  // 组件内那两个 dismissed* state 是内存态、换会话即清零，单靠它们的话，用户处理完
  // 卡片、从侧边栏点回这个会话，卡片会原样复活（2026-10-12 用户反馈）。所以这份记录
  // 落 localStorage、按会话分表，换会话时重新读回来（见下面那个 effect）。
  //
  // state 里连**会话 id** 一起存，不是为了省一次读，而是因为「新建对话」那条路是
  // **先切走会话、再记账**的：那时组件已经在新会话上了，光看条目会把它错算到新会话
  // 头上（见 recordOutputLimitResolution 的守卫）。
  const [outputLimitResolutions, setOutputLimitResolutions] = useState<{
    sessionId: string;
    entries: readonly OutputLimitPromptResolution[];
  }>({ sessionId: '', entries: [] });
  /**
   * 「这个会话还在超限里」的那份快照 —— 超限形态要**粘住**，不能被同一轮的后续失败顶掉。
   *
   * 「压缩并继续」是两步路：压缩成功之后原样再发一句「继续」，而那一轮**经常仍以失败
   * 收场**（窗口刚压到临界、引擎状态还没缓过来）。那次失败落下来的错误消息与超限那条
   * **形状不同** —— 它的 metadata 里没有 stopReason=length，于是
   * `resolveOutputLimitPromptMode` 返回 null，卡片被「任务执行失败」错误条顶掉：
   * 用户面前只剩一个「重试」按钮，他真正想要的那条「新建对话」出路反而消失了
   *（2026-10-12 用户反馈：「我说开新对话，为啥要报错失败？不需要展示这块的报错啊」）。
   *
   * 所以只要**还没走出超限**（没续上、没开新对话、没点 ❌），形态就一直按超限算。
   * 清掉它的只有四处，都在「用户真的走出了这个状态」的那一刻：
   *   1. recordOutputLimitResolution（点了 ❌ / 开成了新对话）；
   *   2. 换会话（这份记录本来就带着 sessionId，清掉更干净）；
   *   3. 两条主出路真的续上了（onContinue 没返回 false）；
   *   4. 用户自己发了新消息（handleSubmitPrompt）。
   *
   * 刻意**不**在「activeError 变 null」时清 —— beginErrorBarResend 收错误组时
   * activeError 本来就会短暂变 null，那一刻清了，紧接着的失败就又冒错误条了，
   * 正好把这条修复抵消掉。
   */
  const [stickyOutputLimit, setStickyOutputLimit] = useState<{
    sessionId: string;
    error: ActiveCoworkError;
  } | null>(null);
  /**
   * 本会话**连续自动重试**过几次 —— 「这次回复还没写完」那一形态专用。
   *
   * ⚠️ 2026-10-19 用户拍板**推翻**了 2026-10-10 定的「走提问卡片」：`replyTruncated`
   *（模型被输出长度上限截断、但这一轮**有可见输出**）不再弹那张「继续 / 新建对话」的
   * 卡片 —— 没必要问。用户原话：「为什么要展示这块的选择？默认走重试，不要走新建对话」，
   * 现场视频里就是这张卡片（标题「这次回复还没写完」）。
   *
   * 同一天用户把「补发一句『继续』」那版也否了：「我们三次重试要能直接类似人家手动重试的
   * 效果懂么？而不是直接重新调用，那没有意义」。所以自动那几次发出去的**就是重试载荷**
   *（上一条 user 消息原文 + 技能 / 附件 / 选文，整轮重跑），与手动点错误条上的「重试」
   * 共用 retryActiveErrorOnce，一字不差。
   *
   * ⚠️ 只改 `replyTruncated` 这一种形态。另两种（`contextFull` 上下文写满、
   * `compactionFailed` 自动整理没腾出空间）**照旧弹卡片**：它们真有「要不要新建对话」
   * 的分歧，而且原样重发必然再撞一次，不是重发一遍就能过去的。
   *
   * 为什么还要数次数：自动重试**可能连续撞墙**（重跑、又撞上限、又落一条超限错误）。
   * 撞满 REPLY_TRUNCATED_AUTO_CONTINUE_LIMIT 次就停手，改由 warning 错误条接手
   *（按钮是手动重试，见 replyTruncatedFallback）。
   *
   * 计数在四处归零，都是「这一轮从头再来」的那一刻：换会话（见下面那个 effect）、
   * 用户自己发了新消息（handleSubmitPrompt）、点错误条上的重试（handleRetryActiveError）、
   * 点气泡上的「重新发送」（handleResendMessage）。后两处是 2026-10-19 补的 ——
   * 它们不走 handleSubmitPrompt，漏掉就会让「撞满上限 → 点重试」之后计数仍留在上限，
   * 重试后的新回合再撞一次就又被推到 warning 上，自动重试等于被永久关掉。
   * 刻意不按「成功一次就归零」—— 连续撞墙正是要数的那种形态。
   *
   * 命名里的「continue」是历史遗留（`autoContinueState` / `autoContinueCount` /
   * `autoContinuedErrorIdsRef` / `REPLY_TRUNCATED_AUTO_CONTINUE_LIMIT`）：早先这里发的
   * 是「继续」，2026-10-19 改成重发上一条用户消息 —— 语义变了、名字没跟着动，别照着名字
   * 理解成「续写」。
   */
  const [autoContinueState, setAutoContinueState] = useState<{ sessionId: string; count: number }>(
    { sessionId: '', count: 0 },
  );
  /**
   * 已经自动重试过的超限错误消息 id。
   *
   * 这个 effect 每帧（流式每来一条消息）都会重算，不设这道闸就会把「继续」连发几十遍。
   * 发送**失败**时（引擎没接住、IPC 出错）不靠它重试：那种情况直接把计数顶到上限、
   * 把卡片放回来，比原地连打更可预测（见下面 effect 里那一段）。
   */
  const autoContinuedErrorIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    setDismissedErrorMessageId(null);
    setDismissedErrorGroupIds([]);
    setStickyOutputLimit(null);
    // 换会话 = 换了一条连续线，自动重试的次数从头数（见 autoContinueState）。
    // 那份「已经自动过谁」的记录同样按会话清 —— 它只在一次挂载内防重入，
    // 跨会话留着会白白吃掉新会话第一次自动重试的资格。
    setAutoContinueState({ sessionId: currentSession?.id ?? '', count: 0 });
    autoContinuedErrorIdsRef.current = new Set();
    // 换会话时把「已处理的超限卡片」重新读回来 —— 这一步就是「切走再点回来不许复活」
    // 的全部实现。读的是该会话自己那份记录，不会串到别的会话上。
    setOutputLimitResolutions({
      sessionId: currentSession?.id ?? '',
      entries: currentSession?.id ? readOutputLimitPromptResolutions(currentSession.id) : [],
    });
  }, [currentSession?.id]);
  /** 已处理过的那几条超限错误 id —— activeError 见到它们就当没这条错误条。 */
  const resolvedOutputLimitMessageIds = useMemo(
    () => new Set(outputLimitResolutions.entries.map(resolution => resolution.messageId)),
    [outputLimitResolutions],
  );
  // 会话内模型切换落库失败的提示（CoworkPromptInput 上报）。**本地 UI 态，不进
  // 转录**：切换失败是「这次操作没成」，不是「这一轮任务挂了」，落一条 isError
  // 消息会污染对话流，还会被解析成「当前错误」等于凭空多一轮失败的对话。
  // 2026-09-23 用户要求：模型切换报错不弹 toast，改在输入框上方展示 warning。
  // 清掉它的时机：换会话、下次切换成功、用户继续发消息（见 handleSubmitPrompt）。
  const [modelSwitchFailed, setModelSwitchFailed] = useState(false);
  useEffect(() => {
    setModelSwitchFailed(false);
  }, [currentSession?.id]);
  const handleModelSwitchResult = useCallback((result: 'succeeded' | 'failed') => {
    setModelSwitchFailed(result === 'failed');
  }, []);
  const activeError = useMemo(() => {
    // 2026-09-24 用户要求：输入框上方这条 warning 只在「对话过程中真的报错」时展示。
    // 这里原先还有一份独立的本地判据 —— 会话 override 在 availableModels 里解析不
    // 出来就先弹「当前模型已不可用，请重新选择」（2026-09-22 用户要求，重试也收不掉
    // 的常驻条）。但它在模型列表还没返回时必然命中：列表未就绪时
    // resolveOpenClawModelRef 一定返回 null（见 utils/openclawModelRef 的
    // launch-noise 说明），于是模型好端端的就弹卡片。判据已删 —— warning 一律由
    // 转录里本轮落下的报错消息驱动（resolveActiveCoworkError）。
    // 2026-09-29：不再把 sessionStatus 传给 resolveActiveCoworkError —— 那条「会话停在
    // error + 尾部挂着一条没人回的用户消息就弹兜底报错」的出口已被用户拍板删除（纯靠
    // 状态硬造，会把「其实已经干完了」的轮次也报成失败）。
    // 2026-09-29 补：sessionId 只喂给「错误条没弹」那条日志（用户要求方便下次报错
    // 回收、快速定位），不参与判断。所以依赖里加上 currentSession?.id —— 它是会话
    // 自身的标识，一个会话内不变，不会引起多余重算。
    // 2026-12-09（用户口径）：把本会话的产出文件一并传进去 —— 报错所在的这一轮里有交付
    // 文件时，这一轮算成功，报错走对话流文本、不上 warning。用界面上显示的那份文件列表
    //（sessionArtifacts，已去重），与文件卡片保持一致。
    const resolved = resolveActiveCoworkError(messages, {
      sessionId: currentSession?.id,
      isPostpaid,
      artifacts: sessionArtifacts,
    });
    if (resolved && resolved.messageId === dismissedErrorMessageId) return null;
    // 已经处理过的超限错误（点过 ❌ 或「新建对话」）不再当活动错误 —— 这是「切换会话
    // 再点回来，卡片不许复活」的判据。与上面那条 dismissedErrorMessageId 分工不同：
    // 那条是本次挂载期的乐观收起（重试失败要回滚），这条是跨会话切换的持久记录。
    if (resolved && resolvedOutputLimitMessageIds.has(resolved.messageId)) return null;
    if (resolved) return resolved;
    return null;
  }, [currentSession?.id, dismissedErrorMessageId, isPostpaid, messages, resolvedOutputLimitMessageIds, sessionArtifacts]);
  // 活动时间线的最后一条是不是「正在重试」。主进程在重试**发起**时会广播它 —— 自动重试
  //（同模型重驱 / 换模型重发）与手动点「重试」走的是同一个广播。
  const isRetryingLatestActivity = currentActivityTimeline[currentActivityTimeline.length - 1]?.stage
    === CoworkActivityStage.Retrying;
  // 2026-12-09 用户口径：这一轮还在执行时，由转录报错驱动的那条 warning 不显示（判据与理由见
  // isTranscriptTurnStillRunning）。⚠️ 只影响「显示」：activeError 本身不动 —— 下面
  // 「流式状态残留自动复位」那段 effect 需要它非空才能把卡死的执行态复位。
  const transcriptTurnStillRunning = isTranscriptTurnStillRunning({
    sessionStatus: currentSession?.status,
    isContextBusy,
    hasRunningSubagents,
    // 自动重试与手动重试发起时，主进程都会广播 Retrying。判据与 isTurnRetrying 不同：
    // 那个要求末条是 Failed，对不上自动重试发出的 Retrying。
    isRetrying: isRetryingLatestActivity,
  });
  /**
   * 【2026-12-09 用户口径】适用的报错情况：**一轮执行到一半报错，随后触发了重试**
   * （典型现场：工具调用连续失败 12 条 → 自愈链自动重试）。
   *
   * 用户原话：「中断的那一刻应该走 warning，然后重试的时候，属于是执行过程中了，应该在
   * 对话过程中显示 error」「大模型自动重试跟手动重试没区别……只要任务发出，那么就按照
   * 对话过程中处理」。
   *
   * 规则：
   *   ① 报错刚出现、还没有任何重试 → 它是「最新的报错」，走输入框上方的 warning；
   *   ② 重试一发起（自动或手动）→ 它退到对话流里，按 error 文本显示；
   *   ③ 重试后的新一轮如果又报错 → 新报错是「最新的报错」，重新走 warning。
   *
   * 为什么需要这一步：手动点「重试」时 beginErrorBarResend 会把那条报错记进
   * dismissedErrorGroupIds（上面 suppressedErrorIds 据此不再隐藏它，它就回到对话流）。
   * **自动重试没有这一步** —— 而 transcriptTurnStillRunning 只在「正在重试」期间为真，
   * 重试一结束它就变回 false；重试又不往对话记录里落新的用户消息（skipInitialUserMessage），
   * 如果重试后的这一轮什么回复都没产生，那条旧报错后面既没有新消息也没有成功回复，
   * 会被重新当成「最新的报错」弹回 warning。所以在重试发起的那一刻，把当前这条报错按
   * 「已处理」记下来 —— 与手动重试共用同一份记录、同一条规则。
   *
   * ⚠️ 只在「刚开始重试」时记一次（isRetryingLatestActivity 由 false 变 true 的那一帧）：
   * 记录在重试进行期间必须保持不变，否则上面那段「报错后面有了新消息 / 成功回复就放回
   * 对话流」的判断会被反复刷新干扰。
   * ⚠️ 只记**当时正由 warning 显示**的那条（activeError 非空）：重试期间产生的**新**报错
   * 不在此列 —— 那是新一轮的报错，重试结束后它才是最新的，要走 warning（规则 ③）。
   */
  const wasRetryingLatestActivityRef = useRef(false);
  useEffect(() => {
    const justStartedRetrying = isRetryingLatestActivity && !wasRetryingLatestActivityRef.current;
    wasRetryingLatestActivityRef.current = isRetryingLatestActivity;
    if (!justStartedRetrying || !activeError) return;
    const groupIds = activeError.suppressedMessageIds;
    if (groupIds.length === 0) return;
    setDismissedErrorGroupIds(previous => (
      previous.length === 0 ? groupIds : [...new Set([...previous, ...groupIds])]
    ));
  }, [activeError, isRetryingLatestActivity]);
  // 这条活动错误是不是定时任务跑出来的（有 jobId）。有的话错误条按钮走「重新运行
  // 该任务」（见 handleRerunScheduledTask），没有才是普通的「重试」。
  const errorBarCronJobId = activeError?.cronJobId ?? null;
  // 2026-11-20 二次拍板（用户原话「如果定时任务报错是最新的发出，那么走 warning 组件
  // 展示；如果不是最新的，文本形式展示」）→ 三次拍板收口：最新轮照旧走 warning
  // （标题就是 activeError.title，那句「当前余额不足，请企业管理员充值后继续使用」，
  // 不换中性话、不新造文案）；历史轮在消息流里直接渲染**既有的
  // CreditQuotaExhaustedBanner**（见 AssistantTurnBlock 余额横幅分支的注释）。首版闸
  // （cron 落库整块隐藏）已撤掉。运行历史弹窗 / 任务列表照旧。
  // 只要当前这条活动错误是超限形状，就把这次超限记下来 —— 后面同一轮的失败顶上来的
  // 时候，靠这份快照把形态钉回去（判据与理由见 stickyOutputLimit 的说明）。
  // 用**压制后**的 activeError 而不是原始 resolved：用户处置过的超限本来就不该再粘。
  useEffect(() => {
    const sessionId = currentSession?.id;
    if (!sessionId || !activeError) return;
    if (!resolveOutputLimitPromptMode(activeError)) return;
    setStickyOutputLimit(previous => (
      previous?.sessionId === sessionId && previous.error.messageId === activeError.messageId
        ? previous
        : { sessionId, error: activeError }
    ));
  }, [activeError, currentSession?.id]);
  // 对话流里要被错误条收掉的那些错误消息（尾部连着挂的一组，不止一条），查表用。
  // 除了当前错误条接管的那组，还包括点过重试、错误条已经收掉的那些组（见
  // dismissedErrorGroupIds）。
  const suppressedErrorIds = useMemo(() => {
    // 2026-12-09：这一轮还在执行时 warning 不显示，它接管的那组报错必须**回到对话流**
    // —— 用户口径「历史报错走 error 文本的形式」。只藏不显会出现两边都不显示的空档
    // （与 2026-11-18 那条「重试执行期间上一轮报错必须立即回到对话流」同一个道理）。
    const ids = new Set(transcriptTurnStillRunning ? [] : activeError?.suppressedMessageIds ?? []);
    // 2026-11-18 拍板（会话 f24ab248 余额现场）：重试**执行期间**上一轮报错必须
    // 立即回到对话流 —— 用户原话「第二个任务都开始执行了，执行过程中第一个后面
    // 异常没有任何返回」「非要第二个任务执行完了，才显示第一个对话的报错信息」。
    // 旧判据只认 hasSuccessfulReplyAfter（跑成才放回），重试轮执行 1m19s 期间
    // 报错零显示。dismiss 收卡的窗口收缩为「点击重试 → 重发 user 消息落库」那
    // 一两秒交接真空期（09-28「重试过程要干净」的本意也只是这个瞬间，warning
    // 收走、loading 点亮之间不闪旧卡）；重发的 user 消息一落（= 新一轮已在执行，
    // 报错已是历史），卡片立即放回，与 2026-11-11 拍板「历史报错回到消息流原
    // 卡片」同一条规则。IM 镜像等没有 user 唤醒条的会话由成功回复判据兜底（1117）。
    for (const id of dismissedErrorGroupIds) {
      if (hasUserMessageAfter(messages, id)) continue;
      if (hasSuccessfulReplyAfter(messages, id)) continue;
      ids.add(id);
    }
    // 已处理的超限错误：它被 resolvedOutputLimitMessageIds 压掉之后，activeError 就
    // 不再是这组 id 的来源了，不在这里补回来的话，转录里那组报错卡片会冒回来
    //（错误条没了、对话里却挂着报错，比不处理还乱）。
    for (const resolution of outputLimitResolutions.entries) {
      for (const id of resolution.suppressedMessageIds) ids.add(id);
    }
    return ids;
  }, [activeError, dismissedErrorGroupIds, messages, outputLimitResolutions, transcriptTurnStillRunning]);

  /**
   * [2026-11-26 方案 A] 「已被成功回复超越」的错误消息 id 集合 —— 余额族历史错误卡
   * 的降级判据。
   *
   * 现场根因（诊断见 docs/2026-11-26-余额不足误报-换账号重试成功后旧错误卡残留
   * -根因与改造方案.md）：报错账号余额 ¥0.02 撞预扣 403 落了「余额不足」错误卡，
   * 用户换登录到 ¥95,643 的账号后同会话重试**当场成功**（扣的已是新账号），但旧
   * 错误卡是落库消息——会话重载后在消息流里复活，以「当前状态」的视觉强度（余额
   * 大横幅 + 充值指引）杵在成功回复旁边，被读成「重试还是失败」。
   *
   * 判据刻意复用 `hasSuccessfulReplyAfter`（1117 修复「重试后报错卡永久消失」时定
   * 的同源判据，语义 = 该错误之后已有成功回复）：错误已被后续成功轮超越 → 它的
   * 余额指引对「现在」为假（充值了 / 换账号了），横幅降级为普通灰色历史错误卡；
   * **尾部最新的失败**（之后没有成功回复）不在集合里，横幅照常 —— 真没钱时提示
   * 不丢。只降余额族的横幅形态（AssistantTurnBlock 的 isCreditQuotaExhaustedKey
   * 分支）；消息正文 / 技术详情 / 落库数据一律不动，翻旧账不受影响。
   */
  const supersededBalanceErrorIds = useMemo(() => {
    const ids = new Set<string>();
    for (const message of messages ?? []) {
      if (message.type !== 'system') continue;
      if (!isCoworkErrorBearingMessage(message)) continue;
      if (hasSuccessfulReplyAfter(messages, message.id)) ids.add(message.id);
    }
    return ids;
  }, [messages]);

  /**
   * 输出长度上限的两种形态**不走错误条**，改成在输入框槽位问用户一句
   *（2026-10-10 用户拍板：「都交互选择了，不要展示这个……因为我们不属于报错，
   * 是上下文交互提醒」；随后又对着截图定了呈现方式：「我们这块有设计稿啊……
   * agent 交互，替换 data-skin-prompt-input 这个部分的」）。
   *
   * 2026-10-12 补**第三种形态**：引擎的自动整理没能腾出空间（`contextOverflow`，
   * 诊断包 698a3a45）。它和那两个回答的是同一个问题 ——「这段对话装不下了，怎么办」，
   * 所以并到同一个槽位、同一张卡片上（那时它在错误条上只挂得住一个点下去必然失败的
   * 「重试」）。
   *
   * ⚠️ 2026-10-15 第三种形态当天摘过又装回（用户原话：「这块上下文压缩失败，重试，
   * 如果还是失败按照普通报错显示懂么？不然人家不理解。」—— 当天用户澄清那句被读反了：
   * 「要弹，我之前描述的有问题，这块本身是跟 agent 进行的交互功能，进行拆分用的。我是说
   * 对话过程中的上下文压缩失败的报错**要处理**懂么」）。所以三种形态照旧同槽位、同卡片；
   * 「要处理」= 别把引擎的技术判词直接摆给用户，用这套交互接住。
   * 三种形态的来路与出路仍见 outputLimitPrompt.ts 的 resolveOutputLimitPromptMode。
   *
   * 所以它复用**已有的提问卡片**（CoworkQuestionWizard：题面 + 选项 + 跳过/提交），
   * 而不是另造一张专用卡片 —— 超限要不要接着做，本质上就是一次问用户，那套交互
   * 早就做好了、设计稿也在。题意拼装见 outputLimitPrompt.ts，这里只做接线。
   *
   * 判据全在 resolveOutputLimitPromptMode 里（含形态的先后次序），这里只留一句：
   * 裁剪的是这些形态的**呈现方式**，不是 resolveActiveCoworkError 的判定本身 ——
   * 错误条该不该弹、标题怎么起，仍旧全归那边。
   */
  const outputLimitPromptMode = useMemo(() => {
    const live = resolveOutputLimitPromptMode(activeError);
    if (live) return live;
    // 2026-10-31 用户拍板：「模型这一轮没有生成回复」（思考完了、一个字没吐）+ 上下文
    // 占用到 danger 档（≥90%，口径与主进程 resolveContextUsageStatus 同源）时，按
    // 「内容很长、不是报错」处理 —— 复用 contextFull 那张 ask_user 卡片（压缩并继续 /
    // 新建对话），红条 warning 不弹（用户原话：「本身只是内容很长了，不是报错，也不用
    // 开发这块多余的卡片，就直接组件复用就行」）。占用没到 danger 照旧走红条 —— 那种
    // 情形多半是模型偶发没吐字，重试才是正路；contextUsage 没就绪（unknown）时同样
    // 不吞错，按红条走。
    if (
      activeError?.modelNoVisibleReply
      && contextUsage?.status === 'danger'
      && contextUsage.sessionId === currentSession?.id
    ) {
      return 'contextFull';
    }
    // 当前这条错误不是超限形状，但这个会话**还在超限里**（主出路续写又失败了）——
    // 按粘住的那份算：卡片留着、错误条被互斥逻辑挡在外面。理由见 stickyOutputLimit。
    // activeError 为空时不粘：那时对话已经回到正常流，该收的都收掉了。
    if (!activeError || !stickyOutputLimit || stickyOutputLimit.sessionId !== currentSession?.id) return null;
    const allMessages = messages ?? [];
    const stickyIndex = allMessages.findIndex(message => message.id === stickyOutputLimit.error.messageId);
    // 那条超限错误消息已经不在转录里了（被压缩吞掉）—— 上下文整理过，超限已经走出。
    if (stickyIndex < 0) return null;
    // 它**之后**出现过正常 assistant 回复（有正文、没 errorDetail）= 这一轮真续上了，
    // 后面再冒出来的错误就是**新问题**，得照常弹错误条，不能再粘着旧超限。
    // 这是比「onContinue 有没有返回 false」硬得多的判据：请求发出去不等于成功了。
    const recovered = allMessages
      .slice(stickyIndex + 1)
      .some(message => message.type === 'assistant'
        && !message.metadata?.errorDetail
        && Boolean((message.content ?? '').trim()));
    if (recovered) return null;
    return resolveOutputLimitPromptMode(stickyOutputLimit.error);
  }, [activeError, contextUsage, currentSession?.id, messages, stickyOutputLimit]);

  /** 本会话已连续自动重试的次数；记录属于别的会话时按 0 算（换会话那刻已重置，这里是兜底）。 */
  const autoContinueCount = autoContinueState.sessionId === currentSession?.id
    ? autoContinueState.count
    : 0;

  /**
   * 「这次回复还没写完」这一形态 —— 2026-10-19 用户拍板它**再也不用 ask_user 卡片**：
   * 「为什么要展示这块的选择？默认走重试，不要走新建对话」「要么就报错，有那个 warning
   * 的弹出」。理由全在 autoContinueState 的注释里。
   */
  const replyTruncatedMode = outputLimitPromptMode === 'replyTruncated';

  /**
   * 自动重试用满次数之后的落点 —— 这个形态改由 **warning 错误条**接手。
   *
   * 按钮是**重试**（`handleRetryActiveError`）—— 与自动那几次**同一个动作**：把上一条
   * 用户消息原样重发、整轮重跑。自动跑满三次还撞墙，就把「要不要再跑一遍」交回给用户。
   *
   * 与自动重试**互斥**：要么还在自动重跑（没撞满），要么 warning 条出面（撞满了）。
   * 中间没有「弹卡片问一句」这一档。
   *
   * 刻意**不动** `outputLimitPromptMode` 本身：错误条那边的互斥条件写的是
   * `activeError && !outputLimitPromptMode`，把它置空会让引擎那条通用失败文案
   *（「模型请求失败…」）的「重试」在原位置弹出来，标题就跑偏了。这里的条由下面单独的
   * 渲染分支给，标题与动作都另写（标题取超限专属文案，详情仍用引擎给的那份）。
   */
  const replyTruncatedFallback = replyTruncatedMode
    && autoContinueCount >= REPLY_TRUNCATED_AUTO_CONTINUE_LIMIT;

  /**
   * 喂给 CoworkQuestionWizard 的那份「提问」，由 renderer **自己合成**：引擎那侧没有
   * 人在等这个回答，所以回执不走 respondToPermission（那条路会去找引擎的待答问题，
   * 找不到就静默丢掉），由下面的 handleOutputLimitQuestionResponse 就地处置。
   *
   * requestId 由 (sessionId, mode) 决定，所以逐次重渲染不会把它当成一个新问题 ——
   * key 稳定、卡片不重挂载，已勾选的选项不会被打回。
   */
  const outputLimitQuestionPermission = useMemo(() => {
    const sessionId = currentSession?.id;
    if (!outputLimitPromptMode || !sessionId) return null;
    // 「这次回复还没写完」永远不弹卡片 —— 自动重试接手，撞满了走 warning 错误条（2026-10-19）。
    if (replyTruncatedMode) return null;
    return buildOutputLimitPermission(sessionId, outputLimitPromptMode);
  }, [currentSession?.id, outputLimitPromptMode, replyTruncatedMode]);

  // 错误条的「重试」：把出错之前最近一条用户消息原样再发一次（含当时带的图片/
  // 选文）。**不看输入框里的草稿** —— 2026-09-22 用户明确改回这条规则：模型不可用
  // 时的重试就是重试之前那一轮对话。
  //
  // 与对话流程的边界（2026-09-28 核对过，改动只落在渲染位置与下面这份本地态上）：
  // - 写进活动时间线的是**既有**的 `PreparingRequest`，它在 `setActivity` 里本来就是
  //   「这一轮从零开始」的信号（凭它清空上一轮的陈旧时间线，见 coworkSlice），不是
  //   为「重试」新造的阶段。引擎真接手后它照常被后续阶段顶掉 —— 数据层上，重试完
  //   的这一轮与常规一轮没有任何区别。
  // - 活动按 sessionId 存，时间线也只喂最后一轮（历史轮传空），所以既不串会话、
  //   也不在历史轮留痕；跑完 / 失败 / 用户手动停止都会走终态收尾。
  // - 收起错误组只影响对话流里那几张报错卡片的显隐（渲染层抑制），不改进转录、
  //   不改会话状态；换会话、以及重试没发出去，都会还原。
  /**
   * 错误条上「重发一条消息」的公共前置：收起这组错误 + 就地点亮「正在准备请求…」，
   * 并返回一个把这两件事整体撤回的收尾函数（只有消息没送出去时才调）。
   *
   * 「重试」（重发上一条用户消息）与输出长度上限的「继续」（补发一句「继续」）
   * 共用它 —— 两者差别只在发什么，前置与失败回滚完全一样。返回 null 表示当前没有
   * 可操作的活动错误。
   *
   * 这里刻意**不**拿 isSessionBusy 拦门。错误条能显示，就证明这一轮已经落了终态
   *（它只在「尾部最新一条非噪声消息就是这轮的错误」时出现，见 coworkActiveError），
   * 本轮不可能还在跑 —— 此时本地的 busy 位只可能是**残留**。
   *
   * 2026-09-28 用户实证的「只要报错，之后换任何模型都没办法继续」就是被那一拦
   * 挡死的：终态事件没送到 renderer（根因在 openclawRuntimeAdapter 的
   * handleChatError，已修），isStreaming 永远停在 true，点重试就静默 return ——
   * 按钮还被置了灰，用户连「点了没反应」都看不到。既然这个位不会自己好，就只能
   * 在这里放行；残留位由下面 dispatch(setStreaming(true)) 接管，发送没成功再走
   * finishResend 收干净。
   */
  const beginErrorBarResend = useCallback((pendingErrorSnapshot?: ActiveCoworkError | null) => {
    // 默认取当下的活动错误。传快照是给「压缩并继续」用的：它要先把上下文压一遍
    //（异步、而且会往会话里补一条系统消息），等压缩回来时尾部那条错误往往已经不是
    //「最新非噪声消息」了，activeError 自己就算没了。所以那份错误得在点下去那一刻
    // 先扣下来，见 handleCompactAndContinue。
    const pendingError = pendingErrorSnapshot ?? activeError;
    if (!pendingError) return null;
    setDismissedErrorMessageId(pendingError.messageId);
    setDismissedErrorGroupIds(previous => (
      previous.length === 0
        ? pendingError.suppressedMessageIds
        : [...new Set([...previous, ...pendingError.suppressedMessageIds])]
    ));
    // 点下去立刻点亮「正在准备请求…」。重发要走过一段异步链路（技能/kit 解析、
    // 引擎就绪检查、IPC）才轮到 coworkService 去设状态，中间几秒对话下面是空的：
    // warning 收了、loading 还没来，用户不知道点上没点上（2026-09-22 用户反馈：
    // 三秒真空期）。这里就地先设成准备中，发送没成功再撤回来。这条活动能看见 ——
    // 准备阶段同样渲染在本轮末尾那条底部状态行上（见 RuntimeActivityTimeline）。
    const resendSessionId = currentSession?.id;
    const resendRunId = currentActivity?.runId;
    // 消息没送到引擎时，把刚点亮的状态收干净：streaming 位要撤，刚补的那条
    // PreparingRequest 活动也要落一个终态 —— 只撤 streaming 的话，底部状态行
    // 会永远停在「正在准备请求…」扫光、秒数一直涨，看着像卡死（与手动停止
    // 那条「残留 entry 让状态行一直转」同一个坑）。收尾用 `Completed` 而不是清空
    // 时间线：它在状态行上等价于「不显示」，又和手动停止的收尾方式一致；清空会
    // 让底部退回兜底分支，露出发送前的旧提示。
    // 同时把「已经收起」的标记也退回去：消息压根没发出去，错误条和报错卡片都
    // 得回来，否则这一屏既没有操作入口（错误条被 dismissed 挡住）、又没有报错
    // 痕迹（那组错误刚被 dismissedErrorGroupIds 收掉），用户只能干瞪眼。
    const finishResend = () => {
      dispatch(setStreaming(false));
      setDismissedErrorMessageId(null);
      setDismissedErrorGroupIds([]);
      if (!resendSessionId) return;
      dispatch(setActivity({
        sessionId: resendSessionId,
        runId: resendRunId,
        stage: CoworkActivityStage.Completed,
        timestamp: Date.now(),
      }));
    };
    if (resendSessionId) {
      dispatch(setActivity({
        sessionId: resendSessionId,
        stage: CoworkActivityStage.PreparingRequest,
        timestamp: Date.now(),
      }));
      dispatch(setStreaming(true));
    }
    return { pendingError, finishResend };
  }, [
    activeError,
    currentActivity?.runId,
    currentSession?.id,
    dispatch,
  ]);

  /** 由能力选择（skillIds / kitIds）拼出随消息一起发出去的技能路由提示。 */
  const buildSkillRoutingFromSelection = useCallback((
    selectedSkillIds: string[],
    selectedKitIds: string[],
  ) => {
    const kitSkillIds = selectedKitIds.flatMap(
      kitId => getInstalledKitSkillIds(installedKits[kitId]),
    );
    const selectedSkills = [...new Set([...selectedSkillIds, ...kitSkillIds])]
      .map(id => skills.find(skill => skill.id === id))
      .filter((skill): skill is NonNullable<typeof skill> => skill !== undefined);
    return [
      buildSelectedKitContextPrompt(selectedKitIds, marketplaceKits, installedKits),
      buildSelectedSkillRoutingPrompt(selectedSkills),
    ].filter(Boolean).join('\n\n') || undefined;
  }, [installedKits, marketplaceKits, skills]);

  /**
   * 错误条上「重发上一条用户消息」的实际动作 —— **「重试」（错误条按钮）与「这次回复
   * 还没写完」的自动重试**（见下面那个 effect）共用它，两条路发出去的东西**一模一样**：
   * 上一条 user 消息原文 + 当时带的技能 / kit / 图片 / 选文 / 批注，整轮重跑。
   *
   * 2026-10-08 用户拍板「这块没有去充值，永远都是重试」—— 2026-09-28 那版在欠费 /
   * 认证 / 模型类错误上把按钮换成「去充值 / 重新登录 / 切换模型」的动作按钮，现已取消。
   * `coworkActiveError` 派生的 `action` 仍保留：它还在驱动「同一类错误反复出现
   *（≥3 轮）时在技术详情末尾补一句提醒」，只是不再决定按钮的文案与行为。
   *
   * 2026-10-19 用户拍板把「这次回复还没写完」（stopReason=length）**也并进这条路** ——
   * 它原本是补发一句「继续」（`coworkOutputLimitContinuePrompt`，上下文不动、从断点接着
   * 写），被用户否掉，原话：「我们三次重试要能直接类似人家手动重试的效果懂么？而不是
   * 直接重新调用，那没有意义」。所以自动那三次发出去的就是这份重试载荷，与手动点重试
   * 完全同路；撞满三次之后交给 warning 错误条上的同一个「重试」。
   */
  const retryActiveErrorOnce = useCallback(async (): Promise<boolean> => {
    const pending = beginErrorBarResend();
    if (!pending) return false;
    const { pendingError, finishResend } = pending;
    // 重试载荷：优先「出错之前最近一条 user 消息」的正文（activeError 派生时就取好的
    // retryPrompt）。取不到时退回当前已加载窗口里最后一条 user 消息 —— 长会话是分页
    // 加载的，那条消息可能不在尾部窗口里；2026-10-27 起按钮不再置灰，点下去就必须
    // 真的有东西发出去，不能亮着可点却静默返回（这正是本次现场「稍后自己重试不了」
    // 的另一半）。
    const fallbackSource = [...(messages ?? [])].reverse()
      .find(message => message.type === 'user');
    const retryPrompt = pendingError.retryPrompt ?? fallbackSource?.content ?? '';
    // 【2026-12-08 线上 1.2.0，诊断包「合同内容整理(续1)」】重试必须把**原图**一起带回。
    // 落库的 user 消息里只有预览图（metadata.imageAttachments 不入库），所以原先这里取到的
    // imageAttachments 恒为空 —— 带图的那一轮失败后点重试，发出去的是一条没有附件的
    // 请求，模型只能回「没有看到附件」。现场正是如此：用户发了一份 10 页 PDF（渲成 10
    // 张页图）要求整理合同，那一轮超时，之后重发出去的请求图片数是 0。
    // 用户原话：「按道理人家点击重试，肯定是重试之前的模型超时啊」。
    // 现在按预览图带的 localPath 把原图读回来（restoreImageAttachments）；优先取
    // activeError 记下的那条出错消息，取不到再退回窗口里最后一条 user 消息。
    const retryPayloadPreviews = pendingError.retryPayload.imageAttachmentPreviews;
    const attachmentSource = (
      retryPayloadPreviews?.length
        ? { imageAttachmentPreviews: retryPayloadPreviews }
        : fallbackSource?.metadata
    );
    let retryImageAttachments = pendingError.retryPayload.imageAttachments
      ?? fallbackSource?.metadata?.imageAttachments;
    if (!retryImageAttachments?.length && attachmentSource?.imageAttachmentPreviews?.length) {
      const restored = await restoreImageAttachmentsFromMessage(attachmentSource);
      if (!restored.ok) {
        // 原图读不回来（原文件被移走/删除、网络盘断开）。**不能悄悄丢掉附件继续发**：
        // 那等于明知模型看不到图还把请求送出去，用户再等一轮，换来的又是「没有看到
        // 附件」。这里停手并说明原因，错误条原样放回去，用户可以重新选文件后再发。
        finishResend();
        showToast(i18nService.t('coworkImageAttachmentOriginalMissing'));
        return false;
      }
      retryImageAttachments = restored.attachments as CoworkImageAttachment[];
    }
    const retryBrowserAnnotations = pendingError.retryPayload.browserAnnotations
      ?? fallbackSource?.metadata?.browserAnnotations;
    // 连兜底都取不到载荷（这一轮前面根本没有用户消息，比如 IM / 定时任务之外
    // 的自动轮）：engine 的 runTurn 会以 `Prompt is required.` 拒绝，那句英文
    // 既进不了错误条也不告诉用户下一步该干什么。所以在这里就收手，给一句能照做
    // 的提示，而不是发一条注定被拒的空消息。
    if (
      !retryPrompt.trim()
      && !retryImageAttachments?.length
      && !retryBrowserAnnotations?.length
    ) {
      finishResend();
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkRetryNoPayload'),
      }));
      return false;
    }
    const retrySkillIds = pendingError.retryPayload.skillIds ?? [];
    const retryKitIds = pendingError.retryPayload.kitIds ?? [];
    const retrySkillPrompt = buildSkillRoutingFromSelection(retrySkillIds, retryKitIds);
    try {
      const started = await onContinue(
        retryPrompt,
        retrySkillPrompt,
        retryImageAttachments,
        // mediaReferences 不在消息 metadata 里，无法还原
        undefined,
        pendingError.retryPayload.selectedTextSnippets,
        retryBrowserAnnotations,
        undefined,
        { skillIds: retrySkillIds, kitIds: retryKitIds },
      );
      // 没发出去就把 loading 撤回来，别让它一直转。
      if (started === false) {
        finishResend();
        return false;
      }
      return true;
    } catch {
      finishResend();
      return false;
    }
  }, [beginErrorBarResend, buildSkillRoutingFromSelection, messages, onContinue]);

  /**
   * 错误条上的「重试」按钮：点一下 = 把上一条用户消息原样再发一次（动作本身全在
   * retryActiveErrorOnce 里，与自动重试共用一个）。
   */
  const handleRetryActiveError = useCallback(() => {
    // 手动点重试 = 这一轮从头再来，**连续自动重试的账也从头数** —— 与用户自己敲一句话
    // 同一条口径（见 handleSubmitPrompt）。不归零的话，重试后的新回合只要再撞一次输出
    // 上限，计数还是满的，用户会被直接推到那条 warning 上：自动重试对这条会话再也起不来，
    // 等于「点完重试，这个功能就废了」。
    //
    // ⚠️ 归零只留在这一层，别挪进 retryActiveErrorOnce —— 自动重试走的也是那个函数，
    // 在里面归零会让计数永远回到 0，变成一次都停不下来的无限自动重跑。
    setAutoContinueState(previous => ({ sessionId: previous.sessionId, count: 0 }));
    void retryActiveErrorOnce();
  }, [retryActiveErrorOnce]);

  /**
   * 气泡操作区的「重新发送」：把这一条用户消息**以当前时间**再发一次 —— 重跑这一轮。
   *
   * 与错误条上的重试共用同一条发送链路（`onContinue` → continueSession →
   * `store.addMessage({type:'user'})`），主进程那条 addMessage 不传时间戳 =
   * `Date.now()`，所以落定后界面上是一条**新气泡**，时间是此刻。载荷也从这条
   * 消息自己的 metadata 还原，与错误条重试取 `retryPayload` 的口径一致。
   *
   * 为什么不复用 `beginErrorBarResend`：它要拿 `activeError` 才能收错误条、清
   * dismissed 标记，这里的按钮恰恰要在**没有错误**时（会话正常结束，也就是用户
   * 真正会用到它的场合）也能点。所以只借用它「先把正在准备请求点亮」那半段，
   * 收尾一致 —— 没送到就撤回 streaming 位与刚补的那条 PreparingRequest 活动，
   * 否则底部状态行会永远停在「正在准备请求…」扫光、秒数一直涨。
   *
   * 2026-10-14 客户现场（会话 `3fc63920`）：对话里能重跑的入口原本只有错误条，
   * 而它只在尾部是错误时出现；会话正常结束时用户点无可点，只能去点旁边那颗
   * 铅笔（「重新编辑」只回填输入框），于是「点了没反应、底下时间还是旧的」。
   */
  const handleResendMessage = useCallback((message: CoworkMessage) => {
    const metadata = message.metadata as CoworkMessageMetadata | undefined;
    const skillIds = metadata?.skillIds ?? [];
    const kitIds = metadata?.kitIds ?? [];
    const resendSkillPrompt = buildSkillRoutingFromSelection(skillIds, kitIds);
    const resendSessionId = currentSession?.id;
    const resendRunId = currentActivity?.runId;
    // 重发内容同「重新编辑」的清洗口径(2026-11-04):定时任务会话里的引擎回灌条
    // content 是整段合成 prompt —— 原样 onContinue 等于把前言、近史块当用户输入
    // 再发一遍给引擎。剥掉机器包装后重发的是用户真实说过的那句。普通消息不受影响。
    const resendContent = parseUserMessageForDisplay(message.content || '');
    // 同上：重跑这一轮 = 连续自动重试的账从头数。这条路在**没有错误**时也能点
    //（会话正常结束时的「重新发送」），那时计数本来就该是 0，顺手归零没有副作用。
    setAutoContinueState(previous => ({ sessionId: previous.sessionId, count: 0 }));
    const finishResend = () => {
      dispatch(setStreaming(false));
      if (!resendSessionId) return;
      dispatch(setActivity({
        sessionId: resendSessionId,
        runId: resendRunId,
        stage: CoworkActivityStage.Completed,
        timestamp: Date.now(),
      }));
    };
    if (resendSessionId) {
      dispatch(setActivity({
        sessionId: resendSessionId,
        runId: resendRunId,
        stage: CoworkActivityStage.PreparingRequest,
        timestamp: Date.now(),
      }));
      dispatch(setStreaming(true));
    }
    void (async () => {
      try {
        const started = await onContinue(
          resendContent,
          resendSkillPrompt,
          metadata?.imageAttachments,
          // mediaReferences 不在消息 metadata 里，无法还原
          undefined,
          metadata?.selectedTextSnippets,
          metadata?.browserAnnotations,
          undefined,
          { skillIds, kitIds },
        );
        // 没发出去就把 loading 撤回来，别让它一直转。
        if (started === false) finishResend();
      } catch {
        finishResend();
      }
    })();
  }, [
    buildSkillRoutingFromSelection,
    currentActivity?.runId,
    currentSession?.id,
    dispatch,
    onContinue,
  ]);

  /**
   * 定时任务会话里错误条的主按钮：**重跑那个任务**，不是重发上一条用户消息。
   *
   * 2026-10-13 用户现场（会话 `[钉钉] 060600286821508330`）：点「重试」后对话页确实
   * 重发了一轮，但钉钉没收到、定时任务的运行历史也没多一条。原因是重试走
   * `onContinue`（= continueSession，普通对话轮），没有 job 上下文，引擎不会按
   * `delivery.mode = announce` 投递。走 ScheduledTaskIpc.RunManually →
   * cronJobService.runJob 才是「重跑任务」那条路（按钮文案 2026-10-19 起就叫
   * 「重试」，与默认相同 —— 差别在动作）：投递照常、运行记录照常。
   *
   * 2026-11-13 再补 resumeIfPaused：用户跑着任务时手动把开关关了（暂停），点
   * 「重试」后这一轮照跑，但开关仍关着 —— 跑完列表显示「已完成」+「已暂停」，
   * 用户读成「任务没恢复」。重试带上这个旗子，service 会先把开关打开再派发；
   * 「立即运行」（详情页 / 列表卡片）不带 —— 那是测一轮，不该重新武装计划。
   *
   * 失败时 runManually 自己已经 toast + 解锁按钮（见 services/scheduledTask.ts），
   * 这里不再补一层提示；`.catch` 只为吞掉未处理的 rejection。
   */
  const handleRerunScheduledTask = useCallback((jobId: string) => {
    // 乐观收起错误条与对话流里的报错卡片 —— 与普通重试（beginErrorBarResend）的
    // 收起同一套记账。原先这条路径只派发 runManually，不动错误条：左侧列表立刻
    // 转「运行中」，右侧错误条却要等新一轮 cron run started 把任务提示词写进
    // 会话尾部才自然失效，中间几秒到几十秒的空窗里两边状态对不上（2026-11-06
    // 现场：左边转圈、右边报错还杵着）。失败时原样放回：任务没跑起来，这条
    // 错误仍是尾部最新事实，不能只留一闪而过的 toast。
    if (activeError) {
      setDismissedErrorMessageId(activeError.messageId);
      setDismissedErrorGroupIds(previous => (
        previous.length === 0
          ? activeError.suppressedMessageIds
          : [...new Set([...previous, ...activeError.suppressedMessageIds])]
      ));
    }
    void scheduledTaskService
      .runManually(jobId, { resumeIfPaused: true })
      .catch(() => {
        // 失败原因已由 runManually 提示（toast），这里只把刚收起的错误条放回来。
        setDismissedErrorMessageId(null);
        setDismissedErrorGroupIds([]);
      });
  }, [activeError]);

  /**
   * 「这次回复还没写完」的自动重试 —— 2026-10-19 用户拍板取消那张「继续 / 新建对话」
   * 卡片之后的落地（判据与理由全在 autoContinueState 的注释里）。
   *
   * **发出去的东西与手动点重试一模一样**（共用 retryActiveErrorOnce）：用户原话
   * 「我们三次重试要能直接类似人家手动重试的效果懂么？而不是直接重新调用，那没有意义」
   * —— 早先那版补发的是一句光秃秃的「继续」（`coworkOutputLimitContinuePrompt`），
   * 被用户否掉。所以这里不做「补一句话接着写」那一套，直接把上一条 user 消息连同它当时
   * 带的技能 / 附件 / 选文重发一遍，整轮重跑。
   *
   * 触发面刻意收得很窄：
   *   - 只认**活的**超限错误（拿 activeError 现算），不认 sticky 粘住的那份 ——
   *     粘性记录是「压缩并继续之后又失败」的兜底，那时该让用户看见，不该再自动发一轮；
   *   - 同一个错误消息 id 只发一次（autoContinuedErrorIdsRef）—— 这个 effect 每帧都会
   *     重算，不设这道闸会把重试连发几十遍。
   *
   * 不拿 `isSessionBusy` 当闸：错误条那边专门记过这个坑 —— 终态事件没送到 renderer 时
   * `isStreaming` 会留着残留位，拿它当条件等于把唯一的出口焊死，用户看到的就是「一直卡死」
   *（见 CoworkModelErrorNotice 里按钮「一律不禁用」的注释）。activeError 非空本身就说明这一轮
   * 已经落了终态（判据同 resolveActiveCoworkError）。
   *
   * 发送失败**不重发**：直接把计数顶到上限，让 warning 条立刻回来 —— 比原地连打三次
   * 好懂得多，也保证用户永远有一个看得见、点得动的出口。（超限形态既不弹卡片、也不走
   * 普通错误条那条分支，计数不顶上去的话这一屏上会什么都没有。）
   */
  useEffect(() => {
    if (!replyTruncatedMode || replyTruncatedFallback) return;
    const sessionId = currentSession?.id;
    if (!sessionId || !activeError) return;
    // 只看活的超限错误：粘住的那份、以及另外两种形态都不走自动这条路。
    if (resolveOutputLimitPromptMode(activeError) !== 'replyTruncated') return;
    if (autoContinuedErrorIdsRef.current.has(activeError.messageId)) return;
    autoContinuedErrorIdsRef.current.add(activeError.messageId);
    // 计数在**发之前**先加：万一开始那一帧就抛错，也不至于原地无限重试。
    setAutoContinueState(previous => ({
      sessionId,
      count: (previous.sessionId === sessionId ? previous.count : 0) + 1,
    }));
    void retryActiveErrorOnce().then(sent => {
      if (sent) return;
      setAutoContinueState({ sessionId, count: REPLY_TRUNCATED_AUTO_CONTINUE_LIMIT });
    });
  }, [activeError, currentSession?.id, replyTruncatedFallback, replyTruncatedMode, retryActiveErrorOnce]);

  /**
   * 上下文写满那张提醒卡片上的「压缩并继续」。
   *
   * 顺序是**先压缩、再继续**，不能反：此刻手里这份上下文已经把窗口顶穿了（引擎把
   * 输出额度夹到 1 个 token，模型一个字都吐不出来）。原样发一句「继续」出去只会原地
   * 再撞一次 —— 这正是旧版错误条只肯给「新建对话」的理由。压缩把历史收拢之后，同一
   * 句话才有意义。
   *
   * 压缩走的就是上下文圆环那个手动压缩（coworkService.compactContext），不是新造的
   * 通道；压完要不要建议开新对话，由既有的 evaluateSessionHandoff 拿**压缩后**的读数
   * 判（coworkService 里那条 pendingHandoffCompactionBySessionId 的时序就是为了这个）
   * ——「先压缩完了再计算总数据」这条口径落在那里，这里不重复一遍。
   */
  const handleCompactAndContinue = useCallback(async () => {
    const sessionId = currentSession?.id;
    const pendingError = activeError;
    if (!sessionId || !pendingError) return;
    const skillIds = pendingError.retryPayload.skillIds ?? [];
    const kitIds = pendingError.retryPayload.kitIds ?? [];
    const skillPrompt = buildSkillRoutingFromSelection(skillIds, kitIds);
    // 压缩期间刻意不收卡片：这段 Promise 没结完，提问卡片自己就是进行中态（按钮禁用 +
    // 转圈）—— 那次实测压了 221 秒，收掉用户只能干瞪眼。压缩没成也把卡片留着，
    // 用户还能改选「新建对话」。
    //
    // ⚠️ 「压不动」（ok=true 但 compacted=false，引擎回的 Noop）**不算压成**：那时
    // 上下文一点没变，接着发出去的「继续」还是那份顶穿窗口的上下文，必然原地再撞
    // 一次 —— 用户看到的就是「点了没反应、卡片又弹回来」。2026-10-14 诊断包
    // 7edb406b 的会话 `toolResultReducibleChars=0`，正是压不动的那种。
    // 这一支也不用额外收卡片 —— 卡片留着，用户还能改选「新建对话」。
    // （原先这里写着「Noop 会往会话里补一条系统消息，错误条与卡片都会自己消失」，
    // 那句自 2026-10-15 起失效：用户要求不再展示「当前上下文无需压缩」，
    // coworkService.compactContext 已经不写那条消息了。）
    const compaction = await coworkService.compactContext(sessionId).catch(() => null);
    // 引擎里**根本没有这个会话**时，压缩必然回 `reason=no sessionId` —— 那不是失败、
    // 也不是「无需压缩」，是**没有东西可压**：刚换绑出来的新会话（超限卡片「新建
    // 对话」fork 出来的那个）一次都还没跑过，引擎侧的历史是空的。这种会话直接接着
    // 发就行，拿它当「压不成」拦下来，用户看到的就是「点了没反应、还多一句报错」
    //（2026-10-15 现场：换绑到 63742b5c 后点「继续」，主进程日志
    // `compacted=false, reason=no sessionId`）。
    const engineHasNoSession = compaction?.reason === 'no sessionId';
    if (!engineHasNoSession && (!compaction?.ok || !compaction.compacted)) return;
    // 压缩会往会话里补一条系统消息，尾部那条错误因此不再算「最新非噪声消息」，
    // 错误条与卡片都会自己消失 —— 所以用点下去那一刻扣下的快照走公共前置
    //（收错误组 + 点亮「正在准备请求…」）。
    const pending = beginErrorBarResend(pendingError);
    if (!pending) return;
    const { finishResend } = pending;
    try {
      const started = await onContinue(
        i18nService.t('coworkOutputLimitContinuePrompt'),
        skillPrompt,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { skillIds, kitIds },
      );
      if (started === false) finishResend();
    } catch {
      finishResend();
    }
  }, [
    activeError,
    beginErrorBarResend,
    buildSkillRoutingFromSelection,
    currentSession?.id,
    onContinue,
  ]);

  /**
   * 记下「这条超限卡片已经处理过」：落 localStorage（跨会话切换、重启都不复活）+
   * 同步进组件 state（本次挂载期立刻生效，不用等重读）。
   *
   * 用**点下去那一刻扣下的错误快照**，不用当下的 activeError —— 「新建对话」那条路
   * 会先切走会话，回来时 activeError 早就是别的会话的了。
   */
  const recordOutputLimitResolution = useCallback((sessionId: string, error: ActiveCoworkError) => {
    const resolution: OutputLimitPromptResolution = {
      messageId: error.messageId,
      suppressedMessageIds: [...error.suppressedMessageIds],
    };
    writeOutputLimitPromptResolution(sessionId, resolution);
    // 用户已经处置过这次超限（点了 ❌ 或开成了新对话）—— 粘性记录到此为止。
    setStickyOutputLimit(null);
    setOutputLimitResolutions(previous => {
      // 已经切走了（「新建对话」那条路）：内存这份是给当前视图用的，记的是别的会话
      // 的事，塞进来就串味了。持久层已经写好，下次切回那个会话时 effect 会读回来。
      if (previous.sessionId !== sessionId) return previous;
      if (previous.entries.some(entry => entry.messageId === resolution.messageId)) return previous;
      return { sessionId, entries: [...previous.entries, resolution] };
    });
  }, []);

  /**
   * 超限卡片上的「新建对话」：**真的建一个新会话**并切过去，而不是像以前那样只回首页。
   *
   * 走的是长会话「开新对话」那一套（coworkService.startHandoffSession → capsule-only
   * fork），所以新会话带着源会话的连续性胶囊（当前目标 / 最近请求 / 决策 / 已完成 /
   * 涉及文件 / 下一步）接着做，转录里不会堆一坨历史。
   *
   * 源会话**没压缩过**是这条路的常态（用户明确要求点 ❌ 不压缩，这条路同理），所以
   * 胶囊桥的锚点在 store 侧补 —— 见 coworkStore.copyContinuityCapsuleToFork。
   *
   * 三件事在一条流水线上，缺哪一件用户都会卡住（2026-10-14 用户实证）：
   *   1. **建会话**（上面那套）；
   *   2. **就地开跑** —— 光建会话不会发生任何事，用户得自己回一句「继续」（bug 2）；
   *   3. 定时任务会话还要**换绑任务归属** —— 否则任务下一次运行仍落回旧会话（bug 3）。
   *
   * fork 失败（源会话还在跑等）时不记账、也不收盘：用户没有做出有效选择，卡片得留着
   * 让他稍后重试；forkSession 内部已经 toast 过了。
   */
  const handleOutputLimitNewChat = useCallback(async () => {
    const sessionId = currentSession?.id;
    const pendingError = activeError;
    if (!sessionId || !pendingError) return;
    // 定时任务会话走**带换绑**的那条：新对话建出来后，任务的下一次运行要落进它，
    // 而不是回到这个已经装不下的源会话（2026-10-14 用户报的 bug 3）。
    // 判据是源会话自己的 scheduledTaskId —— 引擎侧的定时任务会话都带这一列。
    const rebindsScheduledTask = Boolean(currentSession?.scheduledTaskId);
    const created = rebindsScheduledTask
      ? await coworkService.startScheduledTaskHandoff(sessionId)
      : await coworkService.startHandoffSession(sessionId);
    if (!created) return;
    // 切到新会话之后才记账，记的是**源会话**的账：这样从侧边栏点回原会话，
    // 卡片不会再冒出来。
    recordOutputLimitResolution(sessionId, pendingError);
    // 新会话不再额外记账：超限卡片只由真实的引擎报错驱动（见 outputLimitPrompt），
    // 没有「合成卡片要静音」这回事。
    // 源会话里补一句收尾。换绑那条路做了两件用户看不见的事 —— 任务归属挪到新会话、
    // 源会话在引擎侧的运行被停掉（main 侧 ForkSession → openclawRuntimeAdapter
    // .stopSession）—— 于是这条对话从此不会再被这个任务写入。用户点回来时得看到「任务
    // 去哪了」，否则只剩一段戛然而止的记录（2026-10-15 用户要求：「老的应该显示已在某个
    // 对话里面新执行了」）。与落到新会话的那条小结对称，同样走 appendDirectReply：
    // 只落库、不进引擎上下文，失败不拦路。
    if (rebindsScheduledTask) {
      await coworkService
        .appendDirectReply(sessionId, i18nService.t('coworkOutputLimitRebindNotice'))
        .catch(() => undefined);
    }
    // 新对话落地前是**空的**（capsule-only 不搬转录），先摆一条小结 + 一句问话进去：
    // 用户切过去就有东西可看、可回（2026-10-12 用户要求）。
    //
    // 走 appendDirectReply 而不是当场发一条用户消息：这条是**给用户看的小结**，
    // 不该被引擎当成新指令去执行。它只在本地落库、不进引擎上下文 —— 新对话的上下文
    // 由连续性胶囊负责，这里多塞一份反而会把刚腾出来的空间又占回去。
    // 失败也不拦路：小结没写成，新对话本身仍然是好的。
    await coworkService
      .appendDirectReply(created.id, buildOutputLimitHandoffSummary(messages))
      .catch(() => undefined);
    // 上面那条只**写库**（main 侧就是 coworkStore.addMessage，不广播），界面不会自己
    // 长出来 —— 重新载一次这个会话，小结才是可见的。失败照样不拦路：新对话本身还是好的。
    await coworkService.loadSession(created.id).catch(() => undefined);

    // 然后**真的把这一轮开起来**。上面那条小结只写库、不进引擎上下文，光有它什么
    // 都不会发生 —— 用户看到新对话建好了却停在原地，得自己回一句「继续」
    //（2026-10-14 用户报的 bug 2）。
    //
    // 发的是既有的「继续」提示词，**不是任务原文**：新会话是 capsule-only fork，
    // 上下文由连续性胶囊（含当前目标）提供；重灌原文等于把刚腾出的空间又占回去。
    // 技能路由照抄 handleCompactAndContinue 的形状，行为与「压缩并继续」一致。
    //
    // ⚠️ 最后那个参数（targetSessionId）必须给：此刻 React 还没重渲染，
    // CoworkView 闭包里的 currentSession 仍是**源会话**，不显式指定就会把这一轮打回
    // 那个已经装不下的旧会话 —— 那正是 bug 3 的另一面。
    const skillIds = pendingError.retryPayload.skillIds ?? [];
    const kitIds = pendingError.retryPayload.kitIds ?? [];
    try {
      await onContinue(
        i18nService.t('coworkOutputLimitContinuePrompt'),
        buildSkillRoutingFromSelection(skillIds, kitIds),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { skillIds, kitIds },
        undefined,
        created.id,
      );
    } catch {
      // 开跑失败不拦路：新对话与小结都已经落好，用户在新会话里发一句照样能继续。
    }
  }, [
    activeError,
    buildSkillRoutingFromSelection,
    currentSession?.id,
    currentSession?.scheduledTaskId,
    messages,
    onContinue,
    recordOutputLimitResolution,
  ]);

  /**
   * 提问卡片上的回答。三条出路：
   *
   * - **主出路**（整理后继续 / 直接继续）：就地开工，卡片交给 activeError 的自然变化
   *   收拾 —— 压缩成功会往会话里补一条系统消息，尾部那条错误不再算「最新」，activeError
   *   变 null，卡片自己消失；压不动则把卡片留着（用户还能改选「新建对话」）。
   *   `compactionFailed`（引擎的自动整理已经失败过一次）走的也是这条：手动整理与自动
   *   整理不是同一个触发时机，再试一次有意义 —— 引擎那条原文自己就把 `/compact` 列为
   *   出路之一。
   * - **「新建对话」**：建一个带着胶囊上下文的新会话、**就地继续这一轮**并切过去；
   *   定时任务会话还要把任务归属换绑到新会话，原会话降为普通历史。
   * - **关掉卡片（右上角 ❌）**：这轮到此为止 —— 不压缩、不续写。定时任务会话里
   *   还要**停掉任务本身**（停用）并补一句结束语，见下面那段的说明。
   *
   * 判据与理由都在 resolveOutputLimitChoice 里，这里不重复。
   *
   * 三条路都 **await 到底再返回**：`onRespond` 的 Promise 只要没结，提问卡片自己就是
   * 进行中态。压缩那段实测能跑 221 秒，没有这层反馈用户只会以为点空了。
   */
  const handleOutputLimitQuestionResponse = useCallback(
    async (result: CoworkPermissionResult): Promise<boolean> => {
      const mode = outputLimitPromptMode;
      if (!mode) return false;

      const choice = resolveOutputLimitChoice(result, mode);

      // 关掉卡片：结束本轮。卡片靠这份记账消失（activeError 被压掉），而不是靠
      // 会话被清空 —— 用户还在这个会话里，接着发消息就该接着这个会话走。
      //
      // **定时任务会话例外**（2026-10-14 用户要求）：❌ 不只是「结束本轮」，还要
      // 停掉任务本身 + 给一句结束语 —— 否则用户以为点了叉任务还在跑。
      // 「停掉任务」= **停用**（enabled=false，任务定义保留，可在定时任务页重新启用），
      // 不是删除；引擎在 disable 时会 requestActiveCronJobCancellation，正在执行的
      // 那一轮被当场取消 —— 这正是「定时任务结束」。
      // jobId 取不到（普通对话）时维持原样：本来就没有任务可停，也没有结束语好说。
      if (choice === 'dismiss') {
        const sessionId = currentSession?.id;
        if (sessionId && activeError) recordOutputLimitResolution(sessionId, activeError);
        const jobId = activeError?.cronJobId ?? null;
        if (sessionId && jobId) {
          // 失败不拦路：停不掉也不该把用户的选择吞掉（toggleTask 内部已经 toast 过）。
          await scheduledTaskService.toggleTask(jobId, false).catch(() => undefined);
          // 结束语只**写库**、不进引擎上下文（main 侧就是 coworkStore.addMessage），
          // 复用引擎侧同义的那句，同一件事在界面上只有一种说法。
          // 写库不广播，界面不会自己长出来 —— 重新 load 一次才看得见；同失败不拦路。
          await coworkService
            .appendDirectReply(sessionId, i18nService.t('coworkErrorCronRunDisabledByOperator'))
            .catch(() => undefined);
          await coworkService.loadSession(sessionId).catch(() => undefined);
        }
        return true;
      }

      if (choice === 'newChat') {
        await handleOutputLimitNewChat();
        return true;
      }

      // 能走到这儿的只剩两种形态 —— 写满的先整理再接着做，自动整理失败过的再手动试一次
      // 整理（同一条路）。`replyTruncated` 不会来：它压根不出卡片（见
      // outputLimitQuestionPermission），处置在「自动重试」那个 effect 里。
      await handleCompactAndContinue();
      return true;
    },
    [
      activeError,
      currentSession?.id,
      handleCompactAndContinue,
      handleOutputLimitNewChat,
      outputLimitPromptMode,
      recordOutputLimitResolution,
    ],
  );

  /**
   * 「状态异常重置」：错误条已经可见（说明这一轮落了终态）、会话状态也是 error，
   * 界面上的流式标记却还挂着 —— 那就是那个不会自愈的残留位。它会把输入框和发送
   * 一起锁死（`isStreaming` 既喂 CoworkPromptInput 的 disabled，也是内部提交闸门
   * 的判据），用户看到的就是 2026-09-28 报的「一直卡死 / 换任何模型都没办法继续」。
   * 根因在 openclawRuntimeAdapter 的 handleChatError 漏发终态（已修），这里兜的是
   * 存量残留和以后再从别的路径丢事件。
   *
   * 判据为什么卡这么严：status 为 error 与「引擎正在跑」严格互斥，所以此时
   * `isStreaming` 只可能是残留。反过来，用户点重试或手动发下一条时，尾部立刻换成
   * 了新消息（重试还会先把这条错误 id 记进 dismissed），`activeError` 变 null，
   * 这条 effect 不参与 —— 不会把刚点亮的重试状态又按回去。
   *
   * 同一会话的同一条错误只复位一次（ref 记账）：防的是「同一轮里先欠费报错、
   * 充值后引擎又在同一轮里继续跑成了」那种形态（见 resolveSupersededCoworkErrorIds），
   * 那时 status 可能短暂停在 error 而 turn 其实还活着，反复抢状态会误伤。
   */
  const staleStreamingResetRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeError || !isStreaming) return;
    if (currentSession?.status !== CoworkSessionStatusValue.Error) return;
    const resetKey = `${currentSession?.id ?? ''}:${activeError.messageId}`;
    if (staleStreamingResetRef.current === resetKey) return;
    staleStreamingResetRef.current = resetKey;
    dispatch(setStreaming(false));
  }, [activeError, currentSession?.id, currentSession?.status, dispatch, isStreaming]);
  // 用户继续发消息 = 这一页已经翻过去了，模型切换失败的提示跟着收掉（它不像转录
  // 里的错误条那样会被新消息自然顶掉，本地态得自己清）。
  const handleSubmitPrompt = useCallback(
    (...args: Parameters<typeof onContinue>): ReturnType<typeof onContinue> => {
      setModelSwitchFailed(false);
      // 用户自己发了新消息 = 这一轮重新开张，超限粘性到此为止（见 stickyOutputLimit）。
      setStickyOutputLimit(null);
      // 连续自动重试的账也从头数：用户自己插了一句话，就不再是「模型一直撞上限」那条线了
      //（见 autoContinueState）。
      setAutoContinueState(previous => ({ sessionId: previous.sessionId, count: 0 }));
      clearScrollToBottomSettleTimers();
      if (navigatingTimerRef.current) {
        clearTimeout(navigatingTimerRef.current);
        navigatingTimerRef.current = null;
      }
      isNavigatingRef.current = false;
      userDetachedFromBottomRef.current = false;
      scrollToBottomIntentRef.current = false;
      updateShouldAutoScroll(true);
      const container = scrollContainerRef.current;
      if (container) {
        container.scrollTo({ top: container.scrollHeight, behavior: 'auto' });
      }
      const lastRail = railItemCountRef.current > 0 ? railItemCountRef.current - 1 : -1;
      currentRailIndexRef.current = lastRail;
      setCurrentRailIndex(lastRail);
      return onContinue(...args);
    },
    [clearScrollToBottomSettleTimers, onContinue, updateShouldAutoScroll],
  );
  const latestAssistantTurn = useMemo(() => findLatestAssistantTurn(turns), [turns]);
  const loadedRailTurnMap = useMemo(() => buildLoadedRailTurnMap(turns), [turns]);
  const messageOffsetById = useMemo(() => {
    const offsetById = new Map<string, number>();
    const sessionMessages = currentSession?.messages ?? [];
    const messagesOffset = currentSession?.messagesOffset ?? 0;
    sessionMessages.forEach((message, index) => {
      offsetById.set(message.id, messagesOffset + index);
    });
    return offsetById;
  }, [currentSession?.messages, currentSession?.messagesOffset]);
  const localRailItems = useMemo(() => buildRailItems(turns, messageOffsetById), [messageOffsetById, turns]);
  const railItems = useMemo(
    () => (messageRailIndex.length > 0
      ? buildRailItemsFromIndex(messageRailIndex, loadedRailTurnMap)
      : buildPlaceholderRailItems(
        currentSession?.totalMessages ?? localRailItems.length,
        localRailItems,
      )),
    [
      currentSession?.totalMessages,
      loadedRailTurnMap,
      localRailItems,
      messageRailIndex,
    ],
  );
  const railTooltipItem = railTooltip ? railItems[railTooltip.railIndex] : undefined;
  const railTooltipTitle = railTooltipItem
    ? railTooltipItem.isPlaceholder
      ? i18nService.t('coworkRailUnloadedMessageTitle')
      : railTooltipItem.label
    : '';
  const railTooltipSummary = railTooltipItem
    ? railTooltipItem.isPlaceholder
      ? i18nService.t('coworkRailUnloadedMessageHint')
      : railTooltipItem.summary
    : '';

  useEffect(() => {
    const previousSessionId = previousAutoPreviewSessionIdRef.current;
    const sessionChanged = previousSessionId !== sessionId;
    const wasStreaming = previousAutoPreviewStreamingRef.current;
    const previousMessagesLength = previousAutoPreviewMessagesLengthRef.current;
    const previousLatestTurnId = previousAutoPreviewLatestTurnIdRef.current;
    const latestTurnId = latestAssistantTurn?.id ?? null;

    previousAutoPreviewSessionIdRef.current = sessionId;
    previousAutoPreviewStreamingRef.current = isStreaming;
    previousAutoPreviewMessagesLengthRef.current = messagesLength;
    previousAutoPreviewLatestTurnIdRef.current = latestTurnId;

    if (sessionChanged) {
      clearAutoPreviewArtifactSettleTimer();
      setAutoPreviewPendingTurnId(null);
      return;
    }

    if (!sessionId || !latestAssistantTurn) {
      clearAutoPreviewArtifactSettleTimer();
      setAutoPreviewPendingTurnId(null);
      return;
    }

    const completedStreamingTurn = wasStreaming && !isStreaming;
    const latestTurnChanged = latestTurnId !== null && latestTurnId !== previousLatestTurnId;
    const appendedCompletedTurn = !isStreaming && messagesLength > previousMessagesLength && latestTurnChanged;
    if (!completedStreamingTurn && !appendedCompletedTurn) return;

    if (getAutoPreviewHandledTurnIds(sessionId).has(latestAssistantTurn.id)) return;
    if (!artifactAutoPreviewEnabled) {
      clearAutoPreviewArtifactSettleTimer();
      setCurrentAutoPreviewPendingTurnId(null);
      return;
    }
    setCurrentAutoPreviewPendingTurnId(latestAssistantTurn.id);
  }, [
    artifactAutoPreviewEnabled,
    clearAutoPreviewArtifactSettleTimer,
    getAutoPreviewHandledTurnIds,
    isStreaming,
    latestAssistantTurn,
    messagesLength,
    sessionId,
    setCurrentAutoPreviewPendingTurnId,
  ]);

  useEffect(() => {
    if (!sessionId || !autoPreviewPendingTurnId || !currentSession) return;
    if (getAutoPreviewHandledTurnIds(sessionId).has(autoPreviewPendingTurnId)) {
      clearAutoPreviewArtifactSettleTimer();
      setCurrentAutoPreviewPendingTurnId(null);
      return;
    }

    if (!artifactAutoPreviewEnabled) {
      clearAutoPreviewArtifactSettleTimer();
      setCurrentAutoPreviewPendingTurnId(null);
      return;
    }

    const pendingTurn = turns.find(turn => turn.id === autoPreviewPendingTurnId);
    if (!pendingTurn) return;

    if (isPanelOpen) {
      markAutoPreviewTurnHandled(sessionId, autoPreviewPendingTurnId);
      return;
    }

    const turnMessageIds = getTurnMessageIds(pendingTurn);
    const turnArtifacts = rawSessionArtifacts.filter(
      artifact => turnMessageIds.has(artifact.messageId) && PREVIEWABLE_ARTIFACT_TYPES.has(artifact.type),
    );
    const artifact = selectAutoPreviewArtifact(
      turnArtifacts,
      { defaultProjectDirectory: currentSession.cwd },
    );
    if (!artifact) return;

    clearAutoPreviewArtifactSettleTimer();
    autoPreviewArtifactSettleTimerRef.current = window.setTimeout(() => {
      autoPreviewArtifactSettleTimerRef.current = null;
      if (getAutoPreviewHandledTurnIds(sessionId).has(autoPreviewPendingTurnId)) return;
      if (!resolveArtifactAutoPreviewEnabled(
        configService.getConfig().artifactAutoPreviewEnabled,
      )) {
        setCurrentAutoPreviewPendingTurnId(null);
        console.debug('[ArtifactPreview] skipped automatic preview: preference disabled.');
        return;
      }

      switch (getAutoPreviewOpenTarget(artifact)) {
        case ArtifactAutoPreviewOpenTarget.LocalServiceBrowser:
          handleOpenLocalServiceArtifact(artifact);
          break;
        case ArtifactAutoPreviewOpenTarget.HtmlBrowser:
          void handleOpenHtmlFileInBrowser(artifact);
          break;
        case ArtifactAutoPreviewOpenTarget.PreviewTab:
          dispatch(openArtifactPreviewTab({ sessionId, artifactId: artifact.id }));
          break;
        default:
          return;
      }

      markAutoPreviewTurnHandled(sessionId, autoPreviewPendingTurnId);
    }, AUTO_PREVIEW_ARTIFACT_SETTLE_MS);

    return clearAutoPreviewArtifactSettleTimer;
  }, [
    artifactAutoPreviewEnabled,
    autoPreviewPendingTurnId,
    clearAutoPreviewArtifactSettleTimer,
    currentSession,
    dispatch,
    getAutoPreviewHandledTurnIds,
    handleOpenHtmlFileInBrowser,
    handleOpenLocalServiceArtifact,
    isPanelOpen,
    markAutoPreviewTurnHandled,
    rawSessionArtifacts,
    sessionId,
    setCurrentAutoPreviewPendingTurnId,
    turns,
  ]);

  // Cache turn-level DOM elements (data-turn-index, always in DOM even for lazy turns)
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) { turnElsCacheRef.current = []; return; }
    turnElsCacheRef.current = Array.from(
      container.querySelectorAll<HTMLElement>('[data-turn-index]')
    );
  }, [turns]);

  useLayoutEffect(() => {
    railItemsRef.current = railItems;
    railItemCountRef.current = railItems.length;
    turnToRailRangeRef.current = buildTurnToRailRange(railItems);
    const loadedIndices = railItems
      .map((item, index) => (item.isLoaded ? index : -1))
      .filter(index => index >= 0);
    loadedRailRangeRef.current = loadedIndices.length > 0
      ? { first: loadedIndices[0], last: loadedIndices[loadedIndices.length - 1] }
      : null;
  }, [railItems]);

  // Sync rail index when turns change or rail first appears (isScrollable becomes true)
  useEffect(() => {
    // After turns/scrollable change, if rail index is uninitialized (-1) or out of bounds,
    // wait for next frame so render IIFE has updated railItemCountRef, then sync
    const frameId = requestAnimationFrame(() => {
      const count = railItemCountRef.current;
      if (count === 0) return;
      const idx = currentRailIndexRef.current;
      if (idx < 0 || idx >= count) {
        const resolved = count - 1;
        currentRailIndexRef.current = resolved;
        setCurrentRailIndex(resolved);
      }
    });
    return () => cancelAnimationFrame(frameId);
  }, [isScrollable, railItems.length, turns]);

  const alignActiveRailItem = useCallback(() => {
    const container = railLinesRef.current;
    if (!container || currentRailIndex < 0) return;
    const activeEl = container.children[currentRailIndex] as HTMLElement | undefined;
    if (!activeEl) return;

    if (currentRailIndex <= 0) {
      container.scrollTop = 0;
      return;
    }
    if (currentRailIndex >= railItemCountRef.current - 1) {
      container.scrollTop = container.scrollHeight;
      return;
    }

    // Use viewport-relative rects instead of offsetTop: the rail list is an
    // overflow container whose layout can change after lazy pagination prepends.
    const containerRect = container.getBoundingClientRect();
    const activeRect = activeEl.getBoundingClientRect();
    if (activeRect.top < containerRect.top) {
      container.scrollTop -= containerRect.top - activeRect.top;
    } else if (activeRect.bottom > containerRect.bottom) {
      container.scrollTop += activeRect.bottom - containerRect.bottom;
    }
  }, [currentRailIndex]);

  // Scroll rail lines container to keep active item visible (without affecting page scroll)
  useEffect(() => {
    let secondFrameId: number | null = null;
    const firstFrameId = requestAnimationFrame(() => {
      alignActiveRailItem();
      secondFrameId = requestAnimationFrame(() => {
        alignActiveRailItem();
      });
    });
    return () => {
      cancelAnimationFrame(firstFrameId);
      if (secondFrameId !== null) cancelAnimationFrame(secondFrameId);
    };
  }, [
    alignActiveRailItem,
    currentSession?.messages.length,
    currentSession?.messagesOffset,
    isScrollable,
    railItems.length,
  ]);

  // 轨道出现、切会话、内容变高（懒渲染补上来了）时把滑块摆到正确比例；
  // 窗口尺寸变化不改 scrollTop，但会改内容高度，所以也要重算。
  useEffect(() => {
    const sync = () => syncRailThumb(scrollContainerRef.current);
    const frameId = requestAnimationFrame(sync);
    window.addEventListener('resize', sync);
    return () => {
      cancelAnimationFrame(frameId);
      window.removeEventListener('resize', sync);
    };
  }, [
    currentSession?.id,
    currentSession?.messages.length,
    currentSession?.messagesOffset,
    isScrollable,
    railItems.length,
    syncRailThumb,
  ]);

  // Auto scroll to bottom when new messages arrive or content updates (streaming)
  useEffect(() => {
    if (isNavigatingRef.current) {
      return;
    }
    if (!shouldAutoScrollRef.current) {
      return;
    }
    const container = scrollContainerRef.current;
    if (container) {
      const beforeTop = container.scrollTop;
      const beforeHeight = container.scrollHeight;
      // 空转闸（2026-11-19 线上报障）：流式收尾状态卡住时本 effect 以 60-80ms
      // 重跑，但内容高度与滚动位置都没变（top/height/delta 连续多次采样完全一致），
      // 每次仍执行「读 scrollHeight → 写 scrollTop → 无条件落盘探针」的强制同步
      // 布局 + 磁盘 I/O，把渲染/GPU 进程 CPU 打满。已贴底且本会话内容高度没变
      // 时直接跳过写与日志；真实增量（高度变化）走原逻辑。
      // 签名带 sessionId：切会话后 scrollHeight 碰巧相同也不许跳过。
      const atBottom = beforeTop >= beforeHeight - container.clientHeight - 1;
      if (
        atBottom
        && lastForceBottomSignatureRef.current === `${currentSession?.id}:${beforeHeight}`
      ) {
        return;
      }
      lastForceBottomSignatureRef.current = `${currentSession?.id}:${beforeHeight}`;
      container.scrollTop = container.scrollHeight;
      // 探针只读 DOM 与 ref，不引入新的 deps（否则每个增量都会重建 effect）。
      // 2026-11-19 起走节流版：线上峰值 64 条/秒的写盘本身也是卡顿放大器。
      probeScrollJitterThrottled(
        'force-bottom-effect',
        () => `force-bottom[effect] beforeTop=${Math.round(beforeTop)} beforeHeight=${beforeHeight} afterTop=${Math.round(container.scrollTop)} afterHeight=${container.scrollHeight} client=${container.clientHeight} delta=${Math.round(container.scrollHeight - beforeHeight)} msgLen=${messagesLength} isStreaming=${isStreaming} compacting=${isContextCompacting} turns=${turns.length}`,
        200,
      );
      setIsScrollable(container.scrollHeight > container.clientHeight);
    }
    // Sync rail index to last when auto-scrolled to bottom
    if (turns.length > 0) {
      // Use -1 when rail hasn't rendered yet (count is 0),
      // so the render IIFE resolvedRailIndex fallback picks the last item
      const lastRail = railItemCountRef.current > 0 ? railItemCountRef.current - 1 : -1;
      currentRailIndexRef.current = lastRail;
      setCurrentRailIndex(lastRail);
    }
  }, [messagesLength, lastMessageContent, isContextCompacting, isStreaming, shouldAutoScroll, turns.length, currentSession?.id]);


  useLayoutEffect(() => {
    syncConversationScrollFade();
    const container = scrollContainerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    // 内容高度也会在 React 状态之外变化：图片等媒体以 data URL 挂上去后由浏览器
    // 异步解码，DOM 从 0 高变成实际高度（`max-h-48` 那种一加载就是 192px）。
    // 这一跳改不动上面那条贴底 effect 的任何依赖项（messagesLength /
    // lastMessageContent / isStreaming / turns.length 全不变），视口就停在原地；
    // 等下一次滚动事件到达时 distanceToBottom 早已超过阈值，自动滚动被判成
    // 脱离并显示「回到底部」按钮 —— 用户看到的就是「有图片时回复不跟着往上走」
    // （2026-11-04 报告，带图提问后助手那条消息的图片卡片出现时必现）。
    // 因此在尺寸观察里再补一次贴底：仍处于自动滚动、且没有程序性导航时才动手，
    // 用户主动上滚（shouldAutoScroll=false）不会被打断。
    const syncAfterResize = () => {
      syncConversationScrollFade();
      const el = scrollContainerRef.current;
      if (!el) return;
      // 媒体撑高后容器才真正出现滚动条，轨道 / 回到底部按钮的显示判据都是它，
      // 一起跟上，否则图片加载完仍按「不可滚动」渲染。
      setIsScrollable(previous => {
        const next = el.scrollHeight > el.clientHeight;
        return previous === next ? previous : next;
      });
      if (!shouldAutoScrollRef.current || isNavigatingRef.current) {
        probeScrollJitterThrottled(
          'resize-observer',
          () => `resize[skip] session=${currentSession?.id ?? 'unknown'} contentHeight=${el.scrollHeight} client=${el.clientHeight} top=${Math.round(el.scrollTop)}`,
          500,
        );
        return;
      }
      const beforeTop = el.scrollTop;
      const beforeHeight = el.scrollHeight;
      el.scrollTop = el.scrollHeight;
      probeScrollJitterThrottled(
        'resize-observer',
        () => `force-bottom[resize] session=${currentSession?.id ?? 'unknown'} beforeTop=${Math.round(beforeTop)} beforeHeight=${beforeHeight} afterTop=${Math.round(el.scrollTop)} afterHeight=${el.scrollHeight} client=${el.clientHeight} delta=${Math.round(el.scrollHeight - beforeHeight)}`,
        500,
      );
    };
    const observer = new ResizeObserver(syncAfterResize);
    observer.observe(container);
    Array.from(container.children).forEach(child => observer.observe(child));
    return () => observer.disconnect();
  }, [currentSession?.id, messagesLength, lastMessageContent, isArtifactPanelExpanded, syncConversationScrollFade]);

  if (!currentSession) {
    return null;
  }

  const defaultArtifactPanelContentWidth = Math.max(
    artifactPanelMinWidth,
    Math.min(panelWidth, artifactPanelMaxWidth),
  );
  const expandedArtifactPanelContentWidth = Math.max(
    MIN_PANEL_WIDTH,
    contentRowWidth - ARTIFACT_PANEL_RESIZE_HANDLE_WIDTH,
  );
  const artifactPanelContentWidth = isArtifactPanelExpanded
    ? expandedArtifactPanelContentWidth
    : defaultArtifactPanelContentWidth;
  const artifactPanelFrameWidth = isArtifactPanelVisible
    ? artifactPanelContentWidth + ARTIFACT_PANEL_RESIZE_HANDLE_WIDTH
    : 0;
  const showHeaderNavigation = isSidebarCollapsed && !isWindows;
  const artifactHeaderWidth = isArtifactPanelVisible && !isArtifactPanelExpanded
    ? Math.max(0, artifactPanelFrameWidth - ARTIFACT_PANEL_RESIZE_HANDLE_WIDTH)
    : undefined;
  const artifactPanelRenderMinWidth = isArtifactPanelExpanded
    ? expandedArtifactPanelContentWidth
    : artifactPanelMinWidth;
  const artifactPanelRenderMaxWidth = isArtifactPanelExpanded
    ? expandedArtifactPanelContentWidth
    : artifactPanelMaxWidth;
  const artifactPanelIsOverlay = isArtifactPanelVisible && isArtifactPanelExpanded;
  const artifactPanelOverlayBottom = artifactPanelIsOverlay && !isExpandedPromptInputHidden
    ? promptInputAreaHeight
    : 0;
  const showPromptAuxiliaryBars = !remoteManaged && !(isArtifactPanelExpanded && isExpandedPromptInputHidden);
  const showExternalGoalStatusBar = Boolean(currentSession.goal && showPromptAuxiliaryBars);
  const showExternalSteerPreview = queuedSteerCount > 0 && showPromptAuxiliaryBars;
  const artifactPanelInnerWidth = artifactPanelIsOverlay ? '100%' : artifactPanelFrameWidth;
  const shouldShowTurnNavigationRail = railItems.length > 1 && isScrollable;
  const shouldShowScrollToBottom = isScrollable && !shouldAutoScroll;
  const expandedConversationPreview = getExpandedConversationPreview(currentSession.messages);
  const resolvedRailIndex = currentRailIndex < 0 || currentRailIndex >= railItems.length
    ? railItems.length - 1
    : currentRailIndex;
  // 计划确认卡片的判据：最新那份计划 + 处于计划模式 + 没在跑 + 这轮还没确认过。
  const planConfirmationReady = Boolean(latestProposedPlan)
    && draftCollaborationMode === CoworkCollaborationMode.Plan
    && !isSessionBusy
    && planConfirmation?.state === PlanConfirmationState.Awaiting
    && planConfirmation.messageId === latestProposedPlan?.messageId
    && planConfirmation.planTextHash === latestProposedPlan?.planTextHash;
  const planConfirmationMessageId = planConfirmationReady
    ? (latestProposedPlan?.messageId ?? null)
    : null;

  // 系统交互槽位：三类待答交互就地占用输入框的位置（见下面的 Input Area）。
  // 让位判据必须与「卡片真能渲染」一致 —— 提问卡片在问题解析为空时返回 null，
  // 只按 permission 非空判断的话，解析失败的请求会留下一块空槽位：用户既看不到
  // 卡片，也没了输入框。
  //
  // 刻意不套 useMemo：这里在 `if (!currentSession) return` 之后，React 的 hook
  // 顺序规则不允许再调 hook（ESLint react-hooks/rules-of-hooks 会拦）。解析只是
  // 一次浅层数组映射，逐次渲染重算的成本可以忽略。
  const renderableQuestionPermission = questionPermission
    && parseQuestionItems(questionPermission.toolName, questionPermission.toolInput).length > 0
    ? questionPermission
    : null;
  // 输出长度上限那张（renderer 自己合成的提问）排在最前：它出现时这一轮已经终态，
  // 引擎那边不会有别的待答交互同时在手。
  const hasPendingInteraction = Boolean(
    outputLimitQuestionPermission
      || renderableQuestionPermission
      || inlinePermission
      || planConfirmationMessageId,
  );

  const renderConversationTurns = () => {
    let railCounter = 0;
    if (turns.length === 0) {
      if (!isSessionBusy) return null;
      return (
        <div data-export-role="assistant-block">
          <AssistantTurnBlock
            isPostpaid={isPostpaid}
            turn={{
              id: 'streaming-only',
              userMessage: null,
              assistantItems: [],
            }}
            resolveLocalFilePath={resolveLocalFilePath}
            localServiceDirectory={currentSession?.cwd}
            showTypingIndicator
            enginePreparing={enginePreparing}
            activityTimeline={currentActivityTimeline}
            showCopyButtons={!isSessionBusy}
            headerAgent={assistantHeaderAgent}
            completedGoal={
              currentSession.goal?.status === CoworkGoalStatus.Complete
                ? currentSession.goal
                : null
            }
          />
        </div>
      );
    }

    return turns.map((turn, index) => {
      const isLastTurn = index === turns.length - 1;
      const showTypingIndicator = isSessionBusy && isLastTurn && (
        !hasRenderableAssistantContent(turn)
        || (currentActivity ? VISIBLE_ACTIVITY_STAGES.has(currentActivity.stage) : false)
      );
      // 被输入框上方错误条接管的那组错误不计入，避免留下一个空白的回复块。
      const visibleAssistantItems = suppressedErrorIds.size > 0
        ? turn.assistantItems.filter(item => (
          !('message' in item) || !suppressedErrorIds.has(item.message.id)
        ))
        : turn.assistantItems;
      const showAssistantBlock = visibleAssistantItems.length > 0 || showTypingIndicator;
      // Always render last 3 turns (needed for streaming, auto-scroll, and smooth UX)
      const alwaysRender = isExportingImage || index >= turns.length - 3
        || index === forcedRailTurnIndex;

      // Compute one rail index per conversation turn (must match grouped rail item logic).
      const hasAssistantContent = turn.assistantItems.some(
        item => item.type === 'assistant' && isAssistantRailContentMessage(item.message),
      );
      const turnRailIdx = turn.userMessage || hasAssistantContent ? railCounter++ : -1;
      const assistantRailMessageId = getAssistantRailMessageId(turn);

      const turnMessageIds = getTurnMessageIds(turn);
      const turnArtifacts = rawSessionArtifacts.filter(
        a => turnMessageIds.has(a.messageId) && PREVIEWABLE_ARTIFACT_TYPES.has(a.type)
      );

      return (
        <LazyRenderTurn key={turn.id} turnId={turn.id} alwaysRender={alwaysRender} data-turn-index={index}>
          {turn.userMessage && (
            <div
              data-export-role="user-message"
              data-rail-message-id={turn.userMessage.id}
              className={isLastTurn && isStreaming ? 'animate-message-in' : undefined}
              {...(turnRailIdx >= 0 ? { 'data-rail-index': turnRailIdx } : undefined)}
            >
              <UserMessageItem
                message={turn.userMessage}
                skills={skills}
                marketplaceKits={marketplaceKits}
                sessionId={currentSession.id}
                onReEdit={remoteManaged ? undefined : handleReEdit}
                onResend={remoteManaged || isSessionBusy ? undefined : handleResendMessage}
                onLocateSelectedText={handleLocateSelectedText}
                reserveActionRow={!showAssistantBlock}
              />
            </div>
          )}
          {showAssistantBlock && (
            <div
              data-export-role="assistant-block"
              {...(assistantRailMessageId ? { 'data-rail-message-id': assistantRailMessageId } : undefined)}
              className={isLastTurn && isStreaming ? 'animate-message-in' : undefined}
              {...(turnRailIdx >= 0 ? { 'data-rail-index': turnRailIdx } : undefined)}
            >
              <AssistantTurnBlock
                turn={turn}
                isPostpaid={isPostpaid}
                artifacts={turnArtifacts}
                resolveLocalFilePath={resolveLocalFilePath}
                mapDisplayText={mapDisplayText}
                localServiceDirectory={currentSession?.cwd}
                onOpenLocalService={handleOpenLocalServiceArtifact}
                onDeployLocalService={handleDeployLocalServiceArtifact}
                suppressedMessageIds={suppressedErrorIds}
                supersededBalanceErrorIds={supersededBalanceErrorIds}
                suppressFailureActivity={Boolean(activeError)}
                retryingActivity={isLastTurn && isTurnRetrying}
                onOpenHtmlFile={handleOpenHtmlFileInBrowser}
                onForkMessage={remoteManaged ? undefined : handleForkMessage}
                renderToolGroupFooter={(group) => {
                  const groupSubagents = getToolGroupSubagents(group);
                  if (groupSubagents.length === 0) return null;
                  return (
                    <SubagentTurnLinks
                      subagents={groupSubagents}
                      variant="tool"
                      onSelectSubagent={handleSelectSubagent}
                    />
                  );
                }}
                showTypingIndicator={showTypingIndicator}
                enginePreparing={enginePreparing && isLastTurn}
                activityTimeline={isLastTurn ? currentActivityTimeline : []}
                subagents={isLastTurn ? subagents : []}
                isStreamingTurn={isSessionBusy && isLastTurn}
                showCopyButtons={!isSessionBusy || !isLastTurn}
                headerAgent={assistantHeaderAgent}
                completedGoal={
                  isLastTurn && currentSession.goal?.status === CoworkGoalStatus.Complete
                    ? currentSession.goal
                    : null
                }
              />
            </div>
          )}
        </LazyRenderTurn>
      );
    });
  };

  return (
    // 分享已切自研 nextclaw-server：整段会话(聊天区+面板)统一挂载 Provider 放开分享入口（对齐上游）
    <ArtifactFileShareProvider sessionId={currentSession.id}>
    {/* 同名文件兜底（见 services/artifactPathRescue.ts 顶部注释）：链接里的目录被模型
        手写编码弄坏时，点开失败后按 basename 拉回真实落盘路径再试一次。 */}
    <LocalFileRescueProvider resolver={localFileRescueResolver}>
    <div className="flex-1 flex flex-col h-full overflow-hidden">
      {/* Header - spans full width */}
      <div
        data-skin-session-titlebar="true"
        className={`draggable flex h-16 items-center justify-between bg-background shrink-0 ${
          isArtifactPanelExpanded ? 'pl-0 pr-4' : 'pl-6 pr-4'
        }`}
      >
        {/* Left side: Toggle buttons (when collapsed) + Title */}
        {(!isArtifactPanelExpanded || showHeaderNavigation) && (
          <div className={`flex h-full items-center gap-2 pr-4 ${
            isArtifactPanelExpanded ? 'shrink-0' : 'min-w-0 flex-1'
          }`}>
            {showHeaderNavigation && (
              <div className={`non-draggable flex shrink-0 items-center gap-1 ${
                isMac && isArtifactPanelExpanded ? 'pl-[84px]' : 'pl-[68px]'
              }`}>
                <button
                  type="button"
                  onClick={onToggleSidebar}
                  className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-secondary hover:bg-surface-raised transition-colors"
                >
                  <SidebarToggleIcon className="h-4 w-4" isCollapsed={true} />
                </button>
                <button
                  type="button"
                  onClick={onNewChat}
                  className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-secondary hover:bg-surface-raised transition-colors"
                >
                  <SidebarMenuIcon name={SidebarMenuIconName.NewTask} className="h-4 w-4" />
                </button>
                {updateBadge}
              </div>
            )}
            {!isArtifactPanelExpanded && (
              <h1 className="min-w-0 flex-1 truncate text-[16px] leading-5 font-medium text-foreground">
                {getSessionTitleForDisplay(currentSession.title) || i18nService.t('coworkNewSession')}
              </h1>
            )}
          </div>
        )}

        {/* Right side: Artifact toggle */}
        <div
          ref={artifactHeaderRef}
          className={`flex h-full items-center gap-1 ${
            isArtifactPanelExpanded ? 'min-w-0 flex-1' : 'shrink-0'
          } ${
            isArtifactPanelVisible
              ? isArtifactPanelExpanded
                ? '-mr-4 pr-4'
                : isArtifactHeaderAligned
                  ? '-mr-4 border-l border-border pr-4'
                  : '-mr-4 pr-4'
              : ''
          }`}
          style={artifactHeaderWidth !== undefined ? { width: artifactHeaderWidth } : undefined}
        >
          {isArtifactPanelVisible && (
            <div className="flex h-full min-w-0 flex-1 items-center">
              <div className="relative flex h-full min-w-0 flex-1">
                <div
                  ref={artifactTabsScrollRef}
                  className="scrollbar-hidden flex h-full min-w-0 flex-1 overflow-x-auto overflow-y-hidden"
                >
                  <div className={`flex h-full min-w-max items-center gap-1 pr-3 ${
                    isArtifactPanelExpanded ? 'pl-3' : 'pl-4'
                  }`}
                  >
                  {isFileListPreviewTabOpen && (
                    <div
                      data-artifact-preview-active={
                        !activeArtifactPreviewTab && activeSpecialPreviewTab === ArtifactSpecialTab.FileList
                          ? 'true'
                          : undefined
                      }
                      className={`non-draggable group relative flex h-7 max-w-[190px] items-center rounded-lg text-xs transition-colors data-[artifact-preview-active=true]:z-[15] ${
                        activeArtifactPreviewTab || activeSpecialPreviewTab !== ArtifactSpecialTab.FileList
                          ? 'text-secondary hover:bg-surface hover:text-foreground'
                          : 'bg-surface-raised text-foreground shadow-sm'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={handleActivateArtifactFileListTab}
                        className="flex min-w-0 items-center gap-1.5 px-2 text-left"
                        title={i18nService.t('artifactFileList')}
                      >
                        <DocumentArrowUpIcon className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{i18nService.t('artifactFileList')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          handleCloseArtifactFileListTab();
                        }}
                        className={artifactTabCloseButtonClassName}
                        title={i18nService.t('artifactCloseTab')}
                      >
                        <ArtifactTabCloseIcon className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  )}
                  {browserPreviewTabs.map(tab => (
                    <div
                      key={tab.id}
                      data-artifact-preview-active={
                        !activeArtifactPreviewTab
                          && activeSpecialPreviewTab === ArtifactSpecialTab.Browser
                          && tab.id === activeBrowserPreviewTabId
                          ? 'true'
                          : undefined
                      }
                      className={`non-draggable group relative flex h-7 max-w-[190px] items-center rounded-lg text-xs transition-colors data-[artifact-preview-active=true]:z-[15] ${
                        activeArtifactPreviewTab
                          || activeSpecialPreviewTab !== ArtifactSpecialTab.Browser
                          || tab.id !== activeBrowserPreviewTabId
                          ? 'text-secondary hover:bg-surface hover:text-foreground'
                          : 'bg-surface-raised text-foreground shadow-sm'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleActivateArtifactBrowserTab(tab.id)}
                        className="flex min-w-0 items-center gap-1.5 px-2 text-left"
                        title={tab.snapshot.title.trim() || i18nService.t('artifactBrowserTab')}
                      >
                        <ArtifactBrowserTabIcon className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{tab.snapshot.title.trim() || i18nService.t('artifactBrowserTab')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          handleCloseArtifactBrowserTab(tab.id);
                        }}
                        className={artifactTabCloseButtonClassName}
                        title={i18nService.t('artifactCloseTab')}
                      >
                        <ArtifactTabCloseIcon className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  ))}
                  {isAgentBrowserPreviewTabOpen && (
                    <div
                      data-artifact-preview-active={
                        !activeArtifactPreviewTab && activeSpecialPreviewTab === ArtifactSpecialTab.AgentBrowser
                          ? 'true'
                          : undefined
                      }
                      className={`non-draggable group relative flex h-7 max-w-[190px] items-center rounded-lg text-xs transition-colors data-[artifact-preview-active=true]:z-[15] ${
                        activeArtifactPreviewTab || activeSpecialPreviewTab !== ArtifactSpecialTab.AgentBrowser
                          ? 'text-secondary hover:bg-surface hover:text-foreground'
                          : 'bg-surface-raised text-foreground shadow-sm'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={handleActivateArtifactAgentBrowserTab}
                        className="relative flex min-w-0 items-center gap-1.5 px-2 text-left"
                        title={i18nService.t('agentBrowserTab')}
                      >
                        <ComputerDesktopIcon className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{i18nService.t('agentBrowserTab')}</span>
                        {hasUnreadAgentBrowserActivity && (
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary"
                            title={i18nService.t('agentBrowserLiveActivity')}
                          />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          handleCloseArtifactAgentBrowserTab();
                        }}
                        className={artifactTabCloseButtonClassName}
                        title={i18nService.t('artifactCloseTab')}
                      >
                        <ArtifactTabCloseIcon className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  )}
                  {isSubagentPreviewTabOpen && (
                    <div
                      data-artifact-preview-active={
                        !activeArtifactPreviewTab && activeSpecialPreviewTab === ArtifactSpecialTab.Subagents
                          ? 'true'
                          : undefined
                      }
                      className={`non-draggable group relative flex h-7 max-w-[190px] items-center rounded-lg text-xs transition-colors data-[artifact-preview-active=true]:z-[15] ${
                        activeArtifactPreviewTab || activeSpecialPreviewTab !== ArtifactSpecialTab.Subagents
                          ? 'text-secondary hover:bg-surface hover:text-foreground'
                          : 'bg-surface-raised text-foreground shadow-sm'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={handleActivateArtifactSubagentTab}
                        className="flex min-w-0 items-center gap-1.5 px-2 text-left"
                        title={i18nService.t('subagentPanelTitle')}
                      >
                        <SubagentIcon className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{i18nService.t('subagentPanelTitle')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          handleCloseArtifactSubagentTab();
                        }}
                        className={artifactTabCloseButtonClassName}
                        title={i18nService.t('artifactCloseTab')}
                      >
                        <ArtifactTabCloseIcon className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  )}
                  {artifactTabsWithArtifacts.map(({ tab, artifact }) => {
                    const isActive = tab.id === activeArtifactPreviewTab?.id;
                    const fileName = artifact.fileName || artifact.title;
                    return (
                      <div
                        key={tab.id}
                        data-artifact-preview-active={isActive ? 'true' : undefined}
                        className={`non-draggable group relative flex h-7 max-w-[190px] shrink-0 items-center rounded-lg text-xs transition-colors data-[artifact-preview-active=true]:z-[15] ${
                          isActive
                            ? 'bg-surface-raised text-foreground shadow-sm'
                            : 'text-secondary hover:bg-surface hover:text-foreground'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => handleActivateArtifactTab(tab.id)}
                          className="flex min-w-0 max-w-[158px] items-center gap-1.5 px-2 text-left"
                          title={fileName}
                        >
                          <FileTypeIcon fileName={fileName} className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate">{fileName}</span>
                        </button>
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            handleCloseArtifactTab(tab.id);
                          }}
                          className={artifactTabCloseButtonClassName}
                          title={i18nService.t('artifactCloseTab')}
                        >
                          <ArtifactTabCloseIcon className="h-2.5 w-2.5" />
                        </button>
                      </div>
                    );
                  })}
                  {shouldPinArtifactAddTab ? (
                    <div className="h-full w-9 shrink-0" aria-hidden="true" />
                  ) : (
                    <div
                      data-skin-artifact-add-tab="true"
                      className="z-20 flex h-full shrink-0 items-center bg-background pl-1 pr-1"
                    >
                      <button
                        ref={artifactAddButtonRef}
                        type="button"
                        onClick={handleToggleArtifactAddMenu}
                        className={`non-draggable inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface hover:text-foreground ${
                          showArtifactAddMenu ? 'bg-surface text-foreground' : ''
                        }`}
                        aria-label={i18nService.t('artifactAddTab')}
                        title={i18nService.t('artifactAddTab')}
                      >
                        <ArtifactTabPlusIcon className="h-4 w-4" />
                      </button>
                    </div>
                  )}
                  </div>
                </div>
                {shouldPinArtifactAddTab && (
                  <div
                    data-skin-artifact-add-tab="true"
                    className="absolute inset-y-0 right-0 z-20 flex items-center bg-background pl-1 pr-1"
                  >
                    <button
                      ref={artifactAddButtonRef}
                      type="button"
                      onClick={handleToggleArtifactAddMenu}
                      className={`non-draggable inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface hover:text-foreground ${
                        showArtifactAddMenu ? 'bg-surface text-foreground' : ''
                      }`}
                      aria-label={i18nService.t('artifactAddTab')}
                      title={i18nService.t('artifactAddTab')}
                    >
                      <ArtifactTabPlusIcon className="h-4 w-4" />
                    </button>
                  </div>
                )}
                {(artifactTabsCanScrollLeft || artifactTabsCanScrollRight) && (
                  <>
                    {/* 激活标签整体高于渐隐遮罩，避免关闭按钮脱离标签背景单独悬浮。 */}
                    {artifactTabsCanScrollLeft && (
                      <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-10 bg-gradient-to-r from-background from-[25%] to-transparent [mask-image:linear-gradient(to_right,black_0%,black_40%,rgba(0,0,0,0.75)_72%,transparent_100%)] [-webkit-mask-image:linear-gradient(to_right,black_0%,black_40%,rgba(0,0,0,0.75)_72%,transparent_100%)]" />
                    )}
                    {artifactTabsCanScrollRight && (
                      <div className="pointer-events-none absolute inset-y-0 right-[36px] z-10 w-10 bg-gradient-to-l from-background from-[25%] to-transparent [mask-image:linear-gradient(to_left,black_0%,black_30%,rgba(0,0,0,0.75)_68%,transparent_100%)] [-webkit-mask-image:linear-gradient(to_left,black_0%,black_30%,rgba(0,0,0,0.75)_68%,transparent_100%)]" />
                    )}
                  </>
                )}
              </div>
            </div>
          )}
          {/* Artifact panel toggle */}
          {isPanelOpen && (
            <button
              type="button"
              onClick={handleToggleArtifactPanelExpanded}
              className={`non-draggable relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors ${
                isArtifactPanelExpanded
                  ? 'bg-surface-raised text-foreground hover:bg-surface-hover'
                  : 'text-secondary hover:bg-surface-raised hover:text-foreground'
              }`}
              aria-label={
                isArtifactPanelExpanded
                  ? i18nService.t('artifactBrowserRestorePanelWidth')
                  : i18nService.t('artifactBrowserExpandPanel')
              }
              title={
                isArtifactPanelExpanded
                  ? i18nService.t('artifactBrowserRestorePanelWidth')
                  : i18nService.t('artifactBrowserExpandPanel')
              }
            >
              {isArtifactPanelExpanded ? (
                <PanelRestoreIcon className="h-4 w-4" />
              ) : (
                <PanelExpandIcon className="h-4 w-4" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={handleToggleArtifactPanel}
            className="non-draggable relative h-8 w-8 shrink-0 inline-flex items-center justify-center rounded-lg text-secondary hover:bg-surface-raised transition-colors"
            aria-label={i18nService.t('artifactPanelToggle')}
          >
            <ArtifactPanelIcon className="h-4 w-4" open={isPanelOpen} />
            {hasUnreadAgentBrowserActivity && (
              <span
                className="absolute right-1 top-1 h-2 w-2 rounded-full bg-primary ring-2 ring-background"
                title={i18nService.t('agentBrowserLiveActivity')}
              />
            )}
          </button>
        </div>
      </div>

      {showArtifactAddMenu && artifactAddMenuPosition && createPortal(
        <div
          ref={artifactAddMenuRef}
          className="fixed z-50 w-44 overflow-hidden rounded-lg border border-border bg-background py-1 shadow-lg"
          style={{ left: artifactAddMenuPosition.left, top: artifactAddMenuPosition.top }}
        >
          <button
            type="button"
            onClick={() => {
              handleOpenArtifactFileListFromMenu();
            }}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-surface"
          >
            <DocumentArrowUpIcon className="h-4 w-4 shrink-0" />
            <span className="truncate">{i18nService.t('artifactOpenFileTab')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              handleOpenArtifactBrowserTab();
            }}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-surface"
          >
            <ArtifactBrowserTabIcon className="h-4 w-4 shrink-0" />
            <span className="truncate">{i18nService.t('artifactBrowserTab')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              handleOpenArtifactSubagentTab();
            }}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-surface"
          >
            <SubagentIcon className="h-4 w-4 shrink-0" />
            <span className="truncate">{i18nService.t('subagentPanelTitle')}</span>
          </button>
        </div>,
        document.body
      )}

      {/* Export Options Modal */}
      {showExportOptions && createPortal(
        <div
          className="fixed inset-0 z-50 flex items-center justify-center modal-backdrop"
          onClick={() => setShowExportOptions(false)}
        >
          <div
            className="w-full max-w-xs mx-4 dark:bg-claude-darkSurface bg-claude-surface rounded-2xl shadow-modal overflow-hidden modal-content"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b dark:border-claude-darkBorder border-claude-border">
              <h3 className="text-base font-semibold dark:text-claude-darkText text-claude-text">
                {i18nService.t('coworkExportAs')}
              </h3>
            </div>
            <div className="py-1">
              <button
                type="button"
                onClick={(e) => { setShowExportOptions(false); handleShareClick(e); }}
                disabled={isExportingImage}
                className="w-full flex items-center gap-3 px-5 py-3 text-left text-sm dark:text-claude-darkText text-claude-text hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors disabled:opacity-50"
              >
                <PhotoIcon className="h-5 w-5 dark:text-claude-darkTextSecondary text-claude-textSecondary" />
                <div>
                  <div className="font-medium">{i18nService.t('coworkExportImage')}</div>
                  <div className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">{i18nService.t('coworkExportImageDesc')}</div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => { setShowExportOptions(false); handleExportText(CoworkTextExportFormat.Markdown); }}
                disabled={isExportingText}
                className="w-full flex items-center gap-3 px-5 py-3 text-left text-sm dark:text-claude-darkText text-claude-text hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors disabled:opacity-50"
              >
                <DocumentArrowDownIcon className="h-5 w-5 dark:text-claude-darkTextSecondary text-claude-textSecondary" />
                <div>
                  <div className="font-medium">Markdown</div>
                  <div className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">{i18nService.t('coworkExportMarkdownDesc')}</div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => { setShowExportOptions(false); handleExportText(CoworkTextExportFormat.Json); }}
                disabled={isExportingText}
                className="w-full flex items-center gap-3 px-5 py-3 text-left text-sm dark:text-claude-darkText text-claude-text hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors disabled:opacity-50"
              >
                <DocumentArrowDownIcon className="h-5 w-5 dark:text-claude-darkTextSecondary text-claude-textSecondary" />
                <div>
                  <div className="font-medium">JSON</div>
                  <div className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">{i18nService.t('coworkExportJSONDesc')}</div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => { setShowExportOptions(false); void handleExportDiagnostics(); }}
                disabled={isExportingDiagnostics}
                className="w-full flex items-center gap-3 px-5 py-3 text-left text-sm dark:text-claude-darkText text-claude-text hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors disabled:opacity-50"
              >
                <ArchiveBoxArrowDownIcon className="h-5 w-5 dark:text-claude-darkTextSecondary text-claude-textSecondary" />
                <div>
                  <div className="font-medium">
                    {isExportingDiagnostics
                      ? i18nService.t('coworkExportDiagnosticsInProgress')
                      : i18nService.t('coworkExportDiagnostics')}
                  </div>
                  <div className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">{i18nService.t('coworkExportDiagnosticsDesc')}</div>
                </div>
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Content row: chat + artifact panel */}
      <div ref={contentRowRef} className="relative flex-1 flex overflow-hidden">
      <div
        ref={detailRootRef}
        data-exporting={isExportingImage}
        className="relative flex-1 flex flex-col h-full min-w-0"
        style={{ minWidth: isArtifactPanelExpanded ? 0 : COWORK_DETAIL_MIN_WIDTH }}
      >
      <div className="relative z-10 flex-1 min-h-0">
        {/*
          overflow-anchor: none —— 关掉浏览器原生滚动锚定。
          顶部加载历史时我们用 prevScrollHeightRef 手动补偿 scrollTop，
          浏览器锚定会同时再补偿一次，两边叠加后位置翻倍
          （实测插入 delta=833 时实际位移 1300+）。
          首页 .cowork-home-scroll-container 出于同样理由早就设了 none。
        */}
        <div
          ref={scrollContainerRef}
          onScroll={(event) => {
            handleAutoHideScrollbar(event);
            handleMessagesScroll();
          }}
          onWheel={handleMessagesWheel}
          onMouseUp={handleAssistantTextSelection}
          className="cowork-scrollbar relative h-full min-h-0 overflow-y-auto pt-3"
          style={{ overflowAnchor: 'none' }}
        >
          {!isExportingImage && selectedTextAction && (
            <SelectedTextActionToolbar
              left={selectedTextAction.left}
              top={selectedTextAction.top}
              onAddToChat={handleAddSelectedText}
              onAskInSideChat={handleOpenSelectedTextInSideChat}
              onCopy={handleCopySelectedText}
            />
          )}
          {isLoadingMoreMessages && (
            <div className="py-2 text-center text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {i18nService.t('loading')}
            </div>
          )}
          {renderConversationTurns()}
          {isContextCompacting && (
            <div className={`${COWORK_DETAIL_GUTTER_CLASS} animate-message-in`}>
              <div className={COWORK_DETAIL_CONTENT_CLASS}>
                <ContextCompactionDivider
                  label={i18nService.t('coworkContextCompacting')}
                  active
                />
              </div>
            </div>
          )}
          {sessionHandoff && (
            <SessionHandoffCard
              onAccept={handleAcceptSessionHandoff}
              onDecline={handleDeclineSessionHandoff}
              busy={isSessionHandoffBusy}
            />
          )}
          <div className="h-1" data-conversation-bottom-spacer />
        </div>

        {/* Turn Navigation Rail 鈥?to the left of scrollbar */}
        {!isExportingImage && shouldShowTurnNavigationRail && (
          <div
            className="absolute right-[18px] top-1/2 -translate-y-1/2 w-5 flex flex-col items-end z-10"
            style={{ maxHeight: 'calc(100% - 40px)' }}
            onWheel={handleRailWheel}
            onMouseEnter={() => setIsRailHovered(true)}
            onMouseLeave={() => {
              setIsRailHovered(false);
              setHoveredRailIndex(null);
              setRailTooltip(null);
            }}
          >
            {/* 按比例的滚动位置滑块：可滑动区间与「线区」严格同高（上下各让出一个箭头位），
                位置 = 会话容器的滚动比例，滚一点动一点。不在线上叠它 —— 线是「哪一轮」的锚点，
                滑块是「滚到哪」的连续量，两者刻意分开：原生滚动条在最右，这个贴轨道左侧的空白。
                2026-10-12 起整块 hidden：它与紧挨右侧的原生滚动条职责重叠，并排看着像双滚动条；
                「滚到哪」交给原生滚动条即可，轨道只负责「哪一轮」。实现保留，去掉 hidden 即恢复。 */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute left-0 w-1 hidden"
              style={{ top: RAIL_EDGE_INSET, bottom: RAIL_EDGE_INSET }}
            >
              <div
                ref={railThumbRef}
                className={`absolute left-0 rounded-full transition-colors ${
                  isRailHovered
                    ? 'bg-[var(--lobster-scroll-thumb-hover)]'
                    : 'bg-[var(--lobster-scroll-thumb)]'
                }`}
                style={{ width: RAIL_THUMB_WIDTH, height: RAIL_THUMB_HEIGHT, top: 0 }}
              />
            </div>

            {/* Up Arrow */}
            <button
              type="button"
              onClick={() => {
                const resolvedRail = currentRailIndex < 0 ? railItemCountRef.current - 1 : currentRailIndex;
                if (resolvedRail <= 0) return;
                navigateToRailItem(resolvedRail - 1);
              }}
              onMouseEnter={() => { setHoveredRailIndex(null); }}
              className={`shrink-0 flex items-center justify-center w-5 h-5 mb-2 -mr-[5px] rounded-full transition-all text-secondary
                ${!isRailHovered
                  ? 'opacity-0 pointer-events-none'
                  : (currentRailIndex < 0 ? railItemCountRef.current - 1 : currentRailIndex) <= 0
                    ? 'opacity-30 cursor-default'
                    : 'cursor-pointer hover:text-foreground hover:bg-surface-raised'}`}
            >
              <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor" className="w-3.5 h-3.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 15.75l7.5-7.5 7.5 7.5" />
              </svg>
            </button>

            {/* Message Lines */}
            <div
              ref={railLinesRef}
              onWheel={handleRailWheel}
              // scrollbarWidth:'none' 在这棵树里从来没起作用：index.css 有一条裸的
              // ::-webkit-scrollbar 规则（等价于 *::-webkit-scrollbar），元素一旦命中它，
              // Chromium 就整个忽略 scrollbar-width，线区右侧于是冒出一条 6px 滚动条，
              // 紧挨着容器最右那条原生滚动条，看着就是「两个滚动条」。
              // .scrollbar-hidden 额外带了 ::-webkit-scrollbar{display:none}，才真藏得住。
              className="overflow-y-auto overscroll-contain min-h-0 scrollbar-hidden"
              style={{ maxHeight: 'calc(100% - 56px)' }}
            >
              {railItems.map((msg, idx) => {
                const isActive = idx === resolvedRailIndex;
                // 悬浮只叠加「光标处」的强调，不能把「当前阅读位置」打回普通态：
                // 否则鼠标停在轨道上时，全条唯一的深色线会跟着光标跑，看起来像位置指示错位。
                const isHighlighted = isActive || hoveredRailIndex === idx;
                const lineWidth = isActive
                  ? Math.max(getRailLineWidth(idx, resolvedRailIndex, hoveredRailIndex), RAIL_LINE_ACTIVE_WIDTH)
                  : getRailLineWidth(idx, resolvedRailIndex, hoveredRailIndex);
                return (
                  <button
                    key={msg.key}
                    type="button"
                    onClick={() => {
                      navigateToRailItem(idx);
                    }}
                    onMouseEnter={(e) => {
                      setHoveredRailIndex(idx);
                      const rect = e.currentTarget.getBoundingClientRect();
                      const top = Math.max(8, Math.min(rect.top + rect.height / 2, window.innerHeight - 8));
                      setRailTooltip({
                        railIndex: idx,
                        top,
                        right: window.innerWidth - rect.left + 8,
                      });
                    }}
                    onMouseLeave={() => setRailTooltip(null)}
                    className="flex items-center justify-end cursor-pointer w-5 py-[5px]"
                  >
                    <span
                      className={`block shrink-0 border-solid transition-[width,border-color] ${
                        isHighlighted
                          ? 'border-foreground'
                          : 'border-border'
                      }`}
                      style={{
                        width: lineWidth,
                        height: 0,
                        borderTopWidth: RAIL_LINE_HEIGHT,
                      }}
                    />
                  </button>
                );
              })}
            </div>

            {/* Down Arrow */}
            <button
              type="button"
              onClick={() => {
                const maxRail = railItemCountRef.current - 1;
                const resolvedRail = currentRailIndex < 0 ? maxRail : currentRailIndex;
                if (resolvedRail >= maxRail) return;
                navigateToRailItem(resolvedRail + 1);
              }}
              onMouseEnter={() => { setHoveredRailIndex(null); }}
              className={`shrink-0 flex items-center justify-center w-5 h-5 mt-2 -mr-[5px] rounded-full transition-all text-secondary
                ${!isRailHovered
                  ? 'opacity-0 pointer-events-none'
                  : (currentRailIndex < 0 ? railItemCountRef.current - 1 : currentRailIndex) >= railItemCountRef.current - 1
                    ? 'opacity-30 cursor-default'
                    : 'cursor-pointer hover:text-foreground hover:bg-surface-raised'}`}
            >
              <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor" className="w-3.5 h-3.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
              </svg>
            </button>
          </div>
        )}

        {!isExportingImage && railTooltip && railTooltipItem && createPortal(
          <div
            className={`fixed z-[100] flex flex-col gap-1 p-4 pointer-events-none overflow-hidden
              rounded-2xl bg-surface
              shadow-[0_4px_12px_0_rgba(0,0,0,0.08)]
              dark:shadow-[0_4px_12px_0_rgba(0,0,0,0.4)]`}
            style={{
              top: railTooltip.top,
              right: railTooltip.right,
              width: `min(420px, calc(100vw - ${railTooltip.right + 16}px))`,
              transform: 'translateY(-50%)',
            }}
          >
            <div
              className="text-sm font-medium leading-6 text-foreground"
              style={{
                display: '-webkit-box',
                WebkitLineClamp: 1,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
                wordBreak: 'break-all',
              }}
            >
              {railTooltipTitle}
            </div>
            {railTooltipSummary && (
              <div
                className="text-xs leading-5 text-secondary"
                style={{
                  display: '-webkit-box',
                  WebkitLineClamp: 2,
                  WebkitBoxOrient: 'vertical',
                  overflow: 'hidden',
                  wordBreak: 'break-all',
                }}
              >
                {railTooltipSummary}
              </div>
            )}
          </div>,
          document.body
        )}
        {!isExportingImage && !isArtifactPanelExpanded && showConversationScrollFade && (
          <div
            aria-hidden="true"
            data-skin-conversation-scroll-fade="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-16"
          />
        )}
        {!isExportingImage && shouldShowScrollToBottom && (
          <button
            type="button"
            onClick={handleScrollToBottom}
            onWheel={handleScrollToBottomWheel}
            className="absolute bottom-4 left-1/2 z-20 inline-flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-border bg-background text-foreground/85 shadow-[0_2px_10px_rgba(15,23,42,0.12)] transition-colors hover:bg-surface-raised hover:text-foreground dark:shadow-[0_2px_14px_rgba(0,0,0,0.36)]"
            aria-label={i18nService.t('coworkScrollToBottom')}
            title={i18nService.t('coworkScrollToBottom')}
          >
            <ArrowDownIcon className="h-4 w-4 stroke-[2.1]" />
          </button>
        )}
      </div>

      {/* Input Area */}
      <div
        ref={promptInputAreaRef}
        className={`relative shrink-0 ${COWORK_DETAIL_GUTTER_CLASS} ${
          isArtifactPanelExpanded ? 'z-50 bg-background pb-0 pt-1' : 'pb-0 pt-0'
        } ${isArtifactPanelExpanded && isExpandedPromptInputHidden ? 'hidden' : ''}`}
      >
        {isArtifactPanelExpanded && !isExpandedPromptInputHidden && (
          <button
            type="button"
            onClick={handleToggleExpandedPromptInput}
            className="absolute right-3 top-1 z-20 inline-flex h-5 w-5 items-center justify-center rounded-md border border-border bg-surface-raised text-muted shadow-sm transition-colors hover:bg-surface-hover hover:text-foreground"
            aria-label={i18nService.t('artifactBrowserHideInput')}
            title={i18nService.t('artifactBrowserHideInput')}
          >
            <PromptInputCollapseIcon className="h-3.5 w-3.5" />
          </button>
        )}
        {isArtifactPanelExpanded && (expandedConversationPreview || isSessionBusy) && (
          <div className={`${COWORK_DETAIL_CONTENT_CLASS} mb-1`}>
            <div className="overflow-hidden rounded-2xl border border-border bg-surface-raised shadow-subtle">
              <button
                type="button"
                onClick={() => setIsExpandedConversationPreviewOpen(value => !value)}
                className="flex h-8 w-full items-center gap-2 px-3 pr-8 text-left text-xs text-secondary transition-colors hover:bg-surface-hover hover:text-foreground"
                aria-label={i18nService.t(
                  isExpandedConversationPreviewOpen
                    ? 'coworkExpandedConversationPreviewCollapse'
                    : 'coworkExpandedConversationPreviewExpand',
                )}
                title={i18nService.t(
                  isExpandedConversationPreviewOpen
                    ? 'coworkExpandedConversationPreviewCollapse'
                    : 'coworkExpandedConversationPreviewExpand',
                )}
              >
                <span className="shrink-0 font-medium text-muted">
                  {i18nService.t(
                    isExpandedConversationPreviewOpen
                      ? 'coworkExpandedConversationPreviewMessages'
                      : 'coworkExpandedConversationPreviewLatest',
                  )}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  {expandedConversationPreview?.latest.summary ?? i18nService.t('coworkExpandedConversationPreviewEmpty')}
                </span>
                {isSessionBusy && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium leading-4 text-primary">
                    <span className="h-1.5 w-1.5 rounded-full bg-primary animate-pulse" aria-hidden="true" />
                    {i18nService.t('coworkExpandedConversationStatusRunning')}
                  </span>
                )}
                {isExpandedConversationPreviewOpen ? (
                  <PromptInputExpandIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
                ) : (
                  <PromptInputCollapseIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
                )}
              </button>
              {isExpandedConversationPreviewOpen && (
                <div className="max-h-44 overflow-y-auto border-t border-border/70 px-3 py-2">
                  <div className="space-y-2">
                    {expandedConversationPreview?.items.map(item => (
                      <div
                        key={item.id}
                        className={`flex ${item.role === 'user' ? 'justify-end' : 'justify-start'}`}
                      >
                        <div
                          className={
                            item.role === 'user'
                              ? 'max-w-[82%] rounded-2xl bg-background px-3 py-2 text-foreground shadow-subtle'
                              : 'min-w-0 flex-1 px-1 py-1 text-foreground'
                          }
                        >
                          {item.role === 'user' ? (
                            <UserMessageContent
                              content={item.content}
                              className="max-w-none text-xs leading-5"
                            />
                          ) : (
                            <MarkdownContent
                              content={stripInternalMediaOmissionLines(item.content)}
                              className="prose dark:prose-invert max-w-none text-xs leading-5"
                              resolveLocalFilePath={resolveLocalFilePath}
                              showRevealInFolderAction
                            />
                          )}
                        </div>
                      </div>
                    ))}
                    {isSessionBusy && (
                      <div className="flex items-center gap-2 rounded-xl bg-primary/10 px-2.5 py-2 text-xs font-medium text-primary">
                        <span className="h-1.5 w-1.5 rounded-full bg-primary animate-pulse" aria-hidden="true" />
                        {i18nService.t('coworkExpandedConversationStatusRunning')}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
        <div ref={promptContentAnchorRef} className={COWORK_DETAIL_CONTENT_CLASS}>
          {btwThread && (
            <CoworkBtwFloatingPanel
              thread={btwThread}
              promptAnchorRef={promptContentAnchorRef}
              resolveLocalFilePath={resolveLocalFilePath}
              onClose={() => dispatch(closeBtwThread(btwThread.sessionId))}
              onClearEntries={() => dispatch(clearBtwEntries(btwThread.sessionId))}
              onDraftChange={draft => dispatch(setBtwDraft({
                sessionId: btwThread.sessionId,
                draft,
              }))}
              onSelectedTextSnippetsChange={snippets => dispatch(
                setBtwSelectedTextSnippets({
                  sessionId: btwThread.sessionId,
                  snippets,
                }),
              )}
              onLocateSelectedText={handleLocateSelectedText}
              onSubmit={handleSubmitBtwDraft}
              onStop={runId => void coworkService.abortBtw({
                sessionId: btwThread.sessionId,
                runId,
              })}
            />
          )}
          {showExternalGoalStatusBar && (
            <div className={`relative z-10 ${showExternalSteerPreview ? 'mb-1.5' : '-mb-px'}`}>
              <div ref={setGoalStatusBarPortalTarget} />
            </div>
          )}
          {showExternalSteerPreview && (
            <div className="relative z-10 -mb-px">
              <div ref={setSteerPreviewPortalTarget} />
            </div>
          )}
          {/* 输入框上方的错误条：尾部有未处理的错误时才出现，点重试重发上一条用户消息。
              槽位只有一个，切换失败提示优先于转录里的旧错误 —— 它是刚发生的
              那次操作的结果，旧错误还在的话切换成功后就露回来了。这条的「重试」不做重发
              （没有可重发的上一条消息），点击后提示重新选择模型，见下面的 onRetry。

              「这段对话装不下」的三种形态**不在这里**：它们改到下面那个交互槽位去问了
              （见 outputLimitQuestionPermission）。所以只要 outputLimitPromptMode 非空，
              就算 activeError 还挂着也不出错误条 —— 它不是报错。 */}
          {modelSwitchFailed ? (
            <CoworkModelErrorNotice
              title={i18nService.t('coworkModelSwitchFailed')}
              // 2026-12-08 用户拍板「warning 组件必须要有重试按钮」：这条也不例外。但它不是
              // 「某一轮对话挂了」，没有上一条消息可重发 —— 点「重试」做的是收起提示、把
              // 光标交回输入框并提示重新选模型（文案本身也写着「请稍后重试」）。真正把
              // 刚才那次切换重做一遍需要输入框交出失败的上下文，这里不做。
              onRetry={() => {
                setModelSwitchFailed(false);
                promptInputRef.current?.focus();
                showToast(i18nService.t('coworkModelSwitchRetryHint'));
              }}
            />
          ) : replyTruncatedFallback && activeError ? (
            /* 「这次回复还没写完」自动重试撞满上限之后的落点（2026-10-19 用户拍板）：
               不弹 ask_user 卡片，改在这儿报一次。**按钮是重试**，跟刚才自动跑的那三次
               是同一个动作 —— 自动跑满三次还撞墙，就不替用户再决定了（判据见
               replyTruncatedFallback）。标题取超限专属文案而不是 activeError.title：
               后者是引擎那条通用失败模板归类出来的兜底句，说不清「为什么停在这儿」；
               详情仍用引擎给的那份。 */
            <CoworkModelErrorNotice
              title={i18nService.t('coworkReplyTruncatedCardTitle')}
              detailLine={activeError.detailLine}
              detailText={activeError.detailText}
              onRetry={handleRetryActiveError}
            />
          ) : activeError && !outputLimitPromptMode && !transcriptTurnStillRunning ? (
            // 2026-12-09：这一轮还在执行时不出这条 warning（见 isTranscriptTurnStillRunning）。
            // 只挡这一种 —— 上面两种是刚发生的操作的即时结果，与这一轮是否在跑无关。
            <CoworkModelErrorNotice
              // 2026-11-20 三次拍板（用户原话「我们不是有余额不足请联系管理员的报错
              // 信息么？为啥不显示那个你要新发明？」）：定时任务会话里的余额族报错照常
              // 出 warning，标题**直接用 activeError.title** —— 它本来就是那句「当前
              // 余额不足，请企业管理员充值后继续使用」，不换中性话、不新造文案。
              // 之前 hideCronQuotaErrorBar 首版闸（整块隐藏）已按二次拍板撤掉。
              // 这条 warning 的「最新轮」形态对普通对话与 cron 会话一视同仁。
              title={activeError.title}
              detailLine={activeError.detailLine}
              detailText={activeError.detailText}
              // 2026-12-08 用户拍板「warning 组件必须要有重试按钮」：按钮**恒在**，这里只
              // 决定点下去做什么，不再有「不显示按钮」的分支（onRetry 已改为必填）。
              // ① 默认：把上一条用户消息（连同附件）原样重发一次。模型响应超时 / 网络中断
              //    也走这条 —— 2026-12-08 09:10 的提交 e673f024d 曾把这两类的按钮摘掉
              //   （理由是「原样重发往往再撞一次」），线上 1.2.3 里超时后输入框上方只剩
              //    「稍后再试，或更换其他模型」和一块空白。超时之后用户唯一的出路就是重做
              //    这一轮，而重试现在会带上原图（见 retryActiveErrorOnce）。
              // ② 定时任务跑出来的那一轮：动作换成**重跑那个任务**（见 errorBarCronJobId），
              //    因为重发普通对话轮不会投递、也不会留下运行记录。文案不跟着换
              //   （2026-10-21 用户拍板按钮只有「重试」一个说法）。
              // ③ 定时任务归属的数字员工已被删除（activeError.cronAgentDeleted，2026-12-03）：
              //    任务已被自动停掉，重跑等于把它重新打开、再以同一句话失败一次。这里
              //    **不重跑**，改为把这条报错本身（已写明「请编辑任务…改选执行员工」）
              //    弹出来 —— 按钮照常有，点下去也有明确回应。
              // 内容审核拦下的那一轮同样给「重试」（2026-10-27 用户拍板）：文案已带处置
              // 建议，点不点由用户判断，界面不替他把出口拿掉。
              onRetry={
                activeError.cronAgentDeleted
                  ? () => showToast(activeError.title)
                  : errorBarCronJobId
                  ? () => handleRerunScheduledTask(errorBarCronJobId)
                  : handleRetryActiveError
              }
              // 2026-10-27 用户拍板：错误条上的按钮**一律不禁用**。此前「尾部的错误
              // 前面没有可重发的 user 消息」会置灰，实际现场是限流（429）之后按钮
              // 一直点不动，用户稍后想自己重试也没了入口。载荷怎么兜底见
              // retryActiveErrorOnce。
            />
          ) : null}
          {/* 系统交互槽位：停下来等用户回答的几类交互（提问 / 执行权限 / 计划确认 /
              输出长度上限）就地占用输入框的位置 —— 待答期间输入框本体让位（保持挂载、
              视觉隐藏，免得组件内没发出去的附件、选中片段与录音态被卸载丢掉）。答完
              卡片消失、输入框回来，卡片不在对话流里留痕。

              最后那类与前三类的来路不同：它没有引擎侧的待答问题，permission 是
              renderer 自己合成的（见 outputLimitQuestionPermission），所以回答也不
              转发回引擎，直接由 handleOutputLimitQuestionResponse 就地处置。 */}
          {hasPendingInteraction && (
            <div className="flex flex-col">
              {outputLimitQuestionPermission && (
                <CoworkQuestionWizard
                  key={outputLimitQuestionPermission.requestId}
                  permission={outputLimitQuestionPermission}
                  onRespond={handleOutputLimitQuestionResponse}
                  compact={isArtifactPanelExpanded}
                />
              )}
              {renderableQuestionPermission && (
                <CoworkQuestionWizard
                  key={renderableQuestionPermission.requestId}
                  permission={renderableQuestionPermission}
                  onRespond={handleQuestionPermissionResponse}
                  compact={isArtifactPanelExpanded}
                />
              )}
              {inlinePermission && (
                <CoworkPermissionCard
                  key={inlinePermission.requestId}
                  permission={inlinePermission}
                  onRespond={handleInlinePermissionResponse}
                  compact={isArtifactPanelExpanded}
                />
              )}
              {planConfirmationMessageId && latestProposedPlan && (
                <PlanConfirmationCard
                  key={planConfirmationMessageId}
                  onConfirm={() => { void handleConfirmPlan(planConfirmationMessageId); }}
                  onAdjust={() => handleAdjustPlan(planConfirmationMessageId)}
                />
              )}
            </div>
          )}
          {/* 补遗覆盖关系确认卡片（§12.3 可信用户确认入口）：有待确认关系时显示 */}
          {sessionWorkingDirectory && (
            <RequirementsConfirmationCard cwd={sessionWorkingDirectory} />
          )}
          {/* 让位只隐藏不卸载：CoworkPromptInput 内持有附件、录音等本地状态，
              而且 promptInputRef 的重新编辑/聚焦都依赖它保持挂载。 */}
          <div className={hasPendingInteraction ? 'hidden' : undefined}>
          <CoworkPromptInput
            ref={promptInputRef}
            onSubmit={handleSubmitPrompt}
            onStop={onStop}
            isStreaming={isSessionBusy}
            canSteer={isStreaming && !isContextBusy}
            placeholder={i18nService.t(remoteManaged ? 'coworkRemoteManagedPlaceholder' : 'coworkContinuePlaceholder')}
            disabled={remoteManaged}
            size={isArtifactPanelExpanded ? 'compact' : 'large'}
            remoteManaged={remoteManaged}
            onManageSkills={remoteManaged ? undefined : onManageSkills}
            onManageKits={remoteManaged ? undefined : onManageKits}
            showModelSelector={true}
            showReadOnlyContext={!isArtifactPanelExpanded}
            showNewUserWelcomeLoginOverlay={isNewUserWelcomeSession}
            readOnlyContextTrailingText={isArtifactPanelExpanded ? undefined : i18nService.t('aiGeneratedDisclaimer')}
            workingDirectory={effectiveWorkingDirectory}
            onWorkingDirectoryChange={handleSessionWorkingDirectoryChange}
            contextAgentId={currentSession?.agentId}
            sessionId={currentSession?.id}
            goal={!remoteManaged ? currentSession?.goal : null}
            onGoalCommand={!remoteManaged && currentSession?.id ? handleGoalCommand : undefined}
            isPanelOpen={isPanelOpen}
            goalStatusBarPortalTarget={showExternalGoalStatusBar ? goalStatusBarPortalTarget : null}
            goalStatusBarAttached={!showExternalSteerPreview}
            steerPreviewPortalTarget={showExternalSteerPreview ? steerPreviewPortalTarget : null}
            onModelSwitchResult={handleModelSwitchResult}
            contextUsageControl={(
              <div className={`flex min-w-0 items-center ${isArtifactPanelExpanded ? 'gap-1' : 'gap-2'}`}>
                <div ref={compactConfirmRef} className="relative inline-flex flex-shrink-0">
                  <ContextUsageIndicator
                    usage={contextUsage}
                    compacting={isContextBusy}
                    disabled={remoteManaged || !currentSession?.id}
                    onCompact={handleCompactContext}
                    showTooltip={!showCompactConfirm}
                    active={showCompactConfirm}
                    className="-mr-1"
                  />
                  {showCompactConfirm && (
                    <div className="absolute bottom-full left-1/2 z-50 mb-1.5 flex -translate-x-1/2 items-center gap-2 rounded-xl border border-border bg-surface p-1.5 shadow-popover">
                      <button
                        type="button"
                        onClick={handleCancelCompactContext}
                        className="whitespace-nowrap rounded-md bg-surface-raised px-2.5 py-1 text-center text-[11px] font-medium leading-4 text-secondary transition-colors hover:text-foreground"
                      >
                        {i18nService.t('cancel')}
                      </button>
                      <button
                        type="button"
                        onClick={handleConfirmCompactContext}
                        className="whitespace-nowrap rounded-md bg-primary px-2.5 py-1 text-center text-[11px] font-semibold leading-4 text-white transition-colors hover:bg-primary-hover"
                      >
                        {i18nService.t('coworkContextCompactConfirmActionShort')}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          />
          </div>
        </div>
      </div>
      {isArtifactPanelExpanded && isExpandedPromptInputHidden && (
        <button
          type="button"
          onClick={handleToggleExpandedPromptInput}
          className="absolute bottom-2 right-2 z-50 inline-flex h-5 w-5 items-center justify-center rounded-md border border-border bg-surface-raised text-muted shadow-sm transition-colors hover:bg-surface-hover hover:text-foreground"
          aria-label={i18nService.t('artifactBrowserShowInput')}
          title={i18nService.t('artifactBrowserShowInput')}
        >
          <PromptInputExpandIcon className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
    {(shouldRenderArtifactPanel || Boolean(localServiceDeploymentRequest)) && (
      <div
        ref={artifactPanelFrameRef}
        className={`${
          artifactPanelIsOverlay
            ? 'absolute inset-x-0 top-0 z-40 overflow-hidden bg-background'
            : 'h-full shrink-0 overflow-hidden'
        } ${
          isArtifactPanelTransitioning
            ? 'transition-[width,opacity] duration-200 ease-out motion-reduce:transition-none'
            : ''
        } ${isArtifactPanelVisible ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
        style={artifactPanelIsOverlay
          ? {
              bottom: artifactPanelOverlayBottom,
              width: 'auto',
              maxWidth: 'none',
            }
          : {
              width: artifactPanelFrameWidth,
              maxWidth: artifactPanelMaxWidth + ARTIFACT_PANEL_RESIZE_HANDLE_WIDTH,
            }}
        aria-hidden={!isPanelOpen}
      >
        <div
          className="flex h-full"
          style={{ width: artifactPanelInnerWidth }}
        >
          <ArtifactPanelErrorBoundary onClose={() => dispatch(closePanel({ sessionId: currentSession.id }))}>
            <ArtifactPanel
              key={currentSession.id}
              sessionId={currentSession.id}
              artifacts={sessionArtifacts}
              workingDirectory={currentSession.cwd}
              activeSpecialTab={activeSpecialPreviewTab}
              minPanelWidth={artifactPanelRenderMinWidth}
              maxPanelWidth={artifactPanelRenderMaxWidth}
              isPanelExpanded={isArtifactPanelExpanded}
              browserAddress={browserPreviewAddress}
              browserUrl={browserPreviewUrl}
              browserLocalServiceContext={browserLocalServiceContext}
              localServiceDeploymentRequest={localServiceDeploymentRequest}
              browserHtmlArtifactId={browserHtmlPreviewArtifactId}
              onBrowserAddressChange={handleBrowserPreviewAddressChange}
              onBrowserUrlChange={handleBrowserPreviewUrlChange}
              onBrowserTitleChange={handleBrowserPreviewTitleChange}
              onBrowserLocalServiceContextChange={setSessionBrowserLocalServiceContext}
              onLocalServiceDeploymentRequestConsumed={handleLocalServiceDeploymentRequestConsumed}
              onOpenFileListTab={handleOpenArtifactFileListTab}
              onOpenBrowserTab={handleOpenArtifactBrowserTab}
              onOpenHtmlFileInBrowser={handleOpenHtmlFileInBrowser}
              agentBrowserPanel={browserDisplayMode === BrowserDisplayMode.InApp
                ? (
                    <AgentBrowserInAppPanel
                      sessionId={currentSession.id}
                      visible={isPanelOpen
                        && isArtifactPanelVisible
                        && !activeArtifactPreviewTab
                        && activeSpecialPreviewTab === ArtifactSpecialTab.AgentBrowser}
                    />
                  )
                : undefined}
              subagentPanel={(
                <SubagentPanelContent
                  subagents={subagents}
                  loading={subagentsLoading}
                  selectedSubagent={selectedSubagentForPanel}
                  onBackToList={() => setSelectedSubagent(null)}
                  onSelectSubagent={handleSelectSubagent}
                />
              )}
              userAttachmentPanel={(
                <UserAttachmentPanelContent
                  sessionId={currentSession.id}
                  payload={userAttachmentPreview}
                />
              )}
              onAddSelectedText={addSelectedTextSnippetToDraft}
              selectedTextEnabled={!remoteManaged}
            />
          </ArtifactPanelErrorBoundary>
        </div>
      </div>
    )}
      </div>
    </div>
    <ImageStudioHost sessionId={currentSession.id} />
    </LocalFileRescueProvider>
    </ArtifactFileShareProvider>
  );
};

export default CoworkSessionDetail;
