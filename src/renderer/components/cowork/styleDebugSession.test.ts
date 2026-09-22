/**
 * 样式调试假会话的自检：假数据必须能被真实解析链路（buildDisplayItems →
 * buildConversationTurns）正确吃下 —— 工具配对、压缩分隔线、成轮数量。
 * 这里断言的就是「点开调试会话看到的内容跟预期一致」的机器可验证部分。
 */

import { describe, expect, it } from 'vitest';

import { CoworkGoalStatus } from '../../../shared/cowork/goal';
import { type CoworkSession,CoworkSessionStatusValue } from '../../types/cowork';
import { resolveActiveCoworkError } from './coworkActiveError';
import {
  buildConversationTurns,
  buildDisplayItems,
  hasRenderableAssistantContent,
  isContextCompactionMessage,
} from './messageDisplayUtils';
import {
  buildStyleDebugPayload,
  STYLE_DEBUG_SESSION_ID,
  StyleDebugBottomState,
  type StyleDebugBottomState as StyleDebugBottomStateValue,
} from './styleDebugSession';

const sessionOf = (state: StyleDebugBottomStateValue): CoworkSession =>
  buildStyleDebugPayload(state).session;

const turnsOf = (state: StyleDebugBottomStateValue) =>
  buildConversationTurns(buildDisplayItems(sessionOf(state).messages));

describe('buildStyleDebugPayload', () => {
  it('每个底部状态档位产出对应的渲染载荷', () => {
    const generating = buildStyleDebugPayload(StyleDebugBottomState.Generating);
    expect(generating.isStreaming).toBe(true);
    expect(generating.enginePreparing).toBe(false);
    expect(generating.activityTimeline).toHaveLength(0);
    expect(generating.completedGoal).toBeNull();

    const executing = buildStyleDebugPayload(StyleDebugBottomState.Executing);
    expect(executing.isStreaming).toBe(true);
    expect(executing.activityTimeline.length).toBeGreaterThan(0);

    const preparing = buildStyleDebugPayload(StyleDebugBottomState.EnginePreparing);
    expect(preparing.enginePreparing).toBe(true);
    expect(preparing.isStreaming).toBe(true);

    const completed = buildStyleDebugPayload(StyleDebugBottomState.Completed);
    expect(completed.isStreaming).toBe(false);
    expect(completed.enginePreparing).toBe(false);
    expect(completed.activityTimeline).toHaveLength(0);
    expect(completed.completedGoal?.status).toBe(CoworkGoalStatus.Complete);
  });

  it('假会话带产物与子代理（产物卡片 / 子代理链接有数据可渲染）', () => {
    const payload = buildStyleDebugPayload(StyleDebugBottomState.Completed);
    expect(payload.artifacts.length).toBeGreaterThan(0);
    expect(payload.subagents.length).toBeGreaterThan(0);
    expect(payload.session.id).toBe(STYLE_DEBUG_SESSION_ID);
  });

  it('假会话被判定为已加载完整历史，滚动与导出都不会去打后端', () => {
    const session = sessionOf(StyleDebugBottomState.Generating);
    expect(session.messagesOffset).toBe(0);
    expect(session.totalMessages).toBe(session.messages.length);
  });
});

