import {
  ArrowDownRightIcon,
  ChevronRightIcon,
  ExclamationTriangleIcon,
  PauseCircleIcon,
  PlayCircleIcon,
} from '@heroicons/react/24/outline';
import { AuthSubscriptionStatus } from '@shared/auth/constants';
import {
  BrowserAnnotationAnchorKind,
  BrowserAnnotationScreenshotStatus,
  type CoworkBrowserAnnotationBatch,
  type CoworkBrowserAnnotationMessageBatch,
  normalizeBrowserAnnotationBatches,
} from '@shared/cowork/browserAnnotations';
import { ProviderName } from '@shared/providers';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDispatch, useSelector } from 'react-redux';

import {
  CoworkBtwCommandValidationError,
  createCoworkBtwRunId,
  parseCoworkBtwCommand,
} from '../../../shared/cowork/btw';
import {
  type CoworkGoal,
  CoworkGoalStatus,
  formatCoworkGoalUsage,
} from '../../../shared/cowork/goal';
import {
  COWORK_IMAGE_ATTACHMENT_RUNTIME_SAFE_MAX_BYTES,
  estimateBase64DecodedBytes,
  formatCoworkImageAttachmentLimit,
  getCoworkAttachmentImageDataUrls,
  validateCoworkImageAttachmentSize,
} from '../../../shared/cowork/imageAttachments';
import {
  type CoworkPastedTextBlock,
  createPastedTextAttachment,
  isPastedTextAttachment,
  shouldPasteAsTextCard,
} from '../../../shared/cowork/pastedText';
import { isPlanImplementationApproval } from '../../../shared/cowork/planMode';
import type { CoworkSelectedTextSnippet } from '../../../shared/cowork/selectedText';
import type { CoworkSkillPlacement } from '../../../shared/cowork/skillPlacement';
import {
  type CoworkPendingSteer,
  CoworkSteerStatus,
} from '../../../shared/cowork/steer';
import { PdfVisionMaxPages, PdfVisionMaxTotalBytes } from '../../../shared/library/thumbnail';
import { agentService } from '../../services/agent';
import { authService } from '../../services/auth';
import { configService, ConfigServiceEvent } from '../../services/config';
import { coworkService } from '../../services/cowork';
import {
  buildCoworkCapabilitySelection,
  resolveCoworkRuntimeSkillFilter,
  shouldAllowAutomaticSkillRouting,
} from '../../services/coworkCapabilitySelection';
import {
  buildPdfBatchFollowUpSteer,
  resolvePdfBatchSessionId,
  toPdfBatchSteerAttachments,
} from '../../services/coworkPdfBatchQueue';
import {
  CoworkPromptPayloadFailureCode,
  prepareCoworkPromptPayload,
  type PreparedCoworkPromptPayload,
} from '../../services/coworkPromptPayload';
import { i18nService } from '../../services/i18n';
import { toWebpDataUrl } from '../../services/imageConversion';
import { getInstalledKitSkillIds } from '../../services/kitCapability';
import { isLoginRequiredModel } from '../../services/loginRequiredModel';
import {
  applyModelModePreference,
  hasEverPickedManually,
  HOME_CONTEXT_KEY,
  migrateSessionModelMode,
  readRecentManualModel,
  readSessionManualModel,
  readSessionModelMode,
  reconcileSessionModelMode,
  rememberRecentManualModel,
  rememberSessionManualModel,
  resolveManualModelMode,
  resolveManualModelModeBeforeSessionLoad,
} from '../../services/modelModePreference';
import { resolveInstalledSkillNameSync, resolveLocalizedText } from '../../services/skill';
import { RootState, store } from '../../store';
import { selectDraftPrompts } from '../../store/selectors/coworkSelectors';
import {
  AsrQuotaStatus,
  ensureAsrQuotaFreshForDay,
  getLocalAsrQuotaDayKey,
  resetAsrQuota,
} from '../../store/slices/asrQuotaSlice';
import {
  addDraftAttachment,
  addMessage,
  addPendingSteer,
  clearDraftAttachments,
  clearDraftBrowserAnnotationBatches,
  clearDraftSelectedTextSnippets,
  COWORK_STEER_QUEUE_LIMIT,
  type DraftAttachment,
  PlanConfirmationState,
  removeDraftSelectedTextSnippet,
  removePendingSteer,
  removeRejectedSteer,
  setDraftAttachments,
  setDraftBrowserAnnotationBatches,
  setDraftCollaborationMode,
  setDraftKitIds,
  setDraftPrompt,
  setDraftSelectedTextSnippets,
  setDraftSkillIds,
  setPlanConfirmationHandled,
  setSessionInputLocked,
  setSteerDraft,
  updateCurrentSessionModelOverride,
  updateDraftAttachmentProgress,
  updateSessionGoal,
  upsertDraftAttachment,
} from '../../store/slices/coworkSlice';
import { setActiveKitIds, toggleActiveKit } from '../../store/slices/kitSlice';
import type { Model } from '../../store/slices/modelSlice';
import { isSameModelIdentity, setDefaultSelectedModel, setSelectedModel } from '../../store/slices/modelSlice';
import { setActiveSkillIds, toggleActiveSkill } from '../../store/slices/skillSlice';
import { CoworkCollaborationMode, CoworkImageAttachment } from '../../types/cowork';
import type { MediaAttachmentRef } from '../../types/mediaGeneration';
import { Skill } from '../../types/skill';
import { getAgentDisplayName } from '../../utils/agentDisplay';
import { applyOptimisticGoalCommand } from '../../utils/goalCommand';
import { resolveOpenClawModelRef, toOpenClawModelRef } from '../../utils/openclawModelRef';
import { getCompactFolderName } from '../../utils/path';
import { isScheduledTaskSession } from '../agentSidebar/scheduledTaskSession';
import type { BrowserAnnotationPayload } from '../artifacts';
import { ImageEditDraftCard } from '../artifacts/imageEditor/ImageEditDraftCard';
import { useImageEditSubmission } from '../artifacts/imageEditor/useImageEditSubmission';
import {
  ACTIVE_CONTEXT_BADGE_BUTTON_CLASS,
  ACTIVE_CONTEXT_BADGE_ICON_CLASS,
  ACTIVE_CONTEXT_BADGE_ICON_WRAP_CLASS,
  ACTIVE_CONTEXT_BADGE_REMOVE_ICON_CLASS,
} from '../common/activeContextBadgeStyles';
import Modal from '../common/Modal';
import EditIcon from '../icons/EditIcon';
import GoalIcon from '../icons/GoalIcon';
import ModelSelectionCheckIcon from '../icons/ModelSelectionCheckIcon';
import PaperClipIcon from '../icons/PaperClipIcon';
import PlanModeIcon from '../icons/PlanModeIcon';
import SkillSelectionIcon from '../icons/SkillSelectionIcon';
import TaskPauseIcon from '../icons/TaskPauseIcon';
import TrashIcon from '../icons/TrashIcon';
import XMarkIcon from '../icons/XMarkIcon';
import { ActiveKitBadge, KitsButton, KitsPopover } from '../kits';
import ModelSelector, {
  isModelAgenticBlocked,
  ModelAccessPromptKind,
  ModelAccessPromptModal,
  type ModelSelectorChangeMeta,
  ModelSelectorGroup,
} from '../ModelSelector';
import { SkillsPopover } from '../skills';
import Tooltip, { TooltipPosition } from '../ui/Tooltip';
import AgentContextAvatar, { type AgentSelectorOption } from './AgentContextAvatar';
import {
  buildHomeModelContext,
  isModelRefResolvable,
  resolveAgentModelSelection,
  resolveAutoBaselineModel,
  resolveEffectiveModel,
  useAgentSelectedModel,
} from './agentModelSelection';
import AttachmentCard from './AttachmentCard';
import BrowserAnnotationAttachmentBadge from './BrowserAnnotationAttachmentBadge';
import { getClipboardAttachmentFiles } from './clipboardAttachments';
import { CoworkUiEvent } from './constants';
import { traceDraftChange } from './draftTrace';
import FolderSelectorPopover from './FolderSelectorPopover';
import { getCaretPixelPosition } from './getCaretPosition';
import { isImageAttachmentLike, isVisionCapableAttachment, shouldShowImageVisionHint } from './imageVisionHint';
import InlineSkillEditor, { type InlineSkillEditorHandle } from './InlineSkillEditor';
import MediaMentionPicker from './MediaMentionPicker';
import {
  buildMediaMentionSegments,
  computeMediaLabels,
  type MediaLabel,
  MediaMentionSegmentKind,
  resolveMediaMentionTrigger,
} from './mediaMentionUtils';
import MediaModelPicker from './MediaModelPicker';
import { PastedTextAttachmentCard } from './PastedTextCards';
import { planPdfVisionBatches } from './pdfVisionBatching';
import { isPdfFilePath, renderPdfPagesForVision } from './pdfVisionRender';
import PromptAttachmentStrip from './PromptAttachmentStrip';
import { resolveVisiblePromptSkillIds } from './promptSkillVisibility';
import { buildSelectedKitContextPrompt } from './selectedKitContextPrompt';
import { buildSelectedSkillRoutingPrompt } from './selectedSkillRoutingPrompt';
import SelectedTextSnippetBadge from './SelectedTextSnippetBadge';
import { buildPlanModeSystemPrompt } from './skillSystemPrompt';
import { usePersistAgentModelSelection } from './usePersistAgentModelSelection';
import { useCoworkVoiceInput } from './voiceInput/useCoworkVoiceInput';
import VoiceInputButton from './voiceInput/VoiceInputButton';
import VoiceInputRecordingStatus from './voiceInput/VoiceInputRecordingStatus';
import { getCoworkVoiceRecordingUiState } from './voiceInput/voiceInputUiState';

// 临时诊断（2026-09-24，定位「提交失败回填后光标跑到文字前面」）：确认 renderer 到
// 底有没有加载带 caret 归位的这一版。HMR 对本组件偶发不生效，日志里有这行才说明
// 改动真的在跑，否则"没好"只是旧代码在测。定位完删掉。
console.debug('[CoworkPromptInput] module loaded (caret-restore build 2026-09-24).');

const logPromptModelSelection = (
  level: 'debug' | 'warn',
  message: string,
): void => {
  if (level === 'warn') {
    console.warn(`[CoworkPromptInput] ${message}`);
  } else {
    console.debug(`[CoworkPromptInput] ${message}`);
  }
  window.electron?.log?.fromRenderer?.(level, 'CoworkPromptInput', message);
};

const logCoworkSteer = (
  level: 'debug' | 'warn' | 'error',
  message: string,
  error?: unknown,
): void => {
  const taggedMessage = `[CoworkSteer] ${message}`;
  if (level === 'error') {
    console.error(taggedMessage, error);
  } else if (level === 'warn') {
    console.warn(taggedMessage);
  } else {
    console.debug(taggedMessage);
  }

  const persistedMessage = error === undefined
    ? message
    : `${message} error=${error instanceof Error ? error.message : String(error)}`;
  window.electron?.log?.fromRenderer?.(level, 'CoworkSteer', persistedMessage);
};

const summarizePromptShape = (prompt: string): string => {
  const lines = prompt.length > 0 ? prompt.split('\n') : [];
  const blankLines = lines.filter(line => line.trim().length === 0).length;
  const orderedListLines = lines.filter(line => /^\s*\d+\.\s+/.test(line)).length;
  return `chars=${prompt.length}, lines=${lines.length}, blankLines=${blankLines}, orderedListLines=${orderedListLines}`;
};

const SteerQueueStatusIcon: React.FC<React.SVGProps<SVGSVGElement>> = ({ className, ...props }) => (
  <svg
    className={className}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.45"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    {...props}
  >
    <path d="M3.75 3.5v6.7c0 .86.7 1.55 1.55 1.55h6.45" />
    <path d="m10.15 10.1 1.65 1.65-1.65 1.65" />
    <path d="M5.75 5.6h4" />
    <path d="M5.75 7.9h3" />
  </svg>
);

const SteerQueueIcon: React.FC<React.SVGProps<SVGSVGElement>> = ({ className, ...props }) => (
  <svg
    className={className}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    {...props}
  >
    <path d="M3.5 3.5v3.25c0 1.52 1.23 2.75 2.75 2.75h6" />
    <path d="m10.25 7.75 1.75 1.75-1.75 1.75" />
  </svg>
);

// CoworkAttachment is aliased from the Redux-persisted DraftAttachment type
// so that attachment state survives view switches (cowork �?skills, etc.)
type CoworkAttachment = DraftAttachment;

/**
 * 把会话对象摊平喂给 agentSidebar 的 `isScheduledTaskSession(scheduledTaskId, title,
 * parentSessionId)` —— 会话本体（CoworkSession）与列表摘要（CoworkSessionSummary）
 * 三个字段都有，所以两种来源可以走同一个判据。
 */
const matchesScheduledTaskSession = (
  session: {
    scheduledTaskId?: string | null;
    title?: string;
    parentSessionId?: string | null;
  } | null | undefined,
): boolean => (session
  ? isScheduledTaskSession(session.scheduledTaskId, session.title ?? '', session.parentSessionId)
  : false);

// 落进会话 metadata 的缩略图。列表里只按 32px 展示、点开时按 localPath 读原图，
// 所以这里不需要大图：2026-11-20 诊断包里 54 张图累计 5.3MB，就是「≤512KB 原图
// 直接原样存」造成的。256px/0.72 的单张通常 10~25KB。
const IMAGE_ATTACHMENT_PREVIEW_MAX_DIMENSION = 256;
const IMAGE_ATTACHMENT_PREVIEW_QUALITY = 0.72;
const IMAGE_ATTACHMENT_RUNTIME_SAFE_MAX_DIMENSION = 2048;
const IMAGE_ATTACHMENT_RUNTIME_MIN_DIMENSION = 768;
const IMAGE_ATTACHMENT_RUNTIME_QUALITY_STEPS = [0.86, 0.8, 0.74, 0.68, 0.6, 0.52, 0.46];
const INLINE_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
// 非图片大文件的纯视觉占位动画阈值/时长（拍板 B，2026-11-26）：添加瞬时但有确认感。
const ATTACHMENT_VISUAL_PROGRESS_MIN_BYTES = 4 * 1024 * 1024;
const ATTACHMENT_VISUAL_PROGRESS_DURATION_MS = 800;

const isImagePath = (filePath: string): boolean => {
  return isImageAttachmentLike({ path: filePath, isImage: false });
};

const isImageMimeType = (mimeType: string): boolean => {
  return mimeType.startsWith('image/');
};

// PDF 的判定与渲染实现都在 pdfVisionRender（为什么 PDF 必须渲成图片、为什么不能
// 只渲首页，见那个模块的顶部注释）。
const extractBase64FromDataUrl = (dataUrl: string): { mimeType: string; base64Data: string } | null => {
  const match = /^data:(.+);base64,(.*)$/.exec(dataUrl);
  if (!match) return null;
  return { mimeType: match[1], base64Data: match[2] };
};

const showToast = (message: string): void => {
  window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
};

/**
 * PDF 附件 → 逐页图片。
 *
 * 职责只有两件：调 pdfVisionRender 渲染，以及把失败翻成用户能看懂的一句话。
 * 「页数超限」「体积超限」都必须**明确拒绝并说明**，不能静默只带前几页 ——
 * 静默丢内容正是这次要修的毛病。
 */
const readPdfAsImageDataUrls = async (
  filePath: string,
  fileName: string,
  onProgress?: (donePages: number, totalPages: number) => void,
): Promise<string[] | null> => {
  let result: Awaited<ReturnType<typeof renderPdfPagesForVision>>;
  try {
    result = await renderPdfPagesForVision(filePath, onProgress);
  } catch (error) {
    console.error('[CoworkPromptInput] PDF vision render threw:', error);
    showToast(i18nService.t('coworkPdfRenderFailed').replace('{name}', fileName));
    return null;
  }
  if (result.success) return result.dataUrls;

  const { reason, pageCount, message } = result.failure;
  if (reason === 'too_many_pages') {
    showToast(
      i18nService.t('coworkPdfTooManyPages')
        .replace('{name}', fileName)
        .replace('{count}', String(pageCount ?? 0))
        .replace('{limit}', String(PdfVisionMaxPages)),
    );
    return null;
  }
  if (reason === 'too_large') {
    showToast(
      i18nService.t('coworkPdfTooLarge')
        .replace('{name}', fileName)
        .replace('{limit}', formatCoworkImageAttachmentLimit(PdfVisionMaxTotalBytes)),
    );
    return null;
  }
  console.warn('[CoworkPromptInput] PDF vision render failed:', reason, message);
  showToast(i18nService.t('coworkPdfRenderFailed').replace('{name}', fileName));
  return null;
};

const DEFAULT_FREE_ASR_LIMIT_SECONDS = 20 * 60;
const DEFAULT_SUBSCRIBED_ASR_LIMIT_SECONDS = 200 * 60;

const formatVoiceInputQuotaLimit = (seconds: number): string => {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  if (safeSeconds >= 3600 && safeSeconds % 3600 === 0) {
    return i18nService.t('voiceInputQuotaHours').replace('{count}', `${safeSeconds / 3600}`);
  }
  const minutes = Math.max(1, Math.ceil(safeSeconds / 60));
  return i18nService.t('voiceInputQuotaMinutes').replace('{count}', `${minutes}`);
};

const createImagePreviewDataUrl = (dataUrl: string): Promise<string> => (
  toWebpDataUrl(dataUrl, IMAGE_ATTACHMENT_PREVIEW_MAX_DIMENSION, IMAGE_ATTACHMENT_PREVIEW_QUALITY)
);

const loadImageElement = async (dataUrl: string): Promise<HTMLImageElement> => (
  new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Failed to load image'));
    image.src = dataUrl;
  })
);

const renderImageToJpegDataUrl = (
  image: HTMLImageElement,
  width: number,
  height: number,
  quality: number,
): string => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to create image compression canvas');
  }
  ctx.drawImage(image, 0, 0, width, height);
  return canvas.toDataURL('image/jpeg', quality);
};

const createRuntimeSafeImageData = async (
  dataUrl: string,
  maxBytes = COWORK_IMAGE_ATTACHMENT_RUNTIME_SAFE_MAX_BYTES,
): Promise<{ mimeType: string; base64Data: string; sizeBytes: number } | null> => {
  const original = extractBase64FromDataUrl(dataUrl);
  if (!original) return null;

  const originalSizeBytes = estimateBase64DecodedBytes(original.base64Data);
  if (originalSizeBytes > 0 && originalSizeBytes <= maxBytes) {
    return {
      mimeType: original.mimeType,
      base64Data: original.base64Data,
      sizeBytes: originalSizeBytes,
    };
  }

  const image = await loadImageElement(dataUrl);
  const naturalWidth = Math.max(1, image.naturalWidth || image.width || 1);
  const naturalHeight = Math.max(1, image.naturalHeight || image.height || 1);
  const longestSide = Math.max(naturalWidth, naturalHeight);
  const initialScale = Math.min(1, IMAGE_ATTACHMENT_RUNTIME_SAFE_MAX_DIMENSION / longestSide);

  const scaleCandidates = [initialScale, initialScale * 0.85, initialScale * 0.72, initialScale * 0.6, initialScale * 0.5]
    .map(scale => Math.max(scale, IMAGE_ATTACHMENT_RUNTIME_MIN_DIMENSION / longestSide))
    .map(scale => Math.min(1, scale))
    .filter((scale, index, arr) => arr.indexOf(scale) === index)
    .sort((a, b) => b - a);

  for (const scale of scaleCandidates) {
    const width = Math.max(1, Math.round(naturalWidth * scale));
    const height = Math.max(1, Math.round(naturalHeight * scale));
    for (const quality of IMAGE_ATTACHMENT_RUNTIME_QUALITY_STEPS) {
      const compressedDataUrl = renderImageToJpegDataUrl(image, width, height, quality);
      const compressed = extractBase64FromDataUrl(compressedDataUrl);
      if (!compressed) continue;
      const sizeBytes = estimateBase64DecodedBytes(compressed.base64Data);
      if (sizeBytes > 0 && sizeBytes <= maxBytes) {
        return {
          mimeType: compressed.mimeType,
          base64Data: compressed.base64Data,
          sizeBytes,
        };
      }
    }
  }

  return null;
};

const getFileNameFromPath = (path: string): string => {
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] || path;
};

const SEND_SHORTCUT_OPTIONS = [
  { value: 'Enter', label: 'Enter', labelMac: 'Enter' },
  { value: 'Shift+Enter', label: 'Shift+Enter', labelMac: 'Shift+Enter' },
  { value: 'Ctrl+Enter', label: 'Ctrl+Enter', labelMac: 'Cmd+Enter' },
  { value: 'Alt+Enter', label: 'Alt+Enter', labelMac: 'Option+Enter' },
] as const;

const isMacPlatform = navigator.platform.includes('Mac');

const ContextLabelMaxLength = {
  Folder: 12,
  Agent: 12,
  DefaultFolder: 30,
} as const;

const READ_ONLY_CONTEXT_COMPACT_WIDTH = 168;
const LARGE_TOOLBAR_COMPACT_WIDTH = 520;
const LARGE_PROMPT_SURFACE_CLASS = 'relative z-10 flex min-h-[140px] max-h-[320px] flex-col overflow-hidden rounded-2xl border border-[#EBEBEB] bg-surface shadow-[0px_4px_10px_0px_rgba(0,0,0,0.02)] dark:border-border';
const LARGE_PROMPT_CONTEXT_FOOTER_CLASS = 'h-[42px] rounded-b-2xl pl-[13px] pr-4';
// Fixed textarea height while it holds quick-action template text (~7 lines
// at 22px line-height plus padding). Shorter than maxHeight so the shortest
// templates don't leave a large blank area; longer templates scroll inside.
const TEMPLATE_LOCKED_TEXTAREA_HEIGHT = 170;
type GoalInputMode = 'start' | 'set';

const truncateDisplayText = (value: string, maxLength: number): string => {
  const trimmed = value.trim();
  const characters = Array.from(trimmed);
  if (characters.length <= maxLength) return trimmed;
  return `${characters.slice(0, maxLength).join('')}...`;
};

const getSendShortcutLabel = (value: string): string => {
  if (!value) return i18nService.t('shortcutNotSet');
  const option = SEND_SHORTCUT_OPTIONS.find(o => o.value === value);
  if (!option) return value;
  return isMacPlatform ? option.labelMac : option.label;
};

const getGoalStatusLabel = (goal: CoworkGoal): string => {
  switch (goal.status) {
    case CoworkGoalStatus.Active:
      return i18nService.t('coworkGoalStatusActive');
    case CoworkGoalStatus.Paused:
      return i18nService.t('coworkGoalStatusPaused');
    case CoworkGoalStatus.Blocked:
      return i18nService.t('coworkGoalStatusBlocked');
    case CoworkGoalStatus.UsageLimited:
      return i18nService.t('coworkGoalStatusUsageLimited');
    case CoworkGoalStatus.BudgetLimited:
      return i18nService.t('coworkGoalStatusBudgetLimited');
    case CoworkGoalStatus.Complete:
      return i18nService.t('coworkGoalStatusComplete');
  }
};

const getGoalSummary = (goal: CoworkGoal): string => {
  const usage = formatCoworkGoalUsage(goal);
  return [getGoalStatusLabel(goal), usage].filter(Boolean).join(' · ');
};

export interface CoworkPromptInputRef {
  /** 设置输入框 */
  setValue: (value: string, inputSource?: 'template') => void;
  /** 设置图片附件（用于重新编辑消息时还原图片） */
  setImageAttachments: (images: CoworkImageAttachment[]) => void;
  /** 设置选中的 assistant 文本片段（用于重新编辑消息时还原上下文） */
  setSelectedTextSnippets: (snippets: CoworkSelectedTextSnippet[]) => void;
  /** 追加长文本卡片（用于重新编辑消息时还原大段粘贴） */
  addPastedTexts: (blocks: CoworkPastedTextBlock[]) => void;
  /** 插入浏览器注释截图和注释文本 */
  insertBrowserAnnotation: (annotation: BrowserAnnotationPayload) => void;
  /** 聚焦输入框 */
  focus: () => void;
  /** 提交当前输入（供外部如"发送浏览器注释"复用） */
  submit: () => void;
}

interface CoworkPromptInputProps {
  onSubmit: (
    prompt: string,
    skillPrompt?: string,
    imageAttachments?: CoworkImageAttachment[],
    mediaReferences?: MediaAttachmentRef[],
    selectedTextSnippets?: CoworkSelectedTextSnippet[],
    browserAnnotations?: CoworkBrowserAnnotationMessageBatch[],
    collaborationMode?: CoworkCollaborationMode,
    capabilitySelectionOverride?: { skillIds: string[]; kitIds: string[] },
    skillPlacements?: CoworkSkillPlacement[],
  ) => boolean | void | Promise<boolean | void>;
  onStop?: () => void | Promise<void>;
  isStreaming?: boolean;
  placeholder?: string;
  disabled?: boolean;
  size?: 'normal' | 'large' | 'compact';
  workingDirectory?: string;
  onWorkingDirectoryChange?: (dir: string) => void;
  showFolderSelector?: boolean;
  showModelSelector?: boolean;
  showAgentSelector?: boolean;
  showReadOnlyContext?: boolean;
  readOnlyContextTrailingText?: string;
  contextAgentId?: string;
  onManageSkills?: () => void;
  onManageKits?: () => void;
  sessionId?: string;
  contextUsageControl?: React.ReactNode;
  goal?: CoworkGoal | null;
  onGoalCommand?: (command: string) => boolean | void | Promise<boolean | void>;
  goalStatusBarPortalTarget?: HTMLElement | null;
  goalStatusBarAttached?: boolean;
  steerPreviewPortalTarget?: HTMLElement | null;
  canSteer?: boolean;
  /** When true, hides attachment/skill buttons but keeps the input box visible (disabled) */
  remoteManaged?: boolean;
  showNewUserWelcomeLoginOverlay?: boolean;
  /** When true (preview panel open), show simplified toolbar with only model selector + send button */
  isPanelOpen?: boolean;
  /** 预览/工件面板打开时的折叠上限：外部最多显示该数量个按钮（其余收进"＋"菜单）。
   *   undefined 表示不设上限，完全按宽度响应式折叠。 */
  foldMaxCount?: number;
  /**
   * 会话内模型切换（手选模型、拨回 auto）的落库结果。失败时**不再弹 toast**，
   * 改由父级在输入框上方渲染 warning —— 切换失败是「这次操作没成」，不是
   * 「这一轮任务挂了」，没有可重发的上一条消息，所以那条 warning 不带重试
   * （2026-09-23 用户要求：模型切换报错不弹窗、走输入框上面的 warning）。
   */
  onModelSwitchResult?: (result: 'succeeded' | 'failed') => void;
}

const EMPTY_ATTACHMENTS: CoworkAttachment[] = [];
const EMPTY_SELECTED_TEXT_SNIPPETS: CoworkSelectedTextSnippet[] = [];
const EMPTY_BROWSER_ANNOTATION_BATCHES: CoworkBrowserAnnotationBatch[] = [];
const EMPTY_STEERS: CoworkPendingSteer[] = [];
const SESSION_LOCK_LONG_WAIT_MS = import.meta.env.DEV ? 5_000 : 120_000;

/** 收起判定的提前余量。0 = 收起阈值等于按钮组内容实际宽度：poolContainer 被
 *  压到真正顶住按钮组内容（如 144px）才收一个，不在撑满态（如 280px）的空白期
 *  提前收起。按钮宽度走 getBoundingClientRect 实测，ARM 高 DPI 偏宽已反映在实测里，
 *  不再需要额外保守余量。 */
const FOLD_COMFORT_MARGIN = 0;
/** 模型宽度滞回的释放余量：收敛时必须把行宽恢复到 收紧时行宽+MARGIN 才放回 220。
 *  必须大于"模型 100↔220 对池子的自反馈量"（实测约 111px），否则放回 220 立刻又把池挤回 count<=1，死循环。
 *  行宽不受模型宽度影响，用它做释放判断才能切断 100↔220 的自激震荡。 */
const MODEL_TRIGGER_RELEASE_ROW_MARGIN = 160;

/**
 * 工具条溢出折叠：监听容器与"可折叠按钮"（从右往左顺序）的尺寸，
 * 放不下时从右往左逐个隐藏、放入"＋"菜单；变宽再逐个放出来。
 * 返回仍显示在外的按钮数量（前缀长度），配合 if-else 显示控制。
 *
 * 关键点：
 * - 可折叠按钮必须"永远挂载"，隐藏用 `hidden`（display:none）而不是卸载，
 *   否则 ref 变 null 会导致收缩后永远无法恢复显示。
 * - 容器必须是 flex-1（占满可用宽度），否则容器随内容收缩、宽度不再是可用空间信号。
 * - 被隐藏按钮占用天然宽度缓存（offsetWidth），用于推算"还能放下几个"。
 * - 折叠带滞回：记下每个按钮首次收起时的容器宽度，未显著变宽前不重新展开，
 *   避免布局其它部分让宽后按钮又冒出来。
 */
function useToolbarOverflowCollapse(
  containerRef: React.RefObject<HTMLElement | null>,
  itemRefs: ReadonlyArray<React.RefObject<HTMLElement | null>>,
  /** 预览/紧凑面板打开时的强制上限：不管宽度多宽，外面最多显示前 maxCount 个按钮 */
  maxCount?: number,
  /** 池按钮左侧始终可见的前缀元素（"＋"按钮根节点）。仅在全收起态用于估算前缀宽度，
   *  避免第一个池按钮 hidden 时前缀宽度塌 0 导致 fitCount 抖动。 */
  prefixRef?: React.RefObject<HTMLElement | null>,
): number {
  const cappedMaxCount = maxCount ?? itemRefs.length;
  const [fitCount, setFitCount] = useState<number>(itemRefs.length);
  const naturalWidthsRef = useRef<Array<number | null>>(itemRefs.map(() => null));
  /** 每个按钮首次收起时的容器宽度（null=当前展开） */
  const foldedAtRef = useRef<Array<number | null>>(itemRefs.map(() => null));

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const measure = () => {
      // 1) 缓存当前仍显示按钮的自然宽度
      itemRefs.forEach((itemRef, i) => {
        const el = itemRef.current;
        if (!el || el.classList.contains('hidden')) return;
        const w = el.getBoundingClientRect().width;
        if (w > 0) naturalWidthsRef.current[i] = el.offsetWidth || w;
      });

      const containerRect = container.getBoundingClientRect();

      // 2) 相邻按钮的间距（gap）：从两个当前可见的相邻按钮间实测，退化为 2px
      //    先算 gap：全收起态估算前缀时要补"＋"按钮与首个池按钮的间距。
      let gap = 2;
      for (let i = 0; i + 1 < itemRefs.length; i++) {
        const a = itemRefs[i].current;
        const b = itemRefs[i + 1].current;
        if (!a || !b || a.classList.contains('hidden') || b.classList.contains('hidden')) continue;
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        if (ra.width > 0 && rb.width > 0) {
          const g = rb.left - ra.right;
          if (g > 0) {
            gap = g;
            break;
          }
        }
      }

      // 3) 第一个池按钮之前的固定前缀（"＋"按钮等）已占用的宽度。
      //    取"第一个仍可见的池按钮"的 left 来量前缀：原先固定用 itemRefs[0]，
      //    它一旦收起（hidden）getBoundingClientRect().left 就塌成 0，前缀宽度丢失，
      //    fitCount 被高估，按钮在"外显/收起"间反复抖动（上传按钮时而在"＋"菜单里、
      //    时而在外侧、时而又正常）。全部池按钮都收起时回退到始终可见的 prefixRef
      //    （"＋"按钮根节点）估算前缀宽度。
      let x = 0;
      for (const r of itemRefs) {
        const el = r.current;
        if (el && !el.classList.contains('hidden')) {
          x = Math.max(0, el.getBoundingClientRect().left - containerRect.left);
          break;
        }
      }
      if (x === 0) {
        const prefixEl = prefixRef?.current;
        if (prefixEl) {
          const pr = prefixEl.getBoundingClientRect();
          if (pr.width > 0 || pr.height > 0) {
            x = Math.max(0, pr.right - containerRect.left) + gap;
          }
        }
      }

      // 4) 从右往左逐个判定能放下几个：x 为已占宽度，w 用实测/缓存宽度。
      //    prefixX 保存 step 3 算出的固定前缀，step 6 算展开阈值要用它——
      //    不能用 step 4 累加后的 x（已含放下的按钮，会重复累加使阈值虚高、提前收起）。
      const prefixX = x;
      let count = 0;
      for (let i = 0; i < itemRefs.length; i++) {
        const el = itemRefs[i].current;
        const w = el && !el.classList.contains('hidden')
          ? el.getBoundingClientRect().width
          : (naturalWidthsRef.current[i] ?? 0);
        if (w <= 0) break;
        if (x + w > containerRect.width - FOLD_COMFORT_MARGIN) break;
        x += w + gap;
        count += 1;
      }

      // 5) 滞回钳制：之前已收起的按钮，容器宽度没达到"展开它所需的最小宽度"就继续保持收起，
      //    吸收布局其它部分让宽（compact 切换/窄窗回弹）造成的按钮"又冒出来"。
      //    阈值取理论展开宽度而非收起时的 containerRect.width：拖拽过快时多个按钮可能
      //    在同一宽度收起，理论阈值按累计宽度递增（每个 +w_i+gap），放大时逐个过阈值、
      //    逐个展开，不会卡到同一阈值一次性全显。
      for (let i = 0; i < itemRefs.length; i++) {
        const fa = foldedAtRef.current[i];
        if (fa != null && count > i && containerRect.width < fa) {
          count = i;
        }
      }

      // 6) 预览/紧凑面板打开时的强制上限：不贪宽度，外面最多留 maxCount 个按钮
      let finalCount = count;
      if (finalCount > cappedMaxCount) finalCount = cappedMaxCount;

      // 只给"因宽度不足"收起的按钮记展开阈值；纯因上限收起的（pre-cap count 仍放得下）不记，
      // 关闭预览后立即按宽度恢复，不会被滞回冻结。
      // 阈值=前缀+放下 0..i 共 (i+1) 个按钮的宽度+舒适余量，用理论值而非当前宽度，
      // 保证同宽度收起的多个按钮阈值仍错峰（详见 step 5）。
      for (let i = 0; i < itemRefs.length; i++) {
        if (count <= i) {
          let need = prefixX;
          for (let j = 0; j <= i; j++) need += (naturalWidthsRef.current[j] ?? 0) + gap;
          foldedAtRef.current[i] = need - gap + FOLD_COMFORT_MARGIN;
        } else {
          foldedAtRef.current[i] = null;
        }
      }

      console.debug(
        '[useToolbarOverflowCollapse]',
        { fitCount: finalCount, containerWidth: Math.round(containerRect.width), gap: Math.round(gap), prefixX: Math.round(prefixX), usedX: Math.round(x), widths: itemRefs.map((r, i) => r.current && !r.current.classList.contains('hidden') ? 'v' : `h(${naturalWidthsRef.current[i] ?? 0})`), foldedAt: foldedAtRef.current.map(v => v != null ? Math.round(v) : null) },
      );
      setFitCount(prev => (prev === finalCount ? prev : finalCount));
    };

    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }

    const resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(container);
    for (const itemRef of itemRefs) {
      if (itemRef.current) resizeObserver.observe(itemRef.current);
    }
    window.addEventListener('resize', measure);
    return () => {
      resizeObserver.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [containerRef, itemRefs, prefixRef, cappedMaxCount]);

  return fitCount;
}

/** "＋"菜单内的"套件"子菜单项：悬停/点击弹出右侧套件列表 */
function KitsMenuEntry({
  onSelectKit,
  onManageKits,
}: {
  onSelectKit: (kitId: string) => void;
  onManageKits: () => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const entryRef = useRef<HTMLButtonElement>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelClose = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const scheduleClose = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      // 定时器触发时指针仍停在"套件"入口上就不关（移向子菜单瞬间的 mouseleave
      // 竞态会把子菜单"关了又开"；子菜单本体 hover 有 cancelClose 兜底）。
      if (entryRef.current?.matches(':hover')) return;
      setIsOpen(false);
    }, 150);
  };

  return (
    <>
      <button
        ref={entryRef}
        type="button"
        onMouseEnter={() => {
          cancelClose();
          setIsOpen(true);
        }}
        onMouseLeave={scheduleClose}
        className={`flex h-8 w-full items-center gap-1.5 rounded-lg px-2 text-left text-sm text-[#181818] transition-colors hover:bg-[rgba(225,227,232,0.5)] dark:text-[#f5f5f5] dark:hover:bg-[#242830] ${
          isOpen ? 'bg-[rgba(225,227,232,0.5)] dark:bg-[#242830]' : ''
        }`}
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={isOpen}
      >
        <i
          aria-hidden="true"
          className="iconfont icon-NW_icon_zhuanjiataojian inline-flex h-4 w-4 shrink-0 items-center justify-center text-[#181818] dark:text-[#f5f5f5]"
          style={{ fontSize: 16, lineHeight: 1 }}
        />
        <span className="min-w-0 flex-1 truncate">{i18nService.t('kits')}</span>
        <ChevronRightIcon className="h-2.5 w-2.5 shrink-0 text-[#585858] dark:text-secondary" />
      </button>
      <KitsPopover
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        onSelectKit={onSelectKit}
        onManageKits={onManageKits}
        anchorRef={entryRef}
        asSubmenu
        onMouseEnter={cancelClose}
        onMouseLeave={scheduleClose}
      />
    </>
  );
}

/**
 * 已经做过脏记录清理的会话（reconcileSessionModelMode）。模块级 —— 跨组件挂载
 * 保持，不是组件内 ref。
 *
 * 原先用 ref，切换会话 / 回首页会让组件重挂载、ref 重置，**同一次运行里同一个
 * 会话会被清第二次**。2026-10-09 实测正是这样把用户的意图吃掉的：16:33:23 关掉
 * auto 写下 manual，16:33:30 回首页发消息（组件重挂载），16:33:33 切回这条会话
 * 时 reconcile 又跑了一遍 —— 此刻 override 刚好是空的（上一次打开 auto 时被清），
 * 于是那份 manual 被当脏数据清成 auto，界面显示 Auto。
 *
 * 清理的语义本来就是"这个会话**首次**加载时校对一次"，不是"每次回到这个会话都
 * 校对"。进程重启后这张集合清空，历史脏记录仍会被各会话首次加载清掉。
 */
const reconciledSessionIds = new Set<string>();

const CoworkPromptInput = React.forwardRef<CoworkPromptInputRef, CoworkPromptInputProps>(
  (props, ref) => {
    const {
      onSubmit,
      onStop,
      isStreaming = false,
      placeholder = 'Enter your task...',
      disabled: disabledProp = false,
      size = 'normal',
      workingDirectory = '',
      onWorkingDirectoryChange,
      showFolderSelector = false,
      showModelSelector = false,
      showAgentSelector = false,
      showReadOnlyContext = false,
      readOnlyContextTrailingText,
      contextAgentId,
      onManageSkills,
      onManageKits,
      sessionId,
      contextUsageControl,
      goal,
      onGoalCommand,
      goalStatusBarPortalTarget,
      goalStatusBarAttached = true,
      steerPreviewPortalTarget,
      canSteer = false,
      remoteManaged = false,
      showNewUserWelcomeLoginOverlay = false,
      isPanelOpen = false,
      foldMaxCount,
      onModelSwitchResult,
    } = props;
    const isCompact = size === 'compact';
    const isLarge = size === 'large' || isCompact;
    const useHomeContextLayout = isLarge && showAgentSelector;
    const useUnifiedLargeInputControls = isLarge && !isCompact;
    const dispatch = useDispatch();
    const draftKey = sessionId || '__home__';
    const draftPrompt = useSelector((state: RootState) => selectDraftPrompts(state)[draftKey] || '');
    const steerDraft = useSelector((state: RootState) => (
      sessionId ? state.cowork.steerDrafts[sessionId] || '' : ''
    ));
    const pendingSteers = useSelector((state: RootState) => (
      sessionId ? state.cowork.pendingSteers[sessionId] || EMPTY_STEERS : EMPTY_STEERS
    ));
    const rejectedSteers = useSelector((state: RootState) => (
      sessionId ? state.cowork.rejectedSteers[sessionId] || EMPTY_STEERS : EMPTY_STEERS
    ));
    const attachments = useSelector((state: RootState) => state.cowork.draftAttachments[draftKey] || EMPTY_ATTACHMENTS) as CoworkAttachment[];
    const selectedTextSnippets = useSelector((state: RootState) => state.cowork.draftSelectedTextSnippets[draftKey] || EMPTY_SELECTED_TEXT_SNIPPETS);
    const browserAnnotationBatches = useSelector(
      (state: RootState) => (
        state.cowork.draftBrowserAnnotationBatches[draftKey]
        || EMPTY_BROWSER_ANNOTATION_BATCHES
      ),
    );
    const queuedMediaSelection = useSelector((state: RootState) => state.cowork.mediaSelection[draftKey]);
    const currentAgentId = useSelector((state: RootState) => state.agent.currentAgentId);
    const agents = useSelector((state: RootState) => state.agent.agents);
    const coworkAgentEngine = useSelector((state: RootState) => state.cowork.config.agentEngine);
    const availableModels = useSelector((state: RootState) => state.model.availableModels);
    // 账号代际：登录 / 登出 / 换账号时自增（见 authSlice 的 setLoggedIn/setLoggedOut）。
    // 模型清单是**按账号**下发的，而 agent 默认模型是全局的（无账号列），所以
    // 「模型解析不到」这个判据只在同一个账号内才等价于「上游下架了」。跨账号时
    // 必须靠这个代际把自愈挡开，否则换账号会把上一个账号的基线判成失效模型。
    const authAccountGeneration = useSelector((state: RootState) => state.auth.accountGeneration);
    const authOwnerAccountKey = useSelector((state: RootState) => state.auth.ownerAccountKey);
    const currentSession = useSelector((state: RootState) => state.cowork.currentSession);
    const sessionInputLocked = useSelector((state: RootState) => (
      sessionId ? state.cowork.inputLockedSessionIds.includes(sessionId) : false
    ));
    const disabled = disabledProp || sessionInputLocked;
    const isPortalLoggedIn = useSelector((state: RootState) => state.auth.isLoggedIn);
    const isCustomLoggedIn = useSelector((state: RootState) => state.login.isLoggedIn);
    const hasCustomUserInfo = useSelector((state: RootState) => !!state.login.userInfo);
    const isLoggedIn = isPortalLoggedIn || isCustomLoggedIn || hasCustomUserInfo;
    const authQuota = useSelector((state: RootState) => state.auth.quota);
    const asrQuota = useSelector((state: RootState) => state.asrQuota);
    const [value, setValue] = useState(draftPrompt);
    const [steerValue, setSteerValue] = useState(steerDraft);
    const [steerInputActive, setSteerInputActive] = useState(false);
    const [showFolderMenu, setShowFolderMenu] = useState(false);
    const [showFolderRequiredWarning, setShowFolderRequiredWarning] = useState(false);
    const [isDraggingFiles, setIsDraggingFiles] = useState(false);
    const [isAddingFile, setIsAddingFile] = useState(false);
    const [imageVisionHint, setImageVisionHint] = useState(false);
    const [isPatchingModel, setIsPatchingModel] = useState(false);
    const [showAgentMenu, setShowAgentMenu] = useState(false);
    const [isReadOnlyContextCompact, setIsReadOnlyContextCompact] = useState(false);
    const [mentionPickerOpen, setMentionPickerOpen] = useState(false);
    const [mentionFilter, setMentionFilter] = useState('');
    const [mentionCursorPos, setMentionCursorPos] = useState(0);
    const [mentionPickerPosition, setMentionPickerPosition] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
    const [textareaScrollTop, setTextareaScrollTop] = useState(0);
    const [showAddMenu, setShowAddMenu] = useState(false);
    const [addMenuPosition, setAddMenuPosition] = useState({ left: 0, bottom: 0 });
    const [showSkillsPopover, setShowSkillsPopover] = useState(false);
    const [explicitlySelectedSkillIds, setExplicitlySelectedSkillIds] = useState<string[]>([]);
    const [mediaModelPickerOpen, setMediaModelPickerOpen] = useState(false);
    // 模型选择器的开合在这里收口（受控）。
    const [modelSelectorOpen, setModelSelectorOpen] = useState(false);
    const [goalInputActive, setGoalInputActive] = useState(false);
    const [goalInputMode, setGoalInputMode] = useState<GoalInputMode>('start');
    const [goalEditModalOpen, setGoalEditModalOpen] = useState(false);
    const [goalEditDraft, setGoalEditDraft] = useState('');
    const [goalEditSaving, setGoalEditSaving] = useState(false);
    const [modelAccessPrompt, setModelAccessPrompt] = useState<ModelAccessPromptKind | null>(null);
    const [newUserWelcomeLoginPending, setNewUserWelcomeLoginPending] = useState(false);
    const [showVoiceLoginPrompt, setShowVoiceLoginPrompt] = useState(false);
    const [showVoiceQuotaPrompt, setShowVoiceQuotaPrompt] = useState(false);
    const [isLargeToolbarCompact, setIsLargeToolbarCompact] = useState(false);
    // 模型选择触发器是否已触碰到左侧按钮池（决定是否从 220px 压到 100px）
    const [modelTriggerIsTight, setModelTriggerIsTight] = useState(false);
    // 收紧期间模型的连续 max-width（px，紧跟行宽变化）；null=未收紧，走默认 220px
    const [tightModelMaxWidth, setTightModelMaxWidth] = useState<number | null>(null);
    // 模型 220↔100 收紧机制：基准行宽、池子地板内容宽、固定占宽、池子折叠冻结数
    const modelTightBaseRowWidthRef = useRef(0);
    const modelTightFloorRef = useRef(0);
    const modelTightRightOtherRef = useRef(0);
    const frozenPoolFitCountRef = useRef<number | null>(null);
    const [showLongSessionLockRecovery, setShowLongSessionLockRecovery] = useState(false);
    const [showSessionLockRecoveryConfirm, setShowSessionLockRecoveryConfirm] = useState(false);
    const [isRecoveringSessionLock, setIsRecoveringSessionLock] = useState(false);
    // While the input holds quick-action template text, pin the textarea to
    // maxHeight so switching templates doesn't bounce the layout around it.
    const [isTemplateHeightLocked, setIsTemplateHeightLocked] = useState(false);

    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const inlineEditorRef = useRef<InlineSkillEditorHandle>(null);

    // 程序化「回填文本」后的 caret 归位（2026-09-24 修：提交失败回填后光标跑到
    // 文字最前面，用户接着打字会插到第一个字前）。日志实证的触发链：连服务端
    // 模型门 allowed=false → onSubmit 返 false → 把文本放回输入框。两条渲染路径
    // 都会丢 caret：
    //   ① large 布局走 InlineSkillEditor（contentEditable）：value 变化触发 rebuild
    //      (replaceChildren) 重建 DOM，selection 随之失效，caret 落在内容起点；
    //   ② 其余布局走原生 textarea：受控 value 从 '' 写回非空文本时 selection 停在 0。
    // 这里只置标记，真正的归位在下面的 useLayoutEffect 里做 —— 必须等 React 提交完
    // DOM（子组件 rebuild 也在 layout 阶段）才设得了 selection，用 rAF 会和提交时机
    // 错位（早一帧则 DOM 还没重建，caret 照样丢）。
    // 已接的出口：提交被拒回填、取消 goal 编辑退回草稿、编辑排队消息、goal 带初值
    // 打开、快捷入口预填。模板填充（imperative setValue 的 inputSource==='template'）
    // 是刻意把 caret 置顶，见那里注释，不走这条。
    const restoreCaretToEndRef = useRef(false);
    const placeCaretAtEndAfterRestore = useCallback(() => {
      restoreCaretToEndRef.current = true;
      console.debug('[CoworkPromptInput] caret restore requested after programmatic text restore.');
    }, []);

    useLayoutEffect(() => {
      if (!restoreCaretToEndRef.current) return;
      restoreCaretToEndRef.current = false;
      const inlineEditor = inlineEditorRef.current;
      if (inlineEditor) {
        inlineEditor.focusAtEnd();
        console.debug('[CoworkPromptInput] caret restore applied via inline editor (contentEditable).');
        return;
      }
      const textarea = textareaRef.current;
      if (!textarea) {
        console.debug('[CoworkPromptInput] caret restore skipped: no textarea ref.');
        return;
      }
      const end = textarea.value.length;
      // 先聚焦再设 selection：未聚焦的元素上设的光标位置会被浏览器丢弃，用户点回
      // 输入框时按点击处重建 caret —— 表现就是"光标跑到文字前面"。
      textarea.focus();
      textarea.setSelectionRange(end, end);
      console.debug(
        `[CoworkPromptInput] caret restore applied via textarea; len=${end}, `
        + `selStart=${textarea.selectionStart}, focused=${document.activeElement === textarea}.`,
      );
    });
    const handleSubmitRef = useRef<((submitMethod?: 'button' | 'keyboard' | 'voice') => Promise<void>) | null>(null);
    const draftKeyRef = useRef(draftKey);
    draftKeyRef.current = draftKey;
    // 始终指向最新的输入框内容：事件监听与 effect 的闭包里直接读 `value` 会拿到
    // 注册当时的旧值，草稿留痕需要的是「改写那一刻」的值。只读，不参与渲染。
    const valueRef = useRef(value);
    valueRef.current = value;
    // 同理，始终指向最新的「是否正在流式输出」。草稿留痕要记这个上下文，但它只供
    // 日志读取：写进 effect 的依赖数组会改变 effect 原有的触发时机，所以走 ref。
    const isStreamingRef = useRef(isStreaming);
    isStreamingRef.current = isStreaming;
    const addMenuButtonRef = useRef<HTMLButtonElement>(null);
    const addMenuRef = useRef<HTMLDivElement>(null);
    const goalEditTextareaRef = useRef<HTMLTextAreaElement>(null);
    const skillMenuItemRef = useRef<HTMLButtonElement>(null);
    const folderButtonRef = useRef<HTMLButtonElement>(null);
    const agentButtonRef = useRef<HTMLButtonElement>(null);
    const agentMenuRef = useRef<HTMLDivElement>(null);
    const readOnlyContextGroupRef = useRef<HTMLDivElement>(null);
    const largeToolbarRef = useRef<HTMLDivElement>(null);
    const modelSelectorGroupRef = useRef<HTMLDivElement>(null);
    const dragDepthRef = useRef(0);
    const warningTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const modelPatchRequestIdRef = useRef(0);
    const skillSubmenuCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const showAddMenuRef = useRef(showAddMenu);
    showAddMenuRef.current = showAddMenu;
    const goalInputBaselineRef = useRef<string | null>(null);
    const goalInputReturnDraftRef = useRef<string | null>(null);
    const prevAgentIdRef = useRef(currentAgentId);
    // 标记是否正在切换数字员工，用于阻止 draftKey effect 恢复草稿
    const agentSwitchDirtyRef = useRef(false);
    // 标记刚切换过数字员工，用于阻止技能恢复 effect 沿用上个员工的会话草稿技能
    const agentSkillSwitchRef = useRef(false);

    useEffect(() => {
      if (!sessionInputLocked) {
        setShowLongSessionLockRecovery(false);
        setShowSessionLockRecoveryConfirm(false);
        return;
      }
      const timer = setTimeout(() => setShowLongSessionLockRecovery(true), SESSION_LOCK_LONG_WAIT_MS);
      return () => clearTimeout(timer);
    }, [sessionInputLocked]);

    const handleStartNewConversationAfterLock = useCallback(() => {
      window.dispatchEvent(new Event(CoworkUiEvent.ShortcutNewSession));
    }, []);

    const handleRecoverSessionLock = useCallback(async () => {
      if (!sessionId) return;
      setIsRecoveringSessionLock(true);
      try {
        await coworkService.stopSession(sessionId);
        const status = await coworkService.restartOpenClawGateway();
        if (status?.phase === 'running' || status?.phase === 'ready') {
          dispatch(setSessionInputLocked({ sessionId, locked: false }));
          setShowSessionLockRecoveryConfirm(false);
          window.dispatchEvent(new CustomEvent('app:showToast', {
            detail: i18nService.t('coworkSessionLockRecoverySucceeded'),
          }));
        } else {
          window.dispatchEvent(new CustomEvent('app:showToast', {
            detail: i18nService.t('coworkSessionLockRecoveryFailed'),
          }));
        }
      } finally {
        setIsRecoveringSessionLock(false);
      }
    }, [dispatch, sessionId]);

    // 工具条响应式折叠：默认外显 [＋ 上传文件 技能 套件 图片/视频]，
    // 容器变窄时从右往左逐个收进"＋"菜单（图片/视频 → 套件 → 技能 → 上传），变宽再放出来。
    // refs 顺序与 DOM 视觉顺序一致：上传在最左最后折叠，确保"还剩一个按钮"= 仅剩上传。
    const poolContainerRef = useRef<HTMLDivElement>(null);
    const poolKitsRef = useRef<HTMLDivElement>(null);
    const poolMediaRef = useRef<HTMLDivElement>(null);
    const poolUploadRef = useRef<HTMLButtonElement>(null);
    const addMenuRootRef = useRef<HTMLDivElement>(null);
    const poolSkillsRef = useRef<HTMLDivElement>(null);
    const poolSkillsButtonRef = useRef<HTMLButtonElement>(null);
    const poolButtonRefs = useMemo(
      () => [poolUploadRef, poolSkillsRef, poolKitsRef, poolMediaRef] as Array<React.RefObject<HTMLElement | null>>,
      [],
    );

    // 预览/工件面板打开时强制收起，外面最多留 foldMaxCount 个（默认收起最后两个：上传+技能），
    // 不看宽度；窗口再窄就继续按响应式往下收。
    const poolFitCount = useToolbarOverflowCollapse(
      poolContainerRef,
      poolButtonRefs,
      foldMaxCount,
      addMenuRootRef,
    );
    // refs 左→右：上传(0) 技能(1) 套件(2) 图片/视频(3)；count 越小剩得越少。
    // 模型收紧期间冻结折叠状态：模型变窄让出的宽度不得把已收进"＋"菜单的按钮再放出来，
    // 否则出现"模型一缩→池子变宽→已隐藏的又显示"的抖动。
    // 但冻结不能把 eff 钉死在 frozen——窗口真放大时 rowWidth 会涨（模型在行内，模型 220↔100
    // 不影响 rowWidth），这时该逐个放回已隐藏按钮。用 rowWidth 相对收紧基准的增量除以单按钮
    // 占位（约 34+2gap=36）算可放回数：模型让空间时 rowWidth 不变→不回弹，窗口放大→逐个放。
    const effPoolFitCount = (() => {
      if (!modelTriggerIsTight || frozenPoolFitCountRef.current == null) return poolFitCount;
      const frozen = frozenPoolFitCountRef.current;
      const base = modelTightBaseRowWidthRef.current;
      const rowEl = largeToolbarRef.current;
      if (!rowEl || base === 0) return frozen;
      const rowWidth = rowEl.getBoundingClientRect().width;
      // 窗口比收紧时变宽（row 涨）→ 直接用 poolFitCount 逐个放回，和收起时一样按实际
      // 宽度判定，不会留 30+px 空白。模型 220↔100 不动 row（模型在行内，不影响
      // largeToolbar 总宽），row<=base 时保持 frozen 不回弹，防"模型一缩→池子变宽→
      // 已隐藏又显示"的抖动。
      if (rowWidth > base) return Math.max(frozen, poolFitCount);
      return frozen;
    })();
    const poolUploadVisible = !useUnifiedLargeInputControls && effPoolFitCount >= 1;
    const poolSkillsVisible = !useUnifiedLargeInputControls && effPoolFitCount >= 2;
    const poolKitsVisible = !useUnifiedLargeInputControls && effPoolFitCount >= 3;
    // The preview panel leaves substantially less room for the prompt toolbar.
    // Keep the chat model selector outside, but always move both media model
    // triggers into the add menu while the panel is open.
    const poolMediaVisible = !isPanelOpen
      && (useUnifiedLargeInputControls || effPoolFitCount >= 4);

    // ---- 折叠诊断日志（调试用）：显示 窗口/行/池子/右侧 宽度 + 四个按钮显隐 + 折叠数 ----
    const logFoldState = useCallback((reason: string, extra?: string) => {
      const poolEl = poolContainerRef.current;
      const rowEl = largeToolbarRef.current;
      const firstItem = poolKitsRef.current;
      if (!poolEl || !rowEl || !firstItem) return;
      const poolRect = poolEl.getBoundingClientRect();
      const rowRect = rowEl.getBoundingClientRect();
      const itemFlags = [
        poolKitsRef.current,
        poolMediaRef.current,
        poolUploadRef.current,
        poolSkillsRef.current,
      ].map((el) => (el ? (el.classList.contains('hidden') ? 'H' : 'V') : 'Ø')).join('');
      const visibleX = firstItem.classList.contains('hidden')
        ? -1
        : Math.round(firstItem.getBoundingClientRect().left - poolRect.left);
      console.log(
        `[Fold${extra ? `:${extra}` : ''}] ${reason} ` +
          `window=${window.innerWidth} row=${Math.round(rowRect.width)} pool=${Math.round(poolRect.width)} ` +
          `right=${Math.round(rowRect.width - (poolRect.left - rowRect.left) - poolRect.width)} ` +
          `items=[kits:${itemFlags[0]} media:${itemFlags[1]} upload:${itemFlags[2]} skills:${itemFlags[3]}] ` +
          `xPrefix=${visibleX} fitCount=${poolFitCount}`,
      );
    }, [poolFitCount]);

    useEffect(() => {
      logFoldState('transition');
    }, [logFoldState, poolFitCount]);

    useEffect(() => {
      const onResize = () => logFoldState('resize');
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }, [logFoldState]);

  // 暴露方法给父组件
  React.useImperativeHandle(ref, () => ({
    setValue: (newValue: string, inputSource?: 'template') => {
      setValue(newValue);
      setIsTemplateHeightLocked(inputSource === 'template' && newValue.trim().length > 0);
      // Height sync happens in the auto-resize effect after re-render.
      if (inputSource === 'template') {
        // Quick commands are editable prompts: place the caret after the
        // complete text so typing continues at the end.
        requestAnimationFrame(() => {
          const textarea = textareaRef.current;
          if (!textarea) return;
          const end = textarea.value.length;
          textarea.setSelectionRange(end, end);
          textarea.scrollTop = textarea.scrollHeight;
          inlineEditorRef.current?.setCaretPosition(end);
        });
      }
    },
    setImageAttachments: (images: CoworkImageAttachment[]) => {
      // 多页 PDF 在历史消息里是「一页一条」的 CoworkImageAttachment，但同属一个
      // localPath。重编辑要还原成「一附件一卡片」（附件身份 = path），所以按
      // localPath 分组：同组的页图合并进同一个附件的 dataUrls，顺序即消息顺序，
      // 也就是页码顺序。没有 localPath 的内联图各自成组（组键带序号），
      // 分组后退化成原来的逐条行为。
      const groups = new Map<string, { name: string; dataUrls: string[] }>();
      images.forEach((img, idx) => {
        const groupKey = img.localPath ?? `inline:${img.name}:reedit-${Date.now()}-${idx}`;
        const dataUrl = `data:${img.mimeType};base64,${img.base64Data}`;
        const existing = groups.get(groupKey);
        if (existing) {
          existing.dataUrls.push(dataUrl);
          return;
        }
        groups.set(groupKey, { name: img.name, dataUrls: [dataUrl] });
      });

      const newAttachments: CoworkAttachment[] = Array.from(groups, ([path, group]) => (
        group.dataUrls.length > 1
          ? { path, name: group.name, isImage: true, dataUrls: group.dataUrls }
          : { path, name: group.name, isImage: true, dataUrl: group.dataUrls[0] }
      ));
      dispatch(setDraftAttachments({ draftKey, attachments: newAttachments }));
    },
    setSelectedTextSnippets: (snippets: CoworkSelectedTextSnippet[]) => {
      dispatch(setDraftSelectedTextSnippets({ draftKey, snippets }));
    },
    addPastedTexts: (blocks: CoworkPastedTextBlock[]) => {
      for (const block of blocks) {
        dispatch(addDraftAttachment({
          draftKey,
          attachment: createPastedTextAttachment(block.text),
        }));
      }
    },
    insertBrowserAnnotation: (annotation: BrowserAnnotationPayload) => {
      const now = Date.now();
      const rect = {
        x: annotation.annotation.x,
        y: annotation.annotation.y,
        width: annotation.annotation.width,
        height: annotation.annotation.height,
      };
      const batch: CoworkBrowserAnnotationBatch = {
        version: 1,
        id: `legacy-browser-annotation-${now}`,
        browserTabId: 'legacy',
        documentId: annotation.pageUrl || 'unknown',
        navigationVersion: 0,
        pageUrl: annotation.pageUrl,
        pageTitle: annotation.pageTitle,
        annotations: [{
          id: `legacy-browser-annotation-item-${now}`,
          order: 0,
          comment: annotation.comment,
          anchor: {
            kind: BrowserAnnotationAnchorKind.Region,
            pageUrl: annotation.pageUrl,
            pageTitle: annotation.pageTitle,
            framePath: [],
            rect,
            documentRect: rect,
          },
          capture: {
            viewportWidth: annotation.screenshot.width,
            viewportHeight: annotation.screenshot.height,
            viewportScale: annotation.screenshot.devicePixelRatio,
            zoomPercent: 100,
            scrollX: 0,
            scrollY: 0,
            targetRect: rect,
          },
          screenshot: {
            status: BrowserAnnotationScreenshotStatus.Failed,
            reason: 'unsupported',
            failedAt: now,
          },
          createdAt: now,
          updatedAt: now,
        }],
        createdAt: now,
        updatedAt: now,
      };
      dispatch(setDraftBrowserAnnotationBatches({
        draftKey,
        batches: [...browserAnnotationBatches, batch],
      }));
    },
    focus: () => {
      inlineEditorRef.current?.focus();
      textareaRef.current?.focus();
    },
    submit: () => {
      void handleSubmitRef.current?.('button');
    },
  }));

  const activeSkillIds = useSelector((state: RootState) => state.skill.activeSkillIds);
  const skills = useSelector((state: RootState) => state.skill.skills);
  const currentAgent = agents.find((agent) => agent.id === currentAgentId);
  const visibleActiveSkillIds = resolveVisiblePromptSkillIds({
    activeSkillIds,
    agentSkillIds: currentAgent?.skillIds ?? [],
    explicitlySelectedSkillIds,
  });
  const hasActiveSkills = visibleActiveSkillIds.some(
    skillKey => skills.some(skill => skill.skillKey === skillKey),
  );
  const activeKitIds = useSelector((state: RootState) => state.kit.activeKitIds);
  const installedKits = useSelector((state: RootState) => state.kit.installedKits);
  const marketplaceKits = useSelector((state: RootState) => state.kit.marketplaceKits);
  const hasActiveKits = activeKitIds.length > 0;
  const draftKitIdsForKey = useSelector((state: RootState) => state.cowork.draftKitIds[draftKey]);
  const draftSkillIdsForKey = useSelector((state: RootState) => state.cowork.draftSkillIds[draftKey]);
  const draftSessionSummary = useSelector((state: RootState) => (
    state.cowork.sessions.find(session => session.id === draftKey)
  ));
  /**
   * 当前输入框所在的会话是不是「定时任务跑出来的会话」。
   *
   * 2026-10-19 用户口径：**定时任务会话一律不带技能**。任务本体在引擎侧执行时不带
   * 技能，会话行自己的 `active_skill_ids` 也恒为空（见 main 侧
   * openclawChannelSessionSync.resolveOrCreateCronSession 的 createSession(…, [], agentId)），
   * 而下面那几处「技能跟当前数字员工走」的兜底会把员工绑定的技能灌进输入框 ——
   * 在界面上伪装成「已选」，用户接着聊的那一轮还会真的作为 Selected skills 注入引擎。
   *
   * 会话本体与列表摘要都查一道：切换会话的第一帧 `currentSession` 可能还没挂上来，
   * 只认本体的话，兜底分支会先把员工技能灌进来，此后 effect 不再重跑，技能就留下了。
   */
  const draftIsScheduledTaskSession = matchesScheduledTaskSession(
    currentSession && currentSession.id === draftKey ? currentSession : draftSessionSummary,
  );
  const draftCollaborationMode = useSelector(
    (state: RootState) => state.cowork.draftCollaborationModes[draftKey] || CoworkCollaborationMode.Default
  );
  const planConfirmation = useSelector(
    (state: RootState) => state.cowork.planConfirmations[draftKey]
  );
  const isPlanMode = draftCollaborationMode === CoworkCollaborationMode.Plan;
  const currentAgentSelectedModel = useAgentSelectedModel(currentAgentId, currentAgent?.model ?? '');
  /**
   * 当前 agent 是不是主 agent（`main` / `isDefault`）。
   *
   * 管两件事，共同点是「主 agent 的 model 是 auto 的意图分类基线，不是用户的档位
   * 选择」：`syncDefaultModel`（写回时要不要同步全局默认）与 2026-10-26 之四的档位
   * 记账（**主 agent 的 model 一律不跟用户手选走**，见 persistAgentModelChoice）。
   */
  const isPrimaryAgent = currentAgentId === 'main' || currentAgent?.isDefault === true;
  // persistAgentModelSelection 留着不用：主 agent 的手选不落库（2026-10-09 之三，
  // 它落的就是 auto 的意图分类基线）。非主 agent 的档位记账走
  // persistAgentModelChoice / clearAgentModelChoice（2026-10-26 之四）。
  // hook 仍然挂着 `isPersistingAgentModel`，供下面 self-heal effect 那道
  // 「落库窗口期不自愈」的挡板使用。
  const {
    isPersistingAgentModel,
  } = usePersistAgentModelSelection({
    agentId: currentAgentId,
    syncDefaultModel: isPrimaryAgent,
  });
  const {
    selectedModel: agentSelectedModel,
    hasInvalidExplicitModel: agentModelIsInvalid,
  } = resolveAgentModelSelection({
    sessionModel: currentSession && currentSession.id === sessionId ? currentSession.modelOverride : '',
    agentModel: currentAgent?.model ?? '',
    availableModels,
    fallbackModel: currentAgentSelectedModel,
    engine: coworkAgentEngine,
  });
  // auto 模式判定（与主进程 isSessionModelUserPicked 同规则）：会话无 override，
  // 或 override 指向 agent 当前默认模型（新建会话预填即此态）。auto 时复杂度
  // 路由生效（简单消息轻量档、复杂自动升旗舰档）；真手选（≠agent 默认）则路由让位。
  const sessionModelOverride = currentSession && currentSession.id === sessionId
    ? currentSession.modelOverride?.trim() ?? ''
    : '';
  const agentDefaultModelRef = currentAgent?.model?.trim() ?? '';
  // 会话数据是否已经挂到本地（currentSession 就是这个会话）：为 false 时
  // sessionModelOverride 恒为空，不能拿它当"这个对话没有手选"用。
  const sessionLoaded = !!currentSession && currentSession.id === sessionId;
  const isSameModelRef = (a: string, b: string): boolean => {
    if (!a || !b) return false;
    if (a === b) return true;
    // 一侧带 provider 前缀一侧裸 id 时（旧数据 qualification 边缘），解析回
    // Model 对象按 id+isServerModel 比对，与 resolveOpenClawModelRef 的宽容度一致。
    const ra = resolveOpenClawModelRef(a, availableModels);
    const rb = resolveOpenClawModelRef(b, availableModels);
    return !!ra && !!rb && ra.id === rb.id && ra.isServerModel === rb.isServerModel;
  };
  // 模式解析要在 effect 里读最新比较函数，却不该因此重跑 effect（effect 会
  // setState），所以走 ref 取最新值，不进依赖数组。
  const isSameModelRefRef = useRef(isSameModelRef);
  isSameModelRefRef.current = isSameModelRef;
  // 上一个钉过模式的会话 id：temp- 会话拿到真实 id 时用它把记录搬过去。
  const pinnedSessionIdRef = useRef<string | null>(null);
  // 已经做过脏记录清理的会话见模块级 reconciledSessionIds（跨重挂载保持，
  // 理由写在它头上）。
  // auto 开关行在下拉顶部（ModelSelector autoSwitch）：开 = auto（列表项禁
  // 手选，复杂度路由生效，外面按钮显示"auto"）；关 = 手选模式（列表可点选，
  // 选完外面按钮显示模型名）。数据层手选 = override ≠ agent 默认（持久）。
  //
  // 模式偏好按**会话**归属（services/modelModePreference.ts）：拨一次开关只写
  // 当前会话的记录，别的对话一概不动。原先是 app 级单键，2026-09-24 用户实测
  // 「新建任务里选 Auto，以前的对话也变成了 Auto」就是它，见该文件头。
  //
  // 2026-09-29 起新建对话一律 auto：没有 sessionId 时这条偏好写在 HOME_CONTEXT_KEY
  // 上（与草稿的 '__home__' 同一格），而不是 app 级键 —— 用户上一次在别处手选过
  // 什么，不再漏给下一个新对话。
  //
  // 判定链当天又修了四处（auto 记录不再无条件采信、"曾经手选过"扩到整张会话表、
  // 会话数据没到位时先查记录、全局标记不再冒充"这个会话是手选"），另有一条顺序
  // 纪律落在下面两个依赖 sessionId 的 effect 上 —— 全部理由与取证见
  // services/modelModePreference.ts 文件头 09-29 之三 / 之四。
  //
  // 注意引擎侧 isSessionModelUserPicked 仍看数据层 override，这里管的是开关/
  // 按钮的显示态与提交时带给主进程的 manualModelSelection。
  const resolveModeForCurrentContext = (): boolean => {
    const resolved = sessionLoaded
      ? resolveManualModelMode({
        sessionId,
        sessionModelOverride,
        agentDefaultModel: agentDefaultModelRef,
        isSameModelRef: isSameModelRefRef.current,
        homeContext: buildHomeModelContext({
          agentId: currentAgentId,
          agentIsDefault: currentAgent?.isDefault,
          agentModel: agentDefaultModelRef,
          availableModels,
        }),
      })
      // 会话数据还没到位：有 sessionId = 某个已有会话正在加载，先按它的记录判
      // （记录在 localStorage 里，同步可读）；没有 sessionId = 新建对话上下文，
      // 按它自己的记录判，没有记录时按当前数字员工配置的模型判（2026-10-26 之二
      // 四条口径，见 resolveHomeContextManualMode 与 buildHomeModelContext）。
      : sessionId
        ? resolveManualModelModeBeforeSessionLoad(sessionId)
        : resolveManualModelMode({
          agentDefaultModel: agentDefaultModelRef,
          homeContext: buildHomeModelContext({
            agentId: currentAgentId,
            agentIsDefault: currentAgent?.isDefault,
            agentModel: agentDefaultModelRef,
            availableModels,
          }),
        });
    // 定位「手选被切回 auto」用：每次重算都把判据原样打出来（含各输入），
    // 落盘走 logPromptModelSelection。用户再复现一轮即可直接看到是谁把它判成 auto。
    logPromptModelSelection(
      'debug',
      `[ModelModeTrace] resolved=${resolved} sessionId=${sessionId || '(none)'}`
      + ` loaded=${sessionLoaded} stored=${readSessionModelMode(sessionId) ?? '(none)'}`
      // 没有 sessionId 时判定读的是首页上下文（HOME_CONTEXT_KEY）那两枚记录，而
      // `stored=` 打的是**当前会话**的记录，空会话恒为 '(none)' —— 首页记录看不见，
      // 定位「点新建对话回空白页却判成手选」时缺的就是这两个字段（2026-10-10 起补）。
      + ` homeMode=${readSessionModelMode(HOME_CONTEXT_KEY) ?? '(none)'}`
      + ` homeModel=${readSessionManualModel(HOME_CONTEXT_KEY) ?? '(none)'}`
      + ` override=${sessionModelOverride === undefined ? '(undefined)' : (sessionModelOverride || '(empty)')}`
      + ` agentDefault=${agentDefaultModelRef || '(none)'} appPicked=${hasEverPickedManually()}`,
    );
    return resolved;
  };
  const [manualModelMode, setManualModelModeState] = useState(resolveModeForCurrentContext);
  /**
   * 翻转模式开关/按钮的显示态，并按需落到「用户意图」的持久化里。
   *
   * persist=false 只给系统自愈用（restoreAutoModelMode 的 background 路径）：
   * applyModelModePreference 是「用户想要什么」的落笔（会话记录，没有会话时记到
   * HOME_CONTEXT_KEY），而自愈是系统行为。让它写这一笔，会把 auto 落到那个会话的
   * 记录上 —— 记录虽已不再是"最高权威"（09-29 之三① 之后只有 'manual' 记录直接
   * 采信、'auto' 记录要让位给数据层 override），但自愈本来就会把 override 一起清空，
   * 写下去等于把一个纯系统行为固化成"用户在这个对话里选过 auto"，事后无从分辨
   * （2026-09-28 用户实测的"重新登录上来都是 auto"；当时还有 app 键被 removeItem
   * 那一路，已在 modelModePreference.ts 里关掉）。
   * 手点开关那两条路径照旧持久化（见 handleToggleAutoModelMode）。
   */
  const setManualModelMode = (manual: boolean, options?: { persist?: boolean }): void => {
    // 显示态每一次翻转都留痕 + 打调用栈：定位「谁把它切成 auto」时直接看 caller。
    logPromptModelSelection(
      'debug',
      `[ModelModeSet] manual=${manual} persist=${options?.persist !== false}`
      + ` sessionId=${sessionId || '(none)'} caller=${(new Error().stack ?? '').split('\n')[2]?.trim() ?? '?'}`,
    );
    setManualModelModeState(manual);
    if (options?.persist === false) return;
    applyModelModePreference(sessionId, manual);
  };
  // temp- 会话拿到真实 id 后把模式记录搬过去，免得首条消息发完模式"重置"。
  //
  // ⚠️ 必须排在下面那条「重算显示态」的 effect **之前**：两条 effect 依赖同一个
  // sessionId，同一次 commit 内按定义顺序执行。2026-09-29 现场实测（日志里
  // [ModelModeTrace] resolved=false 打在 replacing temp session 之前 3ms）：
  // 重算先跑，读到的是"记录还挂在 temp- 上、真 id 还没有记录" → 判成 auto；
  // 紧接着迁移才把记录搬过去，而写 localStorage **不触发 React 重渲染**，那个
  // false 就永远停在显示态上（表里最后是对的，界面停在 Auto —— 用户报的
  // "发完消息自己切回 auto"）。顺序换过来，重算读到的就是真 id 的记录。
  useEffect(() => {
    const previous = pinnedSessionIdRef.current;
    // 只搬「temp- 会话拿到真 id」这一种。不加前缀判定的话，"从会话 A 切到会话 B"
    // 也会走到这里 —— 原实现是 `previous !== sessionId` 就搬，于是 A 的模式记录
    // 被搬给 B 并从 A 删掉，正是 0924 用户抱怨的"影响其他对话"。
    if (previous && previous.startsWith('temp-') && sessionId && !sessionId.startsWith('temp-')) {
      migrateSessionModelMode(previous, sessionId);
    }
    // sessionId 变空（回首页 / 会话加载中断）时**保留** previous：temp 转正往往要
    // 经过一次"先卸载再挂载"或"先清空再挂载"，中间态把 ref 清掉就再也接不上，
    // 记录会以 temp-xxx 的孤儿形式烂在表里（2026-09-29 用户机器取证：表里躺着一
    // 串 temp-* 记录），用户重新打开那条真会话时既没有记录、override 在新会话里
    // 又是空的 → 手选过的对话显示 Auto。
    if (sessionId) pinnedSessionIdRef.current = sessionId;
  }, [sessionId]);
  // 切换会话（含 temp → 真实 id）或会话内 override / agent 默认变化时重算。
  //
  // 2026-09-29 之四：这里原先还有一条「就地钉住判定」（`resolved` 为真就
  // pinSessionModelModeIfAbsent(sessionId, 'manual')），**已删除**。它的判据是
  // resolved，而 resolved 在没有会话记录时会回落到"用户曾经在别处手选过"这个全局
  // 标记 —— 于是每打开一个历史对话都被钉成 manual（用户机器取证：18:27:03~18:29:10
  // 每 2~5 秒写一条 manual，同一时刻 `[ModelModeSet]` 一条都没有，说明不是用户点的），
  // 而 manual 态下胶囊只能显示 agent 当前的默认模型（那些会话 override 是空的）——
  // 用户看到的正是"我选了个 glm-5.1，结果之前的历史对话好几个都变成了 glm-5.1"。
  // 判定结论本来就会随 agent 默认模型变化，钉住等于把当时的结论永久固化，且记录
  // 一旦是 manual 就再也回不去（resolveManualModelMode 直接采信）。
  // 删除后显示与提交两边都不再依赖它：手选会话的 override 非空，胶囊直接显示它
  // 自己的值（见 resolveEffectiveModel 的 sessionOverrideModel）。
  //
  // 取而代之的是 reconcile：把历史遗留的「记录说 manual、override 却是空的」脏记录
  // 清成 auto。必须在重算**之前**跑 —— 写 localStorage 不触发重渲染，顺序反了那个
  // manual 就停在界面上。每个会话只清一次（reconciledSessionIds，模块级、跨
  // 重挂载保持），否则会话内手选 patch 失败把 override 回滚成空之后会被立刻清掉。
  useEffect(() => {
    if (sessionId && sessionLoaded && !reconciledSessionIds.has(sessionId)) {
      reconcileSessionModelMode(sessionId, sessionModelOverride);
      reconciledSessionIds.add(sessionId);
    }
    const resolved = resolveModeForCurrentContext();
    setManualModelModeState(resolved);
    // isSameModelRef 每次渲染都是新函数，走上面的 ref 取最新，不进依赖数组。
    // availableModels 进依赖的是**长度**：新建对话上下文的判定要看"员工模型能不能
    // 在当前清单里解析出来"（2026-10-26），清单从空到有（登录后拉取）必须重算一次 ——
    // 否则本该显示模型名的胶囊会一直停在 auto。比长度而不是数组引用，免得每次
    // fetch 换引用就把 effect 打醒一遍。
    //
    // currentAgentId / isDefault 也得进（2026-10-26 之二）：新对话的档位同时取决于
    // 「是不是主 agent」（口径①）和「这个员工自己的 model」（口径③④ —— 之四起它是
    // 「该员工最后一次的档位」，空 = auto），而 agentDefaultModelRef **只是 model 本身** ——
    // 主 agent 与另一个 model 恰好相同的员工之间来回切时，它一个字节都不变，effect 不重跑，
    // 胶囊就停在上一个员工的档位上。
    // 多跑几次没有副作用：reconcile 那一段由模块级 reconciledSessionIds 按会话去重。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, sessionModelOverride, agentDefaultModelRef, sessionLoaded, availableModels.length, currentAgentId, currentAgent?.isDefault]);
  // 数据层 auto 态（与主进程 isSessionModelUserPicked 同源）。会话 override 指向
  // 已下架模型时解析不出来，`agentModelIsInvalid` 因此为 true —— 但那种 override
  // 是系统留下的脏数据（服务端先删了模型），不是用户手选。auto 态（manualModelMode
  // 为 false，用户没关开关）下不能按"手选模型不可用"处理：按钮会灰、提交被拦成
  // 模型不可用，而引擎那边本来就会自己换模型把这一轮跑完（2026-09-22 用户实测：
  // 后台删模型 → 发送按钮灰十几秒提交不了）。手选态（manualModelMode=true）不受
  // 这条影响：模型不可用如实报错、由用户自己改。
  const autoModelActive = (!agentModelIsInvalid || !manualModelMode)
    && (!sessionModelOverride || isSameModelRef(sessionModelOverride, agentDefaultModelRef));
  const autoModeActive = autoModelActive && !manualModelMode;

  const useCompactSendButton = isLarge && (useHomeContextLayout || showReadOnlyContext || isCompact);
  const hasActiveNonSkillContext = isPlanMode || goalInputActive || steerInputActive;
  const hasActiveContext = hasActiveSkills || hasActiveKits || hasActiveNonSkillContext;
  const hasAttachments = attachments.length > 0;
  const hasImageAttachments = attachments.some(attachment => attachment.isImage || isImageAttachmentLike(attachment));
  const largePromptSurfaceClass = hasImageAttachments
    ? LARGE_PROMPT_SURFACE_CLASS.replace('min-h-[140px]', 'min-h-[188px]').replace('max-h-[320px]', 'max-h-[368px]')
    : LARGE_PROMPT_SURFACE_CLASS;
  const minHeight = isCompact
    ? hasAttachments ? 30 : hasActiveContext ? 30 : 28
    : isLarge
      ? useUnifiedLargeInputControls
        ? hasAttachments ? 34 : hasActiveContext ? 36 : 52
        : hasAttachments ? 38 : hasActiveContext ? 44 : 60
      : 24;
  const maxHeight = isCompact ? 96 : useUnifiedLargeInputControls ? 275 : 200;

  // 会话自己的 override 解析出的模型 —— 胶囊、可读图判定、提交前的可用性检查都该
  // 看**这个对话自己选的**模型，而不是 agent 级的全局选中模型（2026-09-29 之四，
  // 用户实测：在某个对话里选了 glm-5.1，几个手选态历史对话的胶囊跟着一起变成
  // glm-5.1）。解析不出来（模型下架、不在本账号清单里）时为 null，由
  // resolveEffectiveModel 回落到 agentSelectedModel。
  //
  // 第二级回落：override 解析不出来时，取这个对话**最近一轮实际跑过的模型**
  // （消息 metadata.model，也就是消息标签上印的那个名字）—— 手选 patch 落库失败
  // 被回滚成空、或 override 指向已下架模型时走到这里，显示它比显示 agent 当前的
  // 默认模型更接近事实。
  // ⚠️ 这一级**只在手选态启用**，而且**绝不参与 auto/手选判定**：消息的 model 是
  // 那一轮真实跑的模型，auto 路由、复杂度路由升档（2026-09-29 查 nextclaw.sqlite，
  // 会话 0c3f81af 的 "生成 docx" 那条跑的是 deepseek-v4-pro-0813）、IM 渠道与定时
  // 任务会话都会写 —— 拿它当"用户手选过"的证据，会把 26 个 override 为空的会话
  // （绝大多数是 [定时]/[微信]/[钉钉] 会话）整片判成手选。
  const sessionOverrideModel = useMemo(() => {
    if (sessionModelOverride) {
      const explicit = resolveOpenClawModelRef(sessionModelOverride, availableModels);
      if (explicit) return explicit;
    }
    if (!manualModelMode) return null;
    // currentSession 存在但 messages 可能是 null（会话刚建/刚切换、主进程还没把
    // 消息挂上来），`?.` 挡不住这一层，得单独兜。
    // ⚠️ 也不能写成 `currentSession?.id === sessionId`：首页/无会话时两边**都是
    // undefined，判等为真**，会走进 `currentSession.messages` 直接炸（2026-09-29
    // 实测就是这个，报在 useMemo 里）。必须先判 currentSession 本体。
    const messages = (currentSession && currentSession.id === sessionId)
      ? (currentSession.messages ?? [])
      : [];
    if (messages.length === 0) return null;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const ref = messages[i]?.metadata?.model;
      if (!ref) continue;
      const resolved = resolveOpenClawModelRef(ref, availableModels);
      if (resolved) return resolved;
    }
    return null;
  }, [sessionModelOverride, manualModelMode, currentSession, sessionId, availableModels]);
  // 首页（新建对话上下文）手选态的胶囊取值：先读首页手选存档，解析不出来才回落
  // agent 默认模型。
  //
  // ⚠️ 2026-10-26 起「无存档」是**常态**：数字员工自带的模型就是这个上下文的模型
  // （没有存档，取值直接回落 agent 默认 —— 结果正确），所以只打「存档在、但解析
  // 不了」这条真异常支路；无存档那支再打日志就是每次渲染刷一条。
  const homeArchivedModel = !sessionId && manualModelMode
    ? (readSessionManualModel(HOME_CONTEXT_KEY) ?? '')
    : '';
  const homeResolvedModel = homeArchivedModel
    ? resolveOpenClawModelRef(homeArchivedModel, availableModels)
    : null;
  if (!sessionId && manualModelMode && homeArchivedModel && !homeResolvedModel) {
    logPromptModelSelection(
      'debug',
      `[ModelModeTrace] home pill fallback: archived=${homeArchivedModel}`
      + ` resolved=(unresolved) → falls back to agent default `
      + `${currentAgentSelectedModel?.id ?? '(none)'}`,
    );
  }
  const effectiveSelectedModel = resolveEffectiveModel({
    sessionId,
    sessionOverrideModel,
    agentSelectedModel,
    // 2026-10-09 之二：**首页**（无会话）的手选模型以「首页手选存档」为准。
    //
    // selectAgentSelectedModel 的语义是"agent 默认模型是权威，override 只在与它相等
    // 时才采信"（见 modelSlice.ts 那个 `isSameModelIdentity(override, resolved) ? ...`
    // 分支，它是为会话内"预填 override == agent 默认"那个形态设计的）。首页手选自
    // 本次起不再改 agent 默认 → override(用户选的) ≠ agent 默认 → 那个 selector 直接
    // 返回 **agent 默认**，用户点了 kimi 却看到 qwen3.6-flash（旧代码显示正常，恰恰是
    // 因为它顺手把 agent 默认也改成了 kimi，即本次要掐掉的那个污染）。
    // 只在 manual 态下替换：auto 态显示的是 "auto" 字样，这个值只供能力判定用，
    // 不该被一份可能过期的存档影响。
    globalSelectedModel: !sessionId && manualModelMode
      ? (homeResolvedModel ?? currentAgentSelectedModel)
      : currentAgentSelectedModel,
  });
  const effectiveModelIsAvailable = useMemo(() => (
    !!effectiveSelectedModel
    && availableModels.some(model => isSameModelIdentity(model, effectiveSelectedModel))
  ), [availableModels, effectiveSelectedModel]);
  const modelSelectionRefreshPending = isLoggedIn
    && availableModels.length === 0
    && effectiveSelectedModel?.isServerModel === true;
  // auto 模式可读图（2026-09-22 用户报障：auto 下贴图被降级成路径并弹「模型
  // 未启用图片输入」）。auto 轮的图片由主进程路由切到清单里的可读图模型
  // （openclawRuntimeAdapter 的 vision route），所以渲染端不能再按 agent 当前
  // 默认模型的能力把图降级——图片 base64 压根发不出去时，主进程切了模型也读不
  // 到图。判定口径与主进程 getVisionCapableModelIds 对齐：服务端模型 &&
  // supportsImage && 非生图（modelType !== 2，生图模型不读图）&& 可访问。
  const autoVisionModelAvailable = useMemo(
    () => autoModeActive && availableModels.some(model => (
      model.isServerModel
      && model.supportsImage === true
      && model.modelType !== 2
      && model.accessible !== false
    )),
    [autoModeActive, availableModels],
  );
  // 语义 =「本轮图片能以视觉内容发出去」：当前模型自己能读图，或 auto 态下清单
  // 里有可读图模型（发送时会被路由过去）。手选态（manualModelMode）不参与，
  // 手选是用户决策，降级与提示照旧。
  const modelSupportsImage = !!effectiveSelectedModel?.supportsImage
    || autoVisionModelAvailable;
  const hasAccessibleUserModel = useMemo(
    () => availableModels.some(model => (
      !model.isServerModel
      && model.accessible !== false
      // 企业配置下发的 provider **不算**「自己的模型」：它的凭证跟着企业部署/账号走，
      // 登出后本地残留的那把 key 打上游只会换回 401（见 loginRequiredModel.ts）。
      // 不排掉的话，企业版用户登出后这里仍为 true，于是走不到下面的「请登录」。
      && !isLoginRequiredModel(model)
    )),
    [availableModels],
  );
  const shouldShowVisionHintForCurrentState = useMemo(
    () => shouldShowImageVisionHint(attachments, modelSupportsImage),
    [attachments, modelSupportsImage],
  );

  const resolveSubmitModelAccessPrompt = useCallback((): ModelAccessPromptKind | null => {
    if (!isLoggedIn && !hasAccessibleUserModel) {
      return ModelAccessPromptKind.Login;
    }
    // 选中的这个模型自己就要求登录（平台套餐 / 企业下发的 provider）。
    //
    // 2026-10-13 现场：企业版用户登出后在这个对话里继续发消息，引擎拿本地残留的
    // 企业凭证打上游换回 401，错误条写着「API 密钥无效或已过期，请在设置中检查并
    // 更新您的 API 密钥」—— 那把 key 是企业下发的，用户根本改不了。发出去本身
    // 就不可能成功，所以在**发送前**就换成「请登录」。
    //
    // 平台模型这条此前只处理 `accessible === false` 的形态；未登录时它的凭证
    // （session accessToken）必然不存在 —— tryLobsteraiServerFallback 第一行就
    // `if (!tokens?.accessToken) return null`（claudeSettings.ts），所以这里一律拦。
    if (!isLoggedIn && isLoginRequiredModel(effectiveSelectedModel)) {
      return ModelAccessPromptKind.Login;
    }
    if (isModelAgenticBlocked(effectiveSelectedModel)) {
      return ModelAccessPromptKind.AgenticNotReady;
    }
    // 2026-10-26：这里原本还有一条「已登录 + 套餐模型且 accessible=false → 弹
    // 『套餐模型 · 去购买』」—— 按钮跳的是网易门户定价页（c.youdao.com 的
    // nextclaw-portal），我们没有对应站点，充值也只有左下角一个出口
    // （见 services/recharge.ts）。购买引导整条删掉，该形态改由提交处的
    // submitRestrictedPlanModel 轻提示拦截（弹窗形态只剩登录/能力验证两种）。
    return null;
  }, [
    effectiveSelectedModel,
    hasAccessibleUserModel,
    isLoggedIn,
  ]);

  /**
   * 选中的是「当前账号无权使用的套餐模型」—— 模型在清单里可见但置灰
   * （`accessible === false`，服务端按账号下发），发出去必然失败。
   *
   * 2026-10-26 用户报障现场（发普通提问被弹「套餐模型 / 去购买」）就是这个形态。
   * 我们不再引导购买，只提示并拦下这一轮。
   */
  const submitRestrictedPlanModel = useMemo(() => (
    isLoggedIn
    && effectiveSelectedModel?.providerKey === ProviderName.LobsteraiServer
    && effectiveSelectedModel.accessible === false
  ), [effectiveSelectedModel, isLoggedIn]);

  const handleNewUserWelcomeLogin = useCallback(async () => {
    if (newUserWelcomeLoginPending) return;
    setNewUserWelcomeLoginPending(true);
    logPromptModelSelection(
      'debug',
      'new user welcome task primary action clicked; starting login handoff',
    );
    try {
      const result = await authService.login();
      if (!result.success) {
        throw new Error(result.error || i18nService.t('welcomeLoginFailed'));
      }
      logPromptModelSelection(
        'debug',
        'new user welcome task login handoff succeeded',
      );
      setNewUserWelcomeLoginPending(false);
    } catch (error) {
      logPromptModelSelection(
        'warn',
        `new user welcome task login handoff failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      showToast(i18nService.t('welcomeLoginFailed'));
      setNewUserWelcomeLoginPending(false);
    }
  }, [newUserWelcomeLoginPending]);

  useEffect(() => {
    if (!isLoggedIn) return;
    setNewUserWelcomeLoginPending(false);
  }, [isLoggedIn]);

  const {
    handleVoiceInput,
    stopVoiceRecordingAndRecognize,
    isVoiceRecording,
    isVoiceRecognizing,
    recordingElapsedSeconds,
  } = useCoworkVoiceInput({
    draftKey,
    value,
    setValue,
    textareaRef,
    isLoggedIn,
    disabled,
    onQuotaExhausted: () => setShowVoiceQuotaPrompt(true),
  });

  const isAsrSubscribed = authQuota?.subscriptionStatus === AuthSubscriptionStatus.Active;
  const isAsrQuotaExhaustedToday = asrQuota.status === AsrQuotaStatus.Exhausted
    && asrQuota.dayKey === getLocalAsrQuotaDayKey();
  const voiceInputLocksEditing = isVoiceRecording || isVoiceRecognizing;
  const ensureFreshAsrQuota = useCallback(() => {
    dispatch(ensureAsrQuotaFreshForDay(getLocalAsrQuotaDayKey()));
  }, [dispatch]);

  useEffect(() => {
    if (!isLoggedIn) {
      dispatch(resetAsrQuota());
      return;
    }
    ensureFreshAsrQuota();
  }, [dispatch, ensureFreshAsrQuota, isLoggedIn]);

  const handleVoiceInputClick = useCallback(() => {
    if (isVoiceRecording) {
      void handleVoiceInput();
      return;
    }
    if (disabled) {
      return;
    }
    if (!isLoggedIn) {
      setShowVoiceLoginPrompt(true);
      return;
    }
    const todayKey = getLocalAsrQuotaDayKey();
    if (asrQuota.dayKey && asrQuota.dayKey !== todayKey) {
      dispatch(ensureAsrQuotaFreshForDay(todayKey));
    } else if (asrQuota.status === AsrQuotaStatus.Exhausted && asrQuota.dayKey === todayKey) {
      setShowVoiceQuotaPrompt(true);
      return;
    }
    void handleVoiceInput();
  }, [
    asrQuota.dayKey,
    asrQuota.status,
    disabled,
    dispatch,
    handleVoiceInput,
    isLoggedIn,
    isVoiceRecording,
  ]);


  // Release the template height lock once the input no longer holds template
  // text (submitted, cleared, or manually deleted).
  useEffect(() => {
    if (isTemplateHeightLocked && !value.trim()) {
      setIsTemplateHeightLocked(false);
    }
  }, [isTemplateHeightLocked, value]);

  // Auto-resize textarea. Template-filled content is pinned to a fixed height
  // so picking a different template keeps the input (and the panel below it)
  // stable; height changes animate to avoid layout jumps.
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const previousHeight = textarea.getBoundingClientRect().height;
    // Measure with transitions off: reading scrollHeight while height is
    // 'auto' forces a reflow, which would otherwise shift the animation start.
    textarea.style.transition = 'none';
    textarea.style.height = 'auto';
    const contentHeight = Math.min(Math.max(textarea.scrollHeight, minHeight), maxHeight);
    const targetHeight = isTemplateHeightLocked
      ? Math.min(TEMPLATE_LOCKED_TEXTAREA_HEIGHT, maxHeight)
      : contentHeight;
    if (Math.abs(targetHeight - previousHeight) < 1) {
      textarea.style.height = `${targetHeight}px`;
      textarea.style.transition = '';
      return;
    }
    textarea.style.height = `${previousHeight}px`;
    void textarea.offsetHeight;
    textarea.style.transition = 'height 180ms ease-out';
    textarea.style.height = `${targetHeight}px`;
  }, [value, minHeight, maxHeight, isTemplateHeightLocked]);

  useEffect(() => {
    const handleFocusInput = (event: Event) => {
      const detail = (event as CustomEvent<{ clear?: boolean; resetCollaborationMode?: boolean; text?: string }>).detail;
      const shouldClear = detail?.clear ?? true;
      if (detail?.resetCollaborationMode) {
        dispatch(setDraftCollaborationMode({ draftKey, mode: CoworkCollaborationMode.Default }));
      }
      if (detail?.text !== undefined) {
        traceDraftChange('focus-input-set-text', draftKey, valueRef.current, detail.text, { sessionId: draftKeyRef.current, isStreaming: isStreamingRef.current });
        setValue(detail.text);
        setIsTemplateHeightLocked(false);
        dispatch(clearDraftAttachments(draftKey));
        dispatch(clearDraftSelectedTextSnippets(draftKey));
        setImageVisionHint(false);
        placeCaretAtEndAfterRestore();
      } else if (shouldClear) {
        traceDraftChange('focus-input-clear', draftKey, valueRef.current, '', { sessionId: draftKeyRef.current, isStreaming: isStreamingRef.current });
        setValue('');
        dispatch(clearDraftAttachments(draftKey));
        dispatch(clearDraftSelectedTextSnippets(draftKey));
        dispatch(setDraftKitIds({ draftKey, kitIds: [] }));
        dispatch(setActiveKitIds([]));
        setImageVisionHint(false);
      }
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    };
    window.addEventListener(CoworkUiEvent.FocusInput, handleFocusInput);
    return () => {
      window.removeEventListener(CoworkUiEvent.FocusInput, handleFocusInput);
      if (warningTimerRef.current) clearTimeout(warningTimerRef.current);
      if (skillSubmenuCloseTimerRef.current) clearTimeout(skillSubmenuCloseTimerRef.current);
    };
  }, [dispatch, draftKey, placeCaretAtEndAfterRestore]);

  useEffect(() => {
    if (workingDirectory?.trim()) {
      setShowFolderRequiredWarning(false);
    }
  }, [workingDirectory]);

  useEffect(() => {
    if (!isLarge || !showReadOnlyContext || useHomeContextLayout) {
      setIsReadOnlyContextCompact(false);
      return;
    }

    const element = readOnlyContextGroupRef.current;
    if (!element) return;

    const updateCompactState = () => {
      setIsReadOnlyContextCompact(element.getBoundingClientRect().width < READ_ONLY_CONTEXT_COMPACT_WIDTH);
    };

    updateCompactState();
    if (typeof ResizeObserver === 'undefined') return;

    const resizeObserver = new ResizeObserver(updateCompactState);
    resizeObserver.observe(element);
    return () => resizeObserver.disconnect();
  }, [isLarge, showReadOnlyContext, useHomeContextLayout]);

  useEffect(() => {
    if (!isLarge) {
      setIsLargeToolbarCompact(false);
      return;
    }

    const element = largeToolbarRef.current;
    if (!element) return;

    const updateCompactState = () => {
      const width = element.getBoundingClientRect().width;
      const nextCompact = width < LARGE_TOOLBAR_COMPACT_WIDTH;
      setIsLargeToolbarCompact(current => {
        if (current !== nextCompact) {
          console.log(`[Fold:compact] ${nextCompact ? 'compact-on' : 'compact-off'} row=${Math.round(width)}`);
        }
        return current === nextCompact ? current : nextCompact;
      });
    };

    updateCompactState();
    if (typeof ResizeObserver === 'undefined') return;

    const resizeObserver = new ResizeObserver(updateCompactState);
    resizeObserver.observe(element);
    return () => resizeObserver.disconnect();
  }, [isLarge, useHomeContextLayout]);

  // 模型选择宽度响应式触发：左侧池折叠到只剩上传一个按钮（fitCount<=1）时，
  // 模型 max-w 从 220px 压到 100px。
  // 收紧信号用 fitCount。释放信号不能用 fitCount：模型自己压到 100px 会让池多出约 111px、
  // fitCount 立刻回弹到 4，按 fitCount 释放马上又被挤回 220 —— 正反馈死循环（实测 row=463
  // 时 pool 136↔247、fitCount 1↔4 无限翻转）。因此收紧时记录行宽，行宽真正变宽超过
  // MODEL_TRIGGER_RELEASE_ROW_MARGIN 才放回（行宽不受模型宽度影响）。
  // 模型 220↔100 的收紧/放回。收紧信号用 fitCount（准确）；释放/连续宽度必须绕开
  // "模型自己宽度影响池子宽度"的正反馈，统一以行宽为准。
  // 收紧时刻还需定格三个常量：收紧时行宽、池子地板内容宽（前缀+上传）、行中除池子和模型外的固定占宽。
  // 收紧期间把池子折叠数冻结（frozenPoolFitCountRef），模型让出的空间不得重新放回已隐藏按钮。

  // 收紧：池子折到只剩上传（fitCount<=1）时定格基准并收紧
  useEffect(() => {
    if (poolFitCount > 1 || modelTriggerIsTight) return;
    const rowEl = largeToolbarRef.current;
    const poolEl = poolContainerRef.current;
    if (!rowEl || !poolEl) return;
    const rowRect = rowEl.getBoundingClientRect();
    const poolRect = poolEl.getBoundingClientRect();
    modelTightBaseRowWidthRef.current = rowRect.width;
    // 收紧时刻模型仍为 220：行宽 - 池子实宽 - 220 = 其余固定占宽
    modelTightRightOtherRef.current = rowRect.width - poolRect.width - 220;
    const uploadEl = poolUploadRef.current;
    modelTightFloorRef.current = uploadEl
      ? Math.max(uploadEl.getBoundingClientRect().right - poolRect.left, 1)
      : poolRect.width;
    frozenPoolFitCountRef.current = poolFitCount;
    setModelTriggerIsTight(true);
    console.log(`[ModelTight] 收紧 baseRowWidth=${Math.round(rowRect.width)} fitCount=${poolFitCount}`);
  }, [poolFitCount, modelTriggerIsTight]);

  // 收紧期间：连续 max-width = 行宽 - 池子地板 - 固定占宽，夹在 [100,220]；
  // 窗口每拖 1px 模型宽就变 1px，文字逐步截断。行宽超过 收紧时宽+MARGIN 才放回并解冻池子。
  useEffect(() => {
    if (!modelTriggerIsTight) return;
    const rowEl = largeToolbarRef.current;
    if (!rowEl) return;
    const sync = () => {
      const rowWidth = rowEl.getBoundingClientRect().width;
      const w = Math.max(100, Math.min(220, rowWidth - modelTightFloorRef.current - modelTightRightOtherRef.current));
      setTightModelMaxWidth(w);
      if (rowWidth >= modelTightBaseRowWidthRef.current + MODEL_TRIGGER_RELEASE_ROW_MARGIN) {
        const base = Math.round(modelTightBaseRowWidthRef.current);
        modelTightBaseRowWidthRef.current = 0;
        frozenPoolFitCountRef.current = null;
        setModelTriggerIsTight(false);
        setTightModelMaxWidth(null);
        console.log(`[ModelTight] 放回 baseRowWidth=${base} rowWidth=${Math.round(rowWidth)}`);
      }
    };
    sync();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', sync);
      return () => window.removeEventListener('resize', sync);
    }
    const ro = new ResizeObserver(sync);
    ro.observe(rowEl);
    return () => ro.disconnect();
  }, [modelTriggerIsTight]);

  useEffect(() => {
    if (!showAgentMenu) return;

    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!agentButtonRef.current?.contains(target) && !agentMenuRef.current?.contains(target)) {
        setShowAgentMenu(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShowAgentMenu(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside, true);
    document.addEventListener('keydown', handleEscape, true);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside, true);
      document.removeEventListener('keydown', handleEscape, true);
    };
  }, [showAgentMenu]);

  useEffect(() => {
    if (!showAddMenu) return;

    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      const inButton = !!addMenuButtonRef.current?.contains(target);
      const inMenu = !!addMenuRef.current?.contains(target);
      if (!inButton && !inMenu) {
        setShowAddMenu(false);
        setShowSkillsPopover(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShowAddMenu(false);
        setShowSkillsPopover(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside, true);
    document.addEventListener('keydown', handleEscape, true);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside, true);
      document.removeEventListener('keydown', handleEscape, true);
    };
  }, [showAddMenu]);

  useLayoutEffect(() => {
    if (!showAddMenu) return;

    const updatePosition = () => {
      const buttonRect = addMenuButtonRef.current?.getBoundingClientRect();
      if (!buttonRect) return;
      const menuWidth = 200;
      const modeMenuWidth = 180;
      const viewportGap = 8;
      setAddMenuPosition({
        left: Math.min(
          Math.max(viewportGap, buttonRect.left),
          Math.max(
            viewportGap,
            window.innerWidth - menuWidth - modeMenuWidth - viewportGap,
          ),
        ),
        bottom: window.innerHeight - buttonRect.top + viewportGap,
      });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [showAddMenu]);

  useEffect(() => {
    if (!showAddMenu) {
      if (skillSubmenuCloseTimerRef.current) {
        clearTimeout(skillSubmenuCloseTimerRef.current);
        skillSubmenuCloseTimerRef.current = null;
      }
    }
  }, [showAddMenu]);

  useEffect(() => {
    modelPatchRequestIdRef.current += 1;
    setIsPatchingModel(false);
  }, [sessionId]);

  const previousSkillVisibilityContextRef = useRef({ sessionId, currentAgentId });
  useEffect(() => {
    const previousContext = previousSkillVisibilityContextRef.current;
    const promotedNewSession = !previousContext.sessionId
      && Boolean(sessionId)
      && previousContext.currentAgentId === currentAgentId;
    if (
      previousContext.currentAgentId !== currentAgentId
      || (previousContext.sessionId !== sessionId && !promotedNewSession)
    ) {
      setExplicitlySelectedSkillIds([]);
    }
    previousSkillVisibilityContextRef.current = { sessionId, currentAgentId };
  }, [currentAgentId, sessionId]);

  // Sync value from draft when sessionId changes
  useEffect(() => {
    // 如果正在切换数字员工，跳过草稿恢复，改为清空
    if (agentSwitchDirtyRef.current) {
      agentSwitchDirtyRef.current = false;
      traceDraftChange('restore-skipped-agent', draftKey, valueRef.current, '', { sessionId: draftKeyRef.current, isStreaming: isStreamingRef.current });
      setValue('');
      dispatch(setDraftPrompt({ sessionId: draftKey, draft: '' }));
      dispatch(clearDraftAttachments(draftKey));
      dispatch(clearDraftSelectedTextSnippets(draftKey));
      setImageVisionHint(false);
      return;
    }
    // 草稿留痕：会话 key 变化时输入框会被 store 里的草稿重填。若用户刚打的字还没过
    // 300ms 防抖写进 store，这里就会用旧草稿把它覆盖掉——表现为「字被清空」。
    traceDraftChange('restore-from-store', draftKey, valueRef.current, draftPrompt, { sessionId: draftKeyRef.current, isStreaming: isStreamingRef.current });
    setValue(draftPrompt);
    setSteerValue(steerDraft);
    setSteerInputActive(false);
    setIsTemplateHeightLocked(false);
    // Re-derive imageVisionHint from the new session's draft attachments
    // 口径与派生值同源（isVisionCapableAttachment，含 PDF）：两边各写一套是 2026-10-29
    // 「切到可读图模型提示不灭」的成因，见 imageVisionHint.ts。
    const hasImageWithoutVision = shouldShowImageVisionHint(attachments, modelSupportsImage);
    setImageVisionHint(hasImageWithoutVision);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]); // intentionally omit other deps to only trigger on session switch

  // 切换数字员工时清空输入框内容
  useEffect(() => {
    if (prevAgentIdRef.current !== currentAgentId) {
      const previousAgentId = prevAgentIdRef.current;
      prevAgentIdRef.current = currentAgentId;
      agentSwitchDirtyRef.current = true;
      agentSkillSwitchRef.current = true;
      traceDraftChange('agent-switch-clear', draftKey, valueRef.current, '', { from: previousAgentId, to: currentAgentId, sessionId: draftKeyRef.current });
      setValue('');
      dispatch(setDraftPrompt({ sessionId: draftKey, draft: '' }));
      dispatch(clearDraftAttachments(draftKey));
      dispatch(clearDraftSelectedTextSnippets(draftKey));
      setImageVisionHint(false);
      // 技能随员工切换重置为当前员工的绑定技能，不沿用上个员工的勾选（未配置则为空）
      // 定时任务会话是例外：一律不带技能（口径见 draftIsScheduledTaskSession 的注释）。
      const bindAgent = agents.find((a) => a.id === currentAgentId);
      dispatch(setActiveSkillIds(draftIsScheduledTaskSession ? [] : (bindAgent?.skillIds ?? [])));
    }
  }, [agents, currentAgentId, dispatch, draftKey, draftIsScheduledTaskSession]);

  useEffect(() => {
    setImageVisionHint(shouldShowVisionHintForCurrentState);
  }, [shouldShowVisionHintForCurrentState]);

  useEffect(() => {
    if (value !== draftPrompt) {
      const timer = setTimeout(() => {
        // 草稿留痕：输入后 300ms 才落 store。这行没出现之前，store 里还是旧草稿。
        traceDraftChange('draft-debounced-save', draftKey, draftPrompt, value, { sessionId: draftKeyRef.current });
        dispatch(setDraftPrompt({ sessionId: draftKey, draft: value }));
      }, 300);
      return () => clearTimeout(timer);
    }
  }, [value, draftPrompt, dispatch, draftKey]);

  useEffect(() => {
    if (!sessionId || steerValue === steerDraft) return undefined;
    const timer = setTimeout(() => {
      dispatch(setSteerDraft({ sessionId, draft: steerValue }));
    }, 300);
    return () => clearTimeout(timer);
  }, [dispatch, sessionId, steerDraft, steerValue]);

  useEffect(() => {
    if (!(steerInputActive ? steerValue : value)) {
      setTextareaScrollTop(0);
    }
  }, [steerInputActive, steerValue, value]);

  // Restore active kit/skill IDs from draft when draftKey changes
  useEffect(() => {
    // 定时任务会话一律不带技能：既不读该会话草稿里可能残留的技能，也不套当前员工的
    // 绑定技能（理由见 draftIsScheduledTaskSession 的注释）。
    if (draftIsScheduledTaskSession) {
      agentSkillSwitchRef.current = false;
      dispatch(setActiveSkillIds([]));
      dispatch(setActiveKitIds(draftKitIdsForKey || []));
      return;
    }
    // 刚切换过数字员工：忽略旧会话草稿技能，以当前员工绑定技能为准（未配置则为空）
    if (agentSkillSwitchRef.current) {
      agentSkillSwitchRef.current = false;
      const bindAgent = agents.find((a) => a.id === currentAgentId);
      dispatch(setActiveSkillIds(bindAgent?.skillIds ?? []));
      dispatch(setActiveKitIds(draftKitIdsForKey || []));
      return;
    }
    // 优先恢复该会话草稿里用户显式勾选的技能
    if (draftSkillIdsForKey) {
      dispatch(setActiveSkillIds(draftSkillIdsForKey));
      return;
    }
    // 无会话草稿时，以 Agent 绑定技能为标准源兜底，
    // 避免切员工后被陈旧/空的草稿覆盖导致弹窗不复选。
    // 2026-11-25 bug2：员工没绑技能时也必须 dispatch（空数组）—— 原来的
    // `.length` 守卫会整个跳过重置，上一个上下文手选的技能就这么跨会话残留
    // （「没带技能的员工，新对话却带上了之前选的技能」正是这个形状）。
    const bindAgent = agents.find((a) => a.id === currentAgentId);
    dispatch(setActiveSkillIds(bindAgent?.skillIds ?? []));
    dispatch(setActiveKitIds(draftKitIdsForKey || []));
    // draftIsScheduledTaskSession 入依赖是刻意的：会话摘要/会话本体晚于 draftKey 挂上时
    // 要重跑一次，把第一帧误灌进来的员工技能清掉。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey, draftIsScheduledTaskSession]); // intentionally only trigger on session/draft switch

  // Persist active kit IDs to draft store
  useEffect(() => {
    dispatch(setDraftKitIds({ draftKey, kitIds: activeKitIds }));
  }, [activeKitIds, draftKey, dispatch]);

  // Persist active skill IDs to draft store
  useEffect(() => {
    // 定时任务会话不落技能草稿：它的技能本就该恒为空，写进去只会让下次打开时又被恢复。
    dispatch(setDraftSkillIds({
      draftKey,
      skillIds: draftIsScheduledTaskSession ? [] : activeSkillIds,
    }));
  }, [activeSkillIds, draftKey, dispatch, draftIsScheduledTaskSession]);

  const activeTextareaValue = steerInputActive ? steerValue : value;
  const mediaLabels = useMemo(() => computeMediaLabels(attachments), [attachments]);
  const mediaMentionSegments = useMemo(
    () => steerInputActive ? [] : buildMediaMentionSegments(value, mediaLabels),
    [mediaLabels, steerInputActive, value]
  );
  const hasMediaMentionHighlight = mediaMentionSegments.some(
    segment => segment.kind === MediaMentionSegmentKind.Mention
  );

  const handleMentionSelect = useCallback((item: MediaLabel) => {
    const textarea = textareaRef.current;
    const before = value.slice(0, mentionCursorPos);
    const selectionEnd = textarea?.selectionStart ?? mentionCursorPos;
    const after = value.slice(selectionEnd);
    // Remove the partial @filter text that the user typed
    const atIdx = before.lastIndexOf('@');
    const token = `@${item.label} `;
    const newValue = before.slice(0, atIdx) + token + after;
    const nextCursorPos = before.slice(0, atIdx).length + token.length;
    setMentionPickerOpen(false);
    setMentionFilter('');
    if (!textarea && inlineEditorRef.current) {
      inlineEditorRef.current.replaceTextRange(atIdx, selectionEnd, token);
      inlineEditorRef.current.focus();
      setMentionCursorPos(nextCursorPos);
      return;
    }
    if (!textarea) return;
    setValue(newValue);
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(nextCursorPos, nextCursorPos);
      setMentionCursorPos(nextCursorPos);
    });
  }, [value, mentionCursorPos]);

  const handleTextareaScroll = useCallback((e: React.UIEvent<HTMLTextAreaElement>) => {
    setTextareaScrollTop(e.currentTarget.scrollTop);
  }, []);

  const handleTextareaChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const newValue = e.target.value;
    if (steerInputActive) {
      setSteerValue(newValue);
      setMentionPickerOpen(false);
      return;
    }
    setValue(newValue);

    // Detect @ mention trigger
    const cursorPos = e.target.selectionStart;
    const mentionTrigger = mediaLabels.length > 0
      ? resolveMediaMentionTrigger(newValue, cursorPos)
      : null;
    if (mentionTrigger) {
      setMentionPickerOpen(true);
      setMentionFilter(mentionTrigger.filter);
      setMentionCursorPos(mentionTrigger.cursorPos);
      const caretPos = getCaretPixelPosition(e.target, mentionTrigger.atIndex);
      setMentionPickerPosition({ top: caretPos.top, left: caretPos.left });
      return;
    }
    setMentionPickerOpen(false);
  }, [mediaLabels, steerInputActive]);

  const resetGoalInput = useCallback((restoreDraft: boolean) => {
    const restoredDraft = restoreDraft ? goalInputReturnDraftRef.current : null;
    goalInputBaselineRef.current = null;
    goalInputReturnDraftRef.current = null;
    setGoalInputActive(false);
    setGoalInputMode('start');
    if (restoreDraft) {
      const nextDraft = restoredDraft ?? '';
      setValue(nextDraft);
      dispatch(setDraftPrompt({ sessionId: draftKey, draft: nextDraft }));
      placeCaretAtEndAfterRestore();
    }
  }, [dispatch, draftKey, placeCaretAtEndAfterRestore]);

  const preparePromptPayload = useCallback(async (options: {
    basePrompt: string;
    attachments: CoworkAttachment[];
    selectedTextSnippets: CoworkSelectedTextSnippet[];
    submitMethod: 'button' | 'keyboard' | 'voice';
  }): Promise<PreparedCoworkPromptPayload | null> => {
    const {
      basePrompt,
      attachments: sourceAttachments,
      selectedTextSnippets: sourceSelectedTextSnippets,
    } = options;

    console.debug('[CoworkPromptInput] preparePromptPayload: attachment diagnosis', {
      totalAttachments: sourceAttachments.length,
      modelSupportsImage,
      effectiveModelId: effectiveSelectedModel?.id ?? null,
      imageAttachmentDataUrlCount: sourceAttachments.filter(item => item.isImage && item.dataUrl).length,
    });

    const runtimeSafeAttachments: CoworkAttachment[] = [];
    for (const attachment of sourceAttachments) {
      // 一个附件可能带多张图（多页 PDF 每页一张）。逐张过 runtime-safe 压缩，
      // 再按原形态写回：多页写回 dataUrls，单图写回 dataUrl（两者不会并存）。
      const imageDataUrls = getCoworkAttachmentImageDataUrls(attachment);
      if (!attachment.isImage || imageDataUrls.length === 0) {
        runtimeSafeAttachments.push(attachment);
        continue;
      }

      const runtimeSafeImageDataUrls: string[] = [];
      for (const imageDataUrl of imageDataUrls) {
        const sourceImage = await createRuntimeSafeImageData(imageDataUrl);
        if (!sourceImage) {
          showToast(
            i18nService.t('coworkImageAttachmentTooLarge')
              .replace('{name}', attachment.name)
              .replace('{limit}', formatCoworkImageAttachmentLimit(COWORK_IMAGE_ATTACHMENT_RUNTIME_SAFE_MAX_BYTES)),
          );
          return null;
        }

        const sizeValidation = validateCoworkImageAttachmentSize({
          base64Data: sourceImage.base64Data,
          sizeBytes: sourceImage.sizeBytes,
        });
        if (!sizeValidation.ok) {
          showToast(
            i18nService.t('coworkImageAttachmentTooLarge')
              .replace('{name}', attachment.name)
              .replace('{limit}', formatCoworkImageAttachmentLimit(sizeValidation.maxBytes)),
          );
          return null;
        }

        runtimeSafeImageDataUrls.push(`data:${sourceImage.mimeType};base64,${sourceImage.base64Data}`);
      }

      runtimeSafeAttachments.push(
        attachment.dataUrls && attachment.dataUrls.length > 0
          ? { ...attachment, dataUrls: runtimeSafeImageDataUrls, dataUrl: undefined }
          : { ...attachment, dataUrl: runtimeSafeImageDataUrls[0] },
      );
    }

    const result = await prepareCoworkPromptPayload({
      basePrompt,
      attachments: runtimeSafeAttachments,
      selectedTextSnippets: sourceSelectedTextSnippets,
      modelSupportsImage,
      readFileAsDataUrl: path => window.electron.dialog.readFileAsDataUrl(path),
      createImagePreviewDataUrl,
      fileLabel: i18nService.t('inputFileLabel'),
      folderLabel: i18nService.t('inputFolderLabel'),
    });
    if (!result.success) {
      const { failure } = result;
      if (failure.code === CoworkPromptPayloadFailureCode.ImageTooLarge) {
        showToast(
          i18nService.t('coworkImageAttachmentTooLarge')
            .replace('{name}', failure.attachmentName)
            .replace('{limit}', formatCoworkImageAttachmentLimit(failure.maxBytes)),
        );
      } else {
        showToast(
          i18nService.t('coworkImageAttachmentPreviewFailed')
            .replace('{name}', failure.attachmentName),
        );
      }
      return null;
    }

    const payload = result.payload;

    logPromptModelSelection(
      'debug',
      `prepared prompt summary: ${summarizePromptShape(payload.finalPrompt)}, `
      + `attachments=${sourceAttachments.length}, imageAttachments=${payload.imageAttachments?.length ?? 0}, `
      + `mediaReferences=${payload.mediaReferences?.length ?? 0}`,
    );

    if (payload.imageAttachments?.length) {
      console.debug('[CoworkPromptInput] preparePromptPayload: passing image attachments to submit', {
        count: payload.imageAttachments.length,
        base64Lengths: payload.imageAttachments.map(attachment => attachment.base64Data.length),
      });
    } else if (sourceAttachments.some(isVisionCapableAttachment)) {
      console.warn('[CoworkPromptInput] preparePromptPayload: has image-like attachments but imageAtts is EMPTY; images will not be sent as base64', {
        imageAttachmentCount: sourceAttachments.filter(isVisionCapableAttachment).length,
        imageAttachmentDataUrlCount: sourceAttachments.filter(a => isVisionCapableAttachment(a) && a.dataUrl).length,
      });
    }

    return payload;
  }, [
    effectiveSelectedModel?.id,
    modelSupportsImage,
  ]);

  /**
   * 发送前把「按路径落地的视觉附件」补齐成真图（2026-10-29）。
   *
   * 成因：模型不可读图时添加图片/PDF，走的都是降级分支 —— 附件只带 path 落草稿
   * （见 imageVisionHint.ts 顶部注释）。之后切到可读图模型，横幅会正确熄灭（那是
   * 本轮的另一半修复），但附件本身仍是纯路径：`prepareCoworkPromptPayload` 只看
   * `isImage`，这样的附件进不了 `imageAttachments`；PDF 更惨，到模型那边只剩
   * prompt 里一行文件路径 —— 模型不知道还有内容可读，这轮回答就成了「没见过附件」。
   *
   * 为什么放在发送这一刻、而不是切模型时：一次会话里连切十几次模型很常见（诊断包
   * 73d74a1e 那次 13 分钟切了 19 次），逐次重渲一份几十页的 PDF 既卡又不必要。
   * 渲染只在这一刻做一次，然后就地 upsert 回草稿。
   *
   * 失败不阻断发送：`readPdfAsImageDataUrls` 内部已按失败原因弹过提示，用户已知情；
   * 一份读不出来不该连带整条消息发不出去。失败的那份按原样（纯路径）继续走，与
   * 修复前的行为一致。
   *
   * 返回补齐后的数组供后续切批与组装使用。必须用在 `planPdfVisionBatches` 之前：
   * 那个函数只看 `dataUrl(s)`，路径型 PDF 会被当普通文件整份带走。
   */
  const hydrateVisionAttachments = useCallback(async (
    sourceAttachments: CoworkAttachment[],
  ): Promise<CoworkAttachment[]> => {
    if (!modelSupportsImage || sourceAttachments.length === 0) return sourceAttachments;

    // 待补齐 = 视觉类型（图片或 PDF）但没有任何页图/图数据，且不是目录、不是内存里的
    // inline: 伪路径（后者本来就带 dataUrl，走不到这里）。
    const pending = sourceAttachments.filter(attachment => (
      !attachment.isDirectory
      && !attachment.path.startsWith('inline:')
      && isVisionCapableAttachment(attachment)
      && getCoworkAttachmentImageDataUrls(attachment).length === 0
    ));
    if (pending.length === 0) return sourceAttachments;

    const upgraded = new Map<string, CoworkAttachment>();
    const failures: string[] = [];
    for (const attachment of pending) {
      if (isPdfFilePath(attachment.path)) {
        // 发送时刻补渲染同样可达数十秒：就地给已有卡挂上进度条（update 只写
        // uploadProgress，不动 dataUrl(s)），渲染完 upsert 正式卡时自然抹掉。
        dispatch(updateDraftAttachmentProgress({ draftKey, path: attachment.path, progress: 0 }));
        const dataUrls = await readPdfAsImageDataUrls(attachment.path, attachment.name, (done, total) => {
          if (total > 0) {
            dispatch(updateDraftAttachmentProgress({ draftKey, path: attachment.path, progress: done / total }));
          }
        });
        if (!dataUrls || dataUrls.length === 0) {
          failures.push(attachment.name);
          // 失败：抹掉刚挂上的进度标记，卡片恢复普通形态（失败不落 dataUrls，
          // 与修复前行为一致 —— 原样纯路径继续走）。
          dispatch(upsertDraftAttachment({ draftKey, attachment: { ...attachment, uploadProgress: undefined } }));
          continue;
        }
        const next: CoworkAttachment = { ...attachment, isImage: true, dataUrls, dataUrl: undefined };
        upgraded.set(attachment.path, next);
        // addDraftAttachment 按 path 去重、无法升级，这里必须用 upsert：
        // 卡片也就地变成缩略图（AttachmentCard 认 dataUrl(s)）。
        dispatch(upsertDraftAttachment({ draftKey, attachment: next }));
        continue;
      }

      let dataUrl: string | undefined;
      try {
        const readResult = await window.electron.dialog.readFileAsDataUrl(attachment.path);
        if (readResult?.success && readResult.dataUrl) dataUrl = readResult.dataUrl;
      } catch (error) {
        console.warn('[CoworkPromptInput] hydrateVisionAttachments: read image failed', error);
      }
      if (!dataUrl) {
        failures.push(attachment.name);
        continue;
      }
      const next: CoworkAttachment = { ...attachment, isImage: true, dataUrl, dataUrls: undefined };
      upgraded.set(attachment.path, next);
      dispatch(upsertDraftAttachment({ draftKey, attachment: next }));
    }

    // 走 logPromptModelSelection 才落主进程日志 —— 这条链出问题时用户多半只会说
    // 「切了模型还是没读到附件」，事后要靠这行才知道到底升级了哪几份、哪份失败。
    logPromptModelSelection(
      failures.length > 0 ? 'warn' : 'debug',
      `hydrate vision attachments for draft ${draftKey}: candidates=${pending.length}, `
      + `upgraded=${upgraded.size}, failed=${failures.length}`
      + (failures.length > 0 ? `, failedFiles=${failures.join('|')}` : ''),
    );

    if (upgraded.size === 0) return sourceAttachments;
    return sourceAttachments.map(attachment => upgraded.get(attachment.path) ?? attachment);
  }, [dispatch, draftKey, modelSupportsImage]);

  const handleSubmit = useCallback(async (submitMethod: 'button' | 'keyboard' | 'voice' = 'button') => {
    // 附件还在准备中（占位卡带 uploadProgress）：拦住全部提交路径 —— 附件此刻没有
    // dataUrl(s)，PDF 会被 hydrateVisionAttachments 再渲一遍、与进行中的渲染并发。
    // Enter 键不走按钮的 disabled，必须在这里再拦一道。读 store 而非闭包 attachments，
    // 免得把巨型 useCallback 的 deps 再搅一层。
    {
      const currentAttachments = store.getState().cowork.draftAttachments[draftKey] ?? [];
      if (currentAttachments.some(attachment => typeof attachment.uploadProgress === 'number')) {
        showToast(i18nService.t('coworkAttachmentPreparing'));
        return;
      }
    }
    let effectiveSubmitMethod = submitMethod;
    const btwCommand = !goalInputActive && !steerInputActive && !isVoiceRecording
      ? parseCoworkBtwCommand(value)
      : { matched: false } as const;
    if (btwCommand.matched) {
      if (btwCommand.error === CoworkBtwCommandValidationError.EmptyQuestion) {
        showToast(i18nService.t('coworkBtwEmptyQuestion'));
        return;
      }
      if (btwCommand.error === CoworkBtwCommandValidationError.MultilineUnsupported) {
        showToast(i18nService.t('coworkBtwMultilineUnsupported'));
        return;
      }
      if (!sessionId) {
        showToast(i18nService.t('coworkBtwRequiresSession'));
        return;
      }
      if (disabled || isPatchingModel) {
        return;
      }

      const runId = createCoworkBtwRunId();
      const submittedDraft = value;
      await coworkService.submitBtw({
        sessionId,
        question: btwCommand.question,
        runId,
      });
      // 问题一旦作为气泡进了侧边聊天，主输入框就该清空 —— 引擎侧拒绝时
      // 气泡同样不会建，那时不清会把 '/btw …' 留在输入框里，看起来像
      // 发出去了却没清。只有被拦在气泡之前（API 不可用、已有 pending）才保留。
      const btwEntryCreated = Boolean(
        store.getState().cowork.btwThreadsBySessionId[sessionId]
          ?.entries.some(entry => entry.runId === runId),
      );
      if (btwEntryCreated) {
        const currentTextareaValue = textareaRef.current?.value;
        if (draftKeyRef.current === draftKey && currentTextareaValue === submittedDraft) {
          setValue('');
          dispatch(setDraftPrompt({ sessionId: draftKey, draft: '' }));
        }
      }
      return;
    }

    const shouldSubmitAsSteer = isStreaming
      && !goalInputActive
      && !!sessionId
      && steerInputActive
      && canSteer
      && !remoteManaged;
    if (shouldSubmitAsSteer) {
      if (!sessionId) {
        showToast(i18nService.t('coworkSteerNoActiveTurn'));
        return;
      }
      const steerText = (steerInputActive ? steerValue : value).trim();
      if (!steerText || disabled || isPatchingModel) {
        return;
      }

      const clientSteerId = `steer-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      console.debug(
        `[CoworkSteer] submitting steer from prompt input for session ${sessionId}; `
        + `id=${clientSteerId}; chars=${steerText.length}; `
        + `mode=${steerInputActive ? 'explicit' : 'inline'}.`,
      );
      const accepted = await coworkService.submitSteer({
        sessionId,
        text: steerText,
        clientSteerId,
      });
      if (!accepted) {
        return;
      }
      if (steerInputActive) {
        traceDraftChange('steer-clear', draftKey, steerValue, '', { sessionId, mode: 'explicit' });
        setSteerValue('');
        dispatch(setSteerDraft({ sessionId, draft: '' }));
        setSteerInputActive(false);
      } else {
        traceDraftChange('steer-clear', draftKey, valueRef.current, '', { sessionId, mode: 'inline' });
        setValue('');
        dispatch(setDraftPrompt({ sessionId: draftKey, draft: '' }));
      }
      return;
    }

    const shouldQueueFollowUp = isStreaming
      && !goalInputActive
      && !steerInputActive
      && !!sessionId
      && !remoteManaged;
    if (shouldQueueFollowUp) {
      const followUpText = value.trim();
      const leadingWhitespaceLength = value.length - value.trimStart().length;
      const skillPlacements = inlineEditorRef.current?.getSkillPlacements().map(placement => ({
        ...placement,
        offset: Math.min(followUpText.length, Math.max(0, placement.offset - leadingWhitespaceLength)),
      }));
      if ((!followUpText && attachments.length === 0 && browserAnnotationBatches.length === 0) || disabled || isPatchingModel) {
        return;
      }
      // 单轮装不下的 PDF 在排队这条路上同样要切批（2026-10-23）：整份入队会在投递时
      // 撞上 30MB 单帧上限。顺带修掉一个更隐蔽的坏：这条路的附件此前不带页图
      // （queuedAttachments 只对 inline: 附件带 dataUrl），协调器投递时只能按 path
      // 重新读文件，而 .pdf 读出来是 application/pdf 字节 —— 被当图片送给模型。
      //
      // 先把「模型不可读图时按路径落地的图片/PDF」补齐成真图（2026-10-29）：必须在
      // planPdfVisionBatches 之前，否则路径型 PDF 没有页图、会被当普通文件整份入队。
      const hydratedAttachments = await hydrateVisionAttachments(attachments);
      const pdfBatchResult = planPdfVisionBatches(hydratedAttachments);
      if (!pdfBatchResult.ok) {
        const { failure } = pdfBatchResult;
        logCoworkSteer(
          'warn',
          `queued follow-up rejected because the pdf needs too many batches; `
          + `file=${failure.fileName}; batches=${failure.batchCount}; limit=${failure.limit}.`,
        );
        showToast(
          i18nService.t('coworkPdfBatchTooMany')
            .replace('{name}', failure.fileName)
            .replace('{count}', String(failure.batchCount))
            .replace('{limit}', String(failure.limit)),
        );
        return;
      }
      const pdfBatchPlan = pdfBatchResult.plan;
      const pdfFollowUpBatches = pdfBatchPlan.followUpBatches;
      // 容量按「本条 + 它的后续批次」一起算：addPendingSteer 队列满时是静默 return 的，
      // 只看本条会把后续批次丢在半路。
      if (pendingSteers.length + 1 + pdfFollowUpBatches.length > COWORK_STEER_QUEUE_LIMIT) {
        logCoworkSteer(
          'warn',
          `queued follow-up rejected because queue is full for session ${sessionId}; `
          + `queued=${pendingSteers.length}; batches=${pdfFollowUpBatches.length}; `
          + `limit=${COWORK_STEER_QUEUE_LIMIT}.`,
        );
        showToast(i18nService.t('coworkSteerQueueFull'));
        return;
      }
      // 首批随这一条排队项发出，其余批次排在它后面。提示文案必须写进正文：这一轮的
      // 附件卡片上只显示本批页数（见 planPdfVisionBatches），不说明白模型会以为这就是全文。
      const queuedBatchNotice = pdfFollowUpBatches.length > 0
        ? i18nService.t('coworkPdfBatchNotice')
          .replace('{name}', pdfFollowUpBatches[0].fileName)
          .replace('{pages}', String(pdfBatchPlan.splitPageCount))
          .replace('{batches}', String(pdfBatchPlan.maxBatchesInFile))
          .replace('{to}', String(pdfFollowUpBatches[0].pageFrom - 1))
        : '';
      const queuedFollowUpText = queuedBatchNotice
        ? `${followUpText}\n\n${queuedBatchNotice}`
        : followUpText;
      const queuedPayload = await preparePromptPayload({
        basePrompt: queuedFollowUpText,
        attachments: pdfBatchPlan.primaryAttachments,
        selectedTextSnippets,
        submitMethod: effectiveSubmitMethod,
      });
      if (!queuedPayload) {
        return;
      }
      // 页图必须连同队列项一起带走（toPdfBatchSteerAttachments）：投递时只有 path
      // 可读，而读 .pdf 拿到的是 application/pdf 字节 —— 当图片送给模型必坏。
      const queuedAttachments = toPdfBatchSteerAttachments(pdfBatchPlan.primaryAttachments) ?? [];
      const queuedCapabilities = buildCoworkCapabilitySelection(
        activeSkillIds,
        activeKitIds,
        skills,
        installedKits,
        marketplaceKits,
      );
      const queuedKitSkillIds = activeKitIds.flatMap(kitId => getInstalledKitSkillIds(installedKits[kitId]));
      const queuedSkillIds = [...new Set([...activeSkillIds, ...queuedKitSkillIds])];
      const queuedSkills = queuedSkillIds
        .map(skillKey => skills.find(skill => skill.skillKey === skillKey))
        .filter((skill): skill is Skill => skill !== undefined);
      const queuedKitPrompt = buildSelectedKitContextPrompt(activeKitIds, marketplaceKits, installedKits);
      const queuedSkillPrompt = [
        queuedKitPrompt,
        buildSelectedSkillRoutingPrompt(queuedSkills),
      ].filter(Boolean).join('\n\n') || undefined;
      const queuedRuntimeSkillFilter = resolveCoworkRuntimeSkillFilter(
        props.contextAgentId ?? currentAgentId,
        queuedCapabilities.runtimeSkillIds,
        isPlanMode,
      );

      const queuedSteerId = `steer-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const now = Date.now();
      logCoworkSteer(
        'debug',
        `queued follow-up input for active session ${sessionId}; `
        + `id=${queuedSteerId}; chars=${followUpText.length}; `
        + `attachments=${attachments.length}; `
        + `queuedAttachmentImages=${queuedAttachments.reduce(
          (sum, attachment) => sum + (attachment.dataUrls?.length ?? (attachment.dataUrl ? 1 : 0)),
          0,
        )}; `
        + `mediaReferences=${queuedPayload.mediaReferences?.length ?? 0}.`,
      );
      dispatch(addPendingSteer({
        id: queuedSteerId,
        sessionId,
        text: queuedFollowUpText,
        attachments: queuedAttachments.length > 0 ? queuedAttachments : undefined,
        selectedTextSnippets: queuedPayload.selectedTextSnippets,
        browserAnnotations: normalizeBrowserAnnotationBatches(browserAnnotationBatches),
        modelSupportsImage,
        skillPrompt: queuedSkillPrompt,
        selectedSkillIds: activeSkillIds.length > 0 ? [...activeSkillIds] : undefined,
        skillPlacements: skillPlacements?.length ? skillPlacements : undefined,
        activeSkillIds: queuedCapabilities.directSkillIds.length > 0
          ? queuedCapabilities.directSkillIds
          : undefined,
        runtimeSkillIds: queuedRuntimeSkillFilter,
        allowAutomaticSkillRouting: shouldAllowAutomaticSkillRouting(
          props.contextAgentId ?? currentAgentId,
          queuedCapabilities.runtimeSkillIds,
          activeKitIds,
          isPlanMode,
        ),
        kitIds: activeKitIds.length > 0 ? [...activeKitIds] : undefined,
        kitReferences: queuedCapabilities.kitReferences.length > 0
          ? queuedCapabilities.kitReferences
          : undefined,
        resolvedKitCapabilities: activeKitIds.length > 0
          ? queuedCapabilities.resolvedKitCapabilities
          : undefined,
        mediaSelection: queuedMediaSelection?.mode !== 'none' ? queuedMediaSelection : undefined,
        status: CoworkSteerStatus.Pending,
        createdAt: now,
        updatedAt: now,
      }));
      // 后续批次接在同一条队列项后面（2026-10-23）。协调器按 FIFO 投递，所以第 2 批
      // 会在这一条跑完之后自动发出（services/coworkQueuedFollowUpCoordinator.ts）。
      // 这里不带 selectedSkillIds / kitIds —— 投递成功时协调器会按它们重置用户界面上
      // 选着的技能/知识包，自动批次不该动用户的选择（同 buildPdfBatchFollowUpSteer）。
      if (pdfFollowUpBatches.length > 0 && isPlanMode) {
        // 与主链路同一口径：Plan 模式不自动续发（后续批次会撞上「等用户确认计划」），
        // 明确告诉用户本轮只读到哪一页，别让他以为整份都读了。
        showToast(
          i18nService.t('coworkPdfBatchPlanMode')
            .replace('{name}', pdfFollowUpBatches[0].fileName)
            .replace('{pages}', String(pdfBatchPlan.splitPageCount))
            .replace('{to}', String(pdfFollowUpBatches[0].pageFrom - 1)),
        );
      } else if (pdfFollowUpBatches.length > 0) {
        showToast(
          i18nService.t('coworkPdfSplitQueued')
            .replace('{name}', pdfFollowUpBatches[0].fileName)
            .replace('{pages}', String(pdfBatchPlan.splitPageCount))
            .replace('{batches}', String(pdfBatchPlan.maxBatchesInFile))
            .replace('{rest}', String(pdfFollowUpBatches.length)),
        );
        pdfFollowUpBatches.forEach((batch, index) => {
          dispatch(addPendingSteer(buildPdfBatchFollowUpSteer({
            batch,
            sessionId,
            steerId: `pdf-batch-${now}-${index}-${Math.random().toString(36).slice(2, 8)}`,
            skillPrompt: queuedSkillPrompt,
            activeSkillIds: queuedCapabilities.directSkillIds.length > 0
              ? queuedCapabilities.directSkillIds
              : undefined,
            runtimeSkillIds: queuedRuntimeSkillFilter,
            allowAutomaticSkillRouting: shouldAllowAutomaticSkillRouting(
              props.contextAgentId ?? currentAgentId,
              queuedCapabilities.runtimeSkillIds,
              activeKitIds,
              isPlanMode,
            ),
            modelSupportsImage,
            createdAt: now,
          })));
        });
        logCoworkSteer(
          'debug',
          `queued ${pdfFollowUpBatches.length} pdf batch follow-up(s) behind the queued input; `
          + `session=${sessionId}; pages=${pdfBatchPlan.splitPageCount}; `
          + `file=${pdfFollowUpBatches[0].fileName}.`,
        );
      }
      traceDraftChange('queue-followup-clear', draftKey, valueRef.current, '', { sessionId, isStreaming });
      setValue('');
      dispatch(setDraftPrompt({ sessionId: draftKey, draft: '' }));
      dispatch(clearDraftAttachments(draftKey));
      dispatch(clearDraftSelectedTextSnippets(draftKey));
      dispatch(clearDraftBrowserAnnotationBatches(draftKey));
      setImageVisionHint(false);
      return;
    }

    if (props.showFolderSelector && props.sessionId == null && props.contextAgentId === 'main'
      && !workingDirectory?.trim()) {
      setShowFolderRequiredWarning(true);
      if (warningTimerRef.current) clearTimeout(warningTimerRef.current);
      warningTimerRef.current = setTimeout(() => {
        setShowFolderRequiredWarning(false);
        warningTimerRef.current = null;
      }, 3000);
      return;
    }

    let submitValue = value;
    if (isVoiceRecording) {
      effectiveSubmitMethod = 'voice';
      const recognizedValue = await stopVoiceRecordingAndRecognize();
      if (recognizedValue === null) {
        return;
      }
      submitValue = recognizedValue;
    }

    const trimmedValue = submitValue.trim();
    if (goalInputActive && !trimmedValue) {
      return;
    }
    if (
      goalInputActive
      && goalInputMode === 'set'
      && goalInputBaselineRef.current !== null
      && trimmedValue === goalInputBaselineRef.current
    ) {
      console.debug('[CoworkGoal] goal edit submitted without changes; cancelling edit mode.');
      resetGoalInput(true);
      return;
    }
    const goalCommandCanRunWhileStreaming = goalInputActive && !!sessionId && !!onGoalCommand;
    const followUpCanQueueWhileStreaming = !!sessionId && !remoteManaged;
    if (isStreaming && !goalCommandCanRunWhileStreaming && !followUpCanQueueWhileStreaming) {
      showToast(i18nService.t('coworkSessionStillRunning'));
      return;
    }
    if ((!trimmedValue && attachments.length === 0 && browserAnnotationBatches.length === 0) || disabled || isPatchingModel) {
      return;
    }
    setShowFolderRequiredWarning(false);

    const exitsPlanModeForImplementation = isPlanMode
      && isPlanImplementationApproval(trimmedValue);
    const awaitingPlanConfirmation = planConfirmation?.state === PlanConfirmationState.Awaiting
      ? planConfirmation
      : null;
    const effectivePlanMode = isPlanMode && !goalInputActive && !exitsPlanModeForImplementation;
    const effectiveCollaborationMode = effectivePlanMode
      ? CoworkCollaborationMode.Plan
      : CoworkCollaborationMode.Default;

    const accessPrompt = resolveSubmitModelAccessPrompt();
    if (!effectiveModelIsAvailable && accessPrompt !== ModelAccessPromptKind.Login) {
      const message = `blocked submit because selected model is unavailable; refreshPending=${modelSelectionRefreshPending}; model=${effectiveSelectedModel?.id ?? 'none'}; provider=${effectiveSelectedModel?.providerKey ?? 'none'}`;
      console.debug(`[CoworkPromptInput] ${message}`);
      try {
        window.electron?.log?.fromRenderer?.('debug', 'CoworkPromptInput', message);
      } catch {
        // Diagnostics only.
      }
      showToast(i18nService.t(
        modelSelectionRefreshPending
          ? 'coworkModelRefreshing'
          : 'coworkModelSettingsRequired',
      ));
      return;
    }

    if (accessPrompt) {
      setModelAccessPrompt(accessPrompt);
      return;
    }

    if (submitRestrictedPlanModel) {
      // 2026-10-26：原来这条走「套餐模型 · 去购买」弹窗（跳网易门户定价页，用户报障
      // 原话「点去购买，去网易那了」）。购买引导已整条删除 —— 充值只有左下角一个出口。
      // 模型本身确实跑不通（服务端按账号下发 accessible=false），所以拦下这一轮并如实提示。
      logPromptModelSelection(
        'debug',
        `blocked submit because selected plan model is restricted; model=${effectiveSelectedModel?.id ?? 'none'}`,
      );
      showToast(i18nService.t('coworkErrorModelAccessDenied'));
      return;
    }

    if (goalInputActive && sessionId && onGoalCommand) {
      const goalCommand = `/goal ${goalInputMode} ${trimmedValue}`;
      console.debug(`[CoworkGoal] submitting goal command via goal IPC for session ${sessionId}.`);
      const accepted = await Promise.resolve(onGoalCommand(goalCommand)).then((result) => result !== false).catch((error) => {
        console.warn(`[CoworkGoal] failed to submit goal command for session ${sessionId}.`, error);
        return false;
      });
      if (!accepted) {
        return;
      }
      resetGoalInput(false);
      setValue('');
      dispatch(setDraftPrompt({ sessionId: draftKey, draft: '' }));
      setShowAddMenu(false);
      return;
    }

    // Get selected skill routing metadata, including skills from active kits.
    // OpenClaw loads SKILL.md files natively; do not inline full skill bodies here.
    const kitSkillIds = activeKitIds.flatMap(kitId => getInstalledKitSkillIds(installedKits[kitId]));
    const allSkillIds = [...new Set([...activeSkillIds, ...kitSkillIds])];
    const activeSkills = allSkillIds
      .map(skillKey => skills.find(skill => skill.skillKey === skillKey))
      .filter((s): s is Skill => s !== undefined);
    const kitPrompt = buildSelectedKitContextPrompt(activeKitIds, marketplaceKits, installedKits);
    const skillPrompt = effectivePlanMode
      ? buildPlanModeSystemPrompt()
      : [
        kitPrompt,
        buildSelectedSkillRoutingPrompt(activeSkills),
      ].filter(Boolean).join('\n\n') || undefined;
    if (effectivePlanMode) {
      logPromptModelSelection(
        'debug',
        `submitting prompt in plan mode for draft ${draftKey}; selected skill routing suppressed`
      );
    } else if (exitsPlanModeForImplementation) {
      logPromptModelSelection(
        'debug',
        `exiting plan mode for approved implementation in draft ${draftKey}`,
      );
    }

    const goalCommandPrompt = goalInputActive ? `/goal ${goalInputMode} ${trimmedValue}` : trimmedValue;
    const leadingWhitespaceLength = value.length - value.trimStart().length;
    const skillPlacements = goalInputActive
      ? undefined
      : inlineEditorRef.current?.getSkillPlacements().map(placement => ({
        ...placement,
        offset: Math.min(trimmedValue.length, Math.max(0, placement.offset - leadingWhitespaceLength)),
      }));
    // PDF 分批（2026-10-23）：多页 PDF 在这里拆成若干批，第 1 批随本轮发出，其余批次
    // 在提交成功后入队、每轮结束后自动续发（见 services/coworkPdfBatchQueue.ts）。
    // 拆批失败（批数超队伍容量）明确拒绝并提示，绝不静默只发前几页。
    //
    // 2026-10-29：切批前先补齐「模型不可读图时按路径落地的图片/PDF」—— 模型现在可
    // 读图了，这些附件要真的带上图内容再发（见 hydrateVisionAttachments）。
    const hydratedAttachments = await hydrateVisionAttachments(attachments);
    const pdfBatchResult = planPdfVisionBatches(hydratedAttachments);
    if (!pdfBatchResult.ok) {
      const { failure } = pdfBatchResult;
      showToast(
        i18nService.t('coworkPdfBatchTooMany')
          .replace('{name}', failure.fileName)
          .replace('{count}', String(failure.batchCount))
          .replace('{limit}', String(failure.limit)),
      );
      return;
    }
    const pdfBatchPlan = pdfBatchResult.plan;
    // Plan 模式下不续发（后续批次会撞上「等用户确认计划」那一步），所以也不写
    // 「后续会自动送到」那句 —— 只提示用户本轮读了多少页。
    const pdfBatchFollowUpEnabled = !effectivePlanMode;
    if (!pdfBatchFollowUpEnabled && pdfBatchPlan.followUpBatches.length > 0) {
      showToast(
        i18nService.t('coworkPdfBatchPlanMode')
          .replace('{name}', pdfBatchPlan.followUpBatches[0].fileName)
          .replace('{pages}', String(pdfBatchPlan.splitPageCount))
          .replace('{to}', String(pdfBatchPlan.followUpBatches[0].pageFrom - 1)),
      );
    }
    // 首批的说明写进本轮 prompt：不告诉模型「后面还有批次」，它会拿前 10 页当全文下结论。
    const pdfBatchNotice = pdfBatchFollowUpEnabled && pdfBatchPlan.followUpBatches.length > 0
      ? i18nService.t('coworkPdfBatchNotice')
        .replace('{name}', pdfBatchPlan.followUpBatches[0].fileName)
        .replace('{pages}', String(pdfBatchPlan.splitPageCount))
        .replace('{batches}', String(pdfBatchPlan.maxBatchesInFile))
        .replace('{to}', String(pdfBatchPlan.followUpBatches[0].pageFrom - 1))
      : '';
    const submitBasePrompt = pdfBatchNotice
      ? `${goalCommandPrompt}\n\n${pdfBatchNotice}`
      : goalCommandPrompt;
    const promptPayload = await preparePromptPayload({
      basePrompt: submitBasePrompt,
      attachments: pdfBatchPlan.primaryAttachments,
      selectedTextSnippets,
      submitMethod: effectiveSubmitMethod,
    });
    if (!promptPayload) {
      return;
    }

    const browserAnnotations = normalizeBrowserAnnotationBatches(browserAnnotationBatches);
    const annotationImages: CoworkImageAttachment[] = [];
    let transportImageIndex = promptPayload.imageAttachments?.length ?? 0;
    const preparedBrowserAnnotations: CoworkBrowserAnnotationMessageBatch[] = [];
    for (const batch of browserAnnotations) {
      const preparedAnnotations: CoworkBrowserAnnotationMessageBatch['annotations'] = [];
      for (const annotation of batch.annotations) {
        if (annotation.screenshot.status !== BrowserAnnotationScreenshotStatus.Ready) {
          preparedAnnotations.push(annotation);
          continue;
        }
        const asset = await window.electron?.artifact?.readBrowserAnnotationAsset({
          draftKey,
          batchId: batch.id,
          annotationId: annotation.id,
          assetId: annotation.screenshot.asset.assetId,
        });
        if (!asset?.success || !asset.dataUrl) {
          preparedAnnotations.push({
            ...annotation,
            screenshot: {
              status: BrowserAnnotationScreenshotStatus.Failed,
              reason: 'capture-failed' as const,
              failedAt: Date.now(),
            },
          });
          continue;
        }
        const separator = asset.dataUrl.indexOf(',');
        if (separator < 0) {
          preparedAnnotations.push(annotation);
          continue;
        }
        transportImageIndex += 1;
        annotationImages.push({
          name: `${i18nService.t('artifactBrowserAnnotationImageName')}-${transportImageIndex}.png`,
          mimeType: annotation.screenshot.asset.mimeType,
          base64Data: asset.dataUrl.slice(separator + 1),
          sizeBytes: asset.byteSize,
        });
        preparedAnnotations.push({
          ...annotation,
          screenshot: {
            ...annotation.screenshot,
            asset: {
              ...annotation.screenshot.asset,
              transportImageIndex,
            },
          },
        });
      }
      preparedBrowserAnnotations.push({ ...batch, annotations: preparedAnnotations });
    }

    // 乐观清空（2026-09-14 夜）：清空输入框不能等 IPC 往返——冷启动窗口里
    // 主进程 continue/start handler 会被引擎 boot 与模型 preflight 阻塞数秒
    // （实测 6.7s，main log "continue server model gate … Elapsed 6698ms"），
    // 期间会话状态已置 running、转圈已出现，输入框的字却挂着不动，看起来
    // 像没发出去。按下发送即清空；submit 被拒时把文本放回输入框，用户改完
    // 可直接重发。附件/选中文本/批注不乐观清空：失败时留在原处、成功后才
    // 摘——拒绝场景用户上下文完整，重发体验反而更好。
    const optimisticPromptText = promptPayload.finalPrompt;
    // 判「消息是否已进对话」必须一并看会话身份，不能只数 length：home 页首条消息提交后，
    // currentSession 会从临时会话换成正式会话（main log「replacing temp session temp-… with
    // started session …」），两次数 length 极易相等 —— 临时会话已经带着那条乐观消息、正式
    // 会话也正好一条 —— 判据失效就落进回填分支，表现是「发送成功了输入框却还有内容」
    // （2026-10-13 用户报，重发一次仍复现）。会话被替换本身就是提交已被接受的信号。
    const sessionBeforeSubmit = store.getState().cowork.currentSession;
    const messagesLengthBeforeSubmit = sessionBeforeSubmit?.messages?.length ?? 0;
    traceDraftChange('submit-optimistic-clear', draftKey, valueRef.current, '', { sessionId, isStreaming, pendingSteers: store.getState().cowork.pendingSteers?.[draftKey]?.length ?? 0 });
    setValue('');
    dispatch(setDraftPrompt({ sessionId: draftKey, draft: '' }));

    const result = await onSubmit(
      promptPayload.finalPrompt,
      skillPrompt,
      [...(promptPayload.imageAttachments ?? []), ...annotationImages],
      promptPayload.mediaReferences,
      promptPayload.selectedTextSnippets,
      preparedBrowserAnnotations,
      effectiveCollaborationMode,
      undefined,
      skillPlacements?.length ? skillPlacements : undefined,
    );
    if (result === false) {
      // 提交被拒时把文本放回输入框的老行为，只在"这条消息确实没进对话"时才做。
      // 引擎侧拒绝（模型门 allowed=false / turn 被中途停掉）时，消息已经乐观写进
      // 对话、用户看到"发出去了"，再回填就是同一句话在对话和输入框里各留一份 ——
      // 表现就是"发送成功了输入框却还有内容"（2026-09-24 用户报）。已进对话的
      // 一律保持清空；只有连对话都没进的（提交在到达引擎前就被拒）才还给用户，
      // 保住"白打的字不丢"。会话被替换（home 页 temp → 正式）同样算已进对话。
      const sessionNow = store.getState().cowork.currentSession;
      const messagesLengthNow = sessionNow?.messages?.length ?? 0;
      if (sessionNow?.id !== sessionBeforeSubmit?.id || messagesLengthNow > messagesLengthBeforeSubmit) {
        console.debug(
          `[CoworkPromptInput] submit rejected after the message landed in the conversation `
          + `(${messagesLengthBeforeSubmit} → ${messagesLengthNow} messages); keeping the input cleared.`,
        );
        return;
      }
      traceDraftChange('submit-rejected-restore', draftKey, valueRef.current, optimisticPromptText, { sessionId, isStreaming });
      setValue(optimisticPromptText);
      dispatch(setDraftPrompt({ sessionId: draftKey, draft: optimisticPromptText }));
      placeCaretAtEndAfterRestore();
      return;
    }
    if (goalInputActive && sessionId) {
      const optimisticGoal = applyOptimisticGoalCommand(promptPayload.finalPrompt, goal, sessionId);
      if (optimisticGoal !== undefined) {
        console.debug(`[CoworkGoal] applying optimistic goal after submit for session ${sessionId}.`);
        dispatch(updateSessionGoal({ sessionId, goal: optimisticGoal }));
      }
    }

    // 后续批次的排队（2026-10-23）。投递不需要新机制：既有的 queued follow-up 协调器
    // 会在每轮 completed 之后自动从队首取一条发出去（services/coworkQueuedFollowUpCoordinator.ts，
    // 触发点见 services/cowork.ts 的 onStreamComplete 与 status→completed）。
    // 入队必须在提交成功之后 —— 首批被拒（模型门、网关拒绝）时排队续发会跑在错误的上下文里。
    if (pdfBatchFollowUpEnabled && pdfBatchPlan.followUpBatches.length > 0) {
      const followUpBatches = pdfBatchPlan.followUpBatches;
      showToast(
        i18nService.t('coworkPdfSplitQueued')
          .replace('{name}', followUpBatches[0].fileName)
          .replace('{pages}', String(pdfBatchPlan.splitPageCount))
          .replace('{batches}', String(pdfBatchPlan.maxBatchesInFile))
          .replace('{rest}', String(followUpBatches.length)),
      );
      // 技能上下文与「排队跟进」那条路同源：这一批和首批看到同一套能力。
      // 不带 selectedSkillIds / kitIds —— 协调器投递成功后会按它们重置用户选择的技能，
      // 自动批次不该动用户界面上选着的东西（见 buildPdfBatchFollowUpSteer 的注释）。
      const batchSkillContext = (() => {
        const capabilitySelection = buildCoworkCapabilitySelection(
          activeSkillIds,
          activeKitIds,
          skills,
          installedKits,
          marketplaceKits,
        );
        const kitSkillIds = activeKitIds.flatMap(kitId => getInstalledKitSkillIds(installedKits[kitId]));
        const batchSkillIds = [...new Set([...activeSkillIds, ...kitSkillIds])];
        const batchSkills = batchSkillIds
          .map(skillKey => skills.find(skill => skill.skillKey === skillKey))
          .filter((skill): skill is Skill => skill !== undefined);
        return {
          skillPrompt: [
            buildSelectedKitContextPrompt(activeKitIds, marketplaceKits, installedKits),
            buildSelectedSkillRoutingPrompt(batchSkills),
          ].filter(Boolean).join('\n\n') || undefined,
          activeSkillIds: capabilitySelection.directSkillIds.length > 0
            ? capabilitySelection.directSkillIds
            : undefined,
          runtimeSkillIds: resolveCoworkRuntimeSkillFilter(
            props.contextAgentId ?? currentAgentId,
            capabilitySelection.runtimeSkillIds,
            isPlanMode,
          ),
          allowAutomaticSkillRouting: shouldAllowAutomaticSkillRouting(
            props.contextAgentId ?? currentAgentId,
            capabilitySelection.runtimeSkillIds,
            activeKitIds,
            isPlanMode,
          ),
        };
      })();
      void (async () => {
        // 会话 id 必须先稳定：home 页首条消息提交后 currentSession 会从 temp-* 换成
        // 正式会话，而队列按 sessionId 键控 —— 用 temp id 入队会永远等不到投递。
        const targetSessionId = await resolvePdfBatchSessionId({
          getState: store.getState,
          subscribe: store.subscribe,
          knownSessionId: sessionId ?? sessionBeforeSubmit?.id ?? null,
        });
        if (!targetSessionId) {
          logCoworkSteer(
            'warn',
            `pdf batch follow-ups could not be queued because no stable session id appeared; `
            + `batches=${followUpBatches.length}.`,
          );
          showToast(i18nService.t('coworkPdfBatchQueueFailed'));
          return;
        }
        const queuedCount = store.getState().cowork.pendingSteers[targetSessionId]?.length ?? 0;
        if (queuedCount + followUpBatches.length > COWORK_STEER_QUEUE_LIMIT) {
          // addPendingSteer 队列满时是静默 return 的，所以容量必须自己先算 ——
          // 否则用户以为还有后续批次，实际被丢掉一半。
          logCoworkSteer(
            'warn',
            `pdf batch follow-ups exceed the steer queue; session=${targetSessionId}; `
            + `queued=${queuedCount}; batches=${followUpBatches.length}; `
            + `limit=${COWORK_STEER_QUEUE_LIMIT}.`,
          );
          showToast(
            i18nService.t('coworkPdfBatchQueueFull')
              .replace('{count}', String(queuedCount))
              .replace('{batches}', String(followUpBatches.length)),
          );
          return;
        }
        const queuedAt = Date.now();
        followUpBatches.forEach((batch, index) => {
          dispatch(addPendingSteer(buildPdfBatchFollowUpSteer({
            batch,
            sessionId: targetSessionId,
            steerId: `pdf-batch-${queuedAt}-${index}-${Math.random().toString(36).slice(2, 8)}`,
            skillPrompt: batchSkillContext.skillPrompt,
            activeSkillIds: batchSkillContext.activeSkillIds,
            runtimeSkillIds: batchSkillContext.runtimeSkillIds,
            allowAutomaticSkillRouting: batchSkillContext.allowAutomaticSkillRouting,
            modelSupportsImage,
            createdAt: queuedAt,
          })));
        });
        logCoworkSteer(
          'debug',
          `queued ${followUpBatches.length} pdf batch follow-up(s); session=${targetSessionId}; `
          + `pages=${pdfBatchPlan.splitPageCount}; file=${followUpBatches[0].fileName}.`,
        );
      })();
    }
    if (awaitingPlanConfirmation) {
      dispatch(setPlanConfirmationHandled({
        sessionId: draftKey,
        messageId: awaitingPlanConfirmation.messageId,
      }));
      logPromptModelSelection(
        'debug',
        exitsPlanModeForImplementation
          ? `direct input confirmed proposed plan ${awaitingPlanConfirmation.messageId} for draft ${draftKey}`
          : `direct input adjusted proposed plan ${awaitingPlanConfirmation.messageId} for draft ${draftKey}`,
      );
    }
    if (exitsPlanModeForImplementation) {
      dispatch(setDraftCollaborationMode({ draftKey, mode: CoworkCollaborationMode.Default }));
    }
    setValue('');
    dispatch(setDraftPrompt({ sessionId: draftKey, draft: '' }));
    dispatch(clearDraftAttachments(draftKey));
    dispatch(clearDraftSelectedTextSnippets(draftKey));
    dispatch(clearDraftBrowserAnnotationBatches(draftKey));
    setImageVisionHint(false);
    resetGoalInput(false);
}, [value, steerInputActive, steerValue, isVoiceRecording, stopVoiceRecordingAndRecognize, goalInputActive, goalInputMode, resetGoalInput, isStreaming, canSteer, remoteManaged, disabled, isPatchingModel, onSubmit, onGoalCommand, activeSkillIds, skills, activeKitIds, marketplaceKits, installedKits, attachments, browserAnnotationBatches, workingDirectory, dispatch, draftKey, selectedTextSnippets, pendingSteers.length, resolveSubmitModelAccessPrompt, isPlanMode, planConfirmation, goal, sessionId, preparePromptPayload, hydrateVisionAttachments, modelSupportsImage, queuedMediaSelection, effectiveModelIsAvailable, modelSelectionRefreshPending, effectiveSelectedModel?.id, effectiveSelectedModel?.providerKey, currentAgentId, props.contextAgentId, props.sessionId, props.showFolderSelector, placeCaretAtEndAfterRestore, submitRestrictedPlanModel]);
  handleSubmitRef.current = handleSubmit;
  useImageEditSubmission({
    sessionId,
    onSubmit,
    isStreaming,
    modelSupportsImage,
    blocked: disabled || isPatchingModel || remoteManaged || isVoiceRecording
      || modelSelectionRefreshPending || !effectiveModelIsAvailable || !isLoggedIn,
    ownerAccountKey: authOwnerAccountKey,
    accountGeneration: authAccountGeneration,
    mediaSelection: queuedMediaSelection,
    queueLimit: COWORK_STEER_QUEUE_LIMIT,
  });

  const handleSelectSkill = useCallback((skill: Skill) => {
    const willSelect = !activeSkillIds.includes(skill.skillKey);
    setExplicitlySelectedSkillIds(currentIds => (
      willSelect
        ? [...new Set([...currentIds, skill.skillKey])]
        : currentIds.filter(skillId => skillId !== skill.skillKey)
    ));
    dispatch(toggleActiveSkill(skill.skillKey));
    // 2026-11-25 拍板：弹窗勾选不再写回数字分身的持久配置。原先非 main 员工
    // 勾一下就 updateAgent(skillIds)，把「这一轮想用一下」误当成「这个员工以后
    // 都要用」——用户在分身对话里勾了技能，新建对话就把旧勾选当默认技能带
    // 出来，正是 2026-11-25 报的「技能被带入新对话」。分身的持久技能只在
    // 「我的员工」设置里配；弹窗勾选 = 当前会话一次性值，与首页手选同口径。
    // 定时任务会话技能恒为空的口径不变（见 draftIsScheduledTaskSession 注释）。
  }, [activeSkillIds, dispatch]);

  const handleRemoveVisibleSkill = useCallback((skillId: string) => {
    setExplicitlySelectedSkillIds(currentIds => currentIds.filter(id => id !== skillId));
    dispatch(setActiveSkillIds(activeSkillIds.filter(id => id !== skillId)));
  }, [activeSkillIds, dispatch]);

  const handleManageSkills = useCallback(() => {
    setShowAddMenu(false);
    setShowSkillsPopover(false);
    if (onManageSkills) {
      onManageSkills();
    }
  }, [onManageSkills]);

  const handleSelectKit = useCallback((kitId: string) => {
    dispatch(toggleActiveKit(kitId));
  }, [dispatch]);

  const handleManageKits = useCallback(() => {
    if (onManageKits) {
      onManageKits();
    }
  }, [onManageKits]);

  const handleSelectAgent = useCallback((agentId: string) => {
    if (!agentId || agentId === currentAgentId) {
      setShowAgentMenu(false);
      return;
    }
    // 切换数字员工时清空输入框内容
    setValue('');
    dispatch(setDraftPrompt({ sessionId: draftKey, draft: '' }));
    dispatch(clearDraftAttachments(draftKey));
    dispatch(clearDraftSelectedTextSnippets(draftKey));
    setImageVisionHint(false);
    agentService.switchAgent(agentId);
    // 切换后 session 会被清空，draftKey 变为 '__home__'，同时清空 home 草稿防止恢复
    dispatch(setDraftPrompt({ sessionId: '__home__', draft: '' }));
    dispatch(clearDraftAttachments('__home__'));
    dispatch(clearDraftSelectedTextSnippets('__home__'));
    setShowAgentMenu(false);
  }, [currentAgentId, dispatch, draftKey]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const isComposing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;

    if (event.key === 'Backspace' && !isComposing) {
      const textarea = event.currentTarget;
      const cursorPos = textarea.selectionStart;
      if (cursorPos === 0 && textarea.selectionEnd === 0 && visibleActiveSkillIds.length > 0) {
        event.preventDefault();
        const skillId = visibleActiveSkillIds[visibleActiveSkillIds.length - 1];
        setExplicitlySelectedSkillIds(currentIds => currentIds.filter(id => id !== skillId));
        dispatch(toggleActiveSkill(skillId));
        return;
      }
      if (cursorPos === textarea.selectionEnd && cursorPos > 0) {
        const textBefore = value.slice(0, cursorPos);
        const mentionMatch = textBefore.match(/@(图片|视频|音频)\d+ ?$/);
        if (mentionMatch) {
          event.preventDefault();
          const tokenStart = cursorPos - mentionMatch[0].length;
          const newValue = value.slice(0, tokenStart) + value.slice(cursorPos);
          setValue(newValue);
          requestAnimationFrame(() => {
            textarea.setSelectionRange(tokenStart, tokenStart);
          });
          return;
        }
      }
    }

    if (event.key !== 'Enter' || isComposing) return;

    // Use synced state (kept up-to-date via config-updated event) so that
    // changes made in the Settings panel are reflected immediately without
    // requiring a configService read at event time.
    const sendKey = currentSendShortcut;

    let isSendCombo = false;
    switch (sendKey) {
      case '':
        isSendCombo = false;
        break;
      case 'Enter':
        isSendCombo = !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
        break;
      case 'Shift+Enter':
        isSendCombo = event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
        break;
      case 'Ctrl+Enter':
        isSendCombo = isMacPlatform
          ? event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
          : event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
        break;
      case 'Alt+Enter':
        isSendCombo = event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
        break;
      default:
        // Unknown config value �?fall back to bare Enter so the user can always send
        isSendCombo = !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
        break;
    }

    const goalCommandCanRunWhileStreaming = goalInputActive && !!sessionId && !!onGoalCommand;
    const followUpCanQueueWhileStreaming = !!sessionId && !remoteManaged;
    if (isSendCombo && isStreaming && !goalCommandCanRunWhileStreaming && !followUpCanQueueWhileStreaming) {
      event.preventDefault();
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkSessionStillRunning'),
      }));
    } else if (isSendCombo && !disabled && !isPatchingModel) {
      event.preventDefault();
      handleSubmit('keyboard');
    } else if (isSendCombo) {
      // 发送组合键但提交被门挡住（模型不可用/正在切模型 patch 中/输入被锁）：只吞掉
      // 这次回车，**绝不能落到下面的插换行分支**（2026-09-24 用户报：模型报错时在
      // 输入框按回车重试，光标跑到文字最前面）。原因：往光标处 execCommand 插一个
      // '\n' 会改掉编辑器的真实文本，触发一次值回写 → 大输入框（contentEditable）
      // 走 rebuild(replaceChildren) 重建 DOM → selection 失效、caret 落回内容起点；
      // 而末尾换行肉眼几乎看不见，所以症状只剩「光标乱跑」。被挡的时候本来就该什么都不做。
      event.preventDefault();
    } else {
      // Any non-send Enter combo inserts a newline.
      // Shift+Enter inserts newline natively; for other combos use execCommand.
      if (!event.shiftKey) {
        event.preventDefault();
        document.execCommand('insertText', false, '\n');
      }
    }
  };

  const handleStopClick = () => {
    if (onStop) {
      void Promise.resolve(onStop()).catch((error) => {
        logCoworkSteer('error', 'failed to stop active turn from prompt stop button.', error);
      });
    }
  };

  const handleToggleSteerInput = useCallback(() => {
    if (!sessionId || disabled || voiceInputLocksEditing) return;
    const nextActive = !steerInputActive;
    if (nextActive) {
      if (goalInputActive) {
        resetGoalInput(true);
      }
      setShowAddMenu(false);
      setShowSkillsPopover(false);
      const nextSteerValue = steerDraft || value;
      setSteerValue(nextSteerValue);
      if (!steerDraft && value) {
        dispatch(setSteerDraft({ sessionId, draft: nextSteerValue }));
        setValue('');
        dispatch(setDraftPrompt({ sessionId: draftKey, draft: '' }));
      }
      dispatch(setDraftCollaborationMode({ draftKey, mode: CoworkCollaborationMode.Default }));
    }
    console.debug(
      `[CoworkSteer] ${nextActive ? 'opened' : 'closed'} steer input for session ${sessionId}.`,
    );
    setSteerInputActive(nextActive);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [
    disabled,
    dispatch,
    draftKey,
    goalInputActive,
    resetGoalInput,
    sessionId,
    steerDraft,
    steerInputActive,
    value,
    voiceInputLocksEditing,
  ]);

  const containerClass = isLarge
    ? useHomeContextLayout
      ? 'relative rounded-2xl'
      : largePromptSurfaceClass
    : 'relative flex items-end gap-2 p-3 rounded-xl border border-border bg-surface';

  const textareaClass = isCompact
    ? `w-full resize-none bg-transparent px-4 pb-1.5 text-sm leading-[var(--lobster-leading-sm)] text-foreground placeholder:dark:text-foregroundSecondary/60 placeholder:text-secondary/60 focus:outline-none min-h-[${minHeight}px] max-h-[${maxHeight}px] ${hasAttachments || hasActiveContext ? 'pt-1.5' : 'pt-2'}`
    : isLarge
    ? `w-full resize-none bg-transparent px-4 pb-2 text-foreground placeholder:dark:text-foregroundSecondary/60 placeholder:text-secondary/60 focus:outline-none min-h-[${minHeight}px] max-h-[${maxHeight}px] ${
      useUnifiedLargeInputControls
        ? `${hasAttachments ? 'pt-1.5' : hasActiveNonSkillContext ? 'pt-2' : 'pt-3'} overflow-y-auto text-sm leading-[var(--lobster-leading-prompt)]`
        : `${hasAttachments ? 'pt-1.5' : hasActiveContext ? 'pt-2' : 'pt-2.5'} text-[length:var(--lobster-text-promptLarge)] leading-[var(--lobster-leading-promptLarge)]`
    }`
    : 'flex-1 resize-none bg-transparent text-foreground placeholder:placeholder:text-secondary focus:outline-none text-sm leading-relaxed min-h-[24px] max-h-[200px]';

  const truncatePath = (path: string, maxLength: number = ContextLabelMaxLength.DefaultFolder): string => {
    if (!path) return i18nService.t('noFolderSelected');
    const folderName = getCompactFolderName(path) || i18nService.t('noFolderSelected');
    return truncateDisplayText(folderName, maxLength);
  };

  const handleFolderSelect = (path: string) => {
    if (onWorkingDirectoryChange) {
      onWorkingDirectoryChange(path);
    }
  };

  const handleFolderSelectButton = (isOpen: boolean) => {
    const path = workingDirectory.trim();
    if (!path) {
      // 尚未选择工作目录（新会话/未开始对话）：点击打开文件夹选择弹窗
      setShowFolderMenu(!isOpen);
      return;
    }
    // 已对话过的上下文：点击直接打开当前文件夹
    setShowFolderMenu(false);
    void window.electron.shell.openPath(path).then(result => {
      if (!result?.success) {
        console.error('[CoworkPromptInput] failed to open folder:', result?.error);
      }
    }).catch(error => {
      console.error('[CoworkPromptInput] failed to open folder:', error);
    });
  };

  const addAttachment = useCallback((filePath: string, options?: { isImage?: boolean; isDirectory?: boolean; dataUrl?: string; dataUrls?: string[] }) => {
    if (!filePath) return;
    dispatch(addDraftAttachment({
      draftKey,
      attachment: {
        path: filePath,
        name: getFileNameFromPath(filePath),
        isImage: options?.isImage,
        isDirectory: options?.isDirectory,
        dataUrl: options?.dataUrl,
        // 多页 PDF：逐页图片挂在同一个附件上（附件身份是 path，不能拆成多张卡片）。
        dataUrls: options?.dataUrls,
      },
    }));
    // 天问知识库自动入库 hook（能力二）：文件添加时提交入云前本地审计，
    // 不再直接上传天问（开发方案 §16.2）。失败静默。
    if (!options?.isImage && !options?.isDirectory) {
      const electronAPI = window.electron;
      electronAPI?.knowledgeAudit?.submit?.(filePath).catch(() => {
        // 静默失败：用户未绑定或网络错误不影响正常使用
        });
    }
  }, [dispatch, draftKey]);

  // ── 大文件占位上传（2026-11-26）──────────────────────────────────────────
  // 添加大文件后「读 dataUrl / 渲 PDF 页」要跑数秒到数十秒，期间输入框先落一张占位
  // 灰卡 + 底部进度条（AttachmentCard 认 uploadProgress），否则用户以为没传上。
  // 进度两层：真实进度（PDF 页 done/total、FileReader loaded/total）优先；拿不到事件
  // 的阶段（readFileAsDataUrl IPC、saveInlineFile 的 base64 传输）由 ticker 伪进度兜
  // 底，渐近 0.9、绝不满格 —— 完成瞬间占位删除、原 addAttachment 落正式卡（去重与
  // knowledgeAudit 副作用原封不动），不存在「卡在 99%」。
  // 剪贴板文件没有 nativePath：占位用 `staging:` 伪 path 贯穿，完成时删占位换正式卡
  // （key 变化重挂一次，形态近似无感）。
  interface PendingUploadEntry {
    real: number | null;
    fake: number;
    timer: ReturnType<typeof setInterval> | null;
  }
  const pendingUploadsRef = useRef(new Map<string, PendingUploadEntry>());

  useEffect(() => () => {
    // 卸载即清：draftAttachments 本就随会话走，ticker 不清会往新会话里 dispatch。
    for (const entry of pendingUploadsRef.current.values()) {
      if (entry.timer) clearInterval(entry.timer);
    }
    pendingUploadsRef.current.clear();
  }, []);

  const reportAttachmentProgress = useCallback((path: string, progress: number) => {
    const entry = pendingUploadsRef.current.get(path);
    if (!entry) {
      console.warn('[AttachmentUpload] reportAttachmentProgress skipped: no pending entry', { path, progress });
      return;
    }
    entry.real = Math.max(entry.real ?? 0, progress);
    const shown = Math.max(entry.fake, entry.real);
    console.debug('[AttachmentUpload] real progress', { path, real: entry.real, fake: entry.fake, shown });
    dispatch(updateDraftAttachmentProgress({ draftKey: draftKeyRef.current, path, progress: shown }));
  }, [dispatch]);

  const beginAttachmentPlaceholder = useCallback((path: string, name: string) => {
    // 该 path 已有就绪附件（重复拖同一文件）：不占位 —— 后续 addDraftAttachment 同样
    // 丢弃，与旧行为一致，也不把已有正式卡降级回占位。
    const alreadyReady = (store.getState().cowork.draftAttachments[draftKeyRef.current] ?? [])
      .some(a => a.path === path && typeof a.uploadProgress !== 'number');
    console.debug('[AttachmentUpload] begin placeholder', {
      path,
      name,
      draftKey: draftKeyRef.current,
      alreadyReady,
    });
    if (alreadyReady) return;
    dispatch(upsertDraftAttachment({
      draftKey: draftKeyRef.current,
      attachment: { path, name, uploadProgress: 0 },
    }));
    const entry: PendingUploadEntry = { real: null, fake: 0, timer: null };
    entry.timer = setInterval(() => {
      entry.fake = Math.min(0.9, entry.fake + (0.9 - entry.fake) * 0.18);
      const shown = Math.max(entry.fake, entry.real ?? 0);
      console.debug('[AttachmentUpload] tick', { path, fake: entry.fake, real: entry.real, shown });
      dispatch(updateDraftAttachmentProgress({
        draftKey: draftKeyRef.current,
        path,
        progress: shown,
      }));
    }, 400);
    pendingUploadsRef.current.set(path, entry);
  }, [dispatch]);

  /** 占位收尾：删占位卡（含失败放弃）；ticker 一并停。 */
  const discardAttachmentPlaceholder = useCallback((path: string) => {
    const entry = pendingUploadsRef.current.get(path);
    if (entry?.timer) clearInterval(entry.timer);
    pendingUploadsRef.current.delete(path);
    const current = store.getState().cowork.draftAttachments[draftKeyRef.current];
    const inStore = current?.some(a => a.path === path) ?? false;
    console.debug('[AttachmentUpload] discard placeholder', { path, inStore });
    if (!inStore) return;
    dispatch(setDraftAttachments({
      draftKey: draftKeyRef.current,
      attachments: current.filter(a => a.path !== path),
    }));
  }, [dispatch]);

  /**
   * 纯视觉占位动画（2026-11-26 拍板 B）：非图片大文件「添加」本身是瞬时的（只把
   * 路径记进草稿，零读取零传输），但产品要求 >4MB 的文件落卡前先灰卡 + 进度条
   * 走一圈再变身，给用户「正在接收」的确认感。**底下没有真实操作在跑** —— 进度
   * 线性走满 800ms（封顶 0.97，不到 1 免得「卡在 99%」的错觉）后由调用方 discard
   * 占位、落正式卡。4MB 以下直接落卡，不闪一帧动画。
   * entry 也进 pendingUploadsRef：卸载/切会话时 timer 要被清掉。
   */
  const stageVisualFileProgress = useCallback((path: string, name: string): Promise<void> => {
    const startedAt = Date.now();
    return new Promise(resolve => {
      console.debug('[AttachmentUpload] visual placeholder begin', { path, name });
      dispatch(upsertDraftAttachment({
        draftKey: draftKeyRef.current,
        attachment: { path, name, uploadProgress: 0 },
      }));
      const entry: PendingUploadEntry = { real: null, fake: 1, timer: null };
      entry.timer = setInterval(() => {
        const elapsed = Date.now() - startedAt;
        const progress = Math.min(0.97, elapsed / ATTACHMENT_VISUAL_PROGRESS_DURATION_MS);
        dispatch(updateDraftAttachmentProgress({ draftKey: draftKeyRef.current, path, progress }));
        if (elapsed >= ATTACHMENT_VISUAL_PROGRESS_DURATION_MS) {
          if (entry.timer) clearInterval(entry.timer);
          pendingUploadsRef.current.delete(path);
          console.debug('[AttachmentUpload] visual placeholder done', { path, elapsed });
          resolve();
        }
      }, 80);
      pendingUploadsRef.current.set(path, entry);
    });
  }, [dispatch]);

  /** 非图片大文件（>4MB）：视觉占位动画后落正式卡。小文件直接落（现状）。 */
  const addNativeFileWithVisualProgress = useCallback(async (path: string, name: string, sizeBytes: number) => {
    if (!(sizeBytes > ATTACHMENT_VISUAL_PROGRESS_MIN_BYTES)) {
      addAttachment(path);
      return;
    }
    await stageVisualFileProgress(path, name);
    // 动画期间用户可能删了草稿/清了卡：discard 内部会查 store，删不存在的占位是 no-op。
    discardAttachmentPlaceholder(path);
    addAttachment(path);
  }, [addAttachment, discardAttachmentPlaceholder, stageVisualFileProgress]);

  const addImageAttachmentFromDataUrl = useCallback((name: string, dataUrl: string) => {
    // Use the dataUrl as the unique key (no file path for inline images)
    const pseudoPath = `inline:${name}:${Date.now()}`;
    dispatch(addDraftAttachment({
      draftKey,
      attachment: {
        path: pseudoPath,
        name,
        isImage: true,
        dataUrl,
      },
    }));
  }, [dispatch, draftKey]);

  const fileToDataUrl = useCallback((file: File, onProgress?: (fraction: number) => void): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      // FileReader 是唯一有真实进度事件的慢操作（剪贴板大图）：占位卡进度条走它。
      if (onProgress) {
        reader.onprogress = event => {
          if (event.lengthComputable && event.total > 0) {
            onProgress(event.loaded / event.total);
          }
        };
      }
      reader.onload = () => {
        const result = reader.result;
        if (typeof result !== 'string') {
          reject(new Error('Failed to read file'));
          return;
        }
        resolve(result);
      };
      reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'));
      reader.readAsDataURL(file);
    });
  }, []);

  const fileToBase64 = useCallback((file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result;
        if (typeof result !== 'string') {
          reject(new Error('Failed to read file'));
          return;
        }
        const commaIndex = result.indexOf(',');
        resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : result);
      };
      reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'));
      reader.readAsDataURL(file);
    });
  }, []);

  const getNativeFilePath = useCallback((file: File): string | null => {
    const bridgePath = window.electron.dialog.getPathForFile?.(file);
    if (typeof bridgePath === 'string' && bridgePath.trim()) {
      return bridgePath;
    }
    const maybePath = (file as File & { path?: string }).path;
    if (typeof maybePath === 'string' && maybePath.trim()) {
      return maybePath;
    }
    try {
      const filePath = window.electron.dialog.getPathForFile?.(file);
      if (typeof filePath === 'string' && filePath.trim()) {
        return filePath;
      }
    } catch (error) {
      console.warn('[CoworkPromptInput] getPathForFile failed:', error);
    }
    return null;
  }, []);

  const statNativePath = useCallback(async (filePath: string): Promise<{ isFile: boolean; isDirectory: boolean } | null> => {
    try {
      const result = await window.electron.dialog.statFile(filePath);
      if (!result.success) {
        console.debug('[CoworkPromptInput] stat dropped/pasted path returned unsuccessful result:', {
          path: filePath,
          error: result.error,
        });
        return null;
      }
      return {
        isFile: result.isFile === true,
        isDirectory: result.isDirectory === true,
      };
    } catch (error) {
      console.warn('[CoworkPromptInput] failed to stat dropped/pasted path:', error);
      return null;
    }
  }, []);

  const saveInlineFile = useCallback(async (file: File): Promise<string | null> => {
    try {
      if (file.size > INLINE_ATTACHMENT_MAX_BYTES) {
        const limit = `${Math.floor(INLINE_ATTACHMENT_MAX_BYTES / (1024 * 1024))}MB`;
        showToast(i18nService.t('coworkInlineAttachmentTooLarge').replace('{limit}', limit));
        return null;
      }
      const dataBase64 = await fileToBase64(file);
      if (!dataBase64) {
        return null;
      }
      const result = await window.electron.dialog.saveInlineFile({
        dataBase64,
        fileName: file.name,
        mimeType: file.type,
        cwd: workingDirectory,
      });
      if (result.success && result.path) {
        return result.path;
      }
      return null;
    } catch (error) {
      const errorName = error instanceof DOMException ? error.name : '';
      if (errorName === 'NotFoundError') {
        console.debug('[CoworkPromptInput] skipped inline file save because the source was unavailable to FileReader:', {
          name: file.name,
          type: file.type,
          size: file.size,
        });
      } else {
        console.error('Failed to save inline file:', error);
      }
      return null;
    }
  }, [fileToBase64, workingDirectory]);

  const handleIncomingFiles = useCallback(async (fileList: FileList | File[], source: 'drop' | 'paste' | 'picker' | 'unknown' = 'unknown') => {
    if (disabled || voiceInputLocksEditing) {
      return;
    }
    const files = Array.from(fileList ?? []);
    if (files.length === 0) return;

    // 非图片大文件的视觉占位动画收集到循环后并行跑（占位卡全部立刻出现）。
    const visualProgressFiles: Array<{ path: string; name: string; size: number }> = [];

    let hasImageWithoutVision = false;
    for (const file of files) {
      const nativePath = getNativeFilePath(file);
      const nativeStat = nativePath ? await statNativePath(nativePath) : null;

      if (nativePath && nativeStat?.isDirectory) {
        console.debug('[CoworkPromptInput] handleIncomingFiles: directory attachment added', {
          source,
          path: nativePath,
          name: file.name,
        });
        addAttachment(nativePath, { isDirectory: true });
        continue;
      }

      // Check if this is an image file and model supports images
      // PDF 也算「能走视觉通道的附件」——见 pdfVisionRender.ts 顶部注释。
      const fileIsPdf = nativePath
        ? isPdfFilePath(nativePath)
        : file.type === 'application/pdf';
      const fileIsImage = fileIsPdf || (nativePath
        ? isImagePath(nativePath)
        : isImageMimeType(file.type));

      console.log('[CoworkPromptInput] handleIncomingFiles: processing file', {
        name: file.name,
        type: file.type,
        size: file.size,
        nativePath,
        fileIsImage,
        modelSupportsImage,
        effectiveModelId: effectiveSelectedModel?.id ?? null,
        effectiveModelSupportsImage: effectiveSelectedModel?.supportsImage ?? null,
      });

      if (fileIsImage) {
        if (modelSupportsImage) {
          if (nativePath) {
            // PDF 单独一条：渲染全部页（见 pdfVisionRender.ts 顶部注释），一页一张图。
            // 闸门触发或渲染失败时函数内部已经弹过提示，这里直接跳过、不落附件 ——
            // 绝不退化成「只带前几页」或「当普通文件附上」。
            if (fileIsPdf) {
              // 大 PDF 渲染可达数十秒：先占位（灰卡+进度条），渲完换正式卡。
              beginAttachmentPlaceholder(nativePath, file.name);
              const pdfDataUrls = await readPdfAsImageDataUrls(nativePath, file.name, (done, total) => {
                if (total > 0) reportAttachmentProgress(nativePath, done / total);
              });
              if (pdfDataUrls && pdfDataUrls.length > 0) {
                console.log('[CoworkPromptInput] handleIncomingFiles: pdf vision pages ready', {
                  nativePath,
                  pageCount: pdfDataUrls.length,
                });
                discardAttachmentPlaceholder(nativePath);
                addAttachment(nativePath, { isImage: true, dataUrls: pdfDataUrls });
              } else {
                discardAttachmentPlaceholder(nativePath);
              }
              continue;
            }
            try {
              beginAttachmentPlaceholder(nativePath, file.name);
              const result = await window.electron.dialog.readFileAsDataUrl(nativePath);
              if (result.success && result.dataUrl) {
                console.log('[CoworkPromptInput] handleIncomingFiles: native image read OK', { nativePath, dataUrlLength: result.dataUrl.length });
                discardAttachmentPlaceholder(nativePath);
                addAttachment(nativePath, { isImage: true, dataUrl: result.dataUrl });
                continue;
              }
              console.warn('[CoworkPromptInput] handleIncomingFiles: readFileAsDataUrl returned falsy', { nativePath, success: result.success });
            } catch (error) {
              console.error('Failed to read image as data URL:', error);
            }
            // Fallback: add as regular file attachment
            console.warn('[CoworkPromptInput] handleIncomingFiles: native image fallback to path-only (no dataUrl)', { nativePath });
            discardAttachmentPlaceholder(nativePath);
            addAttachment(nativePath);
          } else {
            // No native path (clipboard/drag from browser):
            // 1. Read as dataUrl for preview + base64 vision
            // 2. Save to disk so the agent can access the file in later turns
            //
            // 剪贴板里的 PDF 例外：它没有 nativePath，但必须先落盘再按路径渲染 ——
            // 原始字节的 data URL 既不能当图片给卡片预览（<img> 加载不出），也不能
            // 当 image 送模型（mimeType 会是 application/pdf）。
            if (fileIsPdf) {
              // 剪贴板文件无 nativePath：占位用 staging 伪 path，落盘后才换正式卡。
              const stagingPath = `staging:${file.name}:${Date.now()}`;
              beginAttachmentPlaceholder(stagingPath, file.name);
              const stagedPdfPath = await saveInlineFile(file);
              if (!stagedPdfPath) {
                showToast(i18nService.t('coworkPdfRenderFailed').replace('{name}', file.name));
                discardAttachmentPlaceholder(stagingPath);
                continue;
              }
              const pdfDataUrls = await readPdfAsImageDataUrls(stagedPdfPath, file.name, (done, total) => {
                if (total > 0) reportAttachmentProgress(stagingPath, done / total);
              });
              if (pdfDataUrls && pdfDataUrls.length > 0) {
                console.log('[CoworkPromptInput] handleIncomingFiles: clipboard pdf vision pages ready', {
                  stagedPdfPath,
                  pageCount: pdfDataUrls.length,
                });
                discardAttachmentPlaceholder(stagingPath);
                addAttachment(stagedPdfPath, { isImage: true, dataUrls: pdfDataUrls });
              } else {
                discardAttachmentPlaceholder(stagingPath);
              }
              continue;
            }

            const stagingPath = `staging:${file.name}:${Date.now()}`;
            beginAttachmentPlaceholder(stagingPath, file.name);

            let dataUrl: string | null = null;
            try {
              dataUrl = await fileToDataUrl(file, fraction => reportAttachmentProgress(stagingPath, fraction));
              console.log('[CoworkPromptInput] handleIncomingFiles: clipboard fileToDataUrl OK', { dataUrlLength: dataUrl?.length ?? 0 });
            } catch (error) {
              console.error('[CoworkPromptInput] handleIncomingFiles: clipboard fileToDataUrl FAILED:', error);
            }

            const stagedPath = await saveInlineFile(file);
            console.log('[CoworkPromptInput] handleIncomingFiles: clipboard saveInlineFile result', { stagedPath, hasDataUrl: !!dataUrl });

            if (stagedPath) {
              discardAttachmentPlaceholder(stagingPath);
              addAttachment(stagedPath, {
                isImage: true,
                dataUrl: dataUrl ?? undefined,
              });
            } else if (dataUrl) {
              console.warn('Clipboard image saved only in memory (disk save failed)');
              discardAttachmentPlaceholder(stagingPath);
              addImageAttachmentFromDataUrl(file.name, dataUrl);
            } else {
              console.error('Failed to process clipboard image: both dataUrl and disk save failed');
              discardAttachmentPlaceholder(stagingPath);
            }
          }
          continue;
        }
        // Model doesn't support image input �?add as file path and show hint
        console.warn('[CoworkPromptInput] handleIncomingFiles: image skipped vision path because modelSupportsImage=false', {
          fileName: file.name,
          effectiveModelId: effectiveSelectedModel?.id ?? null,
          effectiveModelSupportsImage: effectiveSelectedModel?.supportsImage ?? null,
        });
        hasImageWithoutVision = true;
      }

      // Non-image file or model doesn't support images: use original flow
      if (nativePath) {
        console.debug('[AttachmentUpload] native file via visual progress', {
          path: nativePath,
          size: file.size,
          fileIsImage,
          modelSupportsImage,
          reason: fileIsImage ? 'model does not support images' : 'non-image file',
        });
        // 拍板 B：>4MB 走纯视觉占位动画（见 stageVisualFileProgress 注释）。多文件
        // 并行（循环后 Promise.all）：串行会让第 N 张占位卡等 800ms×N 才出现。
        visualProgressFiles.push({ path: nativePath, name: file.name, size: file.size });
        continue;
      }

      const stagingPath = `staging:${file.name}:${Date.now()}`;
      beginAttachmentPlaceholder(stagingPath, file.name);
      const stagedPath = await saveInlineFile(file);
      discardAttachmentPlaceholder(stagingPath);
      if (stagedPath) {
        addAttachment(stagedPath);
      }
    }
    if (visualProgressFiles.length > 0) {
      await Promise.all(visualProgressFiles.map(file => addNativeFileWithVisualProgress(file.path, file.name, file.size)));
    }
    if (hasImageWithoutVision) {
      setImageVisionHint(true);
    }
  }, [addAttachment, addImageAttachmentFromDataUrl, addNativeFileWithVisualProgress, beginAttachmentPlaceholder, discardAttachmentPlaceholder, disabled, effectiveSelectedModel, fileToDataUrl, getNativeFilePath, modelSupportsImage, reportAttachmentProgress, saveInlineFile, statNativePath, voiceInputLocksEditing]);

  const handleAddFile = useCallback(async () => {
    if (isAddingFile || disabled || voiceInputLocksEditing) {
      return;
    }
    setShowAddMenu(false);
    setIsAddingFile(true);
    try {
      const result = await window.electron.dialog.selectFiles({
        title: i18nService.t('coworkAddFile'),
      });
      if (!result.success || result.paths.length === 0) {
        return;
      }
      let hasImageWithoutVision = false;
      // 非图片大文件的视觉占位动画收集到循环后并行跑（占位卡全部立刻出现）。
      const visualProgressFiles: Array<{ path: string; name: string; size: number }> = [];
      for (const filePath of result.paths) {
        // PDF 同 handleIncomingFiles：渲染全部页走视觉通道（见 pdfVisionRender.ts 顶部注释）。
        const filePathIsPdf = isPdfFilePath(filePath);
        if (filePathIsPdf || isImagePath(filePath)) {
          if (modelSupportsImage) {
            if (filePathIsPdf) {
              // 失败的提示与拒绝都在 readPdfAsImageDataUrls 里，这里不落附件。
              // 大 PDF 渲染可达数十秒：先占位（灰卡+进度条），渲完换正式卡。
              beginAttachmentPlaceholder(filePath, getFileNameFromPath(filePath));
              const pdfDataUrls = await readPdfAsImageDataUrls(
                filePath,
                getFileNameFromPath(filePath),
                (done, total) => {
                  if (total > 0) reportAttachmentProgress(filePath, done / total);
                },
              );
              if (pdfDataUrls && pdfDataUrls.length > 0) {
                console.debug('[CoworkPromptInput] handleAddFile: pdf vision pages ready', {
                  pageCount: pdfDataUrls.length,
                });
                discardAttachmentPlaceholder(filePath);
                addAttachment(filePath, { isImage: true, dataUrls: pdfDataUrls });
              } else {
                discardAttachmentPlaceholder(filePath);
              }
              continue;
            }
            try {
              beginAttachmentPlaceholder(filePath, getFileNameFromPath(filePath));
              const readResult = await window.electron.dialog.readFileAsDataUrl(filePath);
              if (readResult.success && readResult.dataUrl) {
                console.debug('[CoworkPromptInput] handleAddFile: image read OK', {
                  dataUrlLength: readResult.dataUrl.length,
                });
                discardAttachmentPlaceholder(filePath);
                addAttachment(filePath, { isImage: true, dataUrl: readResult.dataUrl });
                continue;
              }
              console.warn('[CoworkPromptInput] handleAddFile: readFileAsDataUrl returned falsy');
            } catch (error) {
              console.error('Failed to read image as data URL:', error);
            }
          } else {
            console.warn('[CoworkPromptInput] handleAddFile: image skipped vision path because modelSupportsImage=false', {
              effectiveModelId: effectiveSelectedModel?.id ?? null,
            });
            hasImageWithoutVision = true;
          }
        }
        // 旧占位（图片读取失败 fallback 时开着）先收：小文件路径不走动画，占位
        // 留在 store 会一直挡发送闸。视觉动画的 upsert 会覆盖同 path，无需再处理。
        discardAttachmentPlaceholder(filePath);
        visualProgressFiles.push({ path: filePath, name: getFileNameFromPath(filePath), size: 0 });
      }
      if (visualProgressFiles.length > 0) {
        await Promise.all(visualProgressFiles.map(async file => {
          // 拍板 B：>4MB 走视觉占位动画。selectFiles 只给路径，size 走 statFile。
          try {
            const stat = await window.electron.dialog.statFile(file.path);
            if (stat.success) file.size = stat.size ?? 0;
          } catch (error) {
            console.warn('[CoworkPromptInput] handleAddFile: statFile failed, skip visual progress', error);
          }
          await addNativeFileWithVisualProgress(file.path, file.name, file.size);
        }));
      }
      if (hasImageWithoutVision) {
        setImageVisionHint(true);
      }
    } catch (error) {
      console.error('Failed to select file:', error);
    } finally {
      setIsAddingFile(false);
    }
  }, [addAttachment, addNativeFileWithVisualProgress, beginAttachmentPlaceholder, discardAttachmentPlaceholder, effectiveSelectedModel, isAddingFile, disabled, modelSupportsImage, reportAttachmentProgress, voiceInputLocksEditing]);

  const handleOpenAddMenu = useCallback(() => {
    setShowSkillsPopover(false);
    setShowAddMenu(true);
  }, []);

  const handleOpenSkillsPopover = useCallback(() => {
    if (skillSubmenuCloseTimerRef.current) {
      clearTimeout(skillSubmenuCloseTimerRef.current);
      skillSubmenuCloseTimerRef.current = null;
    }
    // 技能是加号菜单内的子菜单：保持主菜单开启，右侧展开技能列表
    setShowAddMenu(true);
    setShowSkillsPopover(true);
  }, []);

  const handleCloseSkillsPopover = useCallback(() => {
    if (skillSubmenuCloseTimerRef.current) {
      clearTimeout(skillSubmenuCloseTimerRef.current);
      skillSubmenuCloseTimerRef.current = null;
    }
    setShowSkillsPopover(false);
  }, []);

  // 独立"技能"按钮（技能未收进"＋"菜单时）：只开关技能弹层，不拉起"＋"菜单
  const handleTogglePoolSkills = useCallback(() => {
    if (skillSubmenuCloseTimerRef.current) {
      clearTimeout(skillSubmenuCloseTimerRef.current);
      skillSubmenuCloseTimerRef.current = null;
    }
    setShowSkillsPopover(prev => !prev);
  }, []);

  const cancelCloseSkillsPopover = useCallback(() => {
    if (skillSubmenuCloseTimerRef.current) {
      clearTimeout(skillSubmenuCloseTimerRef.current);
      skillSubmenuCloseTimerRef.current = null;
    }
  }, []);

  const scheduleCloseSkillsPopover = useCallback(() => {
    if (skillSubmenuCloseTimerRef.current) {
      clearTimeout(skillSubmenuCloseTimerRef.current);
    }
    skillSubmenuCloseTimerRef.current = setTimeout(() => {
      // 与"＋"菜单相同：定时器触发时指针仍停在"技能"菜单项或"＋"菜单上就不关，
      // 避免子菜单/mb-2 空隙处的"关了又开"闪烁。
      const buttonEl = skillMenuItemRef.current;
      const menuEl = addMenuRef.current;
      if (buttonEl?.matches(':hover') || menuEl?.matches(':hover')) {
        skillSubmenuCloseTimerRef.current = null;
        return;
      }
      const activeElement = document.activeElement;
      if (activeElement && addMenuRef.current?.contains(activeElement)) {
        skillSubmenuCloseTimerRef.current = null;
        return;
      }
      setShowSkillsPopover(false);
      skillSubmenuCloseTimerRef.current = null;
    }, 120);
  }, []);

  const handleToggleAddMenu = useCallback(() => {
    if (showAddMenuRef.current) {
      setShowSkillsPopover(false);
      setShowAddMenu(false);
      return;
    }
    handleOpenAddMenu();
  }, [handleOpenAddMenu]);

  const handleSkillSubmenuEnter = useCallback(() => {
    cancelCloseSkillsPopover();
  }, [cancelCloseSkillsPopover]);

  const handleSkillSubmenuLeave = useCallback(() => {
    scheduleCloseSkillsPopover();
  }, [scheduleCloseSkillsPopover]);

  const handleTogglePlanMode = useCallback(() => {
    const nextMode = isPlanMode ? CoworkCollaborationMode.Default : CoworkCollaborationMode.Plan;
    handleCloseSkillsPopover();
    logPromptModelSelection('debug', `plan mode ${nextMode === CoworkCollaborationMode.Plan ? 'enabled' : 'disabled'} for draft ${draftKey}`);
    if (nextMode === CoworkCollaborationMode.Plan && goalInputActive) {
      logPromptModelSelection('debug', `goal input mode disabled because plan mode was enabled for draft ${draftKey}`);
      resetGoalInput(true);
    }
    dispatch(setDraftCollaborationMode({
      draftKey,
      mode: nextMode,
    }));
    if (nextMode === CoworkCollaborationMode.Default && planConfirmation?.state === PlanConfirmationState.Awaiting) {
      dispatch(setPlanConfirmationHandled({
        sessionId: draftKey,
        messageId: planConfirmation.messageId,
      }));
    }
    }, [dispatch, draftKey, goalInputActive, handleCloseSkillsPopover, isPlanMode, planConfirmation?.messageId, planConfirmation?.state, resetGoalInput]);

  const handleEnableGoalInput = useCallback((mode: GoalInputMode = 'start', initialValue?: string) => {
    if (disabled || voiceInputLocksEditing || !onGoalCommand) return;
    handleCloseSkillsPopover();
    goalInputReturnDraftRef.current = value;
    goalInputBaselineRef.current = mode === 'set' && initialValue !== undefined
      ? initialValue.trim()
      : null;
    if (isPlanMode) {
      logPromptModelSelection('debug', `plan mode disabled because goal input mode was enabled for draft ${draftKey}`);
      dispatch(setDraftCollaborationMode({
        draftKey,
        mode: CoworkCollaborationMode.Default,
      }));
      if (planConfirmation?.state === PlanConfirmationState.Awaiting) {
        dispatch(setPlanConfirmationHandled({
          sessionId: draftKey,
          messageId: planConfirmation.messageId,
        }));
      }
      }
    setGoalInputMode(mode);
    setGoalInputActive(true);
    if (initialValue !== undefined) {
      setValue(initialValue);
      dispatch(setDraftPrompt({ sessionId: draftKey, draft: initialValue }));
      placeCaretAtEndAfterRestore();
    }
    requestAnimationFrame(() => {
      inlineEditorRef.current?.focus();
      textareaRef.current?.focus();
    });
  }, [
    disabled,
    dispatch,
    draftKey,
    handleCloseSkillsPopover,
    isPlanMode,
    onGoalCommand,
    planConfirmation?.messageId,
    planConfirmation?.state,
    placeCaretAtEndAfterRestore,
    value,
    voiceInputLocksEditing,
  ]);

  const handleToggleGoalMode = useCallback(() => {
    if (goalInputActive) {
      resetGoalInput(true);
      return;
    }
    handleEnableGoalInput('start');
  }, [goalInputActive, handleEnableGoalInput, resetGoalInput]);

  const handleOpenGoalEditModal = useCallback((initialValue: string) => {
    if (disabled || voiceInputLocksEditing || !onGoalCommand) return;
    handleCloseSkillsPopover();
    setShowAddMenu(false);
    setGoalEditDraft(initialValue);
    setGoalEditModalOpen(true);
    console.debug('[CoworkGoal] opening goal edit modal.');
    requestAnimationFrame(() => {
      goalEditTextareaRef.current?.focus();
      goalEditTextareaRef.current?.select();
    });
  }, [disabled, handleCloseSkillsPopover, onGoalCommand, voiceInputLocksEditing]);

  const handleCloseGoalEditModal = useCallback(() => {
    if (goalEditSaving) return;
    setGoalEditModalOpen(false);
    setGoalEditDraft('');
    console.debug('[CoworkGoal] closing goal edit modal.');
  }, [goalEditSaving]);

  const handleSubmitGoalEditModal = useCallback(async () => {
    if (!goal || !sessionId || !onGoalCommand || goalEditSaving) return;
    const trimmedValue = goalEditDraft.trim();
    if (!trimmedValue) return;
    if (trimmedValue === goal.objective.trim()) {
      handleCloseGoalEditModal();
      return;
    }
    setGoalEditSaving(true);
    console.debug(`[CoworkGoal] submitting goal edit modal for session ${sessionId}.`);
    try {
      const accepted = await Promise.resolve(onGoalCommand(`/goal set ${trimmedValue}`))
        .then((result) => result !== false);
      if (!accepted) {
        console.warn(`[CoworkGoal] goal edit modal command was rejected for session ${sessionId}.`);
        return;
      }
      setGoalEditModalOpen(false);
      setGoalEditDraft('');
    } catch (error) {
      console.warn(`[CoworkGoal] failed to submit goal edit modal for session ${sessionId}.`, error);
    } finally {
      setGoalEditSaving(false);
    }
  }, [goal, goalEditDraft, goalEditSaving, handleCloseGoalEditModal, onGoalCommand, sessionId]);

  const handleGoalCommandClick = useCallback((command: string) => {
    if (disabled || voiceInputLocksEditing || !onGoalCommand) return;
    const goalAction = command.split(/\s+/, 2)[1] ?? 'unknown';
    console.debug(`[CoworkGoal] prompt goal status action=${goalAction}`);
    void Promise.resolve(onGoalCommand(command)).then((result) => {
      if (result === false) return;
      if (!sessionId) return;
      const optimisticGoal = applyOptimisticGoalCommand(command, goal, sessionId);
      if (optimisticGoal !== undefined) {
        console.debug(`[CoworkGoal] applying optimistic goal action=${goalAction} for session ${sessionId}.`);
        dispatch(updateSessionGoal({ sessionId, goal: optimisticGoal }));
      }
    }).catch((error) => {
      console.warn(`[CoworkGoal] prompt goal status action=${goalAction} failed.`, error);
    });
  }, [disabled, dispatch, goal, onGoalCommand, sessionId, voiceInputLocksEditing]);

  const handleDisablePlanMode = useCallback((event?: React.MouseEvent) => {
    event?.stopPropagation();
    if (!isPlanMode) return;
    logPromptModelSelection('debug', `plan mode disabled from active badge for draft ${draftKey}`);
    dispatch(setDraftCollaborationMode({
      draftKey,
      mode: CoworkCollaborationMode.Default,
    }));
    if (planConfirmation?.state === PlanConfirmationState.Awaiting) {
      dispatch(setPlanConfirmationHandled({
        sessionId: draftKey,
        messageId: planConfirmation.messageId,
      }));
    }
  }, [dispatch, draftKey, isPlanMode, planConfirmation?.messageId, planConfirmation?.state]);

  const handleRemoveAttachment = useCallback((path: string) => {
    dispatch(setDraftAttachments({
      draftKey,
      attachments: attachments.filter((attachment) => attachment.path !== path),
    }));
  }, [attachments, dispatch, draftKey]);

  const hasFileTransfer = (dataTransfer: DataTransfer | null): boolean => {
    if (!dataTransfer) return false;
    if (dataTransfer.files.length > 0) return true;
    return Array.from(dataTransfer.types).includes('Files');
  };

  const handleDragEnter = (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current += 1;
    if (!disabled && !voiceInputLocksEditing) {
      setIsDraggingFiles(true);
    }
  };

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = disabled || voiceInputLocksEditing ? 'none' : 'copy';
  };

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    if (disabled || voiceInputLocksEditing) return;
    void handleIncomingFiles(event.dataTransfer.files, 'drop');
  };

  const handlePaste = useCallback((event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (disabled || voiceInputLocksEditing) return;
    const files = getClipboardAttachmentFiles(event.clipboardData);
    if (files.length > 0) {
      event.preventDefault();
      void handleIncomingFiles(files, 'paste');
      return;
    }
    if (steerInputActive || goalInputActive) return;
    const pastedText = event.clipboardData.getData('text/plain');
    if (!shouldPasteAsTextCard(pastedText)) return;
    event.preventDefault();
    const attachment = createPastedTextAttachment(pastedText);
    dispatch(addDraftAttachment({ draftKey, attachment }));
  }, [
    disabled,
    dispatch,
    draftKey,
    goalInputActive,
    handleIncomingFiles,
    steerInputActive,
    voiceInputLocksEditing,
  ]);

  const handleInsertPastedTextAsText = useCallback((path: string) => {
    const attachment = attachments.find(item => item.path === path);
    if (!attachment || !isPastedTextAttachment(attachment)) return;
    const textarea = textareaRef.current;
    const selectionStart = textarea?.selectionStart ?? value.length;
    const selectionEnd = textarea?.selectionEnd ?? value.length;
    const nextValue = `${value.slice(0, selectionStart)}${attachment.pastedText}${value.slice(selectionEnd)}`;
    const caret = selectionStart + attachment.pastedText.length;
    setValue(nextValue);
    dispatch(setDraftAttachments({
      draftKey,
      attachments: attachments.filter(item => item.path !== path),
    }));
    requestAnimationFrame(() => {
      const nextTextarea = textareaRef.current;
      if (!nextTextarea) return;
      nextTextarea.focus();
      nextTextarea.setSelectionRange(caret, caret);
    });
  }, [attachments, dispatch, draftKey, value]);

  // canSubmit 已下移到「定时任务模型是否可用」的判定之后 —— 它现在要读那个判据，
  // 而判据依赖 scheduledTask，定义在下面。

  // 手选模式下模型不可用（这个 ref 不在服务端模型列表里解析不出来）→ 正在跑的任务
  // 立刻停。提交时的拦截由 canSubmit 管（定义见下方定时任务模型判定之后）；这里补的
  // 是「任务已经跑起来之后，模型才被判成不可用」那条路 —— 不能让它带着一个失效模型
  // 继续往下跑完。只管手选（非 auto）：auto 态模型不可用是换下一个模型，不是停。
  // 2026-09-22 用户反复要求：非 auto 下模型报错/不可用，任务当场停止。
  const stopForInvalidModelRef = useRef(onStop);
  stopForInvalidModelRef.current = onStop;
  const invalidModelRef = sessionModelOverride || agentDefaultModelRef;
  useEffect(() => {
    if (!manualModelMode || !agentModelIsInvalid || !isStreaming || !sessionId) return;
    logPromptModelSelection(
      'warn',
      `manual model ref for session ${sessionId} became unavailable while the task was running; stopping the turn.`,
    );
    // 停之前先落一条可见的模型错误：被停掉的任务必须留下原因 —— 输入框上方的
    // warning 条（resolveActiveCoworkError 从会话尾部倒扫 isError 消息）和对话流
    // 都靠这条消息呈现（2026-09-22 用户要求：停止时上面要出 warning 组件、结果
    // 下面要展示模型报错）。
    dispatch(addMessage({
      sessionId,
      message: {
        id: `model-unavailable-${Date.now()}`,
        type: 'system',
        content: i18nService.t('agentModelInvalidHint'),
        timestamp: Date.now(),
        metadata: {
          // 走的还是 model not allowed 那条分类，文案与模型选择器的提示一致。
          error: `model not allowed: ${invalidModelRef}`,
          isError: true,
        },
      },
    }));
    stopForInvalidModelRef.current?.();
  }, [agentDefaultModelRef, agentModelIsInvalid, dispatch, invalidModelRef, isStreaming, manualModelMode, sessionId]);
  const showNewUserWelcomeLockOverlay = showNewUserWelcomeLoginOverlay && !isLoggedIn;
  const enhancedContainerClass = isDraggingFiles
    ? `${containerClass} ring-2 ring-primary/50 border-primary/60`
    : containerClass;

  const [currentSendShortcut, setCurrentSendShortcut] = useState(
    () => configService.getConfig().shortcuts?.sendMessage ?? 'Enter'
  );
  const sendButtonTitle = `${i18nService.t('sendMessage')} (${getSendShortcutLabel(currentSendShortcut)})`;
  const stopButtonLabel = i18nService.t('stop');
  const goalCommandCanRunWhileStreaming = goalInputActive && !!sessionId && !!onGoalCommand;
  const followUpCanQueueWhileStreaming = !!sessionId && !remoteManaged;
  const streamingSubmitCanRun = goalCommandCanRunWhileStreaming || followUpCanQueueWhileStreaming;
  const currentAgentForDisplay: AgentSelectorOption = currentAgent ?? {
    id: currentAgentId,
    name: currentAgentId,
    icon: '',
    enabled: true,
  };
  const enabledAgentOptions = agents.filter((agent) => agent.enabled || agent.id === currentAgentId);
  const agentOptions = enabledAgentOptions.some((agent) => agent.id === currentAgentForDisplay.id)
    ? enabledAgentOptions
    : [currentAgentForDisplay, ...enabledAgentOptions];
  const currentAgentName = getAgentDisplayName(currentAgentForDisplay);
  const homeContextAgentName = truncateDisplayText(currentAgentName, ContextLabelMaxLength.Agent);
  const readOnlyContextAgentId = contextAgentId?.trim() || currentAgentId;
  const readOnlyContextAgent = agents.find((agent) => agent.id === readOnlyContextAgentId);
  const readOnlyContextAgentForDisplay: AgentSelectorOption = readOnlyContextAgent ?? {
    id: readOnlyContextAgentId,
    name: readOnlyContextAgentId,
    icon: '',
    enabled: true,
  };
  const readOnlyContextAgentName = getAgentDisplayName(readOnlyContextAgentForDisplay);
  const readOnlyContextAgentLabel = truncateDisplayText(readOnlyContextAgentName, ContextLabelMaxLength.Agent);
  const useLargeToolbarCompactLayout = isLargeToolbarCompact;
  const largeToolbarGapClass = useLargeToolbarCompactLayout ? 'gap-1.5' : '';
  const largeToolbarControlGapClass = useLargeToolbarCompactLayout ? 'gap-1' : 'gap-2';
  const largeModelTriggerMaxWidth = (modelTriggerIsTight && showFolderSelector) ? tightModelMaxWidth : undefined;

  // Sync when config is updated elsewhere (e.g. Settings panel)
  useEffect(() => {
    const syncFromConfig = () => {
      const latest = configService.getConfig().shortcuts?.sendMessage ?? 'Enter';
      setCurrentSendShortcut(latest);
    };
    window.addEventListener(ConfigServiceEvent.Updated, syncFromConfig);
    return () => window.removeEventListener(ConfigServiceEvent.Updated, syncFromConfig);
  }, []);

  /**
   * 把「用户给这个数字员工定的档位」写回 `agents.model`（2026-10-26 之四，用户口径）。
   *
   * **`agents.model` 从现在起就是这个员工最后一次的档位记忆**：
   * - 非空且能在当前清单里解析出来 = 手选 → 点它进新对话就显示并执行这个模型；
   * - 空 = 这个员工跟随 auto → 引擎侧兜底链（`override → session.modelOverride →
   *   agent 默认 → 平台默认`，见 main.ts 的 resolveCoworkRunModelRef）落到平台默认，
   *   复杂度路由照常升降档。
   *
   * 用户在**任何地方**切模型都记账：「新建对话」里切、在某个已有会话里切、关掉 auto
   * 时钉回某个模型，都算他给这个员工定了档（用户原话：「如果她切换了模型，auto非auto
   * 要更新数字员工这块对应的模型，如果她设置的是auto，那么数字员工也要更新」）。
   *
   * ⚠️ **主 agent 一律不写**（口径①）：它的 model 是 auto 的意图分类基线，写它等于
   * 污染之后所有 auto 会话 —— 2026-10-09 之三 那次报障的原形状（用户原话：「我刚才
   * 普通的对话，为啥影响到了我的 auto 模式的意图分类？」）。非主 agent 的 model 没有
   * 这层含义，它就是这个员工自己的档位。
   *
   * 同步调用、不 await：这是用户意图的记账，失败只落日志（界面态由 redux 立即更新，
   * 胶囊不等落库）。落库会触发一次 `agent-updated` 配置同步（hot-update，不重启
   * gateway），连点模型时可能连发几次 —— 与原先 `agentModelIsInvalid` 那处修补路径
   * 同一个代价。
   */
  const persistAgentModelChoice = (modelRef: string): void => {
    const ref = modelRef.trim();
    if (!ref || !currentAgent || isPrimaryAgent) return;
    if ((currentAgent.model ?? '').trim() === ref) return;
    logPromptModelSelection('debug', `[AgentModelChoice] persist agent ${currentAgent.id} model ${ref}`);
    void agentService.updateAgent(currentAgent.id, { model: ref }).then((updated) => {
      if (!updated) {
        logPromptModelSelection('warn', `[AgentModelChoice] persisting agent ${currentAgent.id} model ${ref} returned no agent`);
      }
    }).catch((error) => {
      logPromptModelSelection('warn', `[AgentModelChoice] persisting agent ${currentAgent.id} model ${ref} failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  };

  /**
   * 拨到 auto = 这个员工以后跟随 auto → **清空** `agents.model`（空就是 auto，
   * 见 persistAgentModelChoice）。主 agent 不动（它的 model 是 auto 基线，
   * 由 restoreAutoModelMode 的 ② 分支向服务端默认对齐）。
   *
   * 只由**用户点开关**那条路径调用；系统自愈（`restoreAutoModelMode({background:true})`）
   * 绝不能走它 —— 自愈是"上游把基线模型下架了"这类修复，不该顺手改掉用户的档位。
   */
  const clearAgentModelChoice = (): void => {
    if (!currentAgent || isPrimaryAgent) return;
    if (!(currentAgent.model ?? '').trim()) return;
    logPromptModelSelection('debug', `[AgentModelChoice] clear agent ${currentAgent.id} model → auto`);
    void agentService.updateAgent(currentAgent.id, { model: '' }).then((updated) => {
      if (!updated) {
        logPromptModelSelection('warn', `[AgentModelChoice] clearing agent ${currentAgent.id} model returned no agent`);
      }
    }).catch((error) => {
      logPromptModelSelection('warn', `[AgentModelChoice] clearing agent ${currentAgent.id} model failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  };

  // 手选 → auto：UI 全局复位（跨上下文的手选保持态一并退出），模型实际切回
  // auto 基线：① 会话真有 override → patchSession model:null 清掉；② agent
  // 默认被首页手选改写过 → 恢复成服务端默认文本模型（isDefault，即引擎侧
  // resolveDirectModel 的 primary，auto 每轮"简单用默认/复杂升旗舰"的基线）。
  // 引擎 sessions.patch 的 model 字段 null = 官方清空语义（schema 与 label/
  // color 同模式），空字符串会被 NonEmptyString 拒收，勿传 ''。
  // background = auto heal 的系统自愈路径：**不锁输入**。模型列表更新会先闩锁
  // 引擎配置十余秒（[ConfigSyncGate] hard-restart latch，reason=server-models-updated，
  // 2026-09-22 实测 heldMs≈21s），patch 被 held 期间 isPatchingModel 一直为 true，
  // 表现就是"后台改完模型列表，发送按钮灰十几秒、内容提交不了"。自愈是系统行为，
  // 不该挡住用户用其他模型继续对话：auto 轮的模型由引擎路由，不依赖这次落库。
  const restoreAutoModelMode = async (options?: { background?: boolean }): Promise<void> => {
    const isBackgroundHeal = options?.background === true;
    // 只翻显示态，不写「用户意图」：这条路径既被用户手点开关调用（那一笔已由
    // handleToggleAutoModelMode 落下），也被系统自愈调用（account generation
    // 变化 / 模型失效触发的 background 路径）。自愈写进去就会**把 auto 固化到那个
    // 会话的记录上**，把用户的手选静默降掉（记录不再是最高权威后 override 还能
    // 反过来救，但自愈同时会清 override，所以这一笔仍必须避开）—— 见
    // setManualModelMode 注释。
    setManualModelMode(false, { persist: false });
    // ② agent 默认模型恢复到服务端默认（仅当被手选改写过）。
    //
    // ⚠️ **只对主 agent**（2026-10-26 之四）：非主 agent 的 model 是它自己的档位记忆
    // （非空 = 用户选的、空 = auto），"恢复到服务端基线"等于替用户改档位 —— 拨到 auto
    // 时该走 clearAgentModelChoice 清空，不是对齐基线。主 agent 的 model 才是 auto 的
    // 意图分类基线，必须钉在服务端默认上（它会被 auto 自己的 pre-run failover 改脏）。
    if (isPrimaryAgent && currentAgent && agentDefaultModelRef) {
      const autoBaseline = resolveAutoBaselineModel(availableModels);
      if (autoBaseline && !isSameModelRef(agentDefaultModelRef, toOpenClawModelRef(autoBaseline))) {
        logPromptModelSelection(
          'debug',
          `restoring agent ${currentAgent.id} default model to auto baseline ${toOpenClawModelRef(autoBaseline)}; was=${agentDefaultModelRef}`,
        );
        try {
          const updated = await agentService.updateAgent(currentAgent.id, {
            model: toOpenClawModelRef(autoBaseline),
          });
          if (updated) {
            dispatch(setSelectedModel({ agentId: currentAgent.id, model: autoBaseline }));
            if (currentAgentId === 'main' || currentAgent.isDefault === true) {
              dispatch(setDefaultSelectedModel(autoBaseline));
            }
          } else {
            logPromptModelSelection('warn', `restoring agent ${currentAgent.id} auto baseline returned no agent`);
          }
        } catch (error) {
          logPromptModelSelection('warn', `restoring agent ${currentAgent.id} auto baseline failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
    // ① 会话 override 清空。
    if (!sessionId) return;
    const previousModelOverride = currentSession?.id === sessionId
      ? currentSession.modelOverride
      : '';
    // 数据层本来就是 auto（仅 UI 瞬态回位），无需落库。
    if (!previousModelOverride) return;
    // 清掉之前先把"用户在这个对话里选过哪个模型"存档 —— 下面那一笔 patchSession
    // 是不可逆的（引擎侧 auto 就该是空的），不留档的话用户随后关掉 auto 就再也
    // 拿不回自己选的模型，只能显示 agent 的 auto 基线。
    rememberSessionManualModel(sessionId, previousModelOverride);
    // temp- 会话尚未落库（首条消息发出之前），patchSession 必然失败并把 override
    // 回滚成原值——2026-09-21 实测「auto 态下重试永远失败」就是这么来的。
    // 这类会话只需清内存态，落库要等它拿到真实 id 之后。
    if (sessionId.startsWith('temp-')) {
      logPromptModelSelection(
        'debug',
        `switching temp session ${sessionId} back to auto (in-memory only, no patch); was=${previousModelOverride}`,
      );
      dispatch(updateCurrentSessionModelOverride({ sessionId, modelOverride: '' }));
      return;
    }
    const requestId = modelPatchRequestIdRef.current + 1;
    modelPatchRequestIdRef.current = requestId;
    if (!isBackgroundHeal) setIsPatchingModel(true);
    logPromptModelSelection(
      'debug',
      `switching session ${sessionId} back to auto (clearing model override); was=${previousModelOverride || 'auto'}`,
    );
    dispatch(updateCurrentSessionModelOverride({ sessionId, modelOverride: '' }));
    try {
      const patchedSession = await coworkService.patchSession(sessionId, { model: null });
      if (requestId !== modelPatchRequestIdRef.current) return;
      if (!patchedSession) {
        dispatch(updateCurrentSessionModelOverride({
          sessionId,
          modelOverride: previousModelOverride,
        }));
        logPromptModelSelection('warn', `auto switch for session ${sessionId} returned no session`);
        // 后台自愈失败不提示：用户没点过任何东西，弹「模型切换失败」无从理解；
        // 那种情况自有「模型不可用」那条常驻提示兜底。成功一律上报，好把之前
        // 用户手动切换失败留下的提示收掉。
        if (!isBackgroundHeal) onModelSwitchResult?.('failed');
        return;
      }
      onModelSwitchResult?.('succeeded');
      void coworkService.refreshContextUsage(sessionId, { notifyCompaction: false });
    } catch (error) {
      if (requestId === modelPatchRequestIdRef.current) {
        dispatch(updateCurrentSessionModelOverride({
          sessionId,
          modelOverride: previousModelOverride,
        }));
        logPromptModelSelection('warn', `auto switch for session ${sessionId} failed: ${error instanceof Error ? error.message : String(error)}`);
        if (!isBackgroundHeal) onModelSwitchResult?.('failed');
      }
    } finally {
      if (!isBackgroundHeal && requestId === modelPatchRequestIdRef.current) {
        setIsPatchingModel(false);
      }
    }
  };

  // auto 态下的模型自愈：上游把基线模型下架后，agent 默认模型与会话 override
  // 会变成解析不到的旧引用（0921 实测：qwen3.6-flash 下架，服务端连 isDefault
  // 标记一起带走）。此时开关是从数据层派生的，用户点不动、点开也会被导数回去，
  // 提交还会被拦成"模型不可用"。所以一旦发现失效引用就自己跑一次 restore：
  // agent 默认模型对齐到当前可用基线、清会话 override。
  //
  // ══ 跨账号前提（2026-09-26 修）══
  // 「解析不到」只在**同一个账号内**才等价于「上游下架」。模型清单是按账号下发的
  // （换账号后条数都会变，实测 25 → 15），而 agent 默认模型存在全局 agents 表里、
  // 没有账号列。于是换账号时会出现：新账号清单里没有上一个账号的基线模型 → 判成
  // 「失效」→ 把全局 agent 默认模型改写成新账号清单的第一条；而切回原账号后这个
  // 改写**不会回滚**（该模型在原账号清单里解析得到，自愈不再触发）。症状就是 auto
  // 的默认档莫名换成了别的模型。所以这里加两道门：
  //   ① 清单里必须有服务端模型 —— 账号代际变化期间清单只剩内置本地模型，拿它算
  //      基线会把 agent 默认模型写成本地模型，那是另一类污染；
  //   ② 账号代际变化后先不动，等清单真的换成新账号那份（指纹变化）再按新账号的
  //      基线对齐一次，这样切过去、切回来两个方向都能对上。
  const autoHealSignatureRef = useRef<string>('');
  const autoHealInFlightRef = useRef(false);
  // ⚠️ 初值必须是**本次挂载时的 generation**，不能是 null（2026-10-09 实测修正）。
  // 用 null 时，每一次挂载都会命中下面「account generation changed」分支并 return ——
  // `CoworkPromptInput` 在首页 ↔ 会话之间切换时会重挂载，ref 一重置就再判一次
  // 「changed」（日志实测：generation 恒为 0、账号根本没换，17:21 那十几秒里连打
  // 5 次）。而该分支一经进入就**挂起**，之后只有"模型清单指纹变化"能解锁。于是
  // "账号没换过、清单也稳定"这个**常态**下，后面的自愈判定一次都跑不到：agent 默认
  // 被首页手选改成 kimi-k2.5、服务端基线是 qwen3.6-flash，`restoring agent … default
  // model to auto baseline` 一条都不出，新建的 auto 对话照跑 kimi。
  // 真正的换账号会让 generation 在**同一次挂载内**变化，下面那个判等照样抓得到。
  const autoHealAccountGenerationRef = useRef<number | null>(authAccountGeneration);
  const autoHealPendingAccountResyncRef = useRef<{ generation: number; fingerprint: string } | null>(null);
  const modelCatalogFingerprint = useMemo(
    () => availableModels.map(model => model.id).sort().join('|'),
    [availableModels],
  );
  useEffect(() => {
    if (availableModels.length === 0) return;
    // 只剩内置本地模型（登出途中 / 账号态未就绪）：算不出服务端基线，一律不动。
    if (!availableModels.some(model => model.isServerModel === true)) return;
    if (isPatchingModel || isPersistingAgentModel) return;
    if (autoHealInFlightRef.current) return;

    if (autoHealAccountGenerationRef.current !== authAccountGeneration) {
      autoHealAccountGenerationRef.current = authAccountGeneration;
      autoHealSignatureRef.current = '';
      autoHealPendingAccountResyncRef.current = {
        generation: authAccountGeneration,
        fingerprint: modelCatalogFingerprint,
      };
      logPromptModelSelection(
        'debug',
        `[AutoSwitchTrace] account generation changed → ${authAccountGeneration};`
        + ' auto heal suspended until the model catalog settles',
      );
      return;
    }

    const pendingResync = autoHealPendingAccountResyncRef.current;
    if (pendingResync && pendingResync.generation === authAccountGeneration) {
      // 清单还没换成新账号那份：这一帧不做任何判定。内存里的 availableModels
      // 可能仍是上一个账号的，拿它判「模型失效」正是本轮要修的那个 bug。
      // 指纹不变时挂着是安全的：清单没变说明模型集合没变，本来也轮不到自愈；
      // 一旦清单真的变了（换账号到位，或同账号内真下架），下面这条就接手。
      if (pendingResync.fingerprint === modelCatalogFingerprint) return;
      // 清单已换成新账号那份：按新账号的基线对齐一次（手选态不动，那是用户的选择）。
      autoHealPendingAccountResyncRef.current = null;
      if (manualModelMode) return;
      autoHealSignatureRef.current = '';
      logPromptModelSelection(
        'debug',
        `[AutoSwitchTrace] account generation ${authAccountGeneration} settled; resyncing auto baseline`,
      );
      autoHealInFlightRef.current = true;
      void restoreAutoModelMode({ background: true }).finally(() => {
        autoHealInFlightRef.current = false;
      });
      return;
    }

    const agentDefaultInvalid = !!agentDefaultModelRef
      && !isModelRefResolvable(agentDefaultModelRef, availableModels);
    const overrideInvalid = !!sessionModelOverride
      && !isModelRefResolvable(sessionModelOverride, availableModels);
    // 2026-10-09 之二：agent 默认模型**可用、但已偏离服务端 auto 基线**，也要自愈。
    //
    // auto 轮跑的就是 agent 默认模型（main.ts resolveCoworkRunModelRef 的兜底链是
    // override → session.modelOverride → **agent 默认** → 平台默认），而它会被人为改脏：
    // ①首页手选（2026-10-09 起已掐掉，见 onChange 首页分支）；②auto 自己的 pre-run
    // failover（main.ts「switching the agent baseline」，基线被服务端下架时的保底）。
    // 用户拍板「auto 只认服务端默认」。原先这里只在**模型不可用**时自愈，"被换成另一个
    // 可用模型"永远自愈不回来 —— 用户实测：「你好」那个 auto 对话跑的是上次手选的
    // kimi-k2.5，而服务端默认是 qwen3.6-flash。
    //
    // ⚠️ 只在**真 auto** 上判（!sessionModelOverride）：会话有非空 override 就是用户手选，
    // 那时连 agent 默认都不该动（口径同上）。resolveAutoBaselineModel 只返回 accessible
    // 的模型（自带降级链），所以被下架的基线不会被写回去、不会和 failover 来回打架。
    const autoBaselineMismatch = !sessionModelOverride && !!agentDefaultModelRef && (() => {
      const baseline = resolveAutoBaselineModel(availableModels);
      return !!baseline
        && !isSameModelRefRef.current(agentDefaultModelRef, toOpenClawModelRef(baseline));
    })();
    // agent 默认模型只在 auto 态下动（手选态改它等于替用户做选择）。会话
    // override 失效也**只在 auto 态下清**：手选态下那是用户自己的选择，模型
    // 不可用就如实报错、由用户自己改，绝不能替他拨回 auto —— 2026-09-21 用户
    // 明确要求："不是 auto 模式时，模型报错就展示报错，不要切换成 auto"。
    // 自愈是系统行为，**只在 auto 态跑**（manualModelMode=false）。手选态下 agent
    // 默认模型和会话 override 都是用户自己的选择，模型不可用就如实报错、由用户
    // 自己改，绝不替他拨回 auto（2026-09-22 用户原话："不要改，auto 模式才改"）。
    // 与上面的 autoModelActive、下面 canSubmit 的
    // `(!agentModelIsInvalid || !manualModelMode)` 是同一个口径，改一处要连带复核。
    // autoBaselineMismatch 只是把「agent 默认偏离服务端基线」也当成一种需要自愈的
    // 状态 —— 自愈动作照旧由 restoreAutoModelMode 统一执行（它自己会再判一次是否真的
    // 不一致，见其 ② 分支）。
    const shouldHeal = !manualModelMode
      && (agentDefaultInvalid || overrideInvalid || autoBaselineMismatch);
    if (!shouldHeal) {
      autoHealSignatureRef.current = '';
      return;
    }
    // 列表刷新会重复触发：同一特征只自愈一次，免得和落库来回打架。
    const signature = `${currentAgentId}|${agentDefaultModelRef}|${sessionModelOverride}|${availableModels.length}`;
    if (autoHealSignatureRef.current === signature) return;
    autoHealSignatureRef.current = signature;
    logPromptModelSelection(
      'debug',
      `[AutoSwitchTrace] auto heal triggered (agentDefaultInvalid=${agentDefaultInvalid} overrideInvalid=${overrideInvalid} manual=${manualModelMode})`
      + ` agent=${currentAgentId} session=${sessionId || '(none)'}`,
    );
    // 恢复要落两次库（agent 默认 + 会话 override），飞行期内的重入会重复写；
    // 这里只收敛自愈这条路径，用户手点开关仍按原样并发（requestId 顶替）。
    // background=true：自愈走背景模式，不把发送按钮/提交入口锁掉（见该函数注释）。
    autoHealInFlightRef.current = true;
    void restoreAutoModelMode({ background: true }).finally(() => {
      autoHealInFlightRef.current = false;
    });
  });

  // 开关落库防抖：连点只在"停手"后发一次 patchSession。patch 是一次引擎往返，
  // 撞上 MCP 配置应用 / deferred 重启窗口会被主进程拒绝（"applying MCP
  // configuration"，见 main.ts 的 waitOrRejectForSessionPatch），连点就是连发
  // 无谓请求 + 反复吃失败。注意防抖的是副作用，不是反馈：开关本身仍然即时翻转。
  const AUTO_RESTORE_DEBOUNCE_MS = 350;
  const autoRestoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelPendingAutoRestore = (): void => {
    if (!autoRestoreTimerRef.current) return;
    clearTimeout(autoRestoreTimerRef.current);
    autoRestoreTimerRef.current = null;
  };
  useEffect(() => () => {
    if (autoRestoreTimerRef.current) clearTimeout(autoRestoreTimerRef.current);
  }, []);

  /**
   * 关掉 auto 开关 = 「这个对话我要自己定模型」。把这件事落到数据层：会话 override
   * 为空时补上用户上一次手选的模型。
   *
   * 不补会怎样（2026-10-09 日志实测的整条链，会话 b4650743）：
   * - 引擎侧 `isSessionModelUserPicked` 看的就是 override，空的时候这一轮仍走 auto
   *   路由换模型 —— 与胶囊上写的名字不是一回事，用户"明明关了 auto 还被换模型"；
   * - renderer 侧 `reconcileSessionModelMode` 会把「记录 manual + override 空」当成
   *   历史脏数据清成 auto，用户关掉开关十秒后界面自己变回 Auto。
   *
   * 上一次选的模型由 rememberSessionManualModel 存着（打开 auto 清 override 之前
   * 存的那一份档）；没有存档（这个对话从没手选过）就退回当前显示的那个模型 ——
   * "关掉 auto"的语义本来也就是"别自己换，就用现在这个"。
   *
   * 新建对话上下文（无 sessionId）走同一件事的**存档那一半**，只是落点不同：没有
   * 会话可 patch，只写这个上下文的手选存档（2026-10-26 之二口径 ④），见下面分支。
   */
  const restoreManualModelAnchor = async (): Promise<void> => {
    // 新建对话上下文（还没有 sessionId）：口径 ④ 的那一半。
    //
    // 数字员工**没设置**模型时这个新对话判成 auto，用户关掉 auto 要回显"我最近一次
    // 手选的模型"。会话分支那套在这里无从下手 —— 没有 sessionId 就没有 override 可
    // 钉、也没有会话可 patchSession，落点只能是这个上下文自己的手选存档
    // （`readSessionManualModel(HOME_CONTEXT_KEY)`，胶囊读的就是它）。
    if (!sessionId) {
      const fallback = effectiveSelectedModel && effectiveSelectedModel.id !== '__invalid__'
        ? toOpenClawModelRef(effectiveSelectedModel)
        : '';
      // 优先级：这个上下文自己的存档（用户刚在这里选过、又拨开 auto）→ 跨对话的
      // "最近一次手选"（用户口径原话）→ 当前显示的那个模型（退回"别自己换，就用现在
      // 这个"，与下面会话分支同义）。
      const modelRef = readSessionManualModel(HOME_CONTEXT_KEY) || readRecentManualModel() || fallback;
      if (!modelRef) return;
      logPromptModelSelection(
        'debug',
        `[ModelModeTrace] home manual anchor → ${modelRef}`
        + ` (home=${readSessionManualModel(HOME_CONTEXT_KEY) ?? '(none)'}`
        + ` recent=${readRecentManualModel() ?? '(none)'})`,
      );
      // 写 localStorage 不触发重渲染，这一笔靠调用方同一次事件里紧跟着的
      // setManualModelMode(true) 带出的那次 commit 生效（React 批处理，处理器返回后
      // 才渲染，所以这里同步写完就够）。别把它挪到 await 之后 —— 那样这一次重渲染
      // 读到的还是空存档，胶囊会停在 agent 默认模型上。
      rememberSessionManualModel(HOME_CONTEXT_KEY, modelRef);
      // 关掉 auto = 这个员工改成手选这个模型，同样要记账（2026-10-26 之四）。
      persistAgentModelChoice(modelRef);
      return;
    }
    const remembered = readSessionManualModel(sessionId);
    const fallback = effectiveSelectedModel && effectiveSelectedModel.id !== '__invalid__'
      ? toOpenClawModelRef(effectiveSelectedModel)
      : '';
    const modelRef = remembered || fallback;
    if (!modelRef) return;
    // 关掉 auto = 这个员工改成手选这个模型 → 记账（2026-10-26 之四）。放在下面那条
    // "已经钉住"的早退**之前**：它自带"与当前 agent.model 相同就跳过"的判断，
    // 而早退只看会话自己的 override，两者不是一回事。
    persistAgentModelChoice(modelRef);
    // 会话已经钉在这个模型上了，不必再落库一次。
    if (sessionModelOverride && isSameModelRef(sessionModelOverride, modelRef)) return;
    rememberSessionManualModel(sessionId, modelRef);
    // temp- 会话还没落库，patchSession 必然失败并触发回滚（理由见 restoreAutoModelMode
    // 里同一处注释），只更新内存态，落库等它拿到真实 id。
    if (sessionId.startsWith('temp-')) {
      logPromptModelSelection('debug', `anchoring temp session ${sessionId} to manual model ${modelRef} (in-memory only)`);
      dispatch(updateCurrentSessionModelOverride({ sessionId, modelOverride: modelRef }));
      return;
    }
    const requestId = modelPatchRequestIdRef.current + 1;
    modelPatchRequestIdRef.current = requestId;
    setIsPatchingModel(true);
    logPromptModelSelection('debug', `anchoring session ${sessionId} to manual model ${modelRef}`);
    dispatch(updateCurrentSessionModelOverride({ sessionId, modelOverride: modelRef }));
    try {
      const patchedSession = await coworkService.patchSession(sessionId, { model: modelRef });
      if (requestId !== modelPatchRequestIdRef.current) return;
      if (!patchedSession) {
        // 失败**不回滚显示态**：回滚就是把它退回"override 空"，那正是这一轮要修的
        // 病灶（引擎照旧 auto 路由、reconcile 照旧清）。内存里保持用户意图，下次
        // 加载以库为准。
        logPromptModelSelection('warn', `manual model anchor for session ${sessionId} returned no session`);
        onModelSwitchResult?.('failed');
        return;
      }
      logPromptModelSelection('debug', `anchored session ${sessionId} to ${patchedSession.modelOverride || modelRef}`);
      onModelSwitchResult?.('succeeded');
    } catch (error) {
      if (requestId === modelPatchRequestIdRef.current) {
        console.warn(`[CoworkPromptInput] manual model anchor for session ${sessionId} failed:`, error);
        onModelSwitchResult?.('failed');
      }
    } finally {
      if (requestId === modelPatchRequestIdRef.current) {
        setIsPatchingModel(false);
      }
    }
  };

  const handleToggleAutoModelMode = (): void => {
    if (!manualModelMode) {
      // 当前 ON（用户意图 = auto）→ 关掉：显示态纯本地翻转，不落库，任何"落库中"
      // 状态都不该拦住它。顺手取消还在防抖窗口里的"回 auto"，免得刚关掉又被
      // 后台 patch 清回去。
      //
      // 数据层那一半单独走 restoreManualModelAnchor（异步、不挡 UI）：用户手选过
      // 的模型在打开 auto 时被 restoreAutoModelMode 清掉了，这里得把它钉回去，
      // 否则光有 manual 记录、override 是空的。
      setManualModelMode(true);
      cancelPendingAutoRestore();
      void restoreManualModelAnchor();
      return;
    }
    // 当前 OFF → 打开：本地立刻翻回 auto（点击必须有反馈），落库走防抖——
    // 连点期间反复取消重排，只有停手后才真正发一次 patchSession。
    setManualModelMode(false);
    cancelPendingAutoRestore();
    // 拨到 auto = 这个员工以后跟随 auto（2026-10-26 之四，用户口径「如果她设置的是
    // auto，那么数字员工也要更新」）→ 清空它的 model，与显示态同一次事件里写，不等
    // 下面那 350ms 防抖 —— 连点期间中间态也是 auto，两处口径必须一致。
    clearAgentModelChoice();
    autoRestoreTimerRef.current = setTimeout(() => {
      autoRestoreTimerRef.current = null;
      void restoreAutoModelMode();
    }, AUTO_RESTORE_DEBOUNCE_MS);
  };

  // 定时任务会话的底部模型选择器显示「任务真正用的模型」，而不是会话偏好派生的
  // Auto。定时任务的模型是引擎 cron 工具写在任务 payload.model 上的（见 openclaw
  // 的 cron/isolated-agent/model-selection.ts，payload.model 优先级最高，不在允许
  // 名单时整轮报错、不降级），而会话自身的 model_override 是空的 → 走下面的 auto
  // 判定只会显示 Auto，与消息标签里实际跑的模型自相矛盾（2026-09-27 用户报障：
  // 任务跑 qwen3.5-plus，输入框右下角写着 Auto）。
  const scheduledTasks = useSelector((state: RootState) => state.scheduledTask.tasks);
  /** 当前会话对应的定时任务；不是定时任务会话时为 null。 */
  const scheduledTask = useMemo(() => {
    const session = currentSession;
    // currentSession 还没切到本会话时不判定，免得把上一个会话的任务信息显示出来。
    if (!session || session.id !== sessionId) return null;
    // 两条来路。其一：本会话就是任务自己的会话 —— 播报到 IM 的任务现在也走这条
    // （2026-10-13 起它们同样有自己的本地 "[定时]" 会话，见 openclawChannelSessionSync
    // 的 resolveOrCreateCronSession），这一条已覆盖绝大多数情况。其二：本会话只是被
    // 任务播报过一次（主进程把任务 id 记在 attributedTaskId 上的 IM 会话）—— 这条
    // 来路的写入方已随投递镜像一起下线，判定留着只为兼容库里已有的历史值。
    //
    // 第二条来路刻意**不**并进 isScheduledTaskSession：那是「本会话属于这个任务」
    // 的判定，为 true 会让侧边栏把它渲染成任务行、顺手去掉 IM 平台的图标和标签
    // （AgentTaskRow 的 imPlatformLogo/Label 三元判），钉钉会话就不再像钉钉会话了。
    const taskId = isScheduledTaskSession(
      session.scheduledTaskId,
      session.title,
      session.parentSessionId,
    )
      ? session.scheduledTaskId
      : session.attributedTaskId ?? null;
    if (!taskId) return null;
    return scheduledTasks.find(item => item.id === taskId) ?? null;
  }, [currentSession, scheduledTasks, sessionId]);
  const scheduledTaskModelRef = useMemo(() => {
    // systemEvent 类任务不经过模型，没有 model 字段。
    if (scheduledTask?.payload.kind !== 'agentTurn') return '';
    // 如实显示任务上配着的那个模型。2026-11-12 起「模型不可用自动换掉」链路已删
    //（用户拍板：报错就按报错展示），这里显示的永远是用户自己钉的那个模型。
    //
    // 2026-09-28 上午曾把「这个模型是自动换来的」显示成 "Auto"（当天早些时候的
    // 口径是「模型不可用就展示 auto」），当天下午用户改了口径：**不要求 auto 了，
    // 展示切换的模型即可**。于是改回如实显示 —— 这样底部胶囊和消息里实际跑的模型
    // 永远一致，不会再有「消息里跑的是 MiniMax-M2.5、底下写着 Auto」的自相矛盾。
    //
    // ⚠️ 不要退回去在展示层「看到模型判死就直接显示 Auto」：界面会先于实际状态
    // 变成 Auto，而引擎下一轮仍拿着那个已经不能用的模型去跑。界面必须等于实际状态。
    //
    return scheduledTask.payload.model?.trim() ?? '';
  }, [scheduledTask]);
  // 定时任务会话显示任务 payload.model（引擎实际用的那个）—— 如实显示，不在
  // 展示层做任何修饰。只有任务本来就没有模型字段（systemEvent 类）时这里才是
  // null，胶囊回落 defaultLabel 的 "Auto"。
  //
  // 这块只属于定时任务：普通对话不存在「从某个模型切到 auto」这一步 ——
  // agentModelIsInvalid 那条路只提示用户重选，不会替他切。
  //
  // 被任务播报过的 IM 会话走同一套显示（见上面 scheduledTask 的第二条来路）：
  // 用户看的要么是任务自己的会话、要么是收到结果的那个 IM 会话，两处都得显示
  // 任务用的模型，否则「消息里跑的是 deepseek，底部写着别的」照旧对不上。
  const scheduledTaskModel = useMemo<Model | null>(() => {
    if (!scheduledTaskModelRef) return null;
    // 解析不到（套餐里已下架等）也要如实显示裸 id，不能因此退回 Auto。
    return resolveOpenClawModelRef(scheduledTaskModelRef, availableModels)
      ?? ({ id: '__invalid__', name: scheduledTaskModelRef.split('/').pop() || scheduledTaskModelRef } as Model);
  }, [scheduledTaskModelRef, availableModels]);
  // 任务钉的那个模型已经不在服务端目录里（后台停用 / 套餐下架，服务端推
  // MODEL_AUTH_CHANGED 后目录会实时更新）→ 胶囊照旧如实显示裸 id（那就是引擎手里
  // 那个，界面必须等于实际状态），但底下要跟一条红字、提交要挡住。判据复用上面已经
  // 算好的伪 Model（`__invalid__` 是 scheduledTaskModel 解析失败时的占位 id），
  // 不再解析第二次。
  //
  // 定时任务会话不给手选，所以红字不是「让用户重选模型」，而是告诉他这个任务已经跑不
  // 动了：要么去任务里改模型，要么等后台把模型放回来。
  //
  // ⚠️ 判据的边界（别当它比实际更准）：这里只认**服务端目录**，不代表引擎一定跑不动
  // —— 引擎侧还有 tryLobsteraiServerFallback 那类兜底，目录里没有时它也可能照跑。
  // 反过来，目录数据本身也可能不可信：主进程的清单接口抓失败时渲染层会降级用公开定价
  // 目录（见 auth.ts 的 loadPublicPricingCatalogModels），那份目录不含企业侧模型，
  // 会让这里的判据**误报**。已知风险，暂按「宁可拦一下也不让失效模型跑完」取向前者。
  const scheduledTaskModelIsInvalid = scheduledTaskModel?.id === '__invalid__';

  // 占位中的附件（读文件/渲 PDF 页）：卡片还没数据，此刻发送要么丢附件、要么与
  // 进行中的渲染并发跑两遍。按钮灰掉 + handleSubmit 里再拦一道（Enter 不走按钮）。
  const hasUploadingAttachments = attachments.some(
    attachment => typeof attachment.uploadProgress === 'number',
  );

  const canSubmit = !disabled
    && !isVoiceRecognizing
    && !isPatchingModel
    && !hasUploadingAttachments
    // auto 态下 override 失效是脏数据（见 autoModelActive 注释），不挡提交：
    // 引擎会换模型。手选态照旧挡住（模型不可用必须让用户先改）。
    && (!agentModelIsInvalid || !manualModelMode)
    // 定时任务会话没有「用户手选」这一步可救 —— 它钉的是任务 payload.model，
    // 所以不看 auto/手选，一律挡住：拿一个后台已经停掉的模型去跑，跑完也只是一条
    // 模型报错，不如不让它发出去。
    && !scheduledTaskModelIsInvalid
    && (effectiveModelIsAvailable || resolveSubmitModelAccessPrompt() === ModelAccessPromptKind.Login)
    && (!!activeTextareaValue.trim() || (!steerInputActive && (hasAttachments || browserAnnotationBatches.length > 0)));

  // 定时任务会话：任务已经跑起来之后，模型才被后台停用（WS 推 MODEL_AUTH_CHANGED →
  // 目录实时更新 → 这个 ref 解析不出来）→ 与普通对话一样当场停轮次，并落一条可见的
  // 模型错误给上面的 warning 条和对话流。上面的 canSubmit 管「还没发出去」，
  // 这里管「已经跑起来了」。
  useEffect(() => {
    if (!scheduledTaskModelIsInvalid || !scheduledTaskModelRef || !isStreaming || !sessionId) return;
    logPromptModelSelection(
      'warn',
      `scheduled task model ${scheduledTaskModelRef} for session ${sessionId} became unavailable while running; stopping the turn.`,
    );
    dispatch(addMessage({
      sessionId,
      message: {
        id: `scheduled-model-unavailable-${Date.now()}`,
        type: 'system',
        content: i18nService.t('scheduledTasksFormValidationModelUnavailable'),
        timestamp: Date.now(),
        metadata: {
          // 与普通对话那条同源，走 model not allowed 分类。
          error: `model not allowed: ${scheduledTaskModelRef}`,
          isError: true,
        },
      },
    }));
    stopForInvalidModelRef.current?.();
  }, [dispatch, isStreaming, scheduledTaskModelIsInvalid, scheduledTaskModelRef, sessionId]);

  const largeModelSelector = showModelSelector ? (
    <div ref={modelSelectorGroupRef} className="flex min-w-0 flex-col items-start gap-1">
      <ModelSelector
        compact={useUnifiedLargeInputControls}
        collapsed={false}
        dropdownDirection="up"
        alignDropdownToTriggerEnd={useUnifiedLargeInputControls}
        portal={showReadOnlyContext}
        triggerMaxWidth={largeModelTriggerMaxWidth}
        // 落库期间不再锁 trigger：锁住会让下拉整个打不开，体感就是"点了没
        // 反应"。并发落库由 onChange/restore 的 requestId 顶替收敛。
        disabled={modelSelectionRefreshPending}
        // 受控开合。ModelSelector 内部想关（选中模型、点空白）会经
        // onOpenChange 回报，所以这里放心接管。
        open={modelSelectorOpen}
        onOpenChange={setModelSelectorOpen}
        // 定时任务相关会话显示任务 payload.model（引擎实际用的那个）：不给 auto
        // 开关，也不允许手选 —— 手选只写 session.model_override，对任务下一轮跑
        // 什么模型没有任何影响，能点就等于骗人。
        defaultLabel={scheduledTaskModel ? undefined : 'Auto'}
        // 外面按钮与开关同源（都看用户意图 manualModelMode），不再看数据层派生的
        // autoModeActive：patch 没落地时那个值让开关和按钮互相打架。
        // value 有三条路：有模型 → 显示模型名；是定时任务会话但没有模型
        // （systemEvent 类任务）→ null，交给 defaultLabel 的 "Auto"；
        // 普通对话 → 照旧走用户手选那套（模型不可用由下面那条红字提示，见
        // scheduledTaskModelIsInvalid）。
        value={scheduledTaskModel
          ? scheduledTaskModel
          : (scheduledTask
            ? null
            : manualModelMode
              ? agentModelIsInvalid && currentSession?.modelOverride
                ? { id: '__invalid__', name: currentSession.modelOverride.split('/').pop() || currentSession.modelOverride } as Model
                : effectiveSelectedModel
              : null)}
        // 锁的判据是 scheduledTask 而不是 scheduledTaskModel：后者在没有模型时是
        // null（胶囊显示 Auto），拿它当判据会把下拉和开关重新放开，正是上面说的
        // "能点就等于骗人"。
        autoSwitch={scheduledTask ? undefined : {
          // 开关显示「用户意图」，不是数据层派生的 autoModeActive：数据层要等
          // patch 落地才回 auto，而 patch 撞上引擎配置窗口会失败/延迟，用派生值
          // 会把开关锁死在 OFF —— 点了没反应就是"来回切换切不动"。
          on: !manualModelMode,
          onToggle: handleToggleAutoModelMode,
        }}
        // 定时任务会话真锁死（理由见上）。auto 模式不锁也不置灰 —— 2026-10-09 曾让
        // auto 下的列表变灰，2026-10-10 用户拍板去掉：auto 只是"这轮还没手选过"，
        // 不是禁止，列表照常显示，点下去 onChange 里的 setManualModelMode(true)
        // 会把模式翻成非 auto。
        selectionDisabled={Boolean(scheduledTask)}
        onChange={async (nextModel, meta: ModelSelectorChangeMeta) => {
          // 不再按 busy 丢弃手选：丢弃会让"下拉能打开、点了模型却没反应"，
          // 与开关的静默 return 是同一类病。并发落库由下面的 requestId 顶替
          // 收敛（最后意图赢），所以这里直接放行。
          // auto 由下拉顶部的开关行承载，列表本身不再有 auto 项；回 auto 走
          // 开关（restoreAutoModelMode）。
          if (!nextModel) return;
          const selectedModel = meta.group === ModelSelectorGroup.Server
            ? availableModels.find(model => (
              model.isServerModel
              && model.id === nextModel.id
              && model.accessible !== false
            )) ?? nextModel
            : nextModel;
          const modelRef = toOpenClawModelRef(selectedModel);
          // 用户在下拉里点了模型 = 手选，**当场**记下这个意图，不等落库结果。
          // 落库会撞上引擎配置窗口而失败（2026-09-22 实测："OpenClaw is applying
          // MCP configuration"，同一会话 11:46:11 点选、11:46:25 失败），失败就不
          // 设标志的话系统仍按 auto 处理 —— 下一次自愈就把用户刚选的模型换掉，
          // 表现就是"我没选 auto，为什么给我切模型"。手选是用户意图，不由落库成败
          // 决定（跟开关显示态同一条原则）。
          setManualModelMode(true);
          // 同时记下「我最近一次手选的模型」（app 级、跨对话）。它服务的是**别的
          // 上下文**：数字员工没设置模型时新对话判成 auto，用户关掉 auto 要回显
          // 这个值（2026-10-26 之二口径 ④ / readRecentManualModel）。
          //
          // 两条分支（会话内 / 首页）都写，所以放在分叉之前 —— 用户在下拉里点模型
          // 这个动作的语义与在哪个上下文无关。**只由这里写**：restoreAutoModelMode
          // 拨开 auto 前那份存档（上面 4166）是系统锚定，不算用户这一次的选择。
          rememberRecentManualModel(modelRef);
          if (sessionId) {
            // 手选的模型另存一份档：`session.model_override` 会被"打开 auto"清掉
            // 且不可逆（见 rememberSessionManualModel 注释），用户再关掉 auto 时
            // 要靠它找回原来选的是哪一个。
            rememberSessionManualModel(sessionId, modelRef);
            const requestId = modelPatchRequestIdRef.current + 1;
            modelPatchRequestIdRef.current = requestId;
            const previousModelOverride = currentSession?.id === sessionId
              ? currentSession.modelOverride
              : '';

            setIsPatchingModel(true);
            logPromptModelSelection(
              'debug',
              `switching session ${sessionId} to ${modelRef}; selector group is ${meta.group}; server model is ${selectedModel.isServerModel === true}`,
            );
            dispatch(updateCurrentSessionModelOverride({ sessionId, modelOverride: modelRef }));

            try {
              const patchedSession = await coworkService.patchSession(sessionId, { model: modelRef });
              if (requestId !== modelPatchRequestIdRef.current) return;

              if (!patchedSession) {
                dispatch(updateCurrentSessionModelOverride({
                  sessionId,
                  modelOverride: previousModelOverride,
                }));
                logPromptModelSelection('warn', `model switch for session ${sessionId} returned no session`);
                onModelSwitchResult?.('failed');
                return;
              }

              logPromptModelSelection('debug', `switched session ${sessionId} to ${patchedSession.modelOverride || modelRef}`);
              onModelSwitchResult?.('succeeded');
              // 手选已落库：钉死手选模式（跨上下文保持），外面按钮按模型名显示。
              setManualModelMode(true);
              // 2026-10-26 之四：手选写回该数字员工的 model（它从此是这个员工最后一次
              // 的档位）。原先只在 agent 模型解析不出来时顺手修一下 —— 现在**无条件**
              // 写，用户口径是「切换了模型就要更新数字员工这块对应的模型」。
              // 主 agent 不写（口径①，理由见 persistAgentModelChoice）。
              persistAgentModelChoice(modelRef);
              void coworkService.refreshContextUsage(sessionId, { notifyCompaction: false });
            } catch (error) {
              if (requestId === modelPatchRequestIdRef.current) {
                dispatch(updateCurrentSessionModelOverride({
                  sessionId,
                  modelOverride: previousModelOverride,
                }));
                console.warn(`[CoworkPromptInput] model switch for session ${sessionId} failed:`, error);
                window.electron?.log?.fromRenderer?.('warn', 'CoworkPromptInput', `model switch for session ${sessionId} failed`);
                onModelSwitchResult?.('failed');
              }
            } finally {
              if (requestId === modelPatchRequestIdRef.current) {
                setIsPatchingModel(false);
              }
            }
            return;
          }
          logPromptModelSelection(
            'debug',
            `remembering home model ${modelRef} for agent ${currentAgentId}; selector group is ${meta.group}; server model is ${selectedModel.isServerModel === true}`,
          );
          // 2026-10-26 之四：**恢复写回数字员工的 model**（推翻 2026-10-09 之三 那一刀）。
          //
          // 之三 当年掐掉它是因为「首页手选 → 改 agent 默认模型 → 污染之后所有 auto
          // 会话的意图分类基线」，用户实测原话：「我之前一个对话说你好，我选择了
          // kimi，我这块新的对话按道理是 auto 模式，走的也是 kimi?」
          //
          // 现在两件事都变了，那条理由对**非主 agent** 不再成立：
          // ① `agents.model` 的语义改成了"这个员工最后一次的档位记忆"（空 = auto，
          //    见 persistAgentModelChoice）—— 用户在员工 A 身上选 kimi，A 的 auto
          //    会话跟着用 kimi 正是他要的（"这个员工的默认模型"）；
          // ② 主 agent 由 persistAgentModelChoice 内部短路，**一个字节都不写**，
          //    所以"污染 auto 基线"那条老症状不可能再出现（它的基线仍然只由
          //    restoreAutoModelMode 的 ② 分支向服务端默认对齐）。
          //
          // 剩下的那一半行为与之前一致：这个新对话本身是手选态（发消息时由
          // CoworkView.handleStartSession 把模型作为新会话的 override 带下去，
          // 跑用户选的模型、不走意图分类）。
          setManualModelMode(true);
          rememberSessionManualModel(HOME_CONTEXT_KEY, modelRef);
          persistAgentModelChoice(modelRef);
          // 只更新 UI 选中态（首页胶囊要显示这次选的模型名）—— 纯 redux，不等落库。
          dispatch(setSelectedModel({ agentId: currentAgentId, model: selectedModel }));
        }}
      />
      {(scheduledTaskModelIsInvalid || (agentModelIsInvalid && manualModelMode)) && (
        <span className="max-w-60 text-[11px] leading-4 text-red-500">
          {i18nService.t(scheduledTaskModelIsInvalid
            ? 'scheduledTasksFormValidationModelUnavailable'
            : 'agentModelInvalidHint')}
        </span>
      )}
      </div>
  ) : null;

  const addMenuAction = !remoteManaged ? (
    <div className="relative" ref={addMenuRootRef}>
      <button
        ref={addMenuButtonRef}
        type="button"
        onClick={handleToggleAddMenu}
        className={`prompt-toolbar-btn h-8 w-8 rounded-full ${
          showAddMenu ? 'bg-[rgba(225,227,232,0.5)] dark:bg-white/[0.08]' : ''
        }`}
        title={i18nService.t('add')}
        aria-label={i18nService.t('add')}
        aria-haspopup="menu"
        aria-expanded={showAddMenu}
      >
        <i
          className="iconfont icon-NC_icon_tianjia text-[#181818] dark:text-foreground"
          style={{ fontSize: 16, lineHeight: 1 }}
        />
      </button>

      {showAddMenu && createPortal(
        <div
          ref={addMenuRef}
          className={`fixed z-[10000] w-[200px] rounded-xl border border-[#EBEBEB] bg-white p-2 shadow-popover dark:border-[#343842] dark:bg-[#181a1f] ${
            poolMediaVisible ? 'h-[164px]' : 'min-h-[164px]'
          }`}
          style={addMenuPosition}
          role="menu"
        >
          {!poolUploadVisible && (
            <button
              type="button"
              onClick={() => {
                handleCloseSkillsPopover();
                handleAddFile();
              }}
              onMouseEnter={handleCloseSkillsPopover}
              onFocus={handleCloseSkillsPopover}
              disabled={disabled || isAddingFile || voiceInputLocksEditing}
              className="flex h-8 w-full items-center gap-1.5 rounded-lg px-2 text-left text-sm text-[#181818] transition-colors hover:bg-[rgba(225,227,232,0.5)] disabled:cursor-not-allowed disabled:opacity-50 dark:text-[#f5f5f5] dark:hover:bg-[#242830]"
              role="menuitem"
            >
              <i
                aria-hidden="true"
                className="iconfont icon-Nw_icon_fujian inline-flex h-4 w-4 shrink-0 items-center justify-center text-[#181818] dark:text-[#f5f5f5]"
                style={{ fontSize: 16, lineHeight: 1 }}
              />
              <span className="min-w-0 flex-1 truncate">{i18nService.t('coworkAddFile')}</span>
            </button>
          )}
          {!poolUploadVisible && (
            <div className="mx-0 my-2 h-px bg-[#EBEBEB] dark:bg-[#343842]" />
          )}
          <div className="group/mode relative">
            <button
              type="button"
              onMouseEnter={handleCloseSkillsPopover}
              onFocus={handleCloseSkillsPopover}
              className="flex h-8 w-full items-center gap-1.5 rounded-lg px-2 text-left text-sm text-[#181818] transition-colors hover:bg-[rgba(225,227,232,0.5)] focus:bg-[rgba(225,227,232,0.5)] dark:text-[#f5f5f5] dark:hover:bg-[#242830] dark:focus:bg-[#242830]"
              role="menuitem"
              aria-haspopup="menu"
            >
              <i
                aria-hidden="true"
                className="iconfont icon-Nw_icon_moshi inline-flex h-4 w-4 shrink-0 items-center justify-center text-[#181818] dark:text-[#f5f5f5]"
                style={{ fontSize: 16, lineHeight: 1 }}
              />
              <span className="min-w-0 flex-1 truncate">{i18nService.t('coworkMode')}</span>
              <ChevronRightIcon className="h-2.5 w-2.5 shrink-0 text-[#585858] dark:text-secondary" />
            </button>

            <div className="invisible absolute left-full top-0 z-[10001] w-[188px] pl-2 opacity-0 transition-opacity group-hover/mode:visible group-hover/mode:opacity-100 group-focus-within/mode:visible group-focus-within/mode:opacity-100">
              <div
                className="w-[180px] rounded-xl border border-[#EBEBEB] bg-white p-4 shadow-popover dark:border-[#343842] dark:bg-[#181a1f]"
                role="menu"
              >
                <p className="h-10 w-[148px] text-xs leading-5 text-[#868686] dark:text-secondary">
                  {i18nService.t('coworkDefaultModeDescription')}
                </p>
                <div className="my-[11.5px] h-px w-[148px] bg-[#EBEBEB] dark:bg-[#343842]" />
                <div className="-mx-2 flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={handleToggleGoalMode}
                    disabled={disabled || voiceInputLocksEditing || !onGoalCommand}
                    className="prompt-mode-option flex h-8 w-full shrink-0 items-center justify-between rounded-md px-2 text-[13px] text-black transition-colors disabled:cursor-not-allowed disabled:opacity-50 dark:text-white"
                    role="menuitemcheckbox"
                    aria-checked={goalInputActive}
                  >
                    <span>{i18nService.t('coworkGoalMode')}</span>
                    <span
                      aria-hidden="true"
                      className={`relative inline-flex h-[18px] w-8 shrink-0 rounded-full transition-colors ${
                        goalInputActive ? 'bg-black' : 'bg-[#E1E3E8]'
                      }`}
                    >
                      <span
                        className={`absolute left-0.5 top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform ${
                          goalInputActive ? 'translate-x-[14px]' : 'translate-x-0'
                        }`}
                      />
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={handleTogglePlanMode}
                    disabled={disabled || isStreaming || voiceInputLocksEditing}
                    className="prompt-mode-option flex h-8 w-full shrink-0 items-center justify-between rounded-md px-2 text-[13px] text-black transition-colors disabled:cursor-not-allowed disabled:opacity-50 dark:text-white"
                    role="menuitemcheckbox"
                    aria-checked={isPlanMode}
                  >
                    <span>{i18nService.t('coworkPlanMode')}</span>
                    <span
                      aria-hidden="true"
                      className={`relative inline-flex h-[18px] w-8 shrink-0 rounded-full transition-colors ${
                        isPlanMode ? 'bg-black' : 'bg-[#E1E3E8]'
                      }`}
                    >
                      <span
                        className={`absolute left-0.5 top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform ${
                          isPlanMode ? 'translate-x-[14px]' : 'translate-x-0'
                        }`}
                      />
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
          {!poolSkillsVisible && (
            <button
              ref={skillMenuItemRef}
              type="button"
              onMouseEnter={handleOpenSkillsPopover}
              onMouseLeave={scheduleCloseSkillsPopover}
              className={`flex h-8 w-full items-center gap-1.5 rounded-lg px-2 text-left text-sm text-[#181818] transition-colors dark:text-[#f5f5f5] ${
                showSkillsPopover ? 'bg-[rgba(225,227,232,0.5)] dark:bg-[#242830]' : 'hover:bg-[rgba(225,227,232,0.5)] dark:hover:bg-[#242830]'
              }`}
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={showSkillsPopover}
            >
              <SkillSelectionIcon fitToBounds className="h-4 w-4 shrink-0 scale-[0.875] text-[#181818] dark:text-[#f5f5f5]" />
              <span className="min-w-0 flex-1 truncate">{i18nService.t('useSkill')}</span>
              <ChevronRightIcon className="h-2.5 w-2.5 shrink-0 text-[#585858] dark:text-secondary" />
            </button>
          )}
          {!poolKitsVisible && (
            <div onMouseEnter={handleCloseSkillsPopover} onFocus={handleCloseSkillsPopover}>
              <KitsMenuEntry onSelectKit={handleSelectKit} onManageKits={handleManageKits} />
            </div>
          )}
          {!poolMediaVisible && (
            <div className="border-t border-[#F0F1F4] dark:border-[#242830] my-1 mx-2" />
          )}
          {!poolMediaVisible && (
            <div
              className="w-full"
              onMouseEnter={handleCloseSkillsPopover}
              onFocus={handleCloseSkillsPopover}
            >
              <MediaModelPicker draftKey={draftKey} disabled={disabled || voiceInputLocksEditing} menuEntry />
            </div>
          )}
          {showSkillsPopover && !poolSkillsVisible && (
            <SkillsPopover
              isOpen={showSkillsPopover}
              onClose={() => setShowSkillsPopover(false)}
              onSelectSkill={handleSelectSkill}
              onManageSkills={handleManageSkills}
              anchorRef={skillMenuItemRef as React.RefObject<HTMLElement>}
              asSubmenu
              onMouseEnter={handleSkillSubmenuEnter}
              onMouseLeave={handleSkillSubmenuLeave}
              autoFocusSearch={false}
              officialFirst
            />
          )}
        </div>,
        document.body,
      )}
    </div>
  ) : null;

  const kitsButton = (
    <KitsButton
      onSelectKit={handleSelectKit}
      onManageKits={handleManageKits}
    />
  );

  const largeInputActions = !remoteManaged ? (
    <div className="flex min-w-0 items-center gap-0.5">
      {addMenuAction}
      <Tooltip content={i18nService.t('coworkAddFile')} position={TooltipPosition.Top} delay={250} contentClassName="bg-[#1d222e]/85 text-[#eef0f4] border-white/10 backdrop-blur-none">
        <button
          ref={poolUploadRef}
          type="button"
          onClick={() => {
            handleCloseSkillsPopover();
            handleAddFile();
          }}
          disabled={disabled || isAddingFile || voiceInputLocksEditing}
          className={`prompt-toolbar-btn ${
            poolUploadVisible ? '' : 'hidden'
          }`}
          aria-label={i18nService.t('coworkAddFile')}
        >
          <PaperClipIcon className="h-5 w-5" />
        </button>
      </Tooltip>
      <div
        ref={poolSkillsRef}
        className={`relative shrink-0 ${poolSkillsVisible ? '' : 'hidden'}`}
      >
        <Tooltip content={i18nService.t('useSkill')} position={TooltipPosition.Top} delay={250} disabled={showSkillsPopover} contentClassName="bg-[#1d222e]/85 text-[#eef0f4] border-white/10 backdrop-blur-none">
          <button
            ref={poolSkillsButtonRef}
            type="button"
            onClick={handleTogglePoolSkills}
            className={`prompt-toolbar-btn ${
              showSkillsPopover ? 'bg-surface-raised text-foreground' : ''
            }`}
            aria-label={i18nService.t('useSkill')}
            aria-haspopup="menu"
            aria-expanded={showSkillsPopover}
          >
            <i className="iconfont icon-ico_jineng" style={{ fontSize: 16 }} />
          </button>
        </Tooltip>
        {/* 独立技能弹层：仅当技能按钮外显时挂载。
            收起进"＋"菜单（poolSkillsVisible=false）时必须卸载，否则这个不可见
            实例的 document mousedown 外点监听会把可见的子菜单弹层判定为"点击外部"关掉 */}
        {showSkillsPopover && poolSkillsVisible && (
          <SkillsPopover
            isOpen={showSkillsPopover}
            onClose={() => setShowSkillsPopover(false)}
            onSelectSkill={handleSelectSkill}
            onManageSkills={handleManageSkills}
            anchorRef={poolSkillsButtonRef}
            autoFocusSearch={false}
            officialFirst
          />
        )}
      </div>
      <Tooltip content={i18nService.t('kits')} position={TooltipPosition.Top} delay={250} contentClassName="bg-[#1d222e]/85 text-[#eef0f4] border-white/10 backdrop-blur-none">
        <div
          ref={poolKitsRef}
          className={`flex h-[34px] w-[34px] shrink-0 items-center justify-center ${poolKitsVisible ? '' : 'hidden'}`}
        >
          {kitsButton}
        </div>
      </Tooltip>
      <Tooltip content={i18nService.t('mediaModelPicker')} position={TooltipPosition.Top} delay={250} disabled={useUnifiedLargeInputControls || mediaModelPickerOpen} contentClassName="bg-[#1d222e]/85 text-[#eef0f4] border-white/10 backdrop-blur-none">
        <div
          ref={poolMediaRef}
          className={`flex h-[34px] shrink-0 items-center justify-center ${useUnifiedLargeInputControls ? 'w-auto' : 'w-[34px]'} ${poolMediaVisible ? '' : 'hidden'}`}
        >
          <MediaModelPicker
            draftKey={draftKey}
            disabled={disabled || voiceInputLocksEditing}
            splitTriggers={useUnifiedLargeInputControls}
            compactTriggers={useLargeToolbarCompactLayout}
            onOpenChange={setMediaModelPickerOpen}
          />
        </div>
      </Tooltip>
    </div>
  ) : null;

  const renderVoiceInputButton = (buttonClassName: string, iconClassName: string) => (
    <VoiceInputButton
      buttonClassName={buttonClassName}
      iconClassName={iconClassName}
      isLoggedIn={isLoggedIn}
      disabled={disabled}
      isQuotaExhausted={isAsrQuotaExhaustedToday}
      isRecording={isVoiceRecording}
      isRecognizing={isVoiceRecognizing}
      onClick={handleVoiceInputClick}
    />
  );
  const hasPromptText = Boolean(value.trim());
  const voiceRecordingUiState = getCoworkVoiceRecordingUiState({
    isLarge,
    isStreaming,
    isVoiceRecording,
  });

  const largeInputToolActions = (
    <div className={`flex min-w-0 items-center ${useLargeToolbarCompactLayout ? 'gap-0' : 'gap-0.5'}`}>
      {largeInputActions}
    </div>
  );
  
  const largeSendButtonSizeClass = 'h-8 w-8';
  const largeSendIconSizeClass = useCompactSendButton ? 'h-4 w-4' : 'h-[18px] w-[18px]';
  const largeVoiceInputButton = !remoteManaged ? renderVoiceInputButton(
    `flex ${largeSendButtonSizeClass} shrink-0 items-center justify-center rounded-full`,
    largeSendIconSizeClass,
  ) : null;

  const largeTaskStopButton = (
    <button
      type="button"
      onClick={handleStopClick}
      className="flex h-8 w-8 items-center justify-center rounded-full transition-all hover:opacity-90 active:scale-95 focus:outline-none focus:ring-2 focus:ring-primary/40"
      aria-label={stopButtonLabel}
      title={stopButtonLabel}
    >
      <TaskPauseIcon className="h-8 w-8" aria-hidden="true" />
    </button>
  );

  const canUseSubmitButton = canSubmit
    && (!isStreaming || streamingSubmitCanRun);
  const largeSubmitButton = (
    <button
      type="button"
      data-onboarding-target={isLarge && useHomeContextLayout ? 'home-prompt-send' : undefined}
      onClick={() => handleSubmit('button')}
      disabled={!canUseSubmitButton}
      className={`flex ${largeSendButtonSizeClass} shrink-0 items-center justify-center rounded-full transition-all ${
        canUseSubmitButton
          ? 'bg-neutral-950 text-white shadow-subtle hover:bg-neutral-800 active:scale-95 dark:bg-white dark:text-neutral-950 dark:hover:bg-neutral-200'
          : 'cursor-not-allowed bg-neutral-300 text-white dark:bg-neutral-700 dark:text-neutral-500'
      }`}
      aria-label={i18nService.t('sendMessage')}
      title={sendButtonTitle}
    >
      <i
        aria-hidden="true"
        className={`iconfont icon-NC_icon_fasong inline-flex items-center justify-center ${largeSendIconSizeClass}`}
        style={{ fontSize: useCompactSendButton ? 16 : 18, lineHeight: 1 }}
      />
    </button>
  );

  const largeSendButton = voiceRecordingUiState.showTaskStopButton
    ? largeTaskStopButton
    : largeSubmitButton;

  const handleAttachmentPreviewMouseDown = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (
      event.button !== 0
      || event.target !== event.currentTarget
      || disabled
      || voiceInputLocksEditing
    ) {
      return;
    }

    // The attachment row is part of the prompt surface. Keep the current
    // selection when its empty area is clicked instead of blurring the editor.
    event.preventDefault();
    inlineEditorRef.current?.focus();
    textareaRef.current?.focus();
  }, [disabled, voiceInputLocksEditing]);

  const attachmentPreviewContent = hasAttachments ? (
    <PromptAttachmentStrip onMouseDown={handleAttachmentPreviewMouseDown}>
      {attachments.map((attachment) => {
        if (attachment.imageEdit) {
          return (
            <ImageEditDraftCard
              key={attachment.path}
              request={attachment.imageEdit}
              onRemove={() => handleRemoveAttachment(attachment.path)}
            />
          );
        }
        if (isPastedTextAttachment(attachment)) {
          return (
            <PastedTextAttachmentCard
              key={attachment.path}
              path={attachment.path}
              text={attachment.pastedText}
              onRemove={handleRemoveAttachment}
              onInsertAsText={handleInsertPastedTextAsText}
            />
          );
        }
        const ml = mediaLabels.find(m => m.attachment.path === attachment.path);
        return (
          <AttachmentCard
            key={attachment.path}
            attachment={attachment}
            onRemove={handleRemoveAttachment}
            label={ml?.label}
          />
        );
      })}
    </PromptAttachmentStrip>
  ) : null;

  const largeAttachmentPreview = hasAttachments ? (
    <div>
      {attachmentPreviewContent}
    </div>
  ) : null;

  const selectedTextSnippetPreview = selectedTextSnippets.length > 0 ? (
    <div className={`${isCompact ? 'px-3 pt-2' : 'px-4 pt-3'}`}>
      <SelectedTextSnippetBadge
        snippets={selectedTextSnippets}
        onClear={() => dispatch(clearDraftSelectedTextSnippets(draftKey))}
        onRemove={(snippetId) => dispatch(removeDraftSelectedTextSnippet({ draftKey, snippetId }))}
      />
    </div>
  ) : null;

  const browserAnnotationPreview = browserAnnotationBatches.length > 0 ? (
    <div className={`${isCompact ? 'px-3 pt-2' : 'px-4 pt-3'}`}>
      <BrowserAnnotationAttachmentBadge
        draftKey={draftKey}
        batches={browserAnnotationBatches}
        onClear={() => {
          for (const batch of browserAnnotationBatches) {
            void window.electron?.artifact?.deleteBrowserAnnotationBatchAssets({
              draftKey,
              batchId: batch.id,
            });
          }
          dispatch(clearDraftBrowserAnnotationBatches(draftKey));
        }}
      />
    </div>
  ) : null;

  const handleEditQueuedSteer = (steer: CoworkPendingSteer, source: 'pending' | 'rejected') => {
    if (!sessionId) return;
    if (source === 'pending') {
      dispatch(removePendingSteer({ sessionId, steerId: steer.id }));
    } else {
      dispatch(removeRejectedSteer({ sessionId, steerId: steer.id }));
    }
    setValue(steer.text);
    dispatch(setDraftPrompt({ sessionId: draftKey, draft: steer.text }));
    dispatch(setDraftAttachments({ draftKey, attachments: steer.attachments ?? [] }));
    dispatch(setDraftSelectedTextSnippets({ draftKey, snippets: steer.selectedTextSnippets ?? [] }));
    dispatch(setDraftBrowserAnnotationBatches({ draftKey, batches: steer.browserAnnotations ?? [] }));
    placeCaretAtEndAfterRestore();
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const handleDeleteQueuedSteer = (steer: CoworkPendingSteer, source: 'pending' | 'rejected') => {
    if (!sessionId) return;
    if (source === 'pending') {
      dispatch(removePendingSteer({ sessionId, steerId: steer.id }));
    } else {
      dispatch(removeRejectedSteer({ sessionId, steerId: steer.id }));
    }
  };

  const handleSteerQueuedInput = (steer: CoworkPendingSteer) => {
    if (!sessionId || remoteManaged || disabled) return;
    if (!isStreaming) {
      logCoworkSteer(
        'debug',
        `submitting queued follow-up from idle click; `
        + `session=${sessionId}; id=${steer.id}; chars=${steer.text.length}.`,
      );
      void coworkService.submitQueuedFollowUp(sessionId, steer.id);
      return;
    }
    logCoworkSteer(
      'debug',
      `interrupting active turn for queued steer follow-up; `
      + `session=${sessionId}; id=${steer.id}; chars=${steer.text.length}.`,
    );
    void coworkService.interruptForQueuedFollowUp(sessionId, steer.id);
  };

  const shouldUseExternalSteerPreview = steerPreviewPortalTarget !== undefined;
  const renderSteerQueueItem = (
    steer: CoworkPendingSteer,
    source: 'pending' | 'rejected',
    options: { external?: boolean; separated?: boolean } = {},
  ) => {
    const isRejected = source === 'rejected';
    const displayText = steer.text || steer.attachments?.map(attachment => attachment.name).join(', ') || '';
    const title = isRejected && steer.error
      ? `${i18nService.t('coworkSteerRejected')}: ${steer.error}`
      : `${i18nService.t('coworkSteerQueued')}: ${displayText}`;
    const shapeClass = options.external
      ? ''
      : 'rounded-lg';
    const surfaceClass = options.external ? 'bg-transparent' : 'border border-border bg-surface-raised/70';
    const dividerClass = options.separated ? 'border-t border-border' : '';
    return (
      <div
        key={steer.id}
        role="status"
        title={title}
        aria-label={title}
        className={`flex min-w-0 items-center gap-2 px-2.5 py-1.5 text-xs ${shapeClass} ${surfaceClass} ${dividerClass} ${
          isRejected ? 'text-warning' : 'text-secondary'
        }`}
      >
        {isRejected
          ? <ExclamationTriangleIcon className="h-4 w-4 shrink-0 text-warning" />
          : <SteerQueueStatusIcon className="h-4 w-4 shrink-0" />}
        <span className={`shrink-0 font-medium ${isRejected ? 'text-warning' : 'text-foreground'}`}>
          {isRejected ? i18nService.t('coworkSteerRejected') : i18nService.t('coworkSteerQueued')}
        </span>
        <span className="min-w-0 flex-1 truncate">
          {displayText}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {!isRejected && (
            <button
              type="button"
              onClick={() => handleSteerQueuedInput(steer)}
              disabled={remoteManaged}
              className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-secondary transition-colors hover:bg-surface hover:text-primary disabled:cursor-not-allowed disabled:opacity-40"
              title={i18nService.t('coworkSteerInterruptTooltip')}
              aria-label={i18nService.t('coworkSteerInterruptTooltip')}
            >
              <SteerQueueIcon className="h-3.5 w-3.5" />
              <span>{i18nService.t('coworkSteer')}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => handleEditQueuedSteer(steer, source)}
            className="rounded-md p-1 text-secondary transition-colors hover:bg-surface hover:text-foreground"
            title={i18nService.t('edit')}
            aria-label={i18nService.t('edit')}
          >
            <EditIcon className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => handleDeleteQueuedSteer(steer, source)}
            className="rounded-md p-1 text-secondary transition-colors hover:bg-surface hover:text-foreground"
            title={i18nService.t('delete')}
            aria-label={i18nService.t('delete')}
          >
            <TrashIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  };

  const steerPreviewItems = [
    ...pendingSteers.map(steer => ({ steer, source: 'pending' as const })),
    ...rejectedSteers.map(steer => ({ steer, source: 'rejected' as const })),
  ];
  const externalSteerPreviewClass = `${isCompact ? 'mx-3' : 'mx-5'} max-h-[156px] overflow-y-auto rounded-t-2xl rounded-b-none border border-b-0 border-border bg-surface-raised/60`;
  const steerPreviewNode = steerPreviewItems.length > 0 ? (
    <div className={shouldUseExternalSteerPreview ? externalSteerPreviewClass : `${isCompact ? 'px-3 pt-2' : 'px-4 pt-3'}`}>
      <div className={shouldUseExternalSteerPreview ? '' : 'space-y-1.5'}>
        {steerPreviewItems.map(({ steer, source }, index) => renderSteerQueueItem(steer, source, {
          external: shouldUseExternalSteerPreview,
          separated: shouldUseExternalSteerPreview && index > 0,
        }))}
      </div>
    </div>
  ) : null;
  const steerPreview = steerPreviewNode
    ? steerPreviewPortalTarget
      ? createPortal(steerPreviewNode, steerPreviewPortalTarget)
      : shouldUseExternalSteerPreview ? null : steerPreviewNode
    : null;

  const goalActionsDisabled = disabled || voiceInputLocksEditing || !onGoalCommand;
  const shouldUseExternalGoalStatusBar = goalStatusBarPortalTarget !== undefined;
  const sessionGoalStatusBarNode = goal && !goalInputActive ? (() => {
    const summary = getGoalSummary(goal);
    const detail = goal.lastStatusNote
      ? `${summary}: ${goal.objective} - ${goal.lastStatusNote}`
      : `${summary}: ${goal.objective}`;
    const canTogglePause = goal.status !== CoworkGoalStatus.Complete;
    const pauseCommand = goal.status === CoworkGoalStatus.Active ? '/goal pause' : '/goal resume';
    const pauseLabel = goal.status === CoworkGoalStatus.Active
      ? i18nService.t('coworkGoalPause')
      : i18nService.t('coworkGoalResume');
    return (
      <div className={shouldUseExternalGoalStatusBar ? '' : `${isCompact ? 'px-3 pt-2' : 'px-4 pt-3'}`}>
        <div
          role="status"
          title={detail}
          aria-label={detail}
          className={`flex min-w-0 items-center ${isPanelOpen ? 'gap-1' : 'gap-2'} border border-border bg-surface-raised/60 px-2.5 py-1.5 text-xs text-secondary ${
            shouldUseExternalGoalStatusBar
              ? `${isCompact ? 'mx-3' : 'mx-5'} ${goalStatusBarAttached ? 'rounded-t-2xl rounded-b-none border-b-0' : 'rounded-xl'}`
              : 'rounded-xl shadow-subtle'
          }`}
        >
          <GoalIcon className={`h-4 w-4 shrink-0 ${
            goal.status === CoworkGoalStatus.Active
              ? 'text-primary'
              : goal.status === CoworkGoalStatus.Complete
                ? 'text-green-600 dark:text-green-400'
                : 'text-warning'
          }`} />
          <span className="shrink-0 font-semibold text-foreground">{summary}</span>
          <span className="min-w-0 flex-1 truncate">{goal.objective}</span>
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={() => handleOpenGoalEditModal(goal.objective)}
              disabled={goalActionsDisabled}
              className="rounded-md p-1 text-secondary transition-colors hover:bg-surface hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
              title={i18nService.t('coworkGoalEdit')}
              aria-label={i18nService.t('coworkGoalEdit')}
            >
              <EditIcon className="h-3.5 w-3.5" />
            </button>
            {canTogglePause && (
              <button
                type="button"
                onClick={() => handleGoalCommandClick(pauseCommand)}
                disabled={goalActionsDisabled}
                className="rounded-md p-1 text-secondary transition-colors hover:bg-surface hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                title={pauseLabel}
                aria-label={pauseLabel}
              >
                {goal.status === CoworkGoalStatus.Active
                  ? <PauseCircleIcon className="h-3.5 w-3.5" />
                  : <PlayCircleIcon className="h-3.5 w-3.5" />}
              </button>
            )}
            <button
              type="button"
              onClick={() => handleGoalCommandClick('/goal clear')}
              disabled={goalActionsDisabled}
              className="rounded-md p-1 text-secondary transition-colors hover:bg-surface hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
              title={i18nService.t('coworkGoalClear')}
              aria-label={i18nService.t('coworkGoalClear')}
            >
              <TrashIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    );
  })() : null;
  const sessionGoalStatusBar = sessionGoalStatusBarNode
    ? goalStatusBarPortalTarget
      ? createPortal(sessionGoalStatusBarNode, goalStatusBarPortalTarget)
      : shouldUseExternalGoalStatusBar ? null : sessionGoalStatusBarNode
    : null;

  const planModeBadge = isPlanMode ? (
    <button
      type="button"
      onClick={handleDisablePlanMode}
      className={ACTIVE_CONTEXT_BADGE_BUTTON_CLASS}
      title={i18nService.t('coworkClearPlanMode')}
      aria-label={i18nService.t('coworkClearPlanMode')}
    >
      <span className={ACTIVE_CONTEXT_BADGE_ICON_WRAP_CLASS}>
        <PlanModeIcon className={ACTIVE_CONTEXT_BADGE_ICON_CLASS} />
        <XMarkIcon className={ACTIVE_CONTEXT_BADGE_REMOVE_ICON_CLASS} />
      </span>
      <span className="min-w-0 truncate">
        {i18nService.t('coworkPlanMode')}
      </span>
    </button>
  ) : null;

  const steerModeBadge = steerInputActive ? (
    <button
      type="button"
      onClick={handleToggleSteerInput}
      className={ACTIVE_CONTEXT_BADGE_BUTTON_CLASS}
      title={i18nService.t('coworkSteerExit')}
      aria-label={i18nService.t('coworkSteerExit')}
    >
      <span className={ACTIVE_CONTEXT_BADGE_ICON_WRAP_CLASS}>
        <ArrowDownRightIcon className={ACTIVE_CONTEXT_BADGE_ICON_CLASS} />
      </span>
      <span className="max-w-[120px] truncate">{i18nService.t('coworkSteer')}</span>
      <XMarkIcon className={ACTIVE_CONTEXT_BADGE_REMOVE_ICON_CLASS} />
    </button>
  ) : null;

  const goalModeBadge = goalInputActive ? (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        resetGoalInput(true);
      }}
      className={ACTIVE_CONTEXT_BADGE_BUTTON_CLASS}
      title={i18nService.t('coworkGoalClearInputMode')}
      aria-label={i18nService.t('coworkGoalClearInputMode')}
    >
      <span className={ACTIVE_CONTEXT_BADGE_ICON_WRAP_CLASS}>
        <GoalIcon className={ACTIVE_CONTEXT_BADGE_ICON_CLASS} />
        <XMarkIcon className={ACTIVE_CONTEXT_BADGE_REMOVE_ICON_CLASS} />
      </span>
      <span className="min-w-0 truncate">
        {i18nService.t('coworkGoal')}
      </span>
    </button>
  ) : null;

  const compactAttachmentPreview = hasAttachments ? (
    <div className="mb-2 max-h-[164px] overflow-y-auto rounded-xl bg-black/[0.035] p-2 dark:bg-white/[0.055]">
      {attachmentPreviewContent}
    </div>
  ) : null;

  const activeContextRow = isLarge && hasActiveNonSkillContext ? (
    <div
      className={`flex cursor-text flex-wrap items-center gap-x-2 gap-y-1 px-4 ${isCompact ? 'pt-2' : 'pt-4'}`}
      onClick={() => {
        if (!disabled && !voiceInputLocksEditing) {
          inlineEditorRef.current?.focus();
          textareaRef.current?.focus();
        }
      }}
    >
      {steerInputActive && <ActiveKitBadge />}
      {goalModeBadge}
      {planModeBadge}
      {steerModeBadge}
    </div>
  ) : null;
  const textareaPlaceholder = steerInputActive
    ? i18nService.t('coworkSteerPlaceholder')
    : goalInputActive
      ? i18nService.t('coworkGoalInputPlaceholder')
      : placeholder;

  const renderMentionTextarea = ({
    rows,
    placeholder: textareaPlaceholderText,
    style,
    wrapperClassName = 'relative w-full',
  }: {
    rows: number;
    placeholder: string;
        style?: React.CSSProperties;
        wrapperClassName?: string;
      }) => {
        const inlineSkills = visibleActiveSkillIds
          .map(skillKey => skills.find(skill => skill.skillKey === skillKey))
          .filter((skill): skill is Skill => skill !== undefined)
          .map(skill => ({ skillKey: skill.skillKey, name: resolveInstalledSkillNameSync(skill) }));

        if (isLarge && !steerInputActive) {
          return (
            <InlineSkillEditor
              ref={inlineEditorRef}
              value={value}
              skills={inlineSkills}
              kits={activeKitIds.flatMap((kitId) => {
                const kit = marketplaceKits.find(item => item.id === kitId);
                return kit ? [{ id: kit.id, name: resolveLocalizedText(kit.name) }] : [];
              })}
              placeholder={voiceRecordingUiState.shouldHideInputPlaceholder ? '' : textareaPlaceholderText}
              disabled={disabled || voiceInputLocksEditing}
              className={`${textareaClass} relative z-10`}
              placeholderClassName={textareaClass}
              wrapperClassName={wrapperClassName}
              style={{ ...style, minHeight: `${minHeight}px`, maxHeight: `${maxHeight}px` }}
              onChange={(newValue, caretOffset) => {
                setValue(newValue);
                const mentionTrigger = mediaLabels.length > 0
                  ? resolveMediaMentionTrigger(newValue, caretOffset)
                  : null;
                if (mentionTrigger) {
                  setMentionPickerOpen(true);
                  setMentionFilter(mentionTrigger.filter);
                  setMentionCursorPos(mentionTrigger.cursorPos);
                } else {
                  setMentionPickerOpen(false);
                }
              }}
              onKeyDown={(event) => handleKeyDown(event as unknown as React.KeyboardEvent<HTMLTextAreaElement>)}
              onPaste={(event) => handlePaste(event as unknown as React.ClipboardEvent<HTMLTextAreaElement>)}
              onRemoveSkill={handleRemoveVisibleSkill}
              onRemoveKit={(kitId) => dispatch(setActiveKitIds(activeKitIds.filter(id => id !== kitId)))}
            />
          );
        }

        return (
        <div className={wrapperClassName}>
      {activeTextareaValue && hasMediaMentionHighlight && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
        >
          <div
            className={`${textareaClass} whitespace-pre-wrap break-words text-transparent`}
            style={{
              ...style,
              transform: `translateY(-${textareaScrollTop}px)`,
            }}
          >
            {mediaMentionSegments.map((segment, idx) => (
              segment.kind === MediaMentionSegmentKind.Mention ? (
                <span
                  key={`${segment.kind}-${idx}`}
                  className="rounded bg-primary/15 text-transparent"
                >
                  {segment.text}
                </span>
              ) : (
                <React.Fragment key={`${segment.kind}-${idx}`}>
                  {segment.text}
                </React.Fragment>
              )
            ))}
            <span>{'\u200b'}</span>
          </div>
        </div>
      )}
        <textarea
          ref={textareaRef}
          data-onboarding-target={isLarge && useHomeContextLayout ? 'home-prompt-textarea' : undefined}
          value={activeTextareaValue}
        onChange={handleTextareaChange}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onScroll={handleTextareaScroll}
        placeholder={voiceRecordingUiState.shouldHideInputPlaceholder ? '' : textareaPlaceholderText}
        disabled={disabled || voiceInputLocksEditing}
        rows={rows}
        className={`${textareaClass} relative z-10 ${isLarge && showReadOnlyContext && !useHomeContextLayout ? 'cowork-continuation-prompt' : ''}`}
        style={{
          ...style,
          caretColor: 'var(--lobster-text-primary)',
          }}
        />
      </div>
      );
  };

  const readOnlyContextRow = isLarge && showReadOnlyContext && !useHomeContextLayout ? (
    <div className="h-[50px] shrink-0 rounded-b-2xl pl-[26px] pr-4 grid grid-cols-[minmax(0,1fr)_auto] items-center bg-transparent">
      <div ref={readOnlyContextGroupRef} className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          onClick={() => handleFolderSelectButton(showFolderMenu)}
          className={`flex h-7 items-center rounded-lg text-[13px] text-[#585858] transition-colors hover:text-foreground ${
            isReadOnlyContextCompact
              ? 'w-7 flex-none justify-start'
              : 'min-w-0 shrink gap-1.5 pl-0 pr-2'
          }`}
          title={workingDirectory || i18nService.t('noFolderSelected')}
          aria-label={i18nService.t('coworkOpenFolder')}
        >
          <i
            aria-hidden="true"
            className="iconfont icon-Nw_icon_wenjianjia1 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center"
            style={{ fontSize: 14, lineHeight: 1 }}
          />
          {!isReadOnlyContextCompact && (
            <span className="min-w-0 truncate">
              {truncatePath(workingDirectory, ContextLabelMaxLength.Folder)}
            </span>
          )}
          {!isReadOnlyContextCompact && (
            <i
              aria-hidden="true"
              className={`iconfont icon-icon_xiala inline-flex h-3 w-3 shrink-0 items-center justify-center transition-transform duration-200 ${showFolderMenu ? 'rotate-180' : ''}`}
              style={{ fontSize: 12, lineHeight: 1 }}
            />
          )}
        </button>
        <FolderSelectorPopover
          isOpen={showFolderMenu}
          onClose={() => setShowFolderMenu(false)}
          onSelectFolder={handleFolderSelect}
          anchorRef={folderButtonRef as React.RefObject<HTMLElement>}
          customRecentFolders={showFolderSelector && workingDirectory?.trim() ? [workingDirectory] : undefined}
        />
        <div
          className={`flex h-7 items-center rounded-lg text-[13px] text-[#585858] ${
            isReadOnlyContextCompact
              ? 'w-7 flex-none justify-center'
              : 'min-w-0 shrink gap-1.5 px-2'
          }`}
          title={`${i18nService.t('coworkCurrentAgent')}: ${readOnlyContextAgentName}`}
        >
          {readOnlyContextAgentId === 'main' ? (
            <img
              src={`${import.meta.env.BASE_URL}new/left-zhuoxiaoxing.png`}
              alt=""
              aria-hidden="true"
              className="h-4 w-4 shrink-0 object-contain"
              draggable={false}
            />
          ) : (
            <AgentContextAvatar agent={readOnlyContextAgentForDisplay} />
          )}
          {!isReadOnlyContextCompact && (
            <span className="min-w-0 truncate">{readOnlyContextAgentLabel}</span>
          )}
        </div>
      </div>
      {readOnlyContextTrailingText ? (
        <span className="pointer-events-none col-start-2 min-w-0 max-w-full justify-self-end select-none truncate text-right text-[12px] text-[#B5B5B5]">
          {readOnlyContextTrailingText}
        </span>
      ) : (
        <div aria-hidden="true" />
      )}
    </div>
  ) : null;

  const voiceQuotaLimitSeconds = asrQuota.limitSecondsToday
    ?? (isAsrSubscribed ? DEFAULT_SUBSCRIBED_ASR_LIMIT_SECONDS : DEFAULT_FREE_ASR_LIMIT_SECONDS);
  const voiceQuotaLimitText = formatVoiceInputQuotaLimit(voiceQuotaLimitSeconds);
  const voiceSubscribedQuotaLimitText = formatVoiceInputQuotaLimit(DEFAULT_SUBSCRIBED_ASR_LIMIT_SECONDS);
  const voiceQuotaDescription = i18nService
    .t(isAsrSubscribed ? 'voiceInputQuotaExhaustedSubscribedDesc' : 'voiceInputQuotaExhaustedFreeDesc')
    .replace('{limit}', voiceQuotaLimitText)
    .replace('{subscriptionLimit}', voiceSubscribedQuotaLimitText);
  const handleVoiceQuotaPrimary = () => {
    setShowVoiceQuotaPrompt(false);
  };
  const normalizedGoalEditDraft = goalEditDraft.trim();
  const canSaveGoalEdit = Boolean(
    goal
    && normalizedGoalEditDraft
    && normalizedGoalEditDraft !== goal.objective.trim()
    && !goalEditSaving
  );

  return (
    <div data-skin-prompt-input="true" className="relative">
      {goalEditModalOpen && (
        <Modal
          onClose={handleCloseGoalEditModal}
          overlayClassName="fixed inset-0 z-[10050] flex items-center justify-center modal-backdrop px-4"
          className="w-full max-w-xl rounded-2xl border border-border bg-surface p-6 shadow-modal"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="cowork-goal-edit-title"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                handleCloseGoalEditModal();
              }
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void handleSubmitGoalEditModal();
              }
            }}
          >
            <div className="mb-5 flex items-start justify-between gap-4">
              <div className="flex flex-col gap-4">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-surface-raised text-secondary">
                  <GoalIcon className="h-5 w-5" />
                </div>
                <h2 id="cowork-goal-edit-title" className="text-xl font-semibold text-foreground">
                  {i18nService.t('coworkGoalEdit')}
                </h2>
              </div>
              <button
                type="button"
                onClick={handleCloseGoalEditModal}
                disabled={goalEditSaving}
                className="rounded-lg p-1.5 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                aria-label={i18nService.t('cancel')}
                title={i18nService.t('cancel')}
              >
                <XMarkIcon className="h-4 w-4" />
              </button>
            </div>
            <textarea
              ref={goalEditTextareaRef}
              value={goalEditDraft}
              onChange={(event) => setGoalEditDraft(event.target.value)}
              disabled={goalEditSaving}
              placeholder={i18nService.t('coworkGoalInputPlaceholder')}
              className="min-h-[220px] w-full resize-none rounded-xl border border-border bg-background px-4 py-3 text-sm leading-6 text-foreground outline-none transition-colors placeholder:text-muted focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:cursor-not-allowed disabled:opacity-70"
            />
            <div className="mt-4 flex justify-end gap-3">
              <button
                type="button"
                onClick={handleCloseGoalEditModal}
                disabled={goalEditSaving}
                className="rounded-xl bg-surface-raised px-5 py-2 text-sm font-medium text-foreground transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                {i18nService.t('cancel')}
              </button>
              <button
                type="button"
                onClick={() => void handleSubmitGoalEditModal()}
                disabled={!canSaveGoalEdit}
                className="rounded-xl bg-foreground px-5 py-2 text-sm font-medium text-background transition-colors hover:opacity-90 disabled:cursor-not-allowed disabled:bg-surface-hover disabled:text-muted disabled:opacity-100"
              >
                {i18nService.t('save')}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {showSessionLockRecoveryConfirm && (
        <Modal
          onClose={() => !isRecoveringSessionLock && setShowSessionLockRecoveryConfirm(false)}
          overlayClassName="fixed inset-0 z-[10050] flex items-center justify-center modal-backdrop px-4"
          className="w-full max-w-md rounded-xl border border-border bg-surface p-5 shadow-modal"
        >
          <div role="dialog" aria-modal="true" aria-labelledby="cowork-session-lock-recovery-title">
            <h2 id="cowork-session-lock-recovery-title" className="text-base font-semibold text-foreground">
              {i18nService.t('coworkSessionLockRecoveryTitle')}
            </h2>
            <p className="mt-2 text-sm leading-6 text-secondary">
              {i18nService.t('coworkSessionLockRecoveryConfirm')}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowSessionLockRecoveryConfirm(false)}
                disabled={isRecoveringSessionLock}
                className="rounded-md px-3 py-2 text-sm text-secondary hover:bg-surface-raised disabled:opacity-50"
              >
                {i18nService.t('cancel')}
              </button>
              <button
                type="button"
                onClick={() => void handleRecoverSessionLock()}
                disabled={isRecoveringSessionLock}
                className="rounded-md bg-destructive px-3 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {isRecoveringSessionLock
                  ? i18nService.t('coworkSessionLockRecovering')
                  : i18nService.t('coworkSessionLockTerminateAndRecover')}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {showLongSessionLockRecovery && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-secondary">
          <span>{i18nService.t('coworkSessionLockLongRunning')}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleStartNewConversationAfterLock}
              className="rounded-md px-2 py-1 font-medium text-primary hover:bg-background"
            >
              {i18nService.t('coworkSessionLockNewConversation')}
            </button>
            <button
              type="button"
              onClick={() => setShowSessionLockRecoveryConfirm(true)}
              className="rounded-md px-2 py-1 font-medium text-destructive hover:bg-background"
            >
              {i18nService.t('coworkSessionLockTerminateAndRecover')}
            </button>
          </div>
        </div>
      )}
      {!isLarge && compactAttachmentPreview}
      {!isLarge && selectedTextSnippetPreview}
      {!isLarge && browserAnnotationPreview}
      {!isLarge && steerPreview}
      {imageVisionHint && (
        <div className="mb-2 flex items-start gap-1.5 rounded-md bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 px-2.5 py-1.5 text-xs text-amber-700 dark:text-amber-400">
          <ExclamationTriangleIcon className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
          <span>
            {i18nService.t('imageVisionHint')}
          </span>
          <button
            type="button"
            onClick={() => setImageVisionHint(false)}
            className="ml-auto flex-shrink-0 rounded-full p-0.5 hover:bg-amber-200/50 dark:hover:bg-amber-800/50"
          >
            <XMarkIcon className="h-3 w-3" />
          </button>
        </div>
      )}
      <div
        className={enhancedContainerClass}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {isDraggingFiles && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-[inherit] bg-primary/10 text-xs font-medium text-primary">
            {i18nService.t('coworkDropFileHint')}
          </div>
        )}
        {showNewUserWelcomeLockOverlay && (
          <div className="absolute inset-0 z-40 flex items-center justify-center rounded-[inherit] bg-white/75 backdrop-blur-[1.5px] dark:bg-black/45">
            <button
              type="button"
              onClick={() => { void handleNewUserWelcomeLogin(); }}
              disabled={newUserWelcomeLoginPending}
              className="sidebar-login-rainbow chat-login-experience-action relative inline-flex h-9 w-[8.5rem] items-center justify-center whitespace-nowrap rounded-lg px-5 text-base font-medium leading-none transition-[filter,transform] disabled:cursor-wait disabled:opacity-75"
              aria-label={i18nService.t('newUserWelcomeInputLockedLabel')}
            >
              <span className="relative">
                {i18nService.t('newUserOnboardingStartExperience')}
              </span>
            </button>
          </div>
        )}
        {isLarge ? (
          useHomeContextLayout ? (
            <div data-onboarding-target="home-prompt" className="relative">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 h-[58px] rounded-b-2xl bg-[#F3F4F6] dark:bg-white/[0.05]"
              />
              <div
                className={largePromptSurfaceClass}
              >
                {largeAttachmentPreview}
                {selectedTextSnippetPreview}
                {browserAnnotationPreview}
                {steerPreview}
                {sessionGoalStatusBar}
                {activeContextRow}
                {renderMentionTextarea({
                  rows: 2,
                  placeholder: textareaPlaceholder,
                  style: { minHeight: `${minHeight}px` },
                  wrapperClassName: 'relative min-h-0 w-full flex-1 overflow-hidden',
                })}
                {mentionPickerOpen && (
                  <MediaMentionPicker
                    items={mediaLabels}
                    filter={mentionFilter}
                    position={mentionPickerPosition}
                    onSelect={handleMentionSelect}
                    onDismiss={() => setMentionPickerOpen(false)}
                  />
                )}
                <div ref={largeToolbarRef} className={`relative flex items-center justify-between ${largeToolbarGapClass} pl-3 pr-4 pb-2 pt-1`}>
                  {voiceRecordingUiState.showFooterRecordingStatus && (
                    <div className="pointer-events-none absolute inset-x-0 top-1/2 z-20 flex -translate-y-1/2 justify-center">
                      <VoiceInputRecordingStatus
                        elapsedSeconds={recordingElapsedSeconds}
                        showHint={!hasPromptText}
                      />
                    </div>
                  )}
                  <div ref={poolContainerRef} className={`flex min-w-0 flex-1 items-center ${largeToolbarControlGapClass}`}>
                    {voiceRecordingUiState.showLargeInputControls && largeInputToolActions}
                  </div>
                  <div className={`flex min-w-0 items-center ${largeToolbarControlGapClass}`}>
                    {contextUsageControl}
                    {voiceRecordingUiState.showLargeModelSelector && largeModelSelector}
                    {largeVoiceInputButton}
                    {largeSendButton}
                  </div>
                </div>
              </div>
              <div
                data-skin-prompt-context-footer="true"
                className={`${LARGE_PROMPT_CONTEXT_FOOTER_CLASS} relative z-10 flex flex-wrap items-center gap-1 bg-[#F3F4F6] dark:bg-white/[0.05]`}
              >
                {showFolderSelector && (
                  <div className="relative min-w-0 shrink">
                    <button
                      ref={folderButtonRef as React.RefObject<HTMLButtonElement>}
                      type="button"
                      onClick={() => {
                        setShowFolderMenu(!showFolderMenu);
                      }}
                      aria-expanded={showFolderMenu}
                      className={`flex h-7 max-w-[260px] items-center gap-1.5 rounded-lg px-2 text-[13px] text-[#585858] transition-colors hover:text-foreground ${
                        showFolderRequiredWarning
                          ? 'ring-1 ring-warning text-warning animate-shake'
                          : `${
                            showFolderMenu ? 'text-foreground' : ''
                          }`
                      }`}
                    >
                      <i
                        aria-hidden="true"
                        className="iconfont icon-Nw_icon_wenjianjia1 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center"
                        style={{ fontSize: 14, lineHeight: 1 }}
                      />
                      <span className="min-w-0 truncate">
                        {truncatePath(workingDirectory, ContextLabelMaxLength.Folder)}
                      </span>
                      <i aria-hidden="true" className={`iconfont icon-icon_xiala inline-flex h-3 w-3 shrink-0 items-center justify-center transition-transform duration-200 ${showFolderMenu ? 'rotate-180' : ''} [&::before]:w-full [&::before]:shrink-0 [&::before]:text-left`} style={{ fontSize: 12, lineHeight: 1 }} />
                    </button>
                    <FolderSelectorPopover
                      isOpen={showFolderMenu}
                      onClose={() => setShowFolderMenu(false)}
                      onSelectFolder={handleFolderSelect}
                      anchorRef={folderButtonRef as React.RefObject<HTMLElement>}
                      portal
                      customRecentFolders={showFolderSelector && workingDirectory?.trim() ? [workingDirectory] : undefined}
                    />
                    {showFolderRequiredWarning && (
                      <div className="absolute left-0 top-full z-10 mt-1 whitespace-nowrap rounded-md bg-surface-raised px-2 py-1 text-xs text-warning shadow-subtle animate-fade-in-up">
                        {i18nService.t('coworkSelectFolderFirst')}
                      </div>
                    )}
                  </div>
                )}
                <div className={`relative min-w-0 shrink ${showFolderSelector ? 'ml-2' : ''}`}>
                  <button
                    ref={agentButtonRef}
                    type="button"
                    onClick={() => {
                      setShowAgentMenu(!showAgentMenu);
                    }}
                    className={`flex h-7 items-center gap-1 rounded-lg px-2 text-[13px] text-[#585858] transition-colors hover:text-foreground ${
                      showAgentMenu ? 'text-foreground' : ''
                    }`}
                    aria-expanded={showAgentMenu}
                    aria-label={i18nService.t('coworkSelectAgent')}
                    title={`${i18nService.t('coworkCurrentAgent')}: ${currentAgentName}`}
                  >
                    {currentAgentId === 'main' ? (
                      <img
                        src={`${import.meta.env.BASE_URL}new/left-zhuoxiaoxing.png`}
                        alt=""
                        aria-hidden="true"
                        className="h-4 w-4 shrink-0 object-contain"
                        draggable={false}
                      />
                    ) : (
                      <AgentContextAvatar agent={currentAgentForDisplay} />
                    )}
                    <span className="min-w-0 truncate">{homeContextAgentName}</span>
                    <i aria-hidden="true" className={`iconfont icon-icon_xiala inline-flex h-3 w-3 shrink-0 items-center justify-center transition-transform duration-200 ${showAgentMenu ? 'rotate-180' : ''} [&::before]:w-full [&::before]:shrink-0 [&::before]:text-left`} style={{ fontSize: 12, lineHeight: 1 }} />
                  </button>
                  {showAgentMenu && (
                    <div
                      ref={agentMenuRef}
                      className="absolute bottom-full left-0 z-50 mb-1 max-h-64 w-64 overflow-y-auto rounded-xl border border-border bg-surface py-1 shadow-popover"
                    >
                      {agentOptions.map((agent) => {
                        const isSelectedAgent = agent.id === currentAgentId;
                        return (
                          <button
                            key={agent.id}
                            type="button"
                            onClick={() => handleSelectAgent(agent.id)}
                            aria-pressed={isSelectedAgent}
                            className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-surface-raised ${
                              isSelectedAgent ? 'bg-surface-raised/70 text-foreground' : 'text-foreground'
                            }`}
                          >
                            <AgentContextAvatar agent={agent} />
                            <span className="min-w-0 flex-1 truncate">{getAgentDisplayName(agent)}</span>
                            <span aria-hidden="true" className="flex h-4 w-4 shrink-0 items-center justify-center">
                              {isSelectedAgent && <ModelSelectionCheckIcon />}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
                <span className="ml-auto flex h-full shrink-0 items-center text-[12px] leading-[22px] text-[#B5B5B5]">
                  {i18nService.t('aiGeneratedDisclaimer')}
                </span>
              </div>
            </div>
          ) : (
            <>
              {largeAttachmentPreview}
              {selectedTextSnippetPreview}
              {browserAnnotationPreview}
              {steerPreview}
              {sessionGoalStatusBar}
              {activeContextRow}
              {renderMentionTextarea({
                rows: isCompact ? 1 : 2,
                placeholder: textareaPlaceholder,
                style: { minHeight: `${minHeight}px` },
                wrapperClassName: 'relative min-h-0 w-full flex-1 overflow-hidden',
              })}
              {mentionPickerOpen && (
                <MediaMentionPicker
                  items={mediaLabels}
                  filter={mentionFilter}
                  position={mentionPickerPosition}
                  onSelect={handleMentionSelect}
                  onDismiss={() => setMentionPickerOpen(false)}
                />
              )}
              <div ref={largeToolbarRef} className={`relative flex items-center justify-between ${largeToolbarGapClass} px-4 pb-2 pt-1`}>
                {voiceRecordingUiState.showFooterRecordingStatus && (
                  <div className="pointer-events-none absolute inset-x-0 top-1/2 z-20 flex -translate-y-1/2 justify-center">
                    <VoiceInputRecordingStatus
                      elapsedSeconds={recordingElapsedSeconds}
                      showHint={!hasPromptText}
                    />
                  </div>
                )}
                <div ref={poolContainerRef} className={`relative flex min-w-0 flex-1 items-center ${largeToolbarControlGapClass}`}>
                  {showFolderSelector && (
                    <>
                      <div className="flex items-center">
                        <button
                          ref={folderButtonRef as React.RefObject<HTMLButtonElement>}
                          type="button"
                          onClick={() => setShowFolderMenu(!showFolderMenu)}
                          className={`flex items-center gap-1.5 pl-[6px] pr-1.5 py-1.5 rounded-lg text-sm transition-colors ${
                            showFolderRequiredWarning
                              ? 'ring-1 ring-warning text-warning animate-shake'
                              : 'text-secondary hover:bg-surface-raised hover:text-foreground'
                          }`}
                        >
                          <i
                            aria-hidden="true"
                            className="iconfont icon-Nw_icon_wenjianjia1 inline-flex h-4 w-4 flex-shrink-0 items-center justify-center"
                            style={{ fontSize: 16, lineHeight: 1 }}
                          />
                          <span className="max-w-[150px] truncate text-xs">
                            {truncatePath(workingDirectory)}
                          </span>
                          {workingDirectory && (
                            <span
                              role="button"
                              tabIndex={-1}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleFolderSelect('');
                              }}
                              className="flex-shrink-0 ml-0.5 p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 transition-colors"
                            >
                              <XMarkIcon className="h-3 w-3" />
                            </span>
                          )}
                        </button>
                      </div>
                      <FolderSelectorPopover
                        isOpen={showFolderMenu}
                        onClose={() => setShowFolderMenu(false)}
                        onSelectFolder={handleFolderSelect}
                        anchorRef={folderButtonRef as React.RefObject<HTMLElement>}
                        customRecentFolders={showFolderSelector && workingDirectory?.trim() ? [workingDirectory] : undefined}
                      />
                      {showFolderRequiredWarning && (
                        <div className="absolute left-0 top-full mt-1 px-2 py-1 rounded-md bg-surface-raised text-warning text-xs whitespace-nowrap animate-fade-in-up shadow-subtle z-10">
                          {i18nService.t('coworkSelectFolderFirst')}
                        </div>
                      )}
                    </>
                  )}
                  {voiceRecordingUiState.showLargeInputControls && largeInputToolActions}
                </div>
                <div className={`flex min-w-0 items-center ${largeToolbarControlGapClass}`}>
                  {contextUsageControl}
                  {voiceRecordingUiState.showLargeModelSelector && largeModelSelector}
                  {largeVoiceInputButton}
                  {largeSendButton}
                </div>
              </div>
            </>
          )
        ) : (
          <>
            {renderMentionTextarea({
              rows: 1,
              placeholder,
              wrapperClassName: 'relative flex-1',
            })}
            {mentionPickerOpen && (
              <MediaMentionPicker
                items={mediaLabels}
                filter={mentionFilter}
                position={mentionPickerPosition}
                onSelect={handleMentionSelect}
                onDismiss={() => setMentionPickerOpen(false)}
              />
            )}

            {!remoteManaged && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleAddFile}
                  className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg text-secondary hover:bg-surface-raised hover:text-foreground transition-colors"
                  title={i18nService.t('coworkAddFile')}
                  aria-label={i18nService.t('coworkAddFile')}
                  disabled={disabled || isAddingFile || voiceInputLocksEditing}
                >
                  <PaperClipIcon className="h-5 w-5" />
                </button>
                {renderVoiceInputButton(
                  'flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full',
                  'h-5 w-5',
                )}
              </div>
            )}

            {isStreaming ? (
              <div className="flex flex-shrink-0 items-center gap-3">
                {contextUsageControl}
                <button
                  type="button"
                  onClick={handleStopClick}
                  className="flex h-[34px] w-[34px] items-center justify-center rounded-full transition-all hover:opacity-90 active:scale-95 focus:outline-none focus:ring-2 focus:ring-primary/40"
                  aria-label={stopButtonLabel}
                  title={stopButtonLabel}
                >
                  <TaskPauseIcon className="h-[34px] w-[34px]" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <div className="flex flex-shrink-0 items-center gap-3">
                {contextUsageControl}
                <button
                  type="button"
                  onClick={() => handleSubmit('button')}
                  disabled={!canSubmit}
                  className={`flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full transition-all ${
                    canSubmit
                      ? 'bg-neutral-950 text-white shadow-subtle hover:bg-neutral-800 active:scale-95 dark:bg-white dark:text-neutral-950 dark:hover:bg-neutral-200'
                      : 'cursor-not-allowed bg-neutral-300 text-white dark:bg-neutral-700 dark:text-neutral-500'
                  }`}
                  aria-label={i18nService.t('sendMessage')}
                  title={sendButtonTitle}
                >
                  <i
                    aria-hidden="true"
                    className="iconfont icon-NC_icon_fasong inline-flex h-[17px] w-[17px] items-center justify-center"
                    style={{ fontSize: 17, lineHeight: 1 }}
                  />
                </button>
              </div>
            )}
          </>
        )}
      </div>
      {readOnlyContextRow}
      {modelAccessPrompt && (
        <ModelAccessPromptModal
          promptKind={modelAccessPrompt}
          onClose={() => setModelAccessPrompt(null)}
        />
      )}
      {showVoiceLoginPrompt && (
        <ModelAccessPromptModal
          promptKind={ModelAccessPromptKind.Login}
          titleKey="voiceInputLoginTitle"
          descriptionKey="voiceInputLoginDesc"
          onClose={() => setShowVoiceLoginPrompt(false)}
        />
      )}
      {showVoiceQuotaPrompt && (
        <Modal
          onClose={() => setShowVoiceQuotaPrompt(false)}
          overlayClassName="fixed inset-0 z-[10050] flex items-center justify-center modal-backdrop px-4"
          className="modal-content w-full max-w-sm rounded-2xl border border-border bg-surface p-5 shadow-modal"
        >
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="text-base font-semibold leading-6 text-foreground">
                {i18nService.t('voiceInputQuotaExhaustedTitle')}
              </div>
              <div className="mt-1.5 text-sm leading-5 text-secondary">
                {voiceQuotaDescription}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowVoiceQuotaPrompt(false)}
              className="-mr-1 -mt-1 rounded-lg p-1 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
              aria-label={i18nService.t('close')}
            >
              <XMarkIcon className="h-5 w-5" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => { void handleVoiceQuotaPrimary(); }}
            className="mt-5 w-full rounded-lg bg-primary px-3 py-2.5 text-sm font-medium text-white transition-colors hover:bg-primary/90"
          >
            {i18nService.t('voiceInputQuotaAcknowledge')}
          </button>
        </Modal>
      )}
    </div>
  );
  }
);

CoworkPromptInput.displayName = 'CoworkPromptInput';

export default CoworkPromptInput;
