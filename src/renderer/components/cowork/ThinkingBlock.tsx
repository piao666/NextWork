import { ChevronRightIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useState } from 'react';

import { i18nService } from '../../services/i18n';
import type { CoworkMessage } from '../../types/cowork';
import {
  bucketLength,
  getMessageLineCount,
  reportConversationBlockAction,
} from './conversationAnalytics';

/** 文本是否以中文为主（中文字符占比 >30%），用于判断是否需要翻译按钮 */
export const isMostlyChinese = (value: string): boolean => {
  if (!value) return false;
  const chineseChars = value.match(/[一-龥]/g);
  return !!chineseChars && chineseChars.length / value.length > 0.3;
};

const URL_PATTERN = /https?:\/\/[^\s<>"'`]+/g;
/** URL 尾部常见的句读符号不算链接本身，剥出来当普通文本。 */
const TRAILING_PUNCTUATION = /[.,;:!?。，；：！？、]+$/;

/** 思考内容里的 URL 渲染成可点链接（设计稿：链接色 #294AFB）。 */
const renderContentWithLinks = (text: string): React.ReactNode => {
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  URL_PATTERN.lastIndex = 0;

  while ((match = URL_PATTERN.exec(text)) !== null) {
    const raw = match[0];
    const url = raw.replace(TRAILING_PUNCTUATION, '');
    const trailing = raw.slice(url.length);
    if (match.index > cursor) nodes.push(text.slice(cursor, match.index));
    if (url) {
      nodes.push(
        <a
          key={`${match.index}-${url}`}
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary break-words [overflow-wrap:anywhere]"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            void (window as any)?.electron?.shell?.openExternal?.(url);
          }}
        >
          {url}
        </a>,
      );
    }
    if (trailing) nodes.push(trailing);
    cursor = match.index + raw.length;
  }

  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
};

/**
 * 整轮思考的合并块（2026-09-24 起一个话题只有这一个思考块，各段思考内容
 * 在 AssistantTurnBlock 里拼成一条再交进来）。外观与步骤条里那些行同构：
 * 流式时只显示正文，结束后显示标题，点标题展开正文，跑完自动收起。
 */
const ThinkingBlock: React.FC<{
  message: CoworkMessage;
  mapDisplayText?: (value: string) => string;
  /** 回复块级统一下发的译文（那颗「译成中文」在 AssistantTurnBlock）；null = 还没有译文 */
  externalTranslation?: string | null;
  /** 回复块级的「显示原文 / 译成中文」开关 */
  externalShowTranslation?: boolean;
  action?: React.ReactNode;
}> = ({
  message,
  mapDisplayText,
  externalTranslation = null,
  externalShowTranslation = false,
  action,
}) => {
  const isCurrentlyStreaming = Boolean(message.metadata?.isStreaming);
  const [isExpanded, setIsExpanded] = useState(isCurrentlyStreaming);
  const displayContent = mapDisplayText ? mapDisplayText(message.content) : message.content;

  const handleToggleExpanded = () => {
    const nextExpanded = !isExpanded;
    reportConversationBlockAction({
      actionType: nextExpanded ? 'thinking_expand' : 'thinking_collapse',
      blockType: 'thinking',
      params: {
        isStreaming: isCurrentlyStreaming,
        thinkingLength: displayContent.length,
        thinkingLengthBucket: bucketLength(displayContent.length),
        thinkingLineCount: getMessageLineCount(displayContent),
      },
    });
    setIsExpanded(nextExpanded);
  };

  useEffect(() => {
    if (isCurrentlyStreaming) {
      setIsExpanded(true);
    } else {
      setIsExpanded(false);
    }
  }, [isCurrentlyStreaming]);

  // 翻不翻整块由回复块那颗按钮说了算，这里只负责照它给的显示。
  const isTranslated = externalTranslation !== null && externalShowTranslation;
  const renderedContent = isTranslated && externalTranslation
    ? externalTranslation
    : displayContent;

  return (
    <div className="overflow-hidden py-1">
      {!isCurrentlyStreaming && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleToggleExpanded}
            aria-expanded={isExpanded}
            className="flex min-w-0 max-w-full items-center gap-1.5 text-left group/thinking"
          >
            <i
              className="iconfont icon-NW_icon_duihua_shendusikao flex-shrink-0 text-secondary group-hover/thinking:text-foreground transition-colors"
              style={{ fontSize: 16, lineHeight: 1 }}
              aria-hidden="true"
            />
            <span className="min-w-0 truncate text-[15px] text-[#868686]">
              {i18nService.t('reasoning')}
            </span>
            <ChevronRightIcon
              className={`h-3 w-3 text-[#868686] flex-shrink-0 opacity-0 group-hover/thinking:opacity-100 group-focus-visible/thinking:opacity-100 transition-[transform,opacity] duration-200 ${
                isExpanded ? 'rotate-90' : ''
              }`}
            />
          </button>
          {action && <div className="ml-auto flex shrink-0 items-center">{action}</div>}
        </div>
      )}
      {(isCurrentlyStreaming || isExpanded) && (
        <div className="cowork-scrollbar ml-2 mt-1 max-h-[207px] overflow-y-auto border-l-4 border-border pl-4 pr-3 pb-2">
          <div className="text-xs leading-relaxed text-muted whitespace-pre-wrap pt-2">
            {renderContentWithLinks(renderedContent)}
          </div>
        </div>
      )}
    </div>
  );
};

export default ThinkingBlock;
