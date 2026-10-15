import { ArrowPathIcon, ChatBubbleLeftIcon, PhotoIcon } from '@heroicons/react/24/outline';
import type { CoworkBrowserAnnotationMessageBatch } from '@shared/cowork/browserAnnotations';
import React, { useCallback, useEffect, useMemo, useState } from 'react';

import { hasGoalSettingMessageMetadata } from '../../../common/goalCommandDisplay';
import type { CoworkImageAttachmentPreview } from '../../../shared/cowork/imageAttachments';
import type { CoworkSelectedTextSnippet } from '../../../shared/cowork/selectedText';
import {
  buildCoworkSkillPlacementSegments,
  type CoworkSkillPlacement,
} from '../../../shared/cowork/skillPlacement';
import type { KitReference } from '../../../shared/kit/constants';
import { copyTextToClipboard } from '../../services/clipboard';
import { i18nService } from '../../services/i18n';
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
import GoalIcon from '../icons/GoalIcon';
import SidebarKitsIcon from '../icons/SidebarKitsIcon';
import SkillIcon from '../icons/SkillIcon';
import { reportConversationMessageAction } from './conversationAnalytics';
import ImagePreviewModal, { type ImagePreviewSource } from './ImagePreviewModal';
import {
  COWORK_DETAIL_CONTENT_CLASS,
  COWORK_DETAIL_GUTTER_CLASS,
  getMessageModelLabel,
  messageMetaClassName,
} from './messageDisplayUtils';
import SelectedTextSnippetBadge from './SelectedTextSnippetBadge';
import UserMessageContent from './UserMessageContent';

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
      className="p-1.5 rounded-md hover:bg-surface-raised transition-all duration-200"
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
          className="iconfont icon-NW_icon_fuzhi inline-flex h-4 w-4 shrink-0 items-center justify-center text-[16px] leading-none text-secondary"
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
      className="p-1.5 rounded-md hover:bg-surface-raised transition-all duration-200"
      title={i18nService.t('coworkReEdit')}
    >
      <i
        className="iconfont icon-NW_icon_bianji1 inline-flex h-4 w-4 shrink-0 items-center justify-center text-[16px] leading-none text-secondary"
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
      className="p-1.5 rounded-md hover:bg-surface-raised transition-all duration-200"
      title={i18nService.t('coworkResend')}
      aria-label={i18nService.t('coworkResend')}
    >
      <ArrowPathIcon className="h-4 w-4 text-secondary" aria-hidden="true" />
    </button>
  );
};

// ── UserMessageSkillBadges ───────────────────────────────────────────────────

const UserMessageSkillBadge: React.FC<{ skill: Skill; className?: string }> = ({ skill, className }) => {
  const displayName = resolveInstalledSkillNameSync(skill);
  const description = resolveInstalledSkillDescriptionSync(skillService.getLocalizedSkillDescription(
    skill.id,
    skill.name,
    skill.description,
    skill.descriptionZh,
  ));
  return (
    <div
      className={`inline-flex h-7 max-w-[240px] shrink-0 items-center gap-1.5 rounded-md bg-primary-muted px-2.5 text-[13px] font-normal leading-none text-foreground${className ? ` ${className}` : ''}`}
      title={description}
    >
      <SkillIcon className="h-3.5 w-3.5 shrink-0 text-primary" />
      <span className="min-w-0 truncate">{displayName}</span>
    </div>
  );
};

const UserMessageSkillBadges: React.FC<{ skills: Skill[] }> = ({ skills }) => {
  if (skills.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {skills.map(skill => <UserMessageSkillBadge key={skill.skillKey} skill={skill} />)}
    </div>
  );
};