describe('样式调试假会话走真实解析链路', () => {
  it('每条用户消息各成一抹轮次，压缩分隔线自成一抹', () => {
    const turns = turnsOf(StyleDebugBottomState.Generating);
    const userMessageCount = sessionOf(StyleDebugBottomState.Generating)
      .messages.filter(message => message.type === 'user').length;
    expect(userMessageCount).toBeGreaterThanOrEqual(6);
    expect(turns.filter(turn => turn.userMessage !== null)).toHaveLength(userMessageCount);

    // 压缩消息会把上一轮断开、自己起一轮（buildConversationTurns 的分隔线语义）。
    const dividers = turns.filter(turn => turn.userMessage === null);
    expect(dividers).toHaveLength(1);
    expect(dividers[0].assistantItems.some(
      item => item.type === 'system' && isContextCompactionMessage(item.message),
    )).toBe(true);
  });

  it('工具调用全部配对成功；只留一条刻意安排的孤儿 tool_result', () => {
    const items = buildDisplayItems(sessionOf(StyleDebugBottomState.Executing).messages);
    const orphanResults = items.filter(
      item => item.type === 'message' && item.message.type === 'tool_result',
    );
    // 语义图标那一轮刻意留了一条没有配对的 tool_result（验孤儿结果行的默认图标 +
    // 状态圆点），除此之外不允许再有 —— 假数据里的工具配对仍是全绿。
    expect(orphanResults).toHaveLength(1);
    expect(orphanResults[0].type === 'message' && orphanResults[0].message.id).toBe('sd-r-orphan');

    const groups = items.filter(item => item.type === 'tool_group');
    expect(groups.length).toBeGreaterThan(0);
    for (const group of groups) {
      expect(group.type === 'tool_group' && group.toolResult).toBeTruthy();
    }
  });

  it('覆盖失败工具与成功工具两种状态', () => {
    const groups = buildDisplayItems(sessionOf(StyleDebugBottomState.Generating).messages)
      .filter(item => item.type === 'tool_group');
    const failed = groups.filter(group => group.type === 'tool_group' && group.toolResult?.metadata?.isError);
    const succeeded = groups.filter(group => group.type === 'tool_group' && !group.toolResult?.metadata?.isError);
    expect(failed.length).toBeGreaterThan(0);
    expect(succeeded.length).toBeGreaterThan(0);
  });

  it('压缩分隔线与文件增删两轮的素材都在', () => {
    const messages = sessionOf(StyleDebugBottomState.Generating).messages;
    expect(messages.some(isContextCompactionMessage)).toBe(true);
    const diffToolNames = messages
      .filter(message => message.type === 'tool_use')
      .map(message => String(message.metadata?.toolName ?? ''));
    expect(diffToolNames).toContain('Write');
    expect(diffToolNames).toContain('Edit');
  });

  it('最后一轮是流式收尾（打字点有归属）', () => {
    const turns = turnsOf(StyleDebugBottomState.Generating);
    const lastTurn = turns[turns.length - 1];
    const streamingItems = lastTurn.assistantItems.filter(
      item => item.type === 'assistant' && item.message.metadata?.isStreaming,
    );
    expect(streamingItems.length).toBeGreaterThan(0);
  });

  it('对话报错档：尾部错误能被错误条推导链路识别（含技术摘要与重试原文）', () => {
    const payload = buildStyleDebugPayload(StyleDebugBottomState.Error);
    // 报错已终结本轮：不该再显示打字点/时间线。
    expect(payload.isStreaming).toBe(false);
    expect(payload.enginePreparing).toBe(false);
    expect(payload.activityTimeline).toHaveLength(0);
    expect(payload.session.status).toBe(CoworkSessionStatusValue.Error);

    const activeError = resolveActiveCoworkError(payload.session.messages, payload.session.status);
    expect(activeError).not.toBeNull();
    expect(activeError?.retryPrompt).toBe('那就按计划往下走吧，先把详情页文案补上。');
    // 技术摘要行 = `model | providerErrorMessagePreview`（见 buildErrorDetailLine）。
    expect(activeError?.detailLine).toContain('deepseek-v4.1');
    expect(activeError?.detailLine).toContain('Rate limit exceeded');
    expect(activeError?.title.trim().length).toBeGreaterThan(0);
  });

  it('报错档：尾部错误消息成轮且可渲染（system + 空 content + metadata.error）', () => {
    const turns = turnsOf(StyleDebugBottomState.Error);
    const lastTurn = turns[turns.length - 1];
    expect(lastTurn.userMessage?.id).toBe('sd-u8');
    const errorItem = lastTurn.assistantItems.find(
      item => item.type === 'system' && item.message.id === 'sd-sys-error',
    );
    expect(errorItem).toBeTruthy();
    // 转录里的错误卡片走的就是「该轮有可渲染内容」这条路。
    expect(hasRenderableAssistantContent(lastTurn)).toBe(true);
    expect(lastTurn.assistantItems.some(
      item => item.type === 'system' && item.message.metadata?.isError === true,
    )).toBe(true);
  });

  it('非报错档不会误报错误条', () => {
    for (const state of [
      StyleDebugBottomState.Generating,
      StyleDebugBottomState.Executing,
      StyleDebugBottomState.EnginePreparing,
      StyleDebugBottomState.Completed,
    ]) {
      const payload = buildStyleDebugPayload(state);
      expect(resolveActiveCoworkError(payload.session.messages, payload.session.status)).toBeNull();
    }
  });
});