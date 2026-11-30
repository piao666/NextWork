import { extractGatewayMessageText } from '../../openclawHistory';
import { parseAgentIdFromSubagentSessionKey } from './sessionKeys';

export type BackfillableHistoryToolEntry = {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  resultText: string;
  resultTimestamp?: number;
  resultIsError: boolean;
  order: number;
};

const BACKFILLABLE_HISTORY_TOOL_NAMES = new Set([
  'agents_list',
  'sessions_read',
  'sessions_resume',
  'sessions_spawn',
  'sessions_yield',
]);

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
};

export const getHistoryToolCallId = (value: Record<string, unknown>): string => {
  const candidates = [
    value.id,
    value.toolCallId,
    value.tool_call_id,
    value.toolUseId,
    value.tool_use_id,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }
  return '';
};

export const getHistoryToolName = (value: Record<string, unknown>): string => {
  const candidates = [value.name, value.toolName, value.tool_name];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }
  return '';
};

const getHistoryToolArguments = (value: Record<string, unknown>): Record<string, unknown> => {
  const candidates = [value.arguments, value.args, value.input];
  for (const candidate of candidates) {
    if (isRecord(candidate)) {
      return candidate;
    }
    if (typeof candidate === 'string' && candidate.trim()) {
      try {
        const parsed = JSON.parse(candidate);
        if (isRecord(parsed)) {
          return parsed;
        }
      } catch { /* ignore malformed historical tool arguments */ }
    }
  }
  return {};
};

const getHistoryMessageTimestamp = (message: Record<string, unknown>): number | undefined => {
  const candidates = [message.timestamp, message.createdAt, message.created_at];
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      return candidate;
    }
    if (typeof candidate === 'string' && candidate.trim()) {
      const parsed = Date.parse(candidate);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return undefined;
};

const isBackfillableHistoryToolName = (toolName: string): boolean => (
  BACKFILLABLE_HISTORY_TOOL_NAMES.has(toolName.trim().toLowerCase())
);

const isHistoryToolCallBlock = (value: Record<string, unknown>): boolean => {
  const blockType = typeof value.type === 'string' ? value.type.trim() : '';
  return blockType === 'toolCall' || blockType === 'tool_use' || blockType === 'tool_call';
};

export const isHistoryToolResultRole = (role: string): boolean => {
  const normalized = role.trim().toLowerCase();
  return normalized === 'tool'
    || normalized === 'toolresult'
    || normalized === 'tool_result';
};

const getHistoryToolResultIsError = (message: Record<string, unknown>): boolean => (
  Boolean(message.isError)
  || Boolean(message.is_error)
  || Boolean(message.error)
);

/**
 * 【2026-11-27 诊断包「权证信息采集-子智能体失败」】引擎 tool-search 延迟加载
 * 把真实工具调用包成一层 `tool_call`：
 *
 *   toolCall   { id: "chatcmpl-tool-…", name: "tool_call",
 *                arguments: { id: "openclaw:core:sessions_spawn", args: { task… } } }
 *   toolResult { toolCallId: 同上, toolName: "tool_call",
 *                content: [{ text: '{"tool":{"id":"openclaw:core:sessions_spawn",…},
 *                                   "result":{"content":[{"text":"{\\"status\\":\\"accepted\\",
 *                                             \\"childSessionKey\\":…}"}]}}' }] }
 *
 * 真实工具名只出现在 arguments.id 与 result 文本的 `tool.id` 里；内层
 * `sessions_spawn` 自己的 toolCall / toolResult（id 形如
 * `tool_search_code:…:sessions_spawn:1`）只走引擎事件流，**不进 chat.history**。
 *
 * 正常轮靠实时事件喂 tracker，这层包装无妨。但 sessions_yield 之后的唤醒轮
 * （runId 前缀 `announce:requester-settle`）事件不广播到 session 事件流，tracker
 * 只剩 chat.history 回填这一条通道——而那条通道只认名为 `sessions_spawn` 的条目。
 * 于是唤醒轮里派出的子任务在面板上永远不入账：用户看到的是它上一轮撞并发闸
 * 留下的 0s 假失败行（2026-11-26 会话 e3c8ac06，引擎台账 7 条全 succeeded，
 * 面板 certify-job-006/007 却显示失败）。
 *
 * 下面两个函数只**识别并拆包**这一种形态；认不出就返回 null，既有路径原样不动。
 */