const UserMessageKitBadges: React.FC<{ kitReferences: KitReference[] }> = ({ kitReferences }) => {
  if (kitReferences.length === 0) return null;

  return (
    <>
      {kitReferences.map(kitReference => {
        const displayName = kitReference.name?.trim() || `@${kitReference.id}`;
        return (
          <div
            key={kitReference.uri || kitReference.id}
            className="inline-flex h-7 max-w-[240px] items-center gap-1.5 rounded-md bg-primary-muted px-2.5 text-[13px] font-normal leading-5 text-foreground"
            title={kitReference.uri}
          >
            <SidebarKitsIcon className="h-3.5 w-3.5 shrink-0 text-primary" />
            <span className="min-w-0 truncate">
              {displayName}
            </span>
          </div>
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
    <div className="flex flex-wrap items-center gap-1.5">
      <UserMessageKitBadges kitReferences={kitReferences} />
      <UserMessageSkillBadges skills={skills} />
    </div>
  );
};

// ── UserMessageItem ──────────────────────────────────────────────────────────

const UserMessageItem: React.FC<{
  message: CoworkMessage;
  skills: Skill[];
  marketplaceKits?: MarketplaceKit[];
  onReEdit?: (message: CoworkMessage) => void;
  /** 以当前时间重发这一条（重跑这一轮）。不传则不显示按钮。 */
  onResend?: (message: CoworkMessage) => void;
  onLocateSelectedText?: (sourceMessageId: string) => void;
}> = React.memo(({ message, skills, marketplaceKits = [], onReEdit, onResend, onLocateSelectedText }) => {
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
  const isGoalSettingMessage = hasGoalSettingMessageMetadata(metadata);
  const displayContent = useMemo(
    () => parseUserMessageForDisplay(message.content || '', {
      // 不传递 localMediaAttachments，避免图片重复显示
      // 图片会通过下面的 displayImageAttachments 单独渲染
    }),
    [message.content]
  );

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
  const handleImagePreviewOpen = useCallback((image: ImagePreviewSource) => {
    reportConversationMessageAction({
      actionType: 'open_message_image',
      message,
    });
    setExpandedImage(image);
  }, [message]);
  const handleReEditClick = useCallback(() => {
    reportConversationMessageAction({
      actionType: 'reedit_user_message',
      message,
    });
    onReEdit?.(message);
  }, [message, onReEdit]);
  const handleResendClick = useCallback(() => {
    reportConversationMessageAction({
      actionType: 'resend_user_message',
      message,
    });
    onResend?.(message);
  }, [message, onResend]);

  return (
    <div
      className={`py-2 ${COWORK_DETAIL_GUTTER_CLASS}`}
    >
      <div className={COWORK_DETAIL_CONTENT_CLASS}>
        <div>
          <div className="flex items-start gap-3 flex-row-reverse">
            <div className="w-full min-w-0 flex flex-col items-end">
              <div className="peer/user-bubble cowork-user-message-bubble w-fit max-w-full text-foreground dark:bg-surface">
                {browserAnnotationCount > 0 && (
                  <div className={(selectedTextSnippets.length > 0 || displayContent?.trim() || displayImageAttachments.length > 0 || hasCapabilityBadges) ? 'mb-2' : ''}>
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
                  <div className={(displayContent?.trim() || displayImageAttachments.length > 0 || hasCapabilityBadges) ? 'mb-2' : ''}>
                    <SelectedTextSnippetBadge
                      snippets={selectedTextSnippets}
                      align="right"
                      onLocate={onLocateSelectedText}
                    />
                  </div>
                )}
                {hasCapabilityBadges && !hasOrderedSkills && (
                  <div className={(displayContent?.trim() || displayImageAttachments.length > 0) ? 'mb-2' : ''}>
                    <UserMessageCapabilityBadges
                      kitReferences={messageKitReferences}
                      skills={messageSkills}
                    />
                  </div>
                )}
                {hasOrderedSkills && messageKitReferences.length > 0 && (
                  <div className="mb-2 flex flex-wrap items-center gap-1.5">
                    <UserMessageKitBadges kitReferences={messageKitReferences} />
                  </div>
                )}
                {hasOrderedSkills && (
                  // 必须保持行内流：徽标是 inline-flex，文本片段是裸 span。
                  // 曾用 flex flex-wrap items-center，徽标会变成独立一列把整段正文推右
                  // （看起来像居中），且 items-center 把它垂直居中到正文腰部；
                  // 是否并排还取决于「徽标 + 最长行」能否塞进一行，导致现象时有时无。
                  // 徽标的 mr-1.5/align-middle 由调用点传入，避免影响 flex 分支（无 placement 场景）的间距。
                  <div className="whitespace-pre-wrap break-words">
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
                            className="mr-1.5 align-middle"
                          />
                        )
                        : null;
                    })}
                  </div>
                )}
                {!hasOrderedSkills && displayContent?.trim() && (
                  <UserMessageContent
                    content={displayContent}
                    className="max-w-none"
                    onImageClick={handleImagePreviewOpen}
                  />
                )}
                {displayImageAttachments.length > 0 && (
                  <div className={`flex flex-wrap gap-2 ${displayContent?.trim() ? 'mt-2' : ''}`}>
                    {displayImageAttachments.map((img, idx) => (
                      <div key={idx} className="relative group">
                        <img
                          src={`data:${img.mimeType};base64,${img.base64Data}`}
                          alt={img.name}
                          className="max-h-48 max-w-[16rem] rounded-lg object-contain cursor-pointer border border-border hover:border-primary transition-colors"
                          title={img.name}
                          onClick={() => handleImagePreviewOpen({
                            src: `data:${img.mimeType};base64,${img.base64Data}`,
                            alt: img.name,
                            name: img.name,
                          })}
                        />
                        <div className="absolute bottom-1 left-1 right-1 flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-black/50 text-white text-[10px] opacity-0 group-hover:opacity-100 transition-opacity truncate pointer-events-none">
                          <PhotoIcon className="h-3 w-3 flex-shrink-0" />
                          <span className="truncate">{img.name}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="flex w-fit max-w-full items-center justify-end gap-2 pt-0.5 opacity-0 pointer-events-none transition-opacity duration-200 peer-hover/user-bubble:opacity-100 peer-hover/user-bubble:pointer-events-auto hover:opacity-100 hover:pointer-events-auto has-[:focus-visible]:opacity-100 has-[:focus-visible]:pointer-events-auto">
                <div className={messageMetaClassName(true, 'right', 'gap-3', 'mt-0')}>
                  <span className="cowork-user-message-time">{formatMessageDateTime(message.timestamp)}</span>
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
                    content={message.content}
                    onCopy={(result) => reportConversationMessageAction({
                      actionType: 'copy_message',
                      message,
                      params: {
                        result,
                        copySource: 'user_message',
                        copiedLength: message.content.length,
                      },
                    })}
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
