import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import type { CoworkMessage } from '../../types/cowork';
import AssistantTurnBlock from './AssistantTurnBlock';
import type { ConversationTurn } from './messageDisplayUtils';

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
