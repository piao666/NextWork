import { ChevronRightIcon } from '@heroicons/react/24/outline';
import React, { useState } from 'react';

import { i18nService } from '../../services/i18n';
import type { CoworkMessage } from '../../types/cowork';
import { stripInternalMediaOmissionLines } from '../../utils/internalMediaOmission';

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
 *
 * 折叠口径（2026-10-26）：一律默认收起，对话进行中也不例外；箭头常驻可见。
 */
const ThinkingBlock: React.FC<{
  message: CoworkMessage;
  mapDisplayText?: (value: string) => string;
  /** 回复块级统一下发的译文（那颗「译成中文」在 AssistantTurnBlock）；null = 还没有译文 */
  externalTranslation?: string | null;
  /** 回复块级的「显示原文 / 译成中文」开关 */
  externalShowTranslation?: boolean;
  /**
   * 追加进同一折叠块的正文（2026-11-19 用户拍板）：工具调用前模型吐的过渡
   * 正文（preamble）不是答复，是过程文本 —— 原先前端按「中间汇报」常显，用户
   * 折叠「深度思考」后它仍留在屏上，读起来像思考内容漏出来了（诊断包
   * cedc98da：引擎把 thinking + preamble text + toolCall 放在同一条 assistant
   * 消息里，拆开后 preamble 落成普通正文）。并入思考块一起折叠，跟用户直觉一致。
   */
  appendedText?: string | null;
  action?: React.ReactNode;
}> = ({
  message,
  mapDisplayText,
  externalTranslation = null,
  externalShowTranslation = false,
  appendedText = null,
  action,
}) => {
  // 2026-10-26 用户口径：思考过程**对话进行中也要折叠**。原先这块由 isStreaming 驱动 ——
  // 流式期间一进来就 setIsExpanded(true)，整段思考在屏上滚着铺开，用户反馈「思考内容直接
  // 输出出来了」。现在一律默认收起（只留一行「深度思考」），展开与否完全由用户点击决定；
  // 不再跟随 isStreaming 自动收起，用户手动点开的那一段不会被下一帧顶回去。
  const [isExpanded, setIsExpanded] = useState(false);
  const displayContent = mapDisplayText ? mapDisplayText(message.content) : message.content;

  const handleToggleExpanded = () => {
    setIsExpanded(!isExpanded);
  };

  // 翻不翻整块由回复块那颗按钮说了算，这里只负责照它给的显示。
  const isTranslated = externalTranslation !== null && externalShowTranslation;
  const renderedContent = stripInternalMediaOmissionLines(
    isTranslated && externalTranslation ? externalTranslation : displayContent,
  ).trim().replace(/\n(?:[\t ]*\n){2,}/g, '\n\n');
  // 并入的过程正文跟在思考正文后面（译文模式下同样附在译文之后，避免整段丢失）。
  const appendedContent = appendedText?.trim() ?? '';
  const content = appendedContent
    ? [renderedContent, appendedContent].filter(Boolean).join('\n\n')
    : renderedContent;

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
          {/* 2026-10-26：箭头常驻可见。原先 opacity-0 + group-hover 才显形，用户反馈
              「思考过程没有折叠箭头」—— 看不出这行能点开。 */}
          <ChevronRightIcon
            className={`h-3 w-3 flex-shrink-0 transition-transform duration-200 ${
              isExpanded ? 'rotate-90' : ''
            }`}
          />
        </button>
        {action && <div className="ml-auto flex shrink-0 items-center">{action}</div>}
      </div>
      {isExpanded && (
        // Keep live and historical thinking content within the walkthrough's 200px limit.
        <div className="cowork-scrollbar mt-4 max-h-[200px] overflow-y-auto border-l-4 border-border py-2 pl-4 pr-3">
          <div className="text-[15px] leading-[28px] text-[#868686] whitespace-pre-wrap">
            {renderContentWithLinks(content)}
          </div>
        </div>
      )}
    </div>
  );
};

export default ThinkingBlock;
