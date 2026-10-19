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
 * 单段思考的折叠块：按它在本轮里的原始位置逐条渲染，跟在它对应的步骤附近
 * （2026-10-19 改回 —— 09-24 起曾把整轮思考并成顶部一个块，用户要求还回
 * 逐条穿插的形态）。外观与步骤条里那些行同构：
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
    <div className="overflow-hidden">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={handleToggleExpanded}
          aria-expanded={isExpanded}
          className="flex min-w-0 max-w-full items-center gap-1.5 text-left text-[15px] font-[400] leading-6 text-[#868686] hover:text-foreground transition-colors group/thinking"
        >
          <i
            className="iconfont icon-NW_icon_duihua_shendusikao inline-flex h-4 w-4 shrink-0 items-center justify-center"
            style={{ fontSize: 16, lineHeight: 1 }}
            aria-hidden="true"
          />
          <span className="min-w-0 truncate">
            {i18nService.t('coworkActivityThoughtProcess')}
          </span>
          <ChevronRightIcon
            className={`h-3 w-3 flex-shrink-0 opacity-0 group-hover/thinking:opacity-100 group-focus-visible/thinking:opacity-100 transition-[transform,opacity] duration-200 ${
              isExpanded ? 'rotate-90' : ''
            }`}
          />
        </button>
        {action && <div className="ml-auto flex shrink-0 items-center">{action}</div>}
      </div>
      {isExpanded && (
        // 展开区限高 420px、超出块内滚动（2026-10-19 用户要求「设置最大的查看窗口」）：
        // 10-13 曾因「块内滚动条与外层会话滚动打架」整条去掉限高（原 207px），长思考
        // 于是把整条会话撑得很长。420px 约 20 行，比 207px 宽松得多 —— 只有极长的
        // 思考才出现内部滚动条，兼顾两边。
        <div className="cowork-scrollbar ml-2 mt-1 max-h-[420px] overflow-y-auto border-l-4 border-border pl-4 pr-3 pb-2">
          <div className="text-[15px] leading-relaxed text-[#868686] whitespace-pre-wrap pt-2">
            {renderContentWithLinks(renderedContent)}
          </div>
        </div>
      )}
    </div>
  );
};

export default ThinkingBlock;
