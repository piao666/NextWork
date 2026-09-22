import { ChevronRightIcon, LanguageIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useState } from 'react';

import { i18nService } from '../../services/i18n';
import { translateService } from '../../services/translate';
import type { CoworkMessage } from '../../types/cowork';
import {
  bucketLength,
  getMessageLineCount,
  reportConversationBlockAction,
} from './conversationAnalytics';

/** 文本是否以中文为主（中文字符占比 >30%），用于判断是否需要翻译按钮 */
const isMostlyChinese = (value: string): boolean => {
  if (!value) return false;
  const chineseChars = value.match(/[一-龥]/g);
  return !!chineseChars && chineseChars.length / value.length > 0.3;
};

const ThinkingBlock: React.FC<{
  message: CoworkMessage;
  mapDisplayText?: (value: string) => string;
  compact?: boolean;
}> = ({ message, mapDisplayText, compact = false }) => {
  const isCurrentlyStreaming = Boolean(message.metadata?.isStreaming);
  const [isExpanded, setIsExpanded] = useState(isCurrentlyStreaming);
  const displayContent = mapDisplayText ? mapDisplayText(message.content) : message.content;
  const [isTranslating, setIsTranslating] = useState(false);
  const [translation, setTranslation] = useState<string | null>(null);
  const [showTranslation, setShowTranslation] = useState(false);

  // 消息内容变化（新一轮思考）时重置翻译状态
  useEffect(() => {
    setIsTranslating(false);
    setTranslation(null);
    setShowTranslation(false);
  }, [message.content]);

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

  const needsTranslation = displayContent.trim().length > 0 && !isMostlyChinese(displayContent);
  const isTranslated = showTranslation && translation;
  const renderedContent = isTranslated ? translation : displayContent;

  const handleTranslate = useCallback(async () => {
    if (isTranslating || !needsTranslation) return;
    setIsTranslating(true);
    try {
      const result = await translateService.translate(displayContent);
      const succeeded = result !== displayContent && isMostlyChinese(result);
      if (succeeded) {
        setTranslation(result);
        setShowTranslation(true);
      } else {
        window.dispatchEvent(new CustomEvent('app:showToast', {
          detail: i18nService.t('thinkingTranslateFailed'),
        }));
      }
    } finally {
      setIsTranslating(false);
    }
  }, [displayContent, isTranslating, needsTranslation]);

  return (
    <div className={compact ? 'overflow-hidden py-1' : 'rounded-lg border border-border bg-surface-sunken/50 overflow-hidden'}>
      <div className="flex items-center">
        <button
          onClick={handleToggleExpanded}
          className={`flex flex-1 items-center gap-2 text-left hover:bg-surface-raised/50 transition-colors ${
            compact ? 'rounded-md px-1 py-1' : 'px-3 py-2'
          }`}
        >
          <i
            className="iconfont icon-NW_icon_duihua_shendusikao flex-shrink-0 text-secondary"
            style={{ fontSize: 14, lineHeight: 1 }}
            aria-hidden="true"
          />
          <span className="text-xs font-medium text-secondary">
            {i18nService.t('reasoning')}
          </span>
          {isCurrentlyStreaming && (
            <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" />
          )}
        </button>
        <div className="flex items-center gap-1 pr-1.5">
          {needsTranslation && (
            isTranslated ? (
              <button
                type="button"
                onClick={() => setShowTranslation(false)}
                className="text-xs font-medium text-secondary/80 hover:text-foreground transition-colors px-1.5 py-1 rounded hover:bg-surface-raised/60"
              >
                {i18nService.t('thinkingShowOriginal')}
              </button>
            ) : isTranslating ? (
              <span className="text-xs font-medium text-secondary/70 px-1.5 py-1 animate-pulse">
                {i18nService.t('thinkingTranslating')}
              </span>
            ) : (
              <button
                type="button"
                onClick={handleTranslate}
                className="inline-flex items-center gap-1 text-xs font-medium text-secondary/80 hover:text-foreground transition-colors px-1.5 py-1 rounded hover:bg-surface-raised/60"
              >
                <LanguageIcon className="h-3 w-3" />
                {i18nService.t('thinkingTranslate')}
              </button>
            )
          )}
          <button
            type="button"
            onClick={handleToggleExpanded}
            aria-label={i18nService.t('reasoning')}
            className="p-1 rounded transition-colors hover:bg-surface-raised/60"
          >
            <ChevronRightIcon
              className={`h-3 w-3 text-secondary/60 transition-transform duration-200 ${
                isExpanded ? 'rotate-90' : ''
              }`}
            />
          </button>
        </div>
      </div>
      {isExpanded && (
        <div className={compact
          ? 'ml-2 mt-1 max-h-[300px] overflow-y-auto border-l border-border/60 px-3 pb-2'
          : 'px-3 pb-3 max-h-[300px] overflow-y-auto border-t border-border/50'}>
          <div className="text-xs leading-relaxed text-muted whitespace-pre-wrap pt-2">
            {renderedContent}
          </div>
        </div>
      )}
    </div>
  );
};

export default ThinkingBlock;