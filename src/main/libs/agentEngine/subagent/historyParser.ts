import crypto from 'node:crypto';

import type { CoworkMessage } from '../../../coworkStore';
import { ENCRYPTED_SKILL_RESULT_PLACEHOLDER, isEncryptedSkillRead } from '../encryptedSkillMasking';
import { stripToolCallXmlFromAssistantText } from '../../openclawAssistantText';
import {
  extractGatewayMessageText,
  extractGatewayMessageThinking,
  shouldSuppressHeartbeatText,
} from '../../openclawHistory';
import { sanitizeUserVisibleBrandText } from '../../userVisibleBranding';

export type SubagentCoworkMessage = CoworkMessage;

export interface ParseSubagentGatewayHistoryOptions {
  createId?: () => string;
  startTimestamp?: number;
  /** 11-12 技能静态加密:加密技能目录名集合;提供的 tool_result 内容替换为占位。 */
  encryptedSkillDirNames?: ReadonlySet<string>;
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
};

const getStringField = (
  value: Record<string, unknown>,
  keys: string[],
): string => {
  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }
  return '';
};

const getToolCallId = (value: Record<string, unknown>): string | null => (
  getStringField(value, ['id', 'toolCallId', 'tool_call_id', 'toolUseId', 'tool_use_id']) || null
);

const getToolName = (value: Record<string, unknown>): string => {
  const direct = getStringField(value, ['name', 'toolName', 'tool_name']);
  if (direct) return direct;
  if (isRecord(value.function)) {
    return getStringField(value.function, ['name']);
  }
  return '';
};

const parseHistoryTimestamp = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  if (typeof value !== 'string' || !value.trim()) {
    return undefined;
  }
  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric > 0) {
    return numeric;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

const getHistoryMessageTimestamp = (value: Record<string, unknown>): number | undefined => (
  parseHistoryTimestamp(value.timestamp)
  ?? parseHistoryTimestamp(value.createdAt)
  ?? parseHistoryTimestamp(value.created_at)
  ?? parseHistoryTimestamp(value.time)
);

const isToolCallBlock = (value: Record<string, unknown>): boolean => {
  const blockType = typeof value.type === 'string' ? value.type.trim() : '';
  return blockType === 'tool_use'
    || blockType === 'tool_call'
    || blockType === 'toolCall'
    || blockType === 'function_call'
    || Boolean(getToolName(value) && getToolCallId(value));
};

/**
 * Resolve tool input from a tool_use block, handling multiple field names and formats.
 * The gateway can return tool arguments as:
 *  - `input` (Anthropic format, object)
 *  - `args` (OpenClaw format, object)
 *  - `arguments` (OpenAI format, may be a JSON string)
 */
const resolveToolInput = (block: Record<string, unknown>): Record<string, unknown> => {
  if (isRecord(block.input)) return block.input;
  if (isRecord(block.args)) return block.args;
  if (isRecord(block.arguments)) return block.arguments;
  if (isRecord(block.function)) {
    const functionArguments = resolveToolInput(block.function);
    if (Object.keys(functionArguments).length > 0) return functionArguments;
  }
  if (typeof block.arguments === 'string') {
    try {
      const parsed = JSON.parse(block.arguments);
      if (isRecord(parsed)) return parsed;
    } catch {
      // Ignore malformed tool input payloads from gateway history.
    }
  }
  if (typeof block.input === 'string') {
    try {
      const parsed = JSON.parse(block.input);
      if (isRecord(parsed)) return parsed;
    } catch {
      // Ignore malformed tool input payloads from gateway history.
    }
  }
  return {};
};

const collectToolCallBlocks = (message: Record<string, unknown>): Record<string, unknown>[] => {
  const blocks: Record<string, unknown>[] = [];
  const seen = new Set<string>();

  const collect = (value: unknown): void => {
    if (!value) return;
    if (Array.isArray(value)) {
      for (const item of value) collect(item);
      return;
    }
    if (!isRecord(value) || !isToolCallBlock(value)) return;
    const key = getToolCallId(value) ?? `${getToolName(value)}:${blocks.length}`;
    if (seen.has(key)) return;
    seen.add(key);
    blocks.push(value);
  };

  collect(message.content);
  collect(message.toolCalls);
  collect(message.tool_calls);
  collect(message.toolCall);
  collect(message.tool_call);
  collect(message.function_call);

  return blocks;
};

const createToolUseMessage = (
  block: Record<string, unknown>,
  createId: () => string,
  timestamp: number,
): SubagentCoworkMessage => ({
  id: createId(),
  type: 'tool_use',
  content: '',
  timestamp,
  metadata: {
    toolName: getToolName(block) || 'tool',
    toolInput: resolveToolInput(block),
    toolUseId: getToolCallId(block),
  },
});

const inferExecCommandFromToolResult = (resultText: string): string | null => {
  const lines = resultText.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim();
    if (!trimmed.startsWith('+')) continue;
    const command = trimmed.replace(/^\+\s*/, '').trim();
    if (command && !/^~+$/.test(command)) {
      return command;
    }
  }
  return null;
};

