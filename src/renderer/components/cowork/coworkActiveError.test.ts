import { expect, test } from 'vitest';

import type { CoworkMessage } from '../../types/cowork';
import { resolveActiveCoworkError } from './coworkActiveError';

const message = (
  overrides: Pick<CoworkMessage, 'id' | 'type'> & Partial<CoworkMessage>,
): CoworkMessage => ({
  content: '',
  timestamp: 1,
  ...overrides,
});

const idleTimeoutError = (id: string): CoworkMessage => message({
  id,
  type: 'system',
  content: 'LLM idle timeout',
  metadata: { error: 'LLM idle timeout', isError: true },
});

test('尾部有未处理的错误时才给出可重试的错误状态', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '帮我看下这个' }),
    idleTimeoutError('e1'),
  ]);

  expect(result?.messageId).toBe('e1');
  expect(result?.title).toBe('模型响应超时，请稍后重试。');
  expect(result?.retryPrompt).toBe('帮我看下这个');
  expect(result?.detailLine).toBeNull();
});

test('尾部是正常回复时不展示', () => {
  expect(resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '帮我看下这个' }),
    message({ id: 'a1', type: 'assistant', content: '好的，我看完了' }),
  ])).toBeNull();
});

test('错误之后用户又发了消息就不再展示', () => {
  expect(resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '第一句' }),
    idleTimeoutError('e1'),
    message({ id: 'u2', type: 'user', content: '再试一次' }),
  ])).toBeNull();
});

test('工具执行失败不会点亮模型错误条', () => {
  expect(resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '写个文件' }),
    message({ id: 'a1', type: 'assistant', content: '好的' }),
    message({
      id: 't1',
      type: 'tool_result',
      content: 'write failed',
      metadata: { error: 'write failed', isError: true },
    }),
  ])).toBeNull();
});

test('上下文压缩等无内容的系统消息不遮挡尾部的错误', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '继续' }),
    idleTimeoutError('e1'),
    message({ id: 's1', type: 'system', content: '', metadata: { status: 'running' } }),
  ]);

  expect(result?.messageId).toBe('e1');
});

test('errorDetail 拼成一行技术摘要', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '重跑一下' }),
    message({
      id: 'e1',
      type: 'system',
      content: 'model not found',
      metadata: {
        error: 'model not found',
        isError: true,
        errorDetail: {
          model: 'deepseek-v4-pro-0813',
          providerErrorMessagePreview: 'model not allowed: deepseek-v4-pro',
        },
      },
    }),
  ]);

  expect(result?.detailLine).toBe(
    'deepseek-v4-pro-0813 | 当前模型已不可用，请重新选择: deepseek-v4-pro',
  );
  expect(result?.detailText).toContain(
    '服务端返回: 当前模型已不可用，请重新选择: deepseek-v4-pro',
  );
});

test('没有 errorDetail 时技术摘要为空且详情回落到原始错误', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '再跑一次' }),
    idleTimeoutError('e1'),
  ]);

  expect(result?.detailLine).toBeNull();
  expect(result?.detailText).toContain('LLM idle');
});

test('错误前找不到用户消息时重试载荷为空', () => {
  const result = resolveActiveCoworkError([idleTimeoutError('e1')]);

  expect(result?.retryPrompt).toBeNull();
  expect(result?.retryPayload.imageAttachments).toBeUndefined();
  expect(result?.retryPayload.selectedTextSnippets).toBeUndefined();
});

test('重试会带回上一条用户消息的能力选择、图片与选文', () => {
  const attachment = { name: 'shot.png', mimeType: 'image/png', base64Data: 'AAAA' };
  const snippet = { id: 's1', text: '选中的那段话', createdAt: 1 };
  const result = resolveActiveCoworkError([
    message({
      id: 'u1',
      type: 'user',
      content: '看看这张图',
      metadata: {
        skillIds: ['skin-creator'],
        kitIds: ['ai-skin-designer'],
        imageAttachments: [attachment],
        selectedTextSnippets: [snippet],
      },
    }),
    idleTimeoutError('e1'),
  ]);

  expect(result?.retryPrompt).toBe('看看这张图');
  expect(result?.retryPayload.skillIds).toEqual(['skin-creator']);
  expect(result?.retryPayload.kitIds).toEqual(['ai-skin-designer']);
  expect(result?.retryPayload.imageAttachments).toEqual([attachment]);
  expect(result?.retryPayload.selectedTextSnippets).toEqual([snippet]);
});

test('会话停在 error 且尾部是没人回的用户消息时给出兜底重试', () => {
  const result = resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '跑一下这个任务' }),
  ], 'error');

  expect(result?.title).toBe('任务执行出错，请重试。如果问题持续出现，请检查模型配置。');
  expect(result?.detailLine).toBeNull();
  expect(result?.retryPrompt).toBe('跑一下这个任务');
});

test('会话停在 error 但尾部已有正常回复时不展示', () => {
  expect(resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '跑一下' }),
    message({ id: 'a1', type: 'assistant', content: '跑完了' }),
  ], 'error')).toBeNull();
});

test('会话还在跑时不会因为尾部是用户消息就报错', () => {
  expect(resolveActiveCoworkError([
    message({ id: 'u1', type: 'user', content: '跑一下' }),
  ], 'running')).toBeNull();
});
