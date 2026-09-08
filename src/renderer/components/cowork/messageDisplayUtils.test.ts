import { expect, test } from 'vitest';

import type { CoworkMessage } from '../../types/cowork';
import {
  formatStructuredText,
  getStreamingActivityStatusText,
  getToolDisplayName,
  getToolInputSummary,
  getToolResultCollapsedDisplay,
  getToolResultDisplay,
  STRUCTURED_TEXT_FORMAT_MAX_CHARS,
  TOOL_RESULT_COLLAPSED_FULL_DISPLAY_MAX_CHARS,
} from './messageDisplayUtils';

const createToolResultMessage = (content: string): CoworkMessage => ({
  id: 'tool-result-test',
  type: 'tool_result',
  content,
  timestamp: 0,
});

test('tool result display still formats small JSON output', () => {
  const message = createToolResultMessage('{"ok":true,"count":2}');

  expect(getToolResultDisplay(message)).toBe('{\n  "ok": true,\n  "count": 2\n}');
});

test('structured text formatting skips oversized JSON output', () => {
  const oversizedJson = `{"value":"${'x'.repeat(STRUCTURED_TEXT_FORMAT_MAX_CHARS)}"}`;

  expect(formatStructuredText(oversizedJson)).toBe(oversizedJson);
});

test('collapsed tool result display keeps small output details', () => {
  const collapsed = getToolResultCollapsedDisplay(createToolResultMessage('line one\nline two'));

  expect(collapsed.hasText).toBe(true);
  expect(collapsed.isLarge).toBe(false);
  expect(collapsed.lineCount).toBe(2);
  expect(collapsed.text).toBe('line one\nline two');
});

test('collapsed tool result display summarizes medium output without structured formatting', () => {
  const mediumJson = `{"value":"${'x'.repeat(TOOL_RESULT_COLLAPSED_FULL_DISPLAY_MAX_CHARS)}"}`;
  const collapsed = getToolResultCollapsedDisplay(createToolResultMessage(mediumJson));

  expect(collapsed.hasText).toBe(true);
  expect(collapsed.isLarge).toBe(true);
  expect(collapsed.sizeLabel).not.toBeNull();
  expect(collapsed.lineCount).toBe(0);
  expect(collapsed.text.length).toBeLessThan(mediumJson.length);
  expect(collapsed.text).not.toContain('\n  "value"');
});

test('collapsed tool result display summarizes large output without full formatting', () => {
  const largeOutput = `first line\n${'x'.repeat(TOOL_RESULT_COLLAPSED_FULL_DISPLAY_MAX_CHARS)}`;
  const collapsed = getToolResultCollapsedDisplay(createToolResultMessage(largeOutput));

  expect(collapsed.hasText).toBe(true);
  expect(collapsed.isLarge).toBe(true);
  expect(collapsed.sizeLabel).not.toBeNull();
  expect(collapsed.lineCount).toBe(0);
  expect(collapsed.text.length).toBeLessThan(largeOutput.length);
  expect(collapsed.text).toContain('first line');
});

test('streaming activity status shows generic running before assistant content', () => {
  const messages: CoworkMessage[] = [{
    id: 'user-1',
    type: 'user',
    content: 'hello',
    timestamp: 1,
  }];

  expect(getStreamingActivityStatusText(messages)).toBe('执行中...');
});

test('streaming activity status keeps unresolved tool progress visible', () => {
  const messages: CoworkMessage[] = [{
    id: 'user-1',
    type: 'user',
    content: 'hello',
    timestamp: 1,
  }, {
    id: 'tool-1',
    type: 'tool_use',
    content: '',
    timestamp: 2,
    metadata: {
      toolUseId: 'tool-use-1',
      toolName: 'exec_command',
    },
  }];

  expect(getStreamingActivityStatusText(messages)).toBe('执行中 exec_command...');
});

test('streaming activity status shows context maintenance state', () => {
  expect(getStreamingActivityStatusText([], true)).toBe('正在整理上下文...');
});

test('streaming activity status shows a patient waiting hint after prolonged model silence', () => {
  const messages: CoworkMessage[] = [{
    id: 'user-1',
    type: 'user',
    content: 'hello',
    timestamp: 1,
  }];

  expect(getStreamingActivityStatusText(messages, false, true))
    .toBe('模型仍在响应，请耐心等待…');
});

test('streaming activity status keeps unresolved tool progress during a prolonged wait', () => {
  const messages: CoworkMessage[] = [{
    id: 'tool-1',
    type: 'tool_use',
    content: '',
    timestamp: 1,
    metadata: {
      toolUseId: 'tool-use-1',
      toolName: 'exec_command',
    },
  }];

  expect(getStreamingActivityStatusText(messages, false, true))
    .toBe('执行中 exec_command...');
});

test('tool display names brand the skin workflow tools', () => {
  expect(getToolDisplayName('lobsterai_skin_manage')).toBe('NextWork 外观定制');
  expect(getToolDisplayName('lobsterai_image_generate')).toBe('图片生成');
});

test('tool input summary brands skin management actions', () => {
  expect(getToolInputSummary('lobsterai_skin_manage', { action: 'create_draft' }))
    .toBe('创建外观草稿');
  expect(getToolInputSummary('lobsterai_skin_manage', {
    action: 'register_asset',
    slot: 'workspace.backdrop',
  })).toBe('注册外观素材 · workspace.backdrop');
});
