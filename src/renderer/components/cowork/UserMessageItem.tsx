import { ArrowPathIcon, ChatBubbleLeftIcon } from '@heroicons/react/24/outline';
import type { CoworkBrowserAnnotationMessageBatch } from '@shared/cowork/browserAnnotations';
import React, { useCallback, useEffect, useMemo, useState } from 'react';

import { hasGoalSettingMessageMetadata } from '../../../common/goalCommandDisplay';
import type { CoworkImageAttachmentPreview } from '../../../shared/cowork/imageAttachments';
import { extractPastedTextBlocks } from '../../../shared/cowork/pastedText';
import type { CoworkSelectedTextSnippet } from '../../../shared/cowork/selectedText';
import {
  buildCoworkSkillPlacementSegments,
  type CoworkSkillPlacement,
} from '../../../shared/cowork/skillPlacement';
import type { KitReference } from '../../../shared/kit/constants';
import { copyTextToClipboard } from '../../services/clipboard';
import { i18nService } from '../../services/i18n';
import { useImageEditSnapshots } from '../../services/imageEditSnapshots';
import { buildKitReferences } from '../../services/kitCapability';
import {
  resolveInstalledSkillDescriptionSync,
  resolveInstalledSkillNameSync,
  skillService,
} from '../../services/skill';
import type { CoworkImageAttachment, CoworkMessage, CoworkMessageMetadata } from '../../types/cowork';
import type { MarketplaceKit } from '../../types/kit';
import type { Skill } from '../../types/skill';
import { formatMessageDateTime } from '../../utils/tokenFormat';
import { parseUserMessageForDisplay } from '../../utils/userMessageDisplay';
import { useAutoHideScrollbar } from '../agent/useAutoHideScrollbar';
import { ImageEditMessageCard } from '../artifacts/imageEditor/ImageEditMessageCard';
import { PROMPT_KIT_BADGE_CLASS, PROMPT_SKILL_BADGE_CLASS } from '../common/promptContextBadgeStyles';
import GoalIcon from '../icons/GoalIcon';
import SkillSelectionIcon from '../icons/SkillSelectionIcon';
import ImagePreviewModal, { type ImagePreviewSource } from './ImagePreviewModal';
import {
  COWORK_DETAIL_CONTENT_CLASS,
  COWORK_DETAIL_GUTTER_CLASS,
  getMessageModelLabel,
  messageMetaClassName,
} from './messageDisplayUtils';
import { UserMessagePastedTexts } from './PastedTextCards';
import SelectedTextSnippetBadge from './SelectedTextSnippetBadge';
import UserMessageContent from './UserMessageContent';
import UserMessageImages from './UserMessageImages';

// ── CopyButton (local) ──────────────────────────────────────────────────────

const CopyButton: React.FC<{
  content: string;
  onCopy?: (result: 'success' | 'failed') => void;
}> = ({ content, onCopy }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const copiedToClipboard = await copyTextToClipboard(content);
    if (copiedToClipboard) {
      onCopy?.('success');
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      return;
    }
    onCopy?.('failed');
    window.electron?.log?.fromRenderer?.(
      'warn',
      'UserMessageItem',
      'Failed to copy user message content to the clipboard.',
    );
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-surface-raised transition-all duration-200"
      title={i18nService.t('copyToClipboard')}
      aria-label={i18nService.t('copyToClipboard')}
    >
      {copied ? (
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="w-4 h-4 text-green-500"
          aria-hidden="true"
        >
          <polyline points="20 6 9 17 4 12"></polyline>
        </svg>
      ) : (
        <i
          className="iconfont icon-NW_icon_fuzhi inline-flex h-4 w-4 shrink-0 items-center justify-center text-[16px] leading-none text-[#6B6B6B] dark:text-secondary"
          aria-hidden="true"
        />
      )}
    </button>
  );
};

// ── ReEditButton ─────────────────────────────────────────────────────────────