const synthesizeMissingToolUses = (
  messages: SubagentCoworkMessage[],
  createId: () => string,
): SubagentCoworkMessage[] => {
  const seenToolUseIds = new Set<string>();
  const output: SubagentCoworkMessage[] = [];

  for (const message of messages) {
    if (message.type === 'tool_use') {
      const toolUseId = message.metadata?.toolUseId;
      if (typeof toolUseId === 'string' && toolUseId.trim()) {
        seenToolUseIds.add(toolUseId);
      }
      output.push(message);
      continue;
    }

    if (message.type === 'tool_result') {
      const toolUseId = message.metadata?.toolUseId;
      if (typeof toolUseId === 'string' && toolUseId.trim() && !seenToolUseIds.has(toolUseId)) {
        const toolName = typeof message.metadata?.toolName === 'string'
          ? message.metadata.toolName
          : 'tool';
        const command = toolName.toLowerCase() === 'exec'
          ? inferExecCommandFromToolResult(message.content)
          : null;
        const toolUse: SubagentCoworkMessage = {
          id: createId(),
          type: 'tool_use',
          content: '',
          timestamp: message.timestamp,
          metadata: {
            toolName,
            toolInput: command ? { command } : {},
            toolUseId,
            inferredFromResult: true,
          },
        };
        seenToolUseIds.add(toolUseId);
        output.push(toolUse);
      }
    }

    output.push(message);
  }

  return output;
};

const getEngineMessageId = (value: Record<string, unknown>): string => {
  // 引擎 chat.history 的稳定消息 id 在 __openclaw.id（transcript 信封 id，由
  // projectTranscriptEntryMessage 读取时附加；llm-core 的 AssistantMessage 本身
  // 没有顶层 id，只有 responseId/turnId）——评审实测 d53675a8 转录确认。顶层
  // id/messageId/message_id 仅作兜底。
  const openclawMeta = isRecord(value.__openclaw) ? value.__openclaw : null;
  if (openclawMeta) {
    const nestedId = getStringField(openclawMeta, ['id']);
    if (nestedId) return nestedId;
  }
  return getStringField(value, ['id', 'messageId', 'message_id']);
};

/**
 * 2026-11-11 定时任务诊断（d53675a8）：子任务思考行的幂等 id。优先用引擎消息
 * id 派生（`<引擎消息id>:thinking:0`），重拉/重放时 INSERT OR IGNORE 能认出
 * 同一行；引擎 id 缺失时退回随机 id（与既有文本行一致，幂等由
 * isMessagesPersisted 一次性守卫兜底）。
 */
const createThinkingRowId = (
  raw: Record<string, unknown>,
  createId: () => string,
): string => {
  const engineMessageId = getEngineMessageId(raw);
  return engineMessageId
    ? `${engineMessageId}:thinking:0`
    : `${createId()}:thinking:0`;
};

/** 思考行沿用主会话的可见性清洗（至少挡住工具调用 XML 泄漏这一类）。 */
const sanitizeSubagentThinkingText = (text: string): string => (
  stripToolCallXmlFromAssistantText(text).trim()
);