const TOOL_CALL_WRAPPER_NAME = 'tool_call';
const TOOL_CALL_WRAPPED_SPAWN_TOOL_ID = 'openclaw:core:sessions_spawn';

const normalizeHistoryToolName = (value: unknown): string => (
  typeof value === 'string' ? value.trim().toLowerCase() : ''
);

/** tool_call 包装里实际要调的工具 id（如 `openclaw:core:sessions_spawn`），不是包装则返回 ''。 */
const getWrappedToolCallId = (args: Record<string, unknown>): string => {
  const wrappedId = typeof args?.id === 'string' ? args.id.trim() : '';
  return wrappedId;
};

/** 从包装调用的 arguments 里取出真实工具的入参（`{id, args}` 里的 `args`）。 */
const getWrappedToolCallArgs = (args: Record<string, unknown>): Record<string, unknown> => (
  isRecord(args?.args) ? args.args : {}
);

/**
 * 拆 tool_call 包装的 result 文本，取出内层真实结果文本。
 *
 * 形状 `{"tool":{…},"result":{"content":[{"type":"text","text":"…"}]}}`。
 * 只有 `tool.id` 与 `wrappedToolId` 对得上才拆——对不上说明不是这个工具的结果，
 * 交回既有路径。内层文本取 content 里第一段非空 text；没有 text（纯结构化
 * result）时退回整个 result 的 JSON 串，tracker 的 JSON.parse 仍能读到
 * status / childSessionKey。
 */
const unwrapToolCallResultText = (
  resultText: string,
  wrappedToolId: string,
): string | null => {
  if (!wrappedToolId || !resultText.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(resultText);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;

  const tool = isRecord(parsed.tool) ? parsed.tool : null;
  const toolId = typeof tool?.id === 'string' ? tool.id.trim() : '';
  if (toolId !== wrappedToolId) return null;

  const result = parsed.result;
  if (isRecord(result) && Array.isArray(result.content)) {
    for (const block of result.content) {
      if (
        isRecord(block)
        && (typeof block.type !== 'string' || block.type === 'text')
        && typeof block.text === 'string'
        && block.text.trim()
      ) {
        return block.text;
      }
    }
    return null;
  }
  if (result != null) {
    return JSON.stringify(result);
  }
  return null;
};

const inferSessionsSpawnArgsFromResultText = (resultText: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(resultText);
    if (!isRecord(parsed)) return null;
    const childSessionKey = typeof parsed.childSessionKey === 'string' ? parsed.childSessionKey.trim() : '';
    if (!childSessionKey) return null;
    const agentId = parseAgentIdFromSubagentSessionKey(childSessionKey);
    const args: Record<string, unknown> = {};
    if (agentId) {
      args.agentId = agentId;
    }
    const taskName = typeof parsed.taskName === 'string' ? parsed.taskName.trim() : '';
    if (taskName) {
      args.taskName = taskName;
    }
    return args;
  } catch {
    return null;
  }
};