const ReEditButton: React.FC<{
  onClick: () => void;
}> = ({ onClick }) => {
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-surface-raised transition-all duration-200"
      title={i18nService.t('coworkReEdit')}
    >
      <i
        className="iconfont icon-NW_icon_bianji1 inline-flex h-4 w-4 shrink-0 items-center justify-center text-[16px] leading-none text-[#6B6B6B] dark:text-secondary"
        aria-hidden="true"
      />
    </button>
  );
};

// ── ResendButton ─────────────────────────────────────────────────────────────

/**
 * 「重新发送」：把这一条用户消息原样再发一次，也就是重跑这一轮。
 *
 * 与「重新编辑」的分工：重新编辑只把内容回填输入框（见 handleReEditClick 的
 * 调用方），用户还得自己按发送；这里直接发出去，落定后是一条**以当前时间
 * 落库的新气泡**。
 *
 * 2026-10-14 客户现场（会话 `3fc63920`）：对话里唯一能重跑的入口原本只有
 * 「输入框上方的错误条」，而那条只在尾部是错误时才出现 —— 会话正常结束时
 * 用户点无可点，只看到旁边那颗铅笔（它其实只回填输入框），于是「点了没反应、
 * 底下时间还是旧的」。这颗按钮补上那个缺口。
 */
const ResendButton: React.FC<{
  onClick: () => void;
}> = ({ onClick }) => {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-surface-raised transition-all duration-200"
      title={i18nService.t('coworkResend')}
      aria-label={i18nService.t('coworkResend')}
    >
      <ArrowPathIcon className="h-4 w-4 text-[#6B6B6B] dark:text-secondary" aria-hidden="true" />
    </button>
  );
};

// ── UserMessageSkillBadges ───────────────────────────────────────────────────

const UserMessageSkillBadge: React.FC<{ skill: Skill }> = ({ skill }) => {
  const displayName = resolveInstalledSkillNameSync(skill);
  const description = resolveInstalledSkillDescriptionSync(skillService.getLocalizedSkillDescription(
    skill.id,
    skill.name,
    skill.description,
    skill.descriptionZh,
  ));
  return (
    <span
      className={PROMPT_SKILL_BADGE_CLASS.replace('align-top', 'align-middle')}
      title={description}
    >
      <SkillSelectionIcon className="h-4 w-4 shrink-0" />
      <span className="min-w-0 truncate">{displayName}</span>
    </span>
  );
};

const UserMessageSkillBadges: React.FC<{ skills: Skill[] }> = ({ skills }) => {
  if (skills.length === 0) return null;
  return (
    <>
      {skills.map(skill => <UserMessageSkillBadge key={skill.skillKey} skill={skill} />)}
    </>
  );
};

const UserMessageKitBadges: React.FC<{ kitReferences: KitReference[] }> = ({ kitReferences }) => {
  if (kitReferences.length === 0) return null;

  return (
    <>
      {kitReferences.map(kitReference => {
        const displayName = kitReference.name?.trim() || `@${kitReference.id}`;
        return (
          <span
            key={kitReference.uri || kitReference.id}
            className={PROMPT_KIT_BADGE_CLASS.replace('align-top', 'align-middle')}
            title={kitReference.uri}
          >
            <i className="iconfont icon-NW_icon_zhuanjiataojian inline-flex h-4 w-4 shrink-0 items-center justify-center text-[16px] leading-none" aria-hidden="true" />
            <span className="min-w-0 truncate">
              {displayName}
            </span>
          </span>
        );
      })}
    </>
  );
};

const UserMessageCapabilityBadges: React.FC<{
  kitReferences: KitReference[];
  skills: Skill[];
}> = ({ kitReferences, skills }) => {
  if (kitReferences.length === 0 && skills.length === 0) return null;

  return (
    <>
      <UserMessageKitBadges kitReferences={kitReferences} />
      <UserMessageSkillBadges skills={skills} />
    </>
  );
};

// ── UserMessageItem ──────────────────────────────────────────────────────────