export const parseSubagentGatewayHistoryMessages = (
  historyMessages: unknown[],
  options: ParseSubagentGatewayHistoryOptions = {},
): SubagentCoworkMessage[] => {
  const createId = options.createId ?? (() => crypto.randomUUID());
  let timestamp = options.startTimestamp ?? Date.now() - historyMessages.length * 1000;
  // 11-12 技能静态加密:先扫同批 tool_use 行按 input 路径收集加密 read 的
  // toolUseId 集,两个 tool_result 分支(user 块内嵌/role 形态)命中即替换占位。
  const encryptedSkillDirNames = options.encryptedSkillDirNames ?? new Set<string>();
  const encryptedToolUseIds = new Set<string>();
  if (encryptedSkillDirNames.size > 0) {
    for (const raw of historyMessages) {
      if (!isRecord(raw)) continue;
      for (const block of collectToolCallBlocks(raw)) {
        const toolUseId = getToolCallId(block);
        if (toolUseId && isEncryptedSkillRead(getToolName(block), resolveToolInput(block), encryptedSkillDirNames)) {
          encryptedToolUseIds.add(toolUseId);
        }
      }
    }
  }
  const messages: SubagentCoworkMessage[] = [];
  const rawTimestampOffsets = new WeakMap<Record<string, unknown>, number>();
  const nextTimestamp = (raw?: Record<string, unknown>): number => {
    const parsed = raw ? getHistoryMessageTimestamp(raw) : undefined;
    if (parsed != null) {
      const offset = rawTimestampOffsets.get(raw) ?? 0;
      rawTimestampOffsets.set(raw, offset + 1);
      const value = parsed + offset;
      timestamp = Math.max(timestamp, value + 1);
      return value;
    }
    return timestamp++;
  };

  for (const raw of historyMessages) {
    if (!isRecord(raw)) continue;
    const role = typeof raw.role === 'string' ? raw.role.trim().toLowerCase() : '';

    if (role === 'user' || role === 'assistant' || role === 'system') {
      const rawText = extractGatewayMessageText(raw).trim();
      const text = role === 'system'
        ? sanitizeUserVisibleBrandText(rawText)
        : rawText;

      if (role === 'assistant') {
        // 2026-11-11 定时任务诊断（d53675a8）：思考块按主会话同款契约落成独立
        // 的 isThinking 行（AssistantTurnBlock 折叠渲染）。此前思考块在提取时
        // 被直接丢弃，模型的过程文本只能以正文形态出现在子任务面板。
        const thinkingText = sanitizeSubagentThinkingText(
          extractGatewayMessageThinking(raw),
        );
        if (thinkingText) {
          messages.push({
            id: createThinkingRowId(raw, createId),
            type: 'assistant',
            content: thinkingText,
            timestamp: nextTimestamp(raw),
            metadata: { isThinking: true, isStreaming: false, isFinal: true },
          });
        }
        if (text && !shouldSuppressHeartbeatText(role, text)) {
          messages.push({
            id: createId(),
            type: 'assistant',
            content: text,
            timestamp: nextTimestamp(raw),
          });
        }
        for (const block of collectToolCallBlocks(raw)) {
          messages.push(createToolUseMessage(block, createId, nextTimestamp(raw)));
        }
      } else if (role === 'user' && Array.isArray(raw.content)) {
        for (const block of raw.content as unknown[]) {
          if (!isRecord(block)) continue;
          const blockType = typeof block.type === 'string' ? block.type : '';
          if (blockType === 'tool_result') {
            const resultText = typeof block.content === 'string'
              ? block.content
              : extractGatewayMessageText(block).trim();
            const toolUseId = getToolCallId(block);
            const isError = block.is_error === true;
            // 11-12: 加密技能 read 的子代理 tool_result 只落占位(明文不进
            // 子代理面板/内存缓存/持久化表)。
            const encryptedSkillResult = Boolean(toolUseId && encryptedToolUseIds.has(toolUseId));
            if (resultText) {
              const visibleResultText = encryptedSkillResult
                ? ENCRYPTED_SKILL_RESULT_PLACEHOLDER
                : (isError
                  ? sanitizeUserVisibleBrandText(resultText)
                  : resultText);
              messages.push({
                id: createId(),
                type: 'tool_result',
                content: visibleResultText,
                timestamp: nextTimestamp(raw),
                metadata: {
                  toolResult: visibleResultText,
                  toolUseId,
                  isError: isError || undefined,
                  ...(encryptedSkillResult ? { isEncryptedSkillContent: true } : {}),
                },
              });
            }
          }
        }
        if (text && !shouldSuppressHeartbeatText('user', text)) {
          messages.push({
            id: createId(),
            type: 'user',
            content: text,
            timestamp: nextTimestamp(raw),
          });
        }
      } else if (text && !shouldSuppressHeartbeatText(role as 'user' | 'assistant' | 'system', text)) {
        messages.push({
          id: createId(),
          type: role === 'system' ? 'system' : role as 'user' | 'assistant',
          content: text,
          timestamp: nextTimestamp(raw),
        });
      }
      continue;
    }

    if (role === 'tool_result' || role === 'toolresult' || role === 'tool' || role === 'function') {
      const text = extractGatewayMessageText(raw).trim();
      const toolName = getToolName(raw);
      const toolUseId = getToolCallId(raw);
      // 11-12: role 形态的 tool_result 同口径占位。
      const encryptedSkillResult = Boolean(toolUseId && encryptedToolUseIds.has(toolUseId));
      if (text) {
        const visibleText = encryptedSkillResult
          ? ENCRYPTED_SKILL_RESULT_PLACEHOLDER
          : sanitizeUserVisibleBrandText(text);
        messages.push({
          id: createId(),
          type: 'tool_result',
          content: visibleText,
          timestamp: nextTimestamp(raw),
          metadata: {
            toolName: toolName || undefined,
            toolResult: visibleText,
            toolUseId,
            ...(encryptedSkillResult ? { isEncryptedSkillContent: true } : {}),
          },
        });
      }
      continue;
    }

    if (!role && Array.isArray(raw.content)) {
      for (const block of raw.content as unknown[]) {
        if (!isRecord(block)) continue;
        const blockType = typeof block.type === 'string' ? block.type : '';
        if (isToolCallBlock(block)) {
          messages.push(createToolUseMessage(block, createId, nextTimestamp(raw)));
        } else if (blockType === 'text' && typeof block.text === 'string' && block.text.trim()) {
          messages.push({
            id: createId(),
            type: 'assistant',
            content: block.text.trim(),
            timestamp: nextTimestamp(raw),
          });
        }
      }
    }
  }

  return synthesizeMissingToolUses(messages, createId);
};