export const collectBackfillableHistoryToolEntries = (
  messages: unknown[],
): BackfillableHistoryToolEntry[] => {
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (isRecord(message) && message.role === 'user') {
      lastUserIdx = i;
      break;
    }
  }

  const startIdx = lastUserIdx >= 0 ? lastUserIdx + 1 : 0;
  // wrappedToolId：tool_call 包装里真实工具的 id（非包装为 ''），拆 result 时用。
  const toolCalls = new Map<string, {
    toolName: string;
    args: Record<string, unknown>;
    order: number;
    wrappedToolId: string;
  }>();
  const toolResults = new Map<string, {
    toolName: string;
    text: string;
    timestamp?: number;
    isError: boolean;
    order: number;
  }>();

  for (let index = startIdx; index < messages.length; index++) {
    const message = messages[index];
    if (!isRecord(message)) continue;
    const role = typeof message.role === 'string' ? message.role.trim() : '';

    if (role === 'assistant' && Array.isArray(message.content)) {
      let blockIndex = 0;
      for (const block of message.content) {
        blockIndex++;
        if (!isRecord(block) || !isHistoryToolCallBlock(block)) continue;
        let toolName = getHistoryToolName(block).trim().toLowerCase();
        let callArgs = getHistoryToolArguments(block);
        let wrappedToolId = '';
        // tool_call 包装的 sessions_spawn（见文件头部注释）：在收集阶段就
        // 规范化成内层工具名与入参，下游「entry.toolName === 'sessions_spawn'」
        // 的既有分支自然命中，不必各自再认一遍包装。
        if (toolName === TOOL_CALL_WRAPPER_NAME) {
          const candidateId = getWrappedToolCallId(callArgs);
          if (candidateId === TOOL_CALL_WRAPPED_SPAWN_TOOL_ID) {
            toolName = 'sessions_spawn';
            callArgs = getWrappedToolCallArgs(callArgs);
            wrappedToolId = candidateId;
          }
        }
        if (!isBackfillableHistoryToolName(toolName)) continue;
        const toolCallId = getHistoryToolCallId(block);
        if (!toolCallId || toolCalls.has(toolCallId)) continue;
        toolCalls.set(toolCallId, {
          toolName,
          args: callArgs,
          order: index * 1000 + blockIndex,
          wrappedToolId,
        });
      }
      continue;
    }

    if (!isHistoryToolResultRole(role)) continue;
    const toolCallId = getHistoryToolCallId(message);
    if (!toolCallId || toolResults.has(toolCallId)) continue;
    let text = extractGatewayMessageText(message);
    // 同上：包装调用的 result 是 `{tool,result:{content:[…]}}`，这里换成内层
    // 真实结果文本。只有 tool.id 与包装调用声明的 id 对得上才换——对不上说明
    // 不是这个工具的结果，保持原文走既有路径（绝不拿别的工具的结果去喂 tracker）。
    const matchingCall = toolCalls.get(toolCallId);
    if (
      matchingCall?.wrappedToolId
      && normalizeHistoryToolName(getHistoryToolName(message)) === TOOL_CALL_WRAPPER_NAME
    ) {
      text = unwrapToolCallResultText(text, matchingCall.wrappedToolId) ?? text;
    }
    if (!text.trim()) continue;
    const toolName = getHistoryToolName(message).trim().toLowerCase();
    toolResults.set(toolCallId, {
      toolName,
      text,
      timestamp: getHistoryMessageTimestamp(message),
      isError: getHistoryToolResultIsError(message),
      order: index * 1000,
    });
  }

  const entries: BackfillableHistoryToolEntry[] = [];
  const consumedResultIds = new Set<string>();

  for (const [toolCallId, call] of toolCalls.entries()) {
    const result = toolResults.get(toolCallId);
    if (!result?.text.trim()) continue;
    consumedResultIds.add(toolCallId);
    entries.push({
      toolCallId,
      toolName: call.toolName,
      args: call.args,
      resultText: result.text,
      resultTimestamp: result.timestamp,
      resultIsError: result.isError,
      order: Math.min(call.order, result.order),
    });
  }

  for (const [toolCallId, result] of toolResults.entries()) {
    if (consumedResultIds.has(toolCallId)) continue;
    const resultToolName = result.toolName;
    if (isBackfillableHistoryToolName(resultToolName)) {
      entries.push({
        toolCallId,
        toolName: resultToolName,
        args: {},
        resultText: result.text,
        resultTimestamp: result.timestamp,
        resultIsError: result.isError,
        order: result.order,
      });
      continue;
    }

    // 孤立的 tool_call result（配对的 toolCall 块被窗口截掉 / 不在本轮）：
    // 只有能从 result 文本里拆出 sessions_spawn 的结果、且 childSessionKey
    // 可辨时才认，args 由结果反推——与下面「孤立 result 反推」同一口径。
    if (resultToolName === TOOL_CALL_WRAPPER_NAME) {
      const unwrapped = unwrapToolCallResultText(result.text, TOOL_CALL_WRAPPED_SPAWN_TOOL_ID);
      const inferredWrappedSpawnArgs = unwrapped
        ? inferSessionsSpawnArgsFromResultText(unwrapped)
        : null;
      if (inferredWrappedSpawnArgs) {
        entries.push({
          toolCallId,
          toolName: 'sessions_spawn',
          args: inferredWrappedSpawnArgs,
          resultText: unwrapped,
          resultTimestamp: result.timestamp,
          resultIsError: result.isError,
          order: result.order,
        });
      }
      continue;
    }

    const inferredSpawnArgs = inferSessionsSpawnArgsFromResultText(result.text);
    if (inferredSpawnArgs) {
      entries.push({
        toolCallId,
        toolName: 'sessions_spawn',
        args: inferredSpawnArgs,
        resultText: result.text,
        resultTimestamp: result.timestamp,
        resultIsError: result.isError,
        order: result.order,
      });
    }
  }

  return entries.sort((a, b) => a.order - b.order);
};