const UserMessageItem: React.FC<{
  message: CoworkMessage;
  skills: Skill[];
  marketplaceKits?: MarketplaceKit[];
  sessionId?: string;
  onReEdit?: (message: CoworkMessage) => void;
  /** 以当前时间重发这一条（重跑这一轮）。不传则不显示按钮。 */
  onResend?: (message: CoworkMessage) => void;
  onLocateSelectedText?: (sourceMessageId: string) => void;
  /**
   * 是否渲染悬停行里的消息时间戳。默认渲染；定时任务运行记录弹窗
   * （RunSessionModal）传 false —— transient 会话的消息 timestamp 是拉取时刻
   * 的 Date.now()，显示出来是「打开弹窗的当前时间」（2026-11-06 用户报障）。
   */
  showTimestamp?: boolean;
  /**
   * 给悬停操作行（时间 / 重发 / 编辑 / 复制）在底部留出位置。
   *
   * 操作行是 `absolute top-full`，自身不占高度（f2808d193 起，避免不悬停时留白），
   * 平时落在下方助手回复头像行右侧的空白里。但当本轮没有可见的助手回复时
   * （被中断 / 报错被输入框上方错误条接管），下一条就是另一条用户气泡，
   * 操作行会伸进它的顶部 —— 气泡带 `z-index: 0` 且排在 DOM 后面，于是
   * 把时间和按钮的下半截盖掉（2026-11-26 用户截图）。调用方在「本轮无助手块」
   * 时传 true，正常对话间距不变。
   */
  reserveActionRow?: boolean;
}> = React.memo(({
  message,
  skills,
  marketplaceKits = [],
  sessionId,
  onReEdit,
  onResend,
  onLocateSelectedText,
  showTimestamp = true,
  reserveActionRow = false,
}) => {
  const handleAutoHideScrollbar = useAutoHideScrollbar();
  const [expandedImage, setExpandedImage] = useState<ImagePreviewSource | null>(null);
  const [, setDescriptionTranslationTick] = useState(0);
  // 市场描述缓存落地后强制重渲染，让技能徽标 tooltip 里出现中文字幕
  //（与 SkillsManager/AgentSkillSelector/SkillsPopover 同一套订阅，本组件是唯一遗漏点）
  useEffect(() => {
    const unsubscribe = skillService.onNameTranslationsUpdated(() => {
      setDescriptionTranslationTick(tick => tick + 1);
    });
    return unsubscribe;
  }, []);
  const modelLabel = getMessageModelLabel(message.metadata);

  const metadata = message.metadata as CoworkMessageMetadata | undefined;
  const imageEdits = useImageEditSnapshots(message, sessionId);
  const isGoalSettingMessage = hasGoalSettingMessageMetadata(metadata);
  const pastedMessage = useMemo(
    () => extractPastedTextBlocks(message.content || ''),
    [message.content],
  );
  const displayContent = useMemo(
    () => parseUserMessageForDisplay(pastedMessage.text, {
      // 不传递 localMediaAttachments，避免图片重复显示
      // 图片会通过下面的 displayImageAttachments 单独渲染
    }),
    [pastedMessage.text]
  );
  const pastedTexts = pastedMessage.blocks;
  const copyContent = [displayContent, ...pastedTexts.map(block => block.text)]
    .filter(Boolean)
    .join('\n\n');

  const messageSkillIds = Array.isArray(metadata?.skillIds) ? metadata.skillIds : [];
  const messageSkills = messageSkillIds
    .map(id => skills.find(s => s.skillKey === id))
    .filter((s): s is NonNullable<typeof s> => s !== undefined);
  const skillPlacements = Array.isArray(metadata?.skillPlacements)
    ? metadata.skillPlacements.filter((placement): placement is CoworkSkillPlacement => (
      Boolean(placement)
      && typeof placement === 'object'
      && typeof placement.skillId === 'string'
      && typeof placement.offset === 'number'
      && Number.isFinite(placement.offset)
    ))
    : [];
  const skillById = new Map(messageSkills.map(skill => [skill.skillKey, skill]));
  const orderedCapabilitySegments = buildCoworkSkillPlacementSegments(displayContent, skillPlacements)
    .filter(segment => segment.kind === 'text' || skillById.has(segment.skillId));
  const hasOrderedSkills = orderedCapabilitySegments.some(segment => segment.kind === 'skill');
  const metadataKitReferences = Array.isArray(metadata?.kitReferences) ? metadata.kitReferences : [];
  const messageKitIds = Array.isArray(metadata?.kitIds) ? metadata.kitIds : [];
  const messageKitReferences = metadataKitReferences.length > 0
    ? metadataKitReferences
    : buildKitReferences(messageKitIds, marketplaceKits);

  const selectedTextSnippets = (metadata?.selectedTextSnippets ?? []) as CoworkSelectedTextSnippet[];
  const browserAnnotations = (metadata?.browserAnnotations ?? []) as CoworkBrowserAnnotationMessageBatch[];
  const browserAnnotationCount = browserAnnotations.reduce(
    (total, batch) => total + batch.annotations.length,
    0,
  );
  const imageAttachmentPreviews = Array.isArray(metadata?.imageAttachmentPreviews)
    ? metadata.imageAttachmentPreviews as CoworkImageAttachmentPreview[]
    : [];
  const legacyImageAttachments = (metadata?.imageAttachments ?? []) as CoworkImageAttachment[];
  const allImageAttachments = imageAttachmentPreviews.length > 0
    ? imageAttachmentPreviews
    : legacyImageAttachments;
  const displayImageAttachments = allImageAttachments;
  const hasCapabilityBadges = messageKitReferences.length > 0 || messageSkills.length > 0;
  const hasMessageBody = Boolean(
    displayContent?.trim() || hasCapabilityBadges || pastedTexts.length > 0 || imageEdits.length > 0,
  );
  const hasBubbleContent = Boolean(hasMessageBody || selectedTextSnippets.length > 0 || browserAnnotationCount > 0);
  const handleImagePreviewOpen = useCallback((image: ImagePreviewSource) => {
    setExpandedImage(image);
  }, []);
  const handleReEditClick = useCallback(() => {
    onReEdit?.(message);
  }, [message, onReEdit]);
  const handleResendClick = useCallback(() => {
    onResend?.(message);
  }, [message, onResend]);

  return (
    <div
      // pb-8（32px）≥ 操作行高度（pt-0.5 + 24px 按钮 = 26px），留够不被下一条压住。
      className={`${reserveActionRow ? 'pt-2 pb-8' : 'py-2'} ${COWORK_DETAIL_GUTTER_CLASS}`}
    >
      <div className={COWORK_DETAIL_CONTENT_CLASS}>
        <div>
          <div className="flex items-start gap-3 flex-row-reverse">
            <div className="relative w-full min-w-0 flex flex-col items-end">
              {displayImageAttachments.length > 0 && (
                <UserMessageImages
                  images={displayImageAttachments}
                  onPreview={handleImagePreviewOpen}
                  className={hasBubbleContent ? 'mb-4' : ''}
                />
              )}
              {hasBubbleContent && (
                <div className="peer/user-bubble cowork-user-message-bubble w-fit max-w-full text-foreground dark:bg-surface">
                  {browserAnnotationCount > 0 && (
                    <div className={(selectedTextSnippets.length > 0 || hasMessageBody) ? 'mb-2' : ''}>
                      <div
                        className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-surface-raised px-2.5 text-xs text-foreground"
                        title={browserAnnotations.flatMap(batch => batch.annotations.map(item => item.comment)).join('\n')}
                      >
                        <ChatBubbleLeftIcon className="h-3.5 w-3.5" />
                        {i18nService.t('browserAnnotationsCount').replace('{count}', String(browserAnnotationCount))}
                      </div>
                    </div>
                  )}
                  {selectedTextSnippets.length > 0 && (
                    <div className={hasMessageBody ? 'mb-2' : ''}>
                      <SelectedTextSnippetBadge
                        snippets={selectedTextSnippets}
                        align="right"
                        onLocate={onLocateSelectedText}
                      />
                    </div>
                  )}
                  {pastedTexts.length > 0 && (
                    <UserMessagePastedTexts
                      blocks={pastedTexts}
                      className={(displayContent?.trim() || hasCapabilityBadges || imageEdits.length > 0) ? 'mb-2' : ''}
                    />
                  )}
                  {hasOrderedSkills && (
                    // 必须保持行内流：徽标是 inline-flex，文本片段是裸 span。
                    // 曾用 flex flex-wrap items-center，徽标会变成独立一列把整段正文推右
                    // （看起来像居中），且 items-center 把它垂直居中到正文腰部；
                    // 是否并排还取决于「徽标 + 最长行」能否塞进一行，导致现象时有时无。
                    <div onScroll={handleAutoHideScrollbar} className="cowork-user-message-text cowork-scrollbar whitespace-pre-wrap break-words">
                      <UserMessageKitBadges kitReferences={messageKitReferences} />
                      {orderedCapabilitySegments.map((segment, index) => {
                        if (segment.kind === 'text') {
                          return segment.text
                            ? (
                              <span
                                key={`text-${index}`}
                                className="min-w-0 max-w-full whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
                              >
                                {segment.text}
                              </span>
                            )
                            : null;
                        }
                        const skill = skillById.get(segment.skillId);
                        return skill
                          ? (
                            <UserMessageSkillBadge
                              key={`skill-${segment.skillId}-${index}`}
                              skill={skill}
                            />
                          )
                          : null;
                      })}
                    </div>
                  )}
                  {!hasOrderedSkills && (displayContent?.trim() || hasCapabilityBadges) && (
                    <UserMessageContent
                      content={displayContent}
                      className="max-w-none"
                      onImageClick={handleImagePreviewOpen}
                      onScroll={handleAutoHideScrollbar}
                      leadingContent={hasCapabilityBadges ? (
                        <UserMessageCapabilityBadges kitReferences={messageKitReferences} skills={messageSkills} />
                      ) : undefined}
                    />
                  )}
                  {imageEdits.map(snapshot => {
                    const preview = imageAttachmentPreviews.find(image => image.localPath === snapshot.source.filePath);
                    return (
                      <ImageEditMessageCard
                        key={snapshot.requestId}
                        snapshot={snapshot}
                        fallback={preview ? `data:${preview.mimeType};base64,${preview.base64Data}` : undefined}
                      />
                    );
                  })}
                </div>
              )}
              <div className="absolute right-0 top-full flex w-fit max-w-full items-center justify-end gap-2 pt-0.5 opacity-0 pointer-events-none transition-opacity duration-200 peer-hover/user-bubble:opacity-100 peer-hover/user-bubble:pointer-events-auto hover:opacity-100 hover:pointer-events-auto has-[:focus-visible]:opacity-100 has-[:focus-visible]:pointer-events-auto">
                <div className={`${messageMetaClassName(true, 'right', 'gap-2', 'mt-0')} -mr-1 [&>.cowork-user-message-time]:mr-1`}>
                  {showTimestamp && (
                    <span className="cowork-user-message-time">{formatMessageDateTime(message.timestamp)}</span>
                  )}
                  {modelLabel && <span>{modelLabel}</span>}
                  {onResend && (
                    <ResendButton onClick={handleResendClick} />
                  )}
                  {onReEdit && (
                    <ReEditButton
                      onClick={handleReEditClick}
                    />
                  )}
                  <CopyButton
                    // 2026-11-04 用户报:对话里复制定时任务题目,剪贴板里带出
                    // `[cron:<id> <name>]` 编号、时间块、近史注入块和历轮回复全文
                    // —— 复制走了原始 content,而气泡显示的是清洗后的
                    // displayContent(引擎回灌的合成 prompt 不是用户打的字)。
                    // 复制跟界面所见一致,与 AssistantMessageMeta 的复制同一条
                    // 原则。普通消息两值相同,不受影响。
                    content={copyContent}
                  />
                </div>
                {isGoalSettingMessage && (
                  <div className="mt-1 inline-flex h-5 shrink-0 items-center gap-1 text-[11px] leading-none text-muted select-none">
                    <GoalIcon className="h-4 w-4 text-[var(--icon-secondary)]" />
                    <span>{i18nService.t('coworkGoalSetAsGoal')}</span>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
      <ImagePreviewModal image={expandedImage} onClose={() => setExpandedImage(null)} />
    </div>
  );
});

export default UserMessageItem;
