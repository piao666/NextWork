import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import { CoworkErrorI18nKey } from '../../../common/coworkErrorClassify';
import { i18nService } from '../../services/i18n';
import type { CoworkMessage } from '../../types/cowork';
import AssistantTurnBlock, { ActivityIndicator } from './AssistantTurnBlock';
import type { ConversationTurn } from './messageDisplayUtils';

test.each([
  CoworkErrorI18nKey.InsufficientBalance,
  CoworkErrorI18nKey.EnterpriseInsufficientBalance,
  CoworkErrorI18nKey.EnterpriseInsufficientCredit,
  CoworkErrorI18nKey.QuotaExhausted,
  CoworkErrorI18nKey.FreeQuotaExhausted,
])('postpaid %s preserves the ordinary error markup and only changes the copy', content => {
  const systemMessage: CoworkMessage = {
    id: 'payment-error',
    type: 'system',
    content,
    timestamp: 1,
    metadata: { isError: true },
  };
  const turn: ConversationTurn = {
    id: 'payment-turn',
    userMessage: null,
    assistantItems: [{ type: 'system', message: systemMessage }],
  };
  const prepaid = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn }));
  const postpaid = renderToStaticMarkup(React.createElement(AssistantTurnBlock, { turn, isPostpaid: true }));

  expect(prepaid).toContain(i18nService.t('coworkErrorEnterpriseInsufficientBalance'));
  expect(postpaid).toContain('您的企业使用授信额度不足，请联系商务人员');
  expect(postpaid).not.toContain('充值');
  expect(postpaid).toBe(prepaid
    .replace(i18nService.t('coworkErrorEnterpriseInsufficientBalance'), i18nService.t('coworkErrorEnterpriseInsufficientCredit'))
    .replace(i18nService.t('coworkCreditQuotaBannerDescription'), i18nService.t('coworkEnterpriseCreditBannerDescription')));
});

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

test('renders translation once in the completed thinking title row', () => {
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
  expect(html).toContain('</button><div class="ml-auto flex shrink-0 items-center"><button');
  expect(html.split(i18nService.t('thinkingTranslate'))).toHaveLength(2);
  expect(html).not.toContain('class="flex items-center justify-end"');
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
