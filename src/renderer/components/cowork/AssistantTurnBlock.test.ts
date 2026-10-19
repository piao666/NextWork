import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import { i18nService } from '../../services/i18n';
import type { CoworkMessage } from '../../types/cowork';
import AssistantTurnBlock, { ActivityIndicator } from './AssistantTurnBlock';
import type { ConversationTurn } from './messageDisplayUtils';

test.each(['', '正在分析问题'])('keeps a single deep thinking header when streaming content exists (%j)', (content) => {
  const turn: ConversationTurn = {
    id: 'turn-thinking',
    userMessage: null,
    assistantItems: [{
      type: 'assistant',
      message: {
        id: 'thinking-1',
        type: 'assistant',
        content,
        timestamp: 1,
        metadata: { isThinking: true, isStreaming: true },
      },
    }],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn,
    isStreamingTurn: true,
  }));

  expect(html).not.toContain(i18nService.t('reasoning'));
  expect(html.split(i18nService.t('coworkActivityThoughtProcess'))).toHaveLength(content ? 2 : 1);
  if (content) {
    expect(html).toContain('icon-NW_icon_duihua_shendusikao');
    expect(html).toContain('group-hover/thinking:opacity-100');
    expect(html).toContain(content);
  }
});

test('renders translation once for the turn now that thinking rows no longer carry it', () => {
  const turn: ConversationTurn = {
    id: 'turn-thinking-completed',
    userMessage: null,
    assistantItems: [{
      type: 'assistant',
      message: {
        id: 'thinking-completed',
        type: 'assistant',
        content: 'Let me analyze this question.',
        timestamp: 1,
        metadata: { isThinking: true, isStreaming: false },
      },
    }],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));

  expect(html).toContain(`${i18nService.t('coworkActivityThoughtProcess')}</span><svg`);
  // 思考块不再各自带一颗「译成中文」（一轮一颗）：没有头像行时它落在内容顶部的右端。
  expect(html).toContain('class="flex items-center justify-end"');
  expect(html).not.toContain('ml-auto flex shrink-0 items-center');
  expect(html.split(i18nService.t('thinkingTranslate'))).toHaveLength(2);
});

test('keeps every thinking segment in place instead of merging them into one top block', () => {
  const thinkingItem = (id: string, content: string, timestamp: number) => ({
    type: 'assistant' as const,
    message: {
      id,
      type: 'assistant' as const,
      content,
      timestamp,
      metadata: { isThinking: true, isStreaming: true },
    },
  });
  const toolItem = (id: string) => ({
    type: 'tool_group' as const,
    group: {
      type: 'tool_group' as const,
      toolUse: {
        id: `${id}-use`,
        type: 'tool_use' as const,
        content: '',
        timestamp: 2,
        metadata: { toolName: 'run_command', toolUseId: id },
      },
      toolResult: {
        id: `${id}-result`,
        type: 'tool_result' as const,
        content: 'ok',
        timestamp: 3,
        metadata: { toolUseId: id },
      },
    },
  });

  const turn: ConversationTurn = {
    id: 'turn-thinking-segments',
    userMessage: null,
    assistantItems: [
      thinkingItem('thinking-a', 'First thought.', 1),
      toolItem('run-1'),
      thinkingItem('thinking-b', 'Second thought.', 4),
    ],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn,
    isStreamingTurn: true,
  }));

  // 两段思考 = 两行「深度思考」，中间夹着那一步工具调用，不再并成顶部一整块。
  expect(html.split(i18nService.t('coworkActivityThoughtProcess'))).toHaveLength(3);
  expect(html.indexOf('First thought.')).toBeGreaterThan(-1);
  expect(html.indexOf('First thought.')).toBeLessThan(html.indexOf('Second thought.'));
});

test('system message file links resolve against the session working directory', () => {
  const systemMessage: CoworkMessage = {
    id: 'system-1',
    type: 'system',
    content: '[report.pdf](report.pdf)',
    timestamp: 1,
  };
  const turn: ConversationTurn = {
    id: 'turn-1',
    userMessage: null,
    assistantItems: [{ type: 'system', message: systemMessage }],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn,
    resolveLocalFilePath: (href: string) => `C:/workspace/${href}`,
  }));

  expect(html).toContain('href="file:///C:/workspace/report.pdf"');
  expect(html).toContain('title="C:/workspace/report.pdf"');
});

test('system error message shows upstream 429 copy instead of balance copy', () => {
  const systemMessage: CoworkMessage = {
    id: 'system-429',
    type: 'system',
    content: 'coworkErrorInsufficientBalance',
    timestamp: 1,
    metadata: {
      error: '当前余额不足，请企业管理员充值后继续使用',
      errorDetail: {
        httpCode: '429',
        providerErrorType: 'rate_limit_error',
        rawErrorPreview: '429 Too Many Requests',
      },
    },
  };
  const turn: ConversationTurn = {
    id: 'turn-429',
    userMessage: null,
    assistantItems: [{ type: 'system', message: systemMessage }],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));

  expect(html).toContain('访问流量太密集啦，短暂等待后重试，或者切换其他模型');
  expect(html).not.toContain('当前余额不足，请企业管理员充值后继续使用');
});

test('shows a descriptive request status instead of typing dots before activity arrives', () => {
  const turn: ConversationTurn = {
    id: 'turn-pending',
    userMessage: null,
    assistantItems: [],
  };

  const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, {
    turn,
    showTypingIndicator: true,
  }));

  expect(html).toContain(i18nService.t('coworkActivityPreparingRequest'));
  expect(html).toContain('data-pending-activity-status');
  expect(html).not.toContain('animate-bounce');
});

test('shows the model response status instead of typing dots for a pending btw request', () => {
  const html = renderToStaticMarkup(React.createElement(ActivityIndicator, {
    fingerprint: 'btw-pending',
    hasContent: false,
  }));

  expect(html).toContain(i18nService.t('coworkActivityWaitingForModel'));
  expect(html).toContain('data-pending-activity-status');
  expect(html).not.toContain('animate-bounce');
});

test.each(['最终答案。', '- 第一条结果\n- 最后一条结果。'])(
  'uses turn spacing without adding a second margin above the final metadata (%j)',
  (content) => {
    const turn: ConversationTurn = {
      id: 'turn-completed',
      userMessage: null,
      assistantItems: [{
        type: 'assistant',
        message: { id: 'answer-completed', type: 'assistant', content, timestamp: 1 },
      }],
    };
    const html = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));
    const metaClasses = Array.from(
      html.matchAll(/class="([^"]*cowork-assistant-message-meta[^"]*)"/g),
      (match) => match[1].split(' '),
    );

    expect(html).toContain('class="flex flex-col gap-4"');
    expect(metaClasses).toHaveLength(1);
    expect(metaClasses[0]).not.toContain('mt-4');
  },
);
