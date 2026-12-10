/**
 * Utility functions and types for message display in conversation views.
 * Extracted from CoworkSessionDetail.tsx for reuse by ConversationTurnsView.
 */

import {
  ContextCompactionMode,
  ContextCompactionStatus,
  CoworkSystemMessageKind,
  isInternalSessionBoundarySystemText,
} from '../../../common/coworkSystemMessages';
import { isOpenClawBookkeepingModel } from '../../../common/openclawModelMarkers';
import { findBareCanvasRefs, hasCanvasEmbedMarker } from '../../../shared/canvas/constants';
import { findNearCanvasDocumentId } from '../../../shared/canvas/embedRefMatch';
import {
  CoworkActivityStage,
  type CoworkActivityStage as CoworkActivityStageValue,
} from '../../../shared/cowork/constants';
import { getBrandedToolDisplayName } from '../../../shared/toolDisplayName';
import { hasToolResultMediaAssets, normalizeFilePathForDedup } from '../../services/artifactParser';
import { i18nService } from '../../services/i18n';
import type { Artifact } from '../../types/artifact';
import type { CoworkMessage, CoworkMessageMetadata } from '../../types/cowork';
import { ExecutionIconName } from '../icons/executionIconPaths';
import { stripCronMetadataPrefix } from '../scheduledTasks/utils';
import { ActivityStepKind } from './constants';
import type { MediaPollingGroup } from './MediaPollingIndicator';

// ── Types ────────────────────────────────────────────────────────────────────

export type TodoStatus = 'completed' | 'in_progress' | 'pending' | 'unknown';

export type ParsedTodoItem = {
  primaryText: string;
  secondaryText: string | null;
  status: TodoStatus;
};

export type ToolGroupItem = {
  type: 'tool_group';
  toolUse: CoworkMessage;
  toolResult?: CoworkMessage | null;
  mediaPollOrdinal?: number;
};

export type DisplayItem =
  | { type: 'message'; message: CoworkMessage }
  | ToolGroupItem;

export type AssistantTurnItem =
  | { type: 'assistant'; message: CoworkMessage }
  | { type: 'system'; message: CoworkMessage }
  | { type: 'tool_group'; group: ToolGroupItem }
  | { type: 'tool_result'; message: CoworkMessage };

export type ConversationTurn = {
  id: string;
  userMessage: CoworkMessage | null;
  assistantItems: AssistantTurnItem[];
};

export const getTurnMessageIds = (turn: ConversationTurn): Set<string> => {
  const messageIds = new Set<string>();
  if (turn.userMessage) {
    messageIds.add(turn.userMessage.id);
  }
  for (const item of turn.assistantItems) {
    if (item.type === 'assistant' || item.type === 'system' || item.type === 'tool_result') {
      messageIds.add(item.message.id);
      continue;
    }
    if (item.type === 'tool_group') {
      messageIds.add(item.group.toolUse.id);
      if (item.group.toolResult) {
        messageIds.add(item.group.toolResult.id);
      }
    }
  }
  return messageIds;
};

// ── Constants ────────────────────────────────────────────────────────────────

export const COWORK_DETAIL_CONTENT_CLASS = 'mx-auto w-full max-w-[800px]';
export const COWORK_DETAIL_GUTTER_CLASS = 'px-6 sm:px-8 lg:px-10';

const TOOL_USE_ERROR_TAG_PATTERN = /^<tool_use_error>([\s\S]*?)<\/tool_use_error>$/i;
const ANSI_ESCAPE_PATTERN = /\u001B\[[0-?]*[ -/]*[@-~]/g;
// 方括号是可选的：模型会把引擎的 MEDIA 指令写成 markdown 链接样式，多包一层
// （实测 2026-10-10 青禾计划会话，kimi-k2.5 在正文末尾输出
// `[MEDIA:C:\…\青禾二期会议邀请函.pptx]`）。引擎自己只认行首裸 `MEDIA:`
// （openclaw `/^\s*MEDIA:/imu`），所以这对括号会原样落进正文。
// 剥离时若不连前导 `[` 一起吃掉，界面上就会留下一个孤零零的 `[`
// ——那正是用户看到的那一行。
export const MEDIA_TOKEN_DISPLAY_RE = /\n?[ \t]*\[?MEDIA:\s*`?[^`\n]+?`?\]?\s*$/gim;
export const SILENT_TOKEN_RE = /^[`*_~"'""''()[\]{}<>.,!?;:，。！？；：\s-]{0,8}NO_REPLY[`*_~"'""''()[\]{}<>.,!?;:，。！？；：\s-]{0,8}$/i;
export const TOOL_RESULT_COLLAPSED_FULL_DISPLAY_MAX_CHARS = 16 * 1024;
export const TOOL_RESULT_COLLAPSED_PREVIEW_MAX_CHARS = 4 * 1024;
export const STRUCTURED_TEXT_FORMAT_MAX_CHARS = 128 * 1024;

export type ToolResultCollapsedDisplay = {
  hasText: boolean;
  text: string;
  lineCount: number;
  isLarge: boolean;
  sizeLabel: string | null;
};

// ── Pure utility functions ───────────────────────────────────────────────────

export const formatUnknown = (value: unknown): string => {
  if (typeof value === 'string') {
    return value;
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
};

export const getStringArray = (value: unknown): string | null => {
  if (!Array.isArray(value)) return null;
  const lines = value.filter((item) => typeof item === 'string') as string[];
  return lines.length > 0 ? lines.join('\n') : null;
};

export const normalizeToolName = (value: string): string => value.toLowerCase().replace(/[\s_]+/g, '');

const getToolTargetBasename = (input?: Record<string, unknown>): string | null => {
  if (!input) return null;
  const path = getToolInputString(input, [
    'file_path',
    'path',
    'filePath',
    'target_file',
    'targetFile',
  ]);
  return path ? normalizeTargetName(getFileBasename(path)) : null;
};

const getCommandActivityKey = (command: string): string => {
  if (/\b(?:npm|pnpm|yarn|bun|npx|vitest|jest|pytest|cargo|go)\b[^\n]*(?:\btest\b|vitest|jest|pytest)/i.test(command)) {
    return 'coworkActivityRunTests';
  }
  if (/\b(?:npm|pnpm|yarn|bun)\b[^\n]*\b(?:install|add|i)\b/i.test(command)) {
    return 'coworkActivityInstallDependencies';
  }
  if (/\b(?:npm|pnpm|yarn|bun|cargo|go)\b[^\n]*\b(?:build|compile)\b|\btsc\b/i.test(command)) {
    return 'coworkActivityBuildProject';
  }
  if (/\bgit\s+(?:status|diff|log|show)\b/i.test(command)) {
    return 'coworkActivityInspectProject';
  }
  return 'coworkActivityRunCommand';
};

type SemanticStepKind = 'analyze' | 'create' | 'fetch' | 'view' | 'edit' | 'search' | 'delete' | 'copy' | 'move' | 'run' | 'task';

/**
 * 目标名里至少得有一个「像名字」的字符（字母 / 数字 / 汉字）。命令里抠出来的
 * 候选常常是 `（`、`）`、`--flag`、纯标点这类残片——照原样塞进「查看 {target}」
 * 就变成用户看到的「查看（」那种半截括号（2026-11-20 测试包实锤）。宁可退回
 * 泛化文案，也不显示一段看不懂的符号。
 */
const hasMeaningfulTargetChar = (value: string): boolean => /[\p{L}\p{N}]/u.test(value);

/**
 * 剥掉挂在文件名两端、其实不属于文件名的括号 / 引号噪声（`"report.md"`、
 * `【附件】x.pdf` 这类）。但**成对**的开闭括号不算噪声：「(2026) 年度报告.pdf」
 * 里那对括号是名字本身，削掉就把文件名改写了。
 */
const TARGET_BRACKET_PAIRS: Record<string, string> = {
  '（': '）',
  '(': ')',
  '【': '】',
  '[': ']',
  '「': '」',
  '『': '』',
  '《': '》',
  '〈': '〉',
};

const stripTargetWrapping = (value: string): string => {
  const trimmed = value.replace(/^[\s"'`]+/u, '').replace(/[\s"'`]+$/u, '');
  const opener = trimmed[0];
  const closer = opener ? TARGET_BRACKET_PAIRS[opener] : undefined;
  // 首字符是开括号、且后面还有配对的闭括号 —— 括号是名字的一部分，整串原样保留。
  if (closer && trimmed.indexOf(closer, 1) > 0) return trimmed;
  return trimmed
    .replace(/^[\s"'`（(【\[「『《〈<]+/u, '')
    .replace(/[\s"'`）)】\]」』》〉>]+$/u, '');
};

/** 目标名统一出口：先剥包裹噪声，再判定「是否还像个名字」。 */
const normalizeTargetName = (value: string | null | undefined): string | null => {
  if (!value) return null;
  const stripped = stripTargetWrapping(value);
  return hasMeaningfulTargetChar(stripped) ? stripped : null;
};

const getSemanticStepText = (
  kind: SemanticStepKind,
  target: string | null,
  state: 'running' | 'completed' | 'failed',
): string => {
  const suffix = state === 'running' ? 'Running' : state === 'failed' ? 'Failed' : 'Completed';
  // 上游 target 抽取可能给出「（」这种残片，这里再兜一道：不像名字就当没有 target。
  const safeTarget = normalizeTargetName(target);
  if (kind === 'task' && !safeTarget) {
    return i18nService.t(`coworkActivityStepTaskGeneric${suffix}`);
  }
  // 用函数形态替换：字符串形态会把 target 里的 `$&`/`$'` 当成替换模式展开，
  // 模型给出的文件名里真出现过 `$` 组合。
  return i18nService.t(`coworkActivityStep${kind.charAt(0).toUpperCase()}${kind.slice(1)}${suffix}`)
    .replace('{target}', () => safeTarget ?? i18nService.t('coworkActivityStepTarget'));
};

const getSafeCommandTarget = (command: string): string | null => {
  const candidate = getSafeCommandTargets(command)[0] ?? '';
  if (!candidate || candidate.includes('=') || candidate.startsWith('$') || /^https?:\/\//i.test(candidate)) {
    return null;
  }
  return candidate;
};

const getSafeCommandTargets = (command: string): string[] => {
  const firstLine = command.split(/\r?\n/)[0]?.trim() ?? '';
  const quoted = [...firstLine.matchAll(/["']([^"']+)["']/g)]
    .map(match => match[1])
    .filter(Boolean);
  const tokens = firstLine
    .replace(/["']([^"']+)["']/g, ' $1 ')
    .split(/\s+/)
    .filter(token => token && !token.startsWith('-'));
  const candidates = [...quoted, ...tokens]
    // 含通配符（find/mdfind 的 glob）与含重定向符（2>/dev/null）的 token 不是路径目标，
    // 当 target 会摘出「查看 *」这类占位符（2026-11-06 测试公司内部模型会话实锤）。
    .filter(token => !/[*?]/.test(token) && !token.includes('>') && !token.includes('<'))
    .filter(token => !token.includes('=') && !token.startsWith('$') && !/^https?:\/\//i.test(token))
    .filter(token => /[\\/]|\.[a-z0-9]{1,12}$/i.test(token))
    // 去掉路径分隔符之后必须还像个人名/文件名：``（`、`）`、`--` 这类残片一律丢
    //（2026-11-20 测试包：「查看（」那种只剩半截括号的行就是这么来的）。
    .map(token => normalizeTargetName(getFileBasename(token.replace(/[;,)]$/, ''))))
    .filter((token): token is string => Boolean(token))
    .map(token => truncatePreview(token, 64));
  return [...new Set(candidates)];
};

const getCopyOrMoveTargetText = (command: string): string | null => {
  const targets = getSafeCommandTargets(command);
  if (targets.length < 2) return targets[0] ?? null;
  const source = targets[targets.length - 2];
  const destination = targets[targets.length - 1];
  return `${source} ${i18nService.t('coworkActivityStepDestinationSeparator')} ${destination}`;
};

const getCommandSemanticActivityText = (
  command: string,
  state: 'running' | 'completed' | 'failed',
): string => {
  const commandKey = getCommandActivityKey(command);
  if (commandKey !== 'coworkActivityRunCommand') {
    return i18nService.t(state === 'running'
      ? commandKey
      : `${commandKey}${state === 'failed' ? 'Failed' : 'Completed'}`);
  }

  const target = getSafeCommandTarget(command);
  const spreadsheetTarget = command.match(/(?:[A-Za-z]:)?[^\s"']*[^\s\\/"']+\.(?:xlsx|xls|csv)/i)?.[0];
  const documentTarget = command.match(/(?:[A-Za-z]:)?[^\s"']*[^\s\\/"']+\.(?:docx|pdf|pptx|html|md)/i)?.[0];
  const safeSpreadsheetTarget = spreadsheetTarget ? getFileBasename(spreadsheetTarget) : target;
  const safeDocumentTarget = documentTarget ? getFileBasename(documentTarget) : target;

  if (/\b(?:read_excel|read_csv|load_workbook)\b/i.test(command)) {
    return getSemanticStepText('analyze', safeSpreadsheetTarget, state);
  }
  if (/\b(?:python-docx|from\s+docx|Document\s*\(|reportlab|python-pptx|Presentation\s*\()\b/i.test(command)) {
    return getSemanticStepText('create', safeDocumentTarget, state);
  }
  // 同 getCommandSemanticKind：`md` 要防住 .md 扩展名（改一处必须同时改另一处）。
  if (/(?<!\.)\b(?:new-item|mkdir|md|touch)\b|\b(?:set-content|out-file)\b/i.test(command)) {
    return getSemanticStepText('create', target, state);
  }
  if (/\b(?:curl|wget|invoke-webrequest|invoke-restmethod)\b/i.test(command)) {
    const url = command.match(/https?:\/\/[^\s"']+/i)?.[0];
    let host: string | null = null;
    if (url) {
      try {
        host = new URL(url).hostname;
      } catch {
        host = null;
      }
    }
    return getSemanticStepText('fetch', host, state);
  }
  if (/\b(?:get-content|cat|type|head|tail)\b/i.test(command)) {
    return getSemanticStepText('view', target, state);
  }
  if (/\b(?:add-content)\b/i.test(command)) {
    return getSemanticStepText('edit', target, state);
  }
  if (/\b(?:python(?:3)?|node|deno)\b/i.test(command) && target) {
    return getSemanticStepText(/\b(?:check|test|verify|validate|lint)\b/i.test(command) || /\.(?:py|spec\.|test\.)/i.test(target)
      ? 'run'
      : 'task', target, state);
  }
  if (/\b(?:rg|grep|findstr|select-string|get-childitem|ls|dir)\b/i.test(command)) {
    return getSemanticStepText('search', target, state);
  }
  if (/\b(?:remove-item|rm|del|erase)\b/i.test(command)) {
    return getSemanticStepText('delete', target, state);
  }
  if (/\b(?:copy-item|copy|cp)\b/i.test(command)) {
    return getSemanticStepText('copy', getCopyOrMoveTargetText(command), state);
  }
  if (/\b(?:move-item|move|mv|rename-item|ren)\b/i.test(command)) {
    return getSemanticStepText('move', getCopyOrMoveTargetText(command), state);
  }
  const executable = command.trim().match(/^(?:&\s*)?["']?([^\s"';|]+)/)?.[1];
  const safeExecutable = executable && !executable.includes('=')
    ? truncatePreview(getFileBasename(executable), 48)
    : null;
  return getSemanticStepText('task', target ?? safeExecutable, state);
};

const SHELL_COMMAND_DESCRIPTION_MAX_CHARS = 80;

/**
 * 模型调 shell 类工具时自己附带的白话说明（exec 工具的 description 参数，
 * 如「检查 Node.js 版本」）。步骤行直接展示它而不是裸命令——裸命令对办公
 * 用户是噪音；命令本体仍留在点开后的步骤详情里，一步之遥。抄自上游
 * LobsterAI e782e174（getShellCommandDescription）。非 shell 工具的
 * description 参数另有含义，不读。
 */
export const getShellCommandDescription = (
  rawToolName: string | undefined,
  toolInput: Record<string, unknown> | undefined,
): string | null => {
  if (!isBashLikeToolName(rawToolName) || !toolInput) return null;
  const description = toTrimmedString(toolInput.description);
  return description
    ? truncatePreview(description.replace(/\s+/g, ' '), SHELL_COMMAND_DESCRIPTION_MAX_CHARS)
    : null;
};

export const getToolActivityText = (
  rawToolName: string | undefined,
  toolInput: Record<string, unknown> | undefined,
  state: 'running' | 'completed' | 'failed',
): string => {
  const normalized = rawToolName ? normalizeToolName(rawToolName) : '';
  const target = getToolTargetBasename(toolInput);
  const suffix = state === 'failed'
    ? 'Failed'
    : state === 'completed'
      ? 'Completed'
      : 'Running';
  let key: string;

  // 媒体生成工具按 action 区分文案（2026-11-26 测试机报障）：generate 与 status
  // 是两类完全不同的调用，同为「已完成 视频生成」会被相邻重复行合并挂 ×2，
  // 用户读成「视频生成了两次」——实际只生成一次，status 只是查询任务状态的
  // 轮询调用（引擎契约要求恰好一次，内部轮询到终态）。generate 走默认分支的
  // 显示名（「视频生成」）不变。
  const mediaKind = getMediaToolKind(rawToolName);
  if (mediaKind) {
    const rawAction = toolInput ? toolInput.action : undefined;
    const action = typeof rawAction === 'string' && rawAction.trim()
      ? rawAction.trim().toLowerCase()
      : 'generate';
    if (action === 'status') {
      return i18nService.t(`coworkActivityMediaStatus${suffix}`)
        .replace('{media}', () => i18nService.t(
          mediaKind === 'video' ? 'coworkActivityMediaKindVideo' : 'coworkActivityMediaKindImage',
        ));
    }
    if (action === 'list') {
      return i18nService.t(`coworkActivityMediaList${suffix}`);
    }
    if (action === 'cancel') {
      return i18nService.t(`coworkActivityMediaCancel${suffix}`);
    }
  }

  if (normalized === 'read' || normalized === 'readfile' || normalized === 'notebookread') {
    return getSemanticStepText('view', target, state);
  }
  // view_image 是看图，走 view 语义别裸吐英文工具名（2026-11-06 会话里两行
  // 「已完成 view_image」直排）。target 取 path/paths 首项的文件名。
  if (normalized === 'viewimage') {
    const paths = toolInput?.paths;
    const imageTarget = (toolInput ? getToolInputString(toolInput, ['path', 'imagePath', 'file']) : null)
      ?? (Array.isArray(paths) && typeof paths[0] === 'string'
        ? paths[0] as string
        : null);
    return getSemanticStepText('view', imageTarget ? getFileBasename(imageTarget) : null, state);
  } else if (normalized === 'write' || normalized === 'writefile') {
    return getSemanticStepText('create', target, state);
  } else if (normalized === 'edit' || normalized === 'editfile' || normalized === 'multiedit') {
    return getSemanticStepText('edit', target, state);
  } else if (isBashLikeToolName(rawToolName)) {
    // 模型自己写的白话说明优先于命令正则猜语义：它是模型写的完整句子，最贴近
    // 「这步在干什么」。上游对三种状态都直接显示说明（状态信号靠行上的红点与
    // shimmer），本地红点已撤、失败语义靠行文案表达，所以 running/failed 各补
    // 一层状态前缀，completed 与上游一致裸显说明。
    const commandDescription = getShellCommandDescription(rawToolName, toolInput);
    if (commandDescription) {
      if (state === 'running') {
        return i18nService.t('coworkActivityStepDescriptionRunning').replace('{target}', commandDescription);
      }
      if (state === 'failed') {
        return i18nService.t('coworkActivityStepDescriptionFailed').replace('{target}', commandDescription);
      }
      return commandDescription;
    }
    const command = toolInput
      ? getToolInputString(toolInput, ['command', 'cmd', 'script']) ?? ''
      : '';
    return getCommandSemanticActivityText(command, state);
  } else if (
    normalized === 'glob'
    || normalized === 'grep'
    || normalized.includes('websearch')
    || normalized.includes('memorysearch')
    || normalized === 'search'
  ) {
    const query = toolInput
      ? getToolInputString(toolInput, ['pattern', 'query', 'searchQuery', 'search_query', 'q', 'keyword'])
      : null;
    return getSemanticStepText('search', query ? truncatePreview(query, 64) : null, state);
  } else if (normalized.includes('webfetch') || normalized === 'browser') {
    const url = toolInput ? getToolInputString(toolInput, ['url', 'href']) : null;
    let host: string | null = null;
    if (url) {
      try {
        host = new URL(url).hostname;
      } catch {
        host = null;
      }
    }
    return getSemanticStepText('fetch', host, state);
  } else if (normalized === 'todowrite') {
    key = `coworkActivityTodo${suffix}`;
  } else if (normalized === 'sessionsspawn') {
    key = `coworkActivitySubagent${suffix}`;
  } else if (normalized === 'sessionsyield') {
    key = `coworkActivityWaitSubagent${suffix}`;
  } else {
    key = `coworkActivityTool${suffix}`;
  }

  return i18nService.t(key)
    .replace('{file}', target ?? i18nService.t('coworkActivityFile'))
    .replace('{tool}', getToolDisplayName(rawToolName));
};

export const getToolActivityDetail = (
  rawToolName: string | undefined,
  toolInput: Record<string, unknown> | undefined,
): string | null => {
  if (!rawToolName || !toolInput) return null;
  const normalized = normalizeToolName(rawToolName);
  if (normalized.includes('websearch') || normalized === 'search') {
    const query = getToolInputString(toolInput, ['query', 'searchQuery', 'search_query', 'q', 'keyword']);
    return query ? truncatePreview(query.replace(/\s+/g, ' '), 80) : null;
  }
  if (normalized.includes('webfetch') || normalized === 'browser') {
    const url = getToolInputString(toolInput, ['url', 'href']);
    if (!url) return null;
    try {
      return new URL(url).hostname || null;
    } catch {
      return null;
    }
  }
  if (normalized === 'sessionsspawn') {
    return getToolInputString(toolInput, ['agentId', 'agent_id', 'label']);
  }
  return null;
};

export const getActivityStageStatusText = (
  stage?: CoworkActivityStageValue,
  completed = false,
): string | null => {
  if (stage === CoworkActivityStage.Completed) return i18nService.t('coworkActivityCompleted');
  if (stage === CoworkActivityStage.Failed) return i18nService.t('coworkActivityFailed');
  // 公共重试状态（2026-11-06）：主进程自愈排定时广播的 stage，文案与
  // RuntimeActivityTimeline 的 retrying 转圈行同款（coworkActivityRetrying）。
  if (stage === CoworkActivityStage.Retrying) return i18nService.t('coworkActivityRetrying');
  const suffix = completed ? 'Completed' : '';
  switch (stage) {
    case CoworkActivityStage.PreparingRequest:
      return i18nService.t(`coworkActivityPreparingRequest${suffix}`);
    case CoworkActivityStage.ConnectingService:
      return i18nService.t(`coworkActivityConnectingService${suffix}`);
    case CoworkActivityStage.PreparingSession:
      return i18nService.t(`coworkActivityPreparingSession${suffix}`);
    case CoworkActivityStage.BuildingContext:
      return i18nService.t(`coworkActivityBuildingContext${suffix}`);
    case CoworkActivityStage.SendingRequest:
      return i18nService.t(`coworkActivitySendingRequest${suffix}`);
    case CoworkActivityStage.WaitingForModel:
      return i18nService.t(`coworkActivityWaitingForModel${suffix}`);
    case CoworkActivityStage.Thinking:
      return i18nService.t(`coworkActivityThinking${suffix}`);
    case CoworkActivityStage.Generating:
      return i18nService.t(`coworkActivityGenerating${suffix}`);
    case CoworkActivityStage.ProcessingToolResult:
      return i18nService.t(`coworkActivityProcessingToolResult${suffix}`);
    default:
      return null;
  }
};

/**
 * 本轮**已经取回、且没失败**的工具结果数 —— 长等待文案里的「{count} 项结果」。
 *
 * 口径：带 toolUseId 的 tool_result，同一个 toolUseId 只算一次；失败的不算
 *（失败不该被说成「拿到的资料」）。没有 toolUseId 的 tool_result 不计入，
 * 宁可少算也不误算。
 *
 * 注意与上面 getStreamingActivityStatusText 里那个 `toolResultIds` 的区别：
 * 那个 Set 用来判定「有没有尚未返回的 tool_use」（在途工具），所以**失败的结果
 * 也必须计入**才算「这个工具已经回来了」，别为了复用而给它加失败过滤 ——
 * 加了会让失败的工具永远显示成「正在执行」。两个口径不同，各算各的。
 *
 * 跨轮问题不存在：传进来的 messages 是**本轮**的（调用方 AssistantTurnBlock 的
 * activityMessages 由本 turn 的 consolidatedItems 派生），不会把上一轮的算进来。
 */
const countGatheredToolResults = (messages: CoworkMessage[]): number => {
  const gathered = new Set<string>();
  for (const message of messages) {
    if (message.type !== 'tool_result') continue;
    if (message.metadata?.isError || message.metadata?.error) continue;
    const id = message.metadata?.toolUseId;
    if (typeof id === 'string' && id) gathered.add(id);
  }
  return gathered.size;
};

export const getStreamingActivityStatusText = (
  messages: CoworkMessage[],
  isContextMaintenance = false,
  isLongWaiting = false,
  activityStage?: CoworkActivityStageValue,
): string => {
  if (isContextMaintenance) {
    return i18nService.t('coworkContextMaintenanceRunning');
  }

  const toolResultIds = new Set<string>();
  for (const message of messages) {
    const id = message.metadata?.toolUseId;
    if (message.type === 'tool_result' && typeof id === 'string') {
      toolResultIds.add(id);
    }
  }

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.type !== 'tool_use') continue;

    const id = message.metadata?.toolUseId;
    if (typeof id === 'string' && toolResultIds.has(id)) continue;

    const toolName = typeof message.metadata?.toolName === 'string'
      ? message.metadata.toolName.trim()
      : '';
    return toolName
      ? getToolExecutionStatusText(toolName)
      : getGenericRunningStatusText();
  }

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.type === 'tool_result') {
      if (message.metadata?.isError || message.metadata?.error) {
        return i18nService.t('coworkActivityToolFailedContinuing');
      }
      break;
    }
    if (message.type === 'tool_use') break;
    if (message.type === 'assistant' && hasText(message.content)) break;
  }

  const stageStatus = getActivityStageStatusText(activityStage);
  const isLongModelWait = isLongWaiting && (
    activityStage === CoworkActivityStage.WaitingForModel
    || activityStage === CoworkActivityStage.Thinking
    || !activityStage
  );

  if (isLongModelWait) {
    // 长等待时把「这一轮已经取回多少项结果」摆出来，别再只说「请耐心等待」。
    //
    // 2026-09-28 用户对着这条状态行连着问了两次：「这块很慢大概一分多钟」、
    // 「人家返回了，结果我们一直保持了一个状态？」。实机数据（会话 f1195055
    // 14:55 那轮）是 10 次工具循环，请求体 62KB→228KB、toolMessages 0→10，
    // 相邻两轮间隔最长 68 秒。那 68 秒里界面一个字都没有 —— 因为模型在生成
    // 下一轮的调用参数，不产出可见正文，而**上一轮取回的结果其实已经躺在
    // activityMessages 里了**，只是没人把它讲出来。原文案「模型仍在响应，请
    // 耐心等待…」字面上没说错（模型确实在响应），但信息量为零，配上右边一直
    // 涨的秒数，读起来就是「卡死了」。
    //
    // 只报「已取回 N 项结果」这一个数：不报工具名、不报文件名、不报路径 ——
    // 具体内容是上面那块可展开执行记录的职责，这条状态行的定位见
    // getToolExecutionStatusText 的文件头注释。0 项时（纯思考、没调过工具）
    // 退回原文案，那时确实没有进展可报。
    const gatheredCount = countGatheredToolResults(messages);
    if (gatheredCount > 0) {
      return i18nService.t('coworkModelResponseWaitingLongWithProgress')
        .replace('{count}', String(gatheredCount));
    }
    return i18nService.t('coworkModelResponseWaitingLong');
  }

  return stageStatus ?? getGenericRunningStatusText();
};

/**
 * Bottom-of-turn status text intentionally describes the current operation at
 * a user-facing category level. Concrete tool names, commands, paths and file
 * names belong to the expandable execution record above it.
 */
export const getToolExecutionStatusText = (rawToolName: string): string => {
  const normalized = normalizeToolName(rawToolName);

  if (isBashLikeToolName(rawToolName) || normalized === 'slashcommand') {
    return i18nService.t('coworkActivityLiveCommandGeneric');
  }
  if (READ_TOOL_NAMES.has(normalized) || normalized === 'notebookread' || normalized === 'readme') {
    return i18nService.t('coworkActivityLiveReadGeneric');
  }
  if (WRITE_TOOL_NAMES.has(normalized)) {
    return i18nService.t('coworkActivityLiveWriteGeneric');
  }
  if (EDIT_ONLY_TOOL_NAMES.has(normalized) || normalized === 'notebookedit') {
    return i18nService.t('coworkActivityLiveEditGeneric');
  }
  if (normalized === 'ls' || normalized === 'glob') {
    return i18nService.t('coworkActivityLiveSearchFiles');
  }
  if (
    normalized === 'grep'
    || normalized.includes('websearch')
    || normalized.includes('memorysearch')
    || normalized === 'search'
  ) {
    return i18nService.t('coworkActivityLiveSearchContent');
  }
  if (normalized.includes('webfetch') || normalized === 'browser' || normalized === 'previewurl') {
    return i18nService.t('coworkActivityLiveFetchPage');
  }
  if (normalized === 'sessionsspawn' || normalized === 'agent') {
    return i18nService.t('coworkActivityLiveRunSubagent');
  }
  if (normalized === 'sessionsyield' || normalized === 'taskoutput') {
    return i18nService.t('coworkActivityLiveWaitSubagents');
  }
  if (normalized.includes('imagegenerate') || normalized === 'imagegen') {
    return i18nService.t('coworkActivityLiveRenderModel');
  }
  if (normalized.includes('imageedit')) {
    return i18nService.t('coworkActivityLiveEditImage');
  }
  if (normalized === 'todowrite' || normalized.startsWith('task')) {
    return i18nService.t('coworkActivityLiveUpdateTask');
  }
  if (normalized === 'lsp') {
    return i18nService.t('coworkActivityLiveAnalyzeData');
  }
  return i18nService.t('coworkActivityLiveToolGeneric');
};

const IMAGE_MEDIA_TOOL_NAMES = new Set([
  'lobsteraiimagegenerate',
  'nextclawimagegenerate',
  'nextworkimagegenerate',
  'mcpnextclawmediatoolsgenerateimage',
  'mcpnextworkmediatoolsgenerateimage',
]);

const VIDEO_MEDIA_TOOL_NAMES = new Set([
  'lobsteraivideogenerate',
  'nextclawvideogenerate',
  'nextworkvideogenerate',
  'mcpnextclawmediatoolsgeneratevideo',
  'mcpnextworkmediatoolsgeneratevideo',
]);

const getGenericRunningStatusText = (): string => {
  const text = i18nService.t('coworkToolRunning');
  return text.endsWith('...') || text.endsWith('…') ? text : `${text}...`;
}

export const getMediaToolKind = (toolName: string | undefined): 'image' | 'video' | null => {
  if (!toolName) return null;
  const normalized = normalizeToolName(toolName);
  if (IMAGE_MEDIA_TOOL_NAMES.has(normalized)) return 'image';
  if (VIDEO_MEDIA_TOOL_NAMES.has(normalized)) return 'video';
  return null;
};


export const getToolDisplayName = (toolName: string | undefined): string => {
  if (!toolName) return 'Tool';
  const branded = getBrandedToolDisplayName(toolName);
  if (branded) return branded;
  const normalized = normalizeToolName(toolName);
  switch (normalized) {
    case 'cron':
      return 'Cron';
    case 'exec':
    case 'bash':
    case 'shell':
      return 'Bash';
    case 'read':
    case 'readfile':
      return 'Read';
    case 'write':
    case 'writefile':
      return 'Write';
    case 'edit':
    case 'editfile':
      return 'Edit';
    case 'multiedit':
      return 'MultiEdit';
    case 'process':
      return 'Process';
    case 'sessionsspawn':
      return 'Subagent';
    case 'sessionsyield':
      return i18nService.t('coworkToolWaitingSubagents');
    case 'tooldescribe':
      // 延迟加载工具参数结构的内部调用（第一次调用前先 tool_describe 拿 schema），
      // 裸吐内部名「已完成tool_describe」对用户是噪音（2026-11-26 测试机报障）。
      return i18nService.t('coworkToolNameToolDescribe');
    default:
      return toolName;
  }
};

export const isBashLikeToolName = (toolName: string | undefined): boolean => {
  if (!toolName) return false;
  const normalized = normalizeToolName(toolName);
  return normalized === 'bash' || normalized === 'exec' || normalized === 'shell';
};

export const getToolInputString = (
  input: Record<string, unknown>,
  keys: string[],
): string | null => {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) {
      return value;
    }
  }
  return null;
};

export const truncatePreview = (value: string, maxLength = 120): string =>
  value.length <= maxLength ? value : `${value.slice(0, maxLength - 3)}...`;

export const normalizeToolResultText = (value: string): string => {
  const withoutAnsi = value.replace(ANSI_ESCAPE_PATTERN, '');
  const errorTagMatch = withoutAnsi.trim().match(TOOL_USE_ERROR_TAG_PATTERN);
  const cleaned = errorTagMatch ? errorTagMatch[1].trim() : withoutAnsi;
  return cleaned.replace(MEDIA_TOKEN_DISPLAY_RE, '').trimEnd();
};

export const isTodoWriteToolName = (toolName: string | undefined): boolean => {
  if (!toolName) return false;
  return normalizeToolName(toolName) === 'todowrite';
};

export const isCronToolName = (toolName: string | undefined): boolean => {
  if (!toolName) return false;
  return normalizeToolName(toolName) === 'cron';
};

export const getCronToolSummary = (input: Record<string, unknown>): string | null => {
  const action = getToolInputString(input, ['action']);
  if (!action) return null;

  const job = input.job && typeof input.job === 'object'
    ? input.job as Record<string, unknown>
    : null;
  const jobName = job
    ? getToolInputString(job, ['name', 'id'])
    : null;
  const jobId = getToolInputString(input, ['jobId', 'id'])
    ?? (job ? getToolInputString(job, ['id']) : null);
  const wakeText = getToolInputString(input, ['text']);

  switch (action) {
    case 'add':
      return [action, jobName ?? jobId].filter(Boolean).join(' · ');
    case 'update':
    case 'remove':
    case 'run':
    case 'runs':
      return [action, jobId ?? jobName].filter(Boolean).join(' · ');
    case 'wake':
      return [action, wakeText].filter(Boolean).join(' · ');
    default:
      return action;
  }
};

export const formatStructuredText = (value: string): string => {
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return value;
  }
  if (trimmed.length > STRUCTURED_TEXT_FORMAT_MAX_CHARS) {
    return value;
  }

  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return value;
  }
};

export const toTrimmedString = (value: unknown): string | null => (
  typeof value === 'string' && value.trim() ? value.trim() : null
);

export const normalizeTodoStatus = (value: unknown): TodoStatus => {
  const normalized = typeof value === 'string'
    ? value.trim().toLowerCase().replace(/-/g, '_')
    : '';

  if (normalized === 'completed') return 'completed';
  if (normalized === 'in_progress' || normalized === 'running') return 'in_progress';
  if (normalized === 'pending' || normalized === 'todo') return 'pending';
  return 'unknown';
};

export const parseTodoWriteItems = (input: unknown): ParsedTodoItem[] | null => {
  if (!input || typeof input !== 'object') return null;
  const record = input as Record<string, unknown>;
  if (!Array.isArray(record.todos)) return null;

  const parsedItems = record.todos
    .map((rawTodo) => {
      if (!rawTodo || typeof rawTodo !== 'object') {
        return null;
      }

      const todo = rawTodo as Record<string, unknown>;
      const activeForm = toTrimmedString(todo.activeForm);
      const content = toTrimmedString(todo.content);
      const primaryText = activeForm ?? content ?? i18nService.t('coworkTodoUntitled');
      const secondaryText = content && content !== primaryText ? content : null;

      return {
        primaryText,
        secondaryText,
        status: normalizeTodoStatus(todo.status),
      } satisfies ParsedTodoItem;
    })
    .filter((item): item is ParsedTodoItem => item !== null);

  return parsedItems.length > 0 ? parsedItems : null;
};

export const getTodoWriteSummary = (items: ParsedTodoItem[]): string => {
  const completedCount = items.filter((item) => item.status === 'completed').length;
  const inProgressCount = items.filter((item) => item.status === 'in_progress').length;
  const pendingCount = items.length - completedCount - inProgressCount;

  const summary = [
    `${items.length} ${i18nService.t('coworkTodoItems')}`,
    `${completedCount} ${i18nService.t('coworkTodoCompleted')}`,
    `${inProgressCount} ${i18nService.t('coworkTodoInProgress')}`,
    `${pendingCount} ${i18nService.t('coworkTodoPending')}`,
  ];

  const activeItem = items.find((item) => item.status === 'in_progress');
  if (activeItem) {
    summary.push(activeItem.primaryText);
  }

  return summary.join(' · ');
};

export const getToolInputSummary = (
  toolName: string | undefined,
  toolInput?: Record<string, unknown>
): string | null => {
  if (!toolName || !toolInput) return null;
  const input = toolInput as Record<string, unknown>;
  if (isTodoWriteToolName(toolName)) {
    const items = parseTodoWriteItems(input);
    return items ? getTodoWriteSummary(items) : null;
  }

  const normalizedToolName = normalizeToolName(toolName);

  if (normalizedToolName === 'lobsterai_skin_manage' || normalizedToolName === 'lobsteraiskinmanage' ||
      normalizedToolName === 'nextwork_skin_manage' || normalizedToolName === 'nextworkskinmanage') {
    const action = getToolInputString(input, ['action']);
    const skinId = getToolInputString(input, ['skinId', 'draftId']);
    const slot = getToolInputString(input, ['slot']);
    switch (action) {
      case 'create_draft':
        return '创建外观草稿';
      case 'register_asset':
        return slot ? `注册外观素材 · ${slot}` : '注册外观素材';
      case 'status':
        return skinId ? `检查外观状态 · ${skinId.substring(0, 12)}...` : '检查外观状态';
      case 'apply':
        return skinId ? `应用外观 · ${skinId.substring(0, 12)}...` : '应用外观';
      case 'deactivate':
        return '停用外观';
      default:
        return '管理外观';
    }
  }

  switch (normalizedToolName) {
    case 'cron':
      return getCronToolSummary(input);
    case 'bash':
    case 'exec':
    case 'shell':
      return getToolInputString(input, ['command', 'cmd', 'script'])
        ?? getStringArray(input.commands);
    case 'read':
    case 'readfile':
    case 'write':
    case 'writefile':
    case 'edit':
    case 'editfile':
    case 'multiedit':
      return getToolInputString(input, ['file_path', 'path', 'filePath', 'target_file', 'targetFile'])
        ?? (
          typeof input.content === 'string' && input.content.trim()
            ? truncatePreview(input.content.split('\n')[0].trim())
            : null
        );
    case 'glob':
    case 'grep':
      return getToolInputString(input, ['pattern', 'query']);
    case 'task':
      return getToolInputString(input, ['description', 'task']);
    case 'webfetch':
      return getToolInputString(input, ['url']);
    case 'process': {
      const action = getToolInputString(input, ['action']);
      const sessionId = getToolInputString(input, ['sessionId', 'session_id']);
      if (action && sessionId) return `${action} · ${sessionId}`;
      return action ?? sessionId;
    }
    case 'sessionsspawn': {
      const spawnAgent = getToolInputString(input, ['agentId', 'agent_id']);
      const spawnTask = getToolInputString(input, ['task']);
      return [spawnAgent, spawnTask ? truncatePreview(spawnTask) : null].filter(Boolean).join(' · ');
    }
    default:
      return null;
  }
};

export const formatToolInput = (
  toolName: string | undefined,
  toolInput?: Record<string, unknown>
): string | null => {
  if (!toolInput) return null;
  const summary = getToolInputSummary(toolName, toolInput);
  if (summary && summary.trim()) {
    return summary;
  }
  return formatUnknown(toolInput);
};

export const hasText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

export const getToolResultRawText = (message: CoworkMessage): string => {
  if (hasText(message.content)) {
    return message.content;
  }
  if (hasText(message.metadata?.toolResult)) {
    return message.metadata?.toolResult ?? '';
  }
  if (hasText(message.metadata?.error)) {
    return message.metadata?.error ?? '';
  }
  return '';
};

export interface CanvasWidgetPayload {
  url: string;
  viewId?: string;
  title?: string;
  preferredHeight?: number;
}

const CANVAS_DOCUMENT_PATH_PREFIX = '/__openclaw__/canvas/documents/';

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;

const readString = (record: Record<string, unknown> | null, ...keys: string[]): string | undefined => {
  for (const key of keys) {
    const value = record?.[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
};

const readNumber = (record: Record<string, unknown> | null, ...keys: string[]): number | undefined => {
  for (const key of keys) {
    const value = record?.[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return undefined;
};

const parseCanvasJson = (raw: string): Record<string, unknown> | null => {
  const candidates = [raw.trim()];
  const firstBrace = raw.indexOf('{');
  const lastBrace = raw.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(raw.slice(firstBrace, lastBrace + 1));
  }
  for (const candidate of candidates) {
    if (!candidate.startsWith('{') && !candidate.startsWith('[')) continue;
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (Array.isArray(parsed)) {
        // Some projections serialize a content block array rather than one object.
        return parsed.find((entry) => {
          const record = asRecord(entry);
          return record?.kind === 'canvas' || record?.type === 'canvas';
        }) as Record<string, unknown> | undefined ?? null;
      }
      if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // The tool result may wrap JSON in receipt text; try the next candidate.
    }
  }
  return null;
};

const normalizeCanvasDocumentUrl = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const url = value.trim();
  if (!url.startsWith(CANVAS_DOCUMENT_PATH_PREFIX)) return null;
  if (url.includes('..') || url.includes('://') || url.includes('\\')) return null;
  if (/[\u0000-\u001f\u007f]/.test(url) || url.length > 2048) return null;
  return url;
};

const MAX_CANVAS_SCAN_DEPTH = 8;
const MAX_CANVAS_SCAN_NODES = 400;

const canvasFromRecord = (record: Record<string, unknown>): CanvasWidgetPayload | null => {
  if (record.kind === 'canvas') {
    const view = asRecord(record.view);
    const presentation = asRecord(record.presentation);
    const url = normalizeCanvasDocumentUrl(view?.url ?? view?.entryUrl);
    if (!url) return null;
    return {
      url,
      viewId: readString(view, 'id', 'docId'),
      title: readString(presentation, 'title') ?? readString(view, 'title'),
      preferredHeight: readNumber(presentation, 'preferredHeight', 'preferred_height')
        ?? readNumber(view, 'preferredHeight', 'preferred_height'),
    };
  }
  if (record.type === 'canvas') {
    const preview = asRecord(record.preview);
    if (!preview || preview.kind !== 'canvas') return null;
    const url = normalizeCanvasDocumentUrl(preview.url);
    if (!url) return null;
    return {
      url,
      viewId: readString(preview, 'viewId'),
      title: readString(preview, 'title'),
      preferredHeight: readNumber(preview, 'preferredHeight'),
    };
  }
  return null;
};

/**
 * Walks a tool result tree looking for a Canvas document reference. The result
 * may be nested arbitrarily deep because `tool_search` proxies `show_widget`
 * through `tool_call`, whose result wraps both a `details` object and a
 * `content[].text` JSON string. Strings that look like JSON are parsed again.
 */
const findCanvasPayload = (
  value: unknown,
  depth: number,
  budget: { remaining: number },
): CanvasWidgetPayload | null => {
  if (depth > MAX_CANVAS_SCAN_DEPTH || budget.remaining <= 0) return null;
  budget.remaining -= 1;

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
    try {
      return findCanvasPayload(JSON.parse(trimmed) as unknown, depth + 1, budget);
    } catch {
      return null;
    }
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const hit = findCanvasPayload(entry, depth + 1, budget);
      if (hit) return hit;
    }
    return null;
  }
  const record = asRecord(value);
  if (!record) return null;
  const direct = canvasFromRecord(record);
  if (direct) return direct;

  const visited = new Set<string>();
  const preferredKeys = ['result', 'details', 'output', 'data', 'content', 'preview', 'toolResult'];
  for (const key of preferredKeys) {
    if (!(key in record)) continue;
    visited.add(key);
    const hit = findCanvasPayload(record[key], depth + 1, budget);
    if (hit) return hit;
  }
  for (const [key, child] of Object.entries(record)) {
    if (visited.has(key) || !child) continue;
    if (typeof child !== 'object' && typeof child !== 'string') continue;
    const hit = findCanvasPayload(child, depth + 1, budget);
    if (hit) return hit;
  }
  return null;
};

/**
 * Detects a `show_widget` Canvas preview in a tool_result message.
 *
 * Shapes reaching this renderer:
 *  A. Raw show_widget result: { kind: "canvas", view: { id, url }, presentation: {...} }
 *  B. Gateway history projection: { type: "canvas", preview: { kind: "canvas", url, ... } }
 *  C. tool_call proxy result: { tool: {...}, result: { details: A, content: [{ text: "A as JSON" }] } }
 */
export const parseCanvasWidgetPayload = (message: CoworkMessage): CanvasWidgetPayload | null => {
  const raw = getToolResultRawText(message);
  if (!raw.trim()) return null;
  const parsed = parseCanvasJson(raw);
  if (parsed) {
    const hit = findCanvasPayload(parsed, 0, { remaining: MAX_CANVAS_SCAN_NODES });
    if (hit) return hit;
  }
  return findCanvasPayload(raw, 0, { remaining: MAX_CANVAS_SCAN_NODES });
};

/**
 * 引擎的 `[embed ...]` 短代码：官方 Control UI 在渲染助手正文前会把它抽出来，
 * 换成内联 Canvas 卡片（`openclaw/src/chat/canvas-render.ts` 的 extractCanvasShortcodes）。
 *
 * 2026-11-11 实测：模型按引擎 system prompt 在正文里写了
 * `[embed ref="cv_1a43…" title="用户登录流程图" height="520" /]`，而客户端没实现这套
 * 解析，于是原始标记直接以文本露出来，卡片还从 tool_result 那条路径又渲染了一张、
 * 位置落在整轮最上面 —— 既重复又和文字脱节。
 *
 * 这里按引擎同一套语义处理：识别自闭合与成对两种写法、跳过代码围栏里的示例、
 * `ref` 折算成文档 URL、`height` 折算成卡片高度、`target` 不是 assistant_message 的忽略。
 * 解析结果按位置切段，卡片就渲染在标记那一行的位置上。
 */
export type AssistantContentSegment =
  | { kind: 'text'; text: string }
  | { kind: 'canvas'; payload: CanvasWidgetPayload };

const CANVAS_EMBED_BLOCK_RE = /\[embed\s+([^\]]*?[^\]/]|)\]([\s\S]*?)\[\/embed\]/gi;
// 2026-11-18（会话 ee1131d2）：模型把三处 embed 都写成 HTML 风格的 `[embed ref="…" />`
// （漏了 `]`），旧正则只认 `/]`，标记原文露在正文里，卡片也全部退回 tool_result 路径、
// 堆在正文上方。结尾 `/]`、`/>]`、`/>` 都按自闭合识别。
const CANVAS_EMBED_SELF_CLOSING_RE = /\[embed\s+([^\]]*?)\/(?:>?\]|>)/gi;
// 2026-11-23 实测：模型把结尾写成 `height="520" /"]`（`/` 后多一个引号），上面的正则
// 要求 `/` 紧跟 `]`，匹配不上，标记原文露在正文里。属性本来就由 parseCanvasEmbedAttributes
// 单独按 key="value" 抽取，结尾的杂字符不影响，所以兜底：同一行内 `[embed` 到第一个 `]`
// 都当自闭合标记。与成对写法的开标签同起点时，排序稳定、成对写法先入列表会胜出。
const CANVAS_EMBED_LENIENT_RE = /\[embed\s+([^\]\n]*)\]/gi;

// 2026-11-19 实测：模型把 embed 写成 `[embed ref=“cv_…” title=“…” height=“340” /]`
// （中文输入习惯带出的弯引号），旧正则只认 ASCII `"`/`'`，ref 解析不出 → 标记原文露在
// 正文里、卡片退回 tool_result 路径堆到正文上方。弯引号 / 全角引号统一按 ASCII 处理。
const normalizeEmbedQuotes = (raw: string): string => raw
  .replace(/[“”„‟″＂]/g, '"')
  .replace(/[‘’‚‛′＇]/g, "'");

const parseCanvasEmbedAttributes = (input: string): Record<string, string> => {
  const attributes: Record<string, string> = {};
  const raw = normalizeEmbedQuotes(input);
  const re = /([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw))) {
    const key = match[1]?.trim().toLowerCase();
    const value = (match[2] ?? match[3] ?? '').trim();
    if (key && value) {
      attributes[key] = value;
    }
  }
  return attributes;
};

const canvasPayloadFromEmbedAttributes = (
  attributes: Record<string, string>,
): CanvasWidgetPayload | null => {
  const target = attributes.target?.trim().toLowerCase();
  if (target && target !== 'assistant_message') return null;
  const ref = attributes.ref?.trim();
  const directUrl = attributes.url ? normalizeCanvasDocumentUrl(attributes.url) : null;
  const url = directUrl
    ?? (ref
      ? normalizeCanvasDocumentUrl(`${CANVAS_DOCUMENT_PATH_PREFIX}${encodeURIComponent(ref)}/index.html`)
      : null);
  if (!url) return null;
  const height = attributes.height && Number.isFinite(Number(attributes.height))
    ? Number(attributes.height)
    : undefined;
  return {
    url,
    ...(ref ? { viewId: ref } : {}),
    ...(attributes.title?.trim() ? { title: attributes.title.trim() } : {}),
    ...(height ? { preferredHeight: height } : {}),
  };
};

/** 代码围栏区间：围栏里的 `[embed ...]` 是示例，必须原样保留成文字。 */
const fencedCodeSpans = (text: string): Array<[number, number]> => {
  const spans: Array<[number, number]> = [];
  const re = /^[ \t]*(`{3,}|~{3,})[^\n]*$/gm;
  let open: { start: number; marker: string } | null = null;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const marker = match[1][0];
    if (!open) {
      open = { start: match.index, marker };
      continue;
    }
    if (marker !== open.marker) continue;
    spans.push([open.start, match.index + match[0].length]);
    open = null;
  }
  if (open) spans.push([open.start, text.length]);
  return spans;
};

/**
 * 把助手正文按 `[embed ...]` 切成「文字 / 卡片」序列。没有可识别标记时原样返回一段文字。
 */
export const splitAssistantContentByCanvasEmbeds = (content: string): AssistantContentSegment[] => {
  const raw = content ?? '';
  if (!hasCanvasEmbedMarker(raw)) return [{ kind: 'text', text: raw }];
  const fences = fencedCodeSpans(raw);
  const isFenced = (index: number) => fences.some(([start, end]) => index >= start && index < end);

  const matches: Array<{ start: number; end: number; payload: CanvasWidgetPayload }> = [];
  for (const re of [CANVAS_EMBED_BLOCK_RE, CANVAS_EMBED_SELF_CLOSING_RE, CANVAS_EMBED_LENIENT_RE]) {
    re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(raw))) {
      const matched = match[0];
      if (!matched) {
        re.lastIndex += 1;
        continue;
      }
      const start = match.index ?? 0;
      if (isFenced(start)) continue;
      const payload = canvasPayloadFromEmbedAttributes(parseCanvasEmbedAttributes(match[1] ?? ''));
      if (!payload) continue;
      matches.push({ start, end: start + matched.length, payload });
    }
  }
  // 裸 `[cv_…]`（丢了 embed 外壳，见 findBareCanvasRefs）按 `[embed ref="cv_…" /]` 处理。
  // 排在 embed 写法之后入列表：同起点时 embed 写法先占位，裸标记被跳过。
  for (const bare of findBareCanvasRefs(raw)) {
    if (isFenced(bare.start)) continue;
    const payload = canvasPayloadFromEmbedAttributes({ ref: bare.ref });
    if (payload) matches.push({ start: bare.start, end: bare.end, payload });
  }
  if (matches.length === 0) return [{ kind: 'text', text: raw }];

  matches.sort((left, right) => left.start - right.start);
  const segments: AssistantContentSegment[] = [];
  let cursor = 0;
  for (const match of matches) {
    if (match.start < cursor) continue;
    const before = raw.slice(cursor, match.start).replace(/^\s+|\s+$/g, '');
    if (before) segments.push({ kind: 'text', text: before });
    segments.push({ kind: 'canvas', payload: match.payload });
    cursor = match.end;
  }
  const rest = raw.slice(cursor).replace(/^\s+|\s+$/g, '');
  if (rest) segments.push({ kind: 'text', text: rest });
  return segments;
};

/** 卡片去重键：同一 Canvas 文档的 viewId 稳定，url 兜底。 */
export const canvasPayloadKey = (payload: CanvasWidgetPayload): string => payload.viewId || payload.url;

/** 本轮一次 show_widget 产出的卡片，以及模型可能拿来当 ref 的别名（调用参数里的 name/title）。 */
export interface CanvasWidgetSource {
  payload: CanvasWidgetPayload;
  aliases: string[];
}

const CANVAS_ALIAS_KEYS = ['name', 'title', 'widget_name', 'widgetName'];
const CANVAS_ARG_CONTAINER_KEYS = ['args', 'arguments', 'params', 'input'];

/**
 * 读出 show_widget 调用参数里的 name/title。工具可能经 `tool_call` 代理调用，
 * 真实参数包在 `args` 里，所以内外两层都看。
 */
export const getCanvasWidgetAliases = (toolInput: unknown): string[] => {
  const aliases = new Set<string>();
  const collect = (record: Record<string, unknown> | null) => {
    for (const key of CANVAS_ALIAS_KEYS) {
      const value = readString(record, key);
      if (value) aliases.add(value);
    }
  };
  const root = asRecord(toolInput);
  collect(root);
  for (const key of CANVAS_ARG_CONTAINER_KEYS) {
    const nested = root?.[key];
    collect(asRecord(typeof nested === 'string' ? parseCanvasJson(nested) : nested));
  }
  return [...aliases];
};

/**
 * 把正文 `[embed ...]` 解析成真正可加载的卡片。
 *
 * 2026-11-12 实测：模型在 show_widget 还没返回时就写了 `[embed ref="login_flow" /]`，
 * ref 用的是它自己传的 `name`，不是工具返回的 `view.id`；拿到结果后又写了一次
 * `[embed ref="cv_f59b…" /]`。客户端按 ref 直接拼 URL，第一张 404，第二张正常 ——
 * 同一张图出现两次。这里按「url → view.id → 调用参数 name/title → 抄错几个字符的 view.id
 * → 卡片标题」把 ref 映射回本轮真实的卡片；映射不到、又不像文档 id 的 ref 返回 null（不渲染），
 * 避免露出 404 卡片。
 */
export const resolveCanvasEmbedPayload = (
  embed: CanvasWidgetPayload,
  sources: CanvasWidgetSource[],
): CanvasWidgetPayload | null => {
  const merge = (source: CanvasWidgetSource): CanvasWidgetPayload => ({
    ...source.payload,
    ...(embed.title ? { title: embed.title } : {}),
    ...(embed.preferredHeight ? { preferredHeight: embed.preferredHeight } : {}),
  });
  const byUrl = sources.find((source) => source.payload.url === embed.url);
  if (byUrl) return merge(byUrl);
  const ref = embed.viewId;
  if (!ref) return embed;
  const byId = sources.find((source) => source.payload.viewId === ref);
  if (byId) return merge(byId);
  // 同名重画时取最近一次。
  const byAlias = [...sources].reverse().find((source) => (
    source.aliases.includes(ref) || source.payload.title === ref
  ));
  if (byAlias) return merge(byAlias);
  // 2026-11-27（诊断包 050614b3）：模型抄 view.id 抄错几个字符（`…52aae…` 写成 `…52eaa…`），
  // 错 id 形态合法，原先直接当「引用历史图」放行 → 404 空白卡片。先按「只差几个字符」
  // 映射回本轮卡片，再按标题映射，两者都对不上才放行真实 id 形态。
  const nearId = findNearCanvasDocumentId(ref, sources.map((source) => source.payload.viewId));
  if (nearId) {
    const byNearId = sources.find((source) => source.payload.viewId === nearId);
    if (byNearId) return merge(byNearId);
  }
  if (embed.title) {
    const byTitle = [...sources].reverse().find((source) => (
      source.payload.title === embed.title || source.aliases.includes(embed.title!)
    ));
    if (byTitle) return merge(byTitle);
  }
  // 本轮找不到对应卡片就不渲染，id 形态再合法也不放行。
  // 2026-11-25（会话 5971c6c1）：`cv_placeholder` 这类编造的 ref 曾因前缀相同被放行 → 404 卡片。
  // 2026-12-08（诊断包 4e27a36c）：原先「真实 id 形态」一律当引用历史图放行。数据平台那一轮模型
  // 零 show_widget，正文照抄上一轮的 `cv_9d21…`，界面显示「数据平台五层能力分层图」，里面却是
  // 公司层级图 —— 标题对、内容错。`sources` 覆盖本用户轮所有跳（含几何重驱保留的原图），
  // 映射不上的只能是以前轮次的图或编造的 id，都不该出现在这一轮的回答里。
  return null;
};

/**
 * 流式正文末尾还没写完的 `[embed …` 标记先不显示（2026-11-25）。
 *
 * 引用的卡片流式中也渲染之后，模型逐字输出时正文尾巴会短暂出现 `[embed ref="cv_0a1` 这类
 * 半截标记：既不是完整标记（切不成卡片），又会以原文露出来，写完的一瞬间才变成卡片。
 * 判据：**最后一个** `[embed`（不分大小写、不在代码围栏里）之后，在同一行内还没出现 `]`
 * 或 `/>` —— 完整自闭合 / 宽松写法都以 `]` 收尾，成对写法的开标签也以 `]` 收尾，HTML 风格
 * 的 `/>` 解析器也认。只截末尾这一段，
 * 前面已写完的标记照常解析。也覆盖只写出 `[` / `[e` / `[emb` 这种更短的前缀。
 * 只在流式中调用：轮次结束后正文是什么就显示什么（真写坏的标记仍按原样露出，便于发现）。
 */
const PARTIAL_EMBED_PREFIX_RE = /\[(?:e(?:m(?:b(?:e(?:d)?)?)?)?)?$/i;
// 裸 `[cv_…]` 写法（见 findBareCanvasRefs）流式中的半截：`[c` / `[cv` / `[cv_1a2b…`。
const PARTIAL_BARE_CANVAS_REF_RE = /\[c(?:v(?:_[0-9a-f]{0,32})?)?$/i;

export const hidePartialTrailingCanvasEmbed = (content: string): string => {
  const raw = content ?? '';
  const lower = raw.toLowerCase();
  const start = lower.lastIndexOf('[embed');
  // 写完的标记以 `]` 收尾；HTML 风格的 `/>`（漏写 `]`，解析器也按自闭合认）同样算写完。
  const tail = raw.slice(start);
  if (start >= 0 && !tail.includes(']') && !tail.includes('/>')) {
    const fenced = fencedCodeSpans(raw).some(([from, to]) => start >= from && start < to);
    // 标记不会跨行；同一行没写完才算半截（避免把后面整段正文吞掉）。
    if (!fenced && !tail.includes('\n')) return raw.slice(0, start).replace(/\s+$/, '');
  }
  const prefix = PARTIAL_EMBED_PREFIX_RE.exec(raw) ?? PARTIAL_BARE_CANVAS_REF_RE.exec(raw);
  if (prefix && !fencedCodeSpans(raw).some(([from, to]) => prefix.index >= from && prefix.index < to)) {
    return raw.slice(0, prefix.index).replace(/\s+$/, '');
  }
  return raw;
};

/** 只保留文字：用于搜索、复制、列表摘要这类不需要卡片的位置。 */
export const stripCanvasEmbedMarkers = (content: string): string => {
  const raw = content ?? '';
  if (!hasCanvasEmbedMarker(raw)) return raw;
  return splitAssistantContentByCanvasEmbeds(raw)
    .filter((segment): segment is { kind: 'text'; text: string } => segment.kind === 'text')
    .map((segment) => segment.text)
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
};

export const getToolResultDisplay = (message: CoworkMessage): string => {
  const rawText = getToolResultRawText(message);
  return hasText(rawText)
    ? formatStructuredText(normalizeToolResultText(rawText))
    : '';
};

export const getToolResultLineCount = (result: string): number => {
  if (!result) return 0;
  let lineCount = 1;
  for (let index = 0; index < result.length; index += 1) {
    if (result.charCodeAt(index) === 10) {
      lineCount += 1;
    }
  }
  return lineCount;
};

const formatToolResultSize = (charCount: number): string => {
  if (charCount < 1024) {
    return `${charCount} B`;
  }
  if (charCount < 1024 * 1024) {
    return `${Math.ceil(charCount / 1024)} KB`;
  }
  return `${(charCount / (1024 * 1024)).toFixed(1)} MB`;
};

export const getToolResultLineCountSummary = (lineCount: number): string => {
  const unit = i18nService.t(lineCount === 1 ? 'coworkToolOutputLine' : 'coworkToolOutputLines');
  return i18nService.t('coworkToolOutputLineCount')
    .replace('{count}', String(lineCount))
    .replace('{unit}', unit);
};

export const getLargeToolResultSummary = (sizeLabel: string): string =>
  i18nService.t('coworkToolLargeOutput').replace('{size}', sizeLabel);

export const getActivityIndicatorStatusText = (
  isContextMaintenance = false,
  isLongWaiting = false,
  hasContent = false,
): string => {
  if (isContextMaintenance) {
    return i18nService.t('coworkContextMaintenanceRunning');
  }
  if (isLongWaiting) {
    return i18nService.t('coworkModelResponseWaitingLong');
  }
  return i18nService.t(hasContent ? 'coworkProcessing' : 'coworkThinking');
};

export const formatElapsedDuration = (elapsedMs: number): string => {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    return `${totalMinutes}m ${totalSeconds % 60}s`;
  }
  return `${Math.floor(totalMinutes / 60)}h ${totalMinutes % 60}m`;
};

export const getToolResultCollapsedDisplay = (message: CoworkMessage): ToolResultCollapsedDisplay => {
  const rawText = getToolResultRawText(message);
  if (!hasText(rawText)) {
    return {
      hasText: false,
      text: '',
      lineCount: 0,
      isLarge: false,
      sizeLabel: null,
    };
  }

  if (rawText.length > TOOL_RESULT_COLLAPSED_FULL_DISPLAY_MAX_CHARS) {
    const previewText = normalizeToolResultText(rawText.slice(0, TOOL_RESULT_COLLAPSED_PREVIEW_MAX_CHARS));
    return {
      hasText: hasText(previewText) || hasText(rawText),
      text: previewText,
      lineCount: 0,
      isLarge: true,
      sizeLabel: formatToolResultSize(rawText.length),
    };
  }

  const displayText = getToolResultDisplay(message);
  return {
    hasText: hasText(displayText),
    text: displayText,
    lineCount: hasText(displayText) ? getToolResultLineCount(displayText) : 0,
    isLarge: false,
    sizeLabel: null,
  };
};

// ── Message classification ───────────────────────────────────────────────────

export const isSilentAssistantMessage = (message: CoworkMessage): boolean => (
  message.type === 'assistant' && SILENT_TOKEN_RE.test(message.content.trim())
);

export const isContextCompactionMessage = (message: CoworkMessage): boolean => (
  message.type === 'system' && message.metadata?.kind === CoworkSystemMessageKind.ContextCompaction
);

export const isForkCompactionSummaryMessage = (message: CoworkMessage): boolean => (
  message.type === 'system' && message.metadata?.kind === CoworkSystemMessageKind.ForkCompactionSummary
);

export const isInternalSessionBoundarySystemMessage = (message: CoworkMessage): boolean => (
  message.type === 'system'
  && !message.metadata?.kind
  && isInternalSessionBoundarySystemText(message.content)
);

const isRenderableAssistantOrSystemMessage = (message: CoworkMessage): boolean => {
  if (isSilentAssistantMessage(message)) {
    return false;
  }
  if (isInternalSessionBoundarySystemMessage(message)) {
    return false;
  }
  if (isForkCompactionSummaryMessage(message)) {
    return false;
  }
  if (hasText(message.content) || hasText(message.metadata?.error)) {
    return true;
  }
  if (message.metadata?.isThinking) {
    return true;
  }
  return false;
};

const isVisibleAssistantTurnItem = (item: AssistantTurnItem): boolean => {
  if (item.type === 'assistant' || item.type === 'system') {
    return isRenderableAssistantOrSystemMessage(item.message);
  }
  if (item.type === 'tool_result') {
    return getToolResultCollapsedDisplay(item.message).hasText;
  }
  return true;
};

export const getVisibleAssistantItems = (assistantItems: AssistantTurnItem[]): AssistantTurnItem[] =>
  assistantItems.filter(isVisibleAssistantTurnItem);

export const hasRenderableAssistantContent = (turn: ConversationTurn): boolean => (
  getVisibleAssistantItems(turn.assistantItems).length > 0
);

// True when the turn contains an element that carries its own running
// animation (pulsing pending-tool row, media generation lottie, streaming
// thinking block). The turn-level activity indicator stays hidden for these
// so at most one element animates at a time.
export const turnHasSelfIndicatingActivity = (turn: ConversationTurn): boolean =>
  turn.assistantItems.some(item => {
    if (item.type === 'tool_group') {
      return !item.group.toolResult
        || isMediaGenerateRunning(item.group)
        || isMediaStatusPollRunning(item.group);
    }
    return item.type === 'assistant'
      && Boolean(item.message.metadata?.isThinking)
      && Boolean(item.message.metadata?.isStreaming);
  });

// Earliest message timestamp in the turn — the stable start time for the
// activity indicator's elapsed counter. Falls back across the user message
// and assistant items so orphan turns (e.g. after context compaction) keep
// a stable start across remounts; null when the turn has no timestamps yet.
export const getTurnStartTimestamp = (turn: ConversationTurn): number | null => {
  let earliest: number | null = null;
  const consider = (value: unknown) => {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      earliest = earliest == null ? value : Math.min(earliest, value);
    }
  };
  consider(turn.userMessage?.timestamp);
  for (const item of turn.assistantItems) {
    if (item.type === 'tool_group') {
      consider(item.group.toolUse.timestamp);
      consider(item.group.toolResult?.timestamp);
      continue;
    }
    consider(item.message.timestamp);
  }
  return earliest;
};

// Latest message timestamp in the turn — the end anchor for the completed
// turn's total duration line.
export const getTurnEndTimestamp = (turn: ConversationTurn): number | null => {
  let latest: number | null = null;
  const consider = (value: unknown) => {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      latest = latest == null ? value : Math.max(latest, value);
    }
  };
  consider(turn.userMessage?.timestamp);
  for (const item of turn.assistantItems) {
    if (item.type === 'tool_group') {
      consider(item.group.toolUse.timestamp);
      consider(item.group.toolResult?.timestamp);
      continue;
    }
    consider(item.message.timestamp);
  }
  return latest;
};

/** Localized duration for the collapsed-process line, e.g. "21分钟 45秒" / "21m 45s". */
export const formatTurnDuration = (durationMs: number): string => {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return i18nService.t('coworkDurationHours')
      .replace('{hours}', String(hours))
      .replace('{minutes}', String(minutes));
  }
  if (minutes > 0) {
    return i18nService.t('coworkDurationMinutes')
      .replace('{minutes}', String(minutes))
      .replace('{seconds}', String(seconds));
  }
  return i18nService.t('coworkDurationSecondsOnly').replace('{seconds}', String(seconds));
};

// Changes whenever streamed content for the turn grows. The activity
// indicator uses this to tell "output is flowing" (stay hidden) from a quiet
// gap with nothing on screen animating (fade in).
export const getTurnActivityFingerprint = (turn: ConversationTurn): string => {
  let contentLength = 0;
  for (const item of turn.assistantItems) {
    if (item.type === 'tool_group') {
      contentLength += item.group.toolUse.content.length;
      contentLength += item.group.toolResult?.content.length ?? 0;
    } else {
      contentLength += item.message.content.length;
    }
  }
  return `${turn.id}:${turn.assistantItems.length}:${contentLength}`;
};

// ── Build pipeline ───────────────────────────────────────────────────────────

/** app 在 run 一开始就写进会话的那条（只有裸提示词）。 */
export const isSurfacedCronPrompt = (message: CoworkMessage | undefined): boolean =>
  message?.type === 'user' && message.metadata?.pendingScheduledTaskRun === true;

/** 引擎跑完回灌的那条（带 `[cron:<id> <name>]` 包装、时间块和前言）。 */
export const isEngineCronRunPrompt = (message: CoworkMessage | undefined): boolean =>
  message?.type === 'user' && typeof message.metadata?.openclawCronRunSessionKey === 'string';

/**
 * 这条消息是不是**定时任务那一轮**的起点。
 *
 * 判据与上面两条同源（故意不另写一份：字段哪天改名，这里跟着改就行）。
 * 消费方是 coworkActiveError —— 定时任务那侧有一张专属报错表，对话侧要认出
 * 轮次才套得上（2026-10-10）。
 */
export const isScheduledTaskTurnStart = (message: CoworkMessage | null | undefined): boolean =>
  isSurfacedCronPrompt(message ?? undefined) || isEngineCronRunPrompt(message ?? undefined);

/**
 * 定时任务轮的「思考段」是不是被回灌清单支配的誊抄段（仅展示层过滤，不动落库）。
 *
 * 背景（2026-11-05 修复 + 2026-11-09 fengyan 机复发定案）：cron 回灌块为防重复把
 * 「已发过的内容」整份注入 user 消息，引擎侧 FOOTER 禁令已扩到思考过程
 * （b70b46879「也不要在思考过程里逐条誊抄」），但 qwen3.6-plus 实测拿到明确禁令
 * 仍在 thinking 里整段重抄清单（e72ac228 轮 5 段思考有 3 段誊抄，措辞各不相同，
 * 逐字比对排除投递层重复）。软约束对它失效，展示侧兜底成了唯一防线。
 *
 * 形态判据（对**原始** thinking 文本算，不翻译后算）：
 * - 编号行 = `1. xxx` / `2、xxx` 这类 ≤2 位数序号打头的短行；
 * - 路径一（占比）：非空行里编号行占比 ≥ 40% 且编号行 ≥ 3 行 → 判为誊抄段。
 *   誊抄段的主体就是清单本身（实测 seq 10/13/18 三段占比 70%+），阈值收得
 *   宁漏勿误：正常思考里偶尔列个两三条要点（如「方案 A/B」枚举）不会中招。
 * - 路径二（引导句，2026-11-10 补）：段内出现「已发送过的内容（避免重复）：」
 *   这类**清单引导句**且其后跟 ≥3 行编号行 → 也判誊抄段，不看占比。zskjyxgs 机
 *   15:20 轮实证（e3f78708）：第 4 段把 5 条已发清单誊抄后**混排**了 12 行新搜索
 *   结果，编号行占比被稀释到 29%，路径一漏判——但「已发送过的内容（避免重复）：」
 *   引导句在，誊抄动作的指纹比占比更稳。qwen 中英措辞都收（`Previously covered`
 *   / `Already sent` 等，1109 fengyan 机实录）。仍限 cron 轮，普通会话列要点不中招。
 *
 * 内容闸（2026-11-12 补，修误杀）：上面两条路径只看**形状**（编号行多少、占比、
 * 有没有引导句），分不出「誊抄回灌清单」和「模型自己列候选主题」——两者都是
 * 一屏编号行。zoeclaw 机 265809a7 会话语料回放：10/26~10/31 那批编号行与唤醒
 * 消息逐字重合（真誊抄），11/01 起的 8 轮编号行是模型自列的候选方向，与唤醒
 * 消息**零重合**，却被旧判据整段吞掉（用户报「思考过程啥都没有」，11-12 11:27
 * 那轮 10/21 行全灭）。现要求：编号行里至少 3 行能在本轮唤醒消息原文里找到
 * （粗切词后覆盖率 ≥60%），才认形状判据。调用方不传唤醒消息时一律不判
 * （宁漏勿误：漏渲染一段誊抄只是啰嗦，误杀正常思考是功能缺失）。
 */
const NUMBERED_LINE_RE = /^\s*\d{1,2}[.、)）]\s*\S/;

/** 清单引导句：模型重抄回灌清单前的自报家门。中英常见措辞都收，宁漏勿滥。 */
const RESTATEMENT_CUE_RE =
  /已发送过的|已发送的|已发过的|避免重复|已涵盖|已推送过|previously\s+(?:covered|sent|recommended|shared)|already\s+sent|already\s+covered|sent\s+before|avoid\s+repeat/i;

/** 内容闸阈值：单行覆盖率达到它才算「这行是从唤醒消息里抄来的」。 */
const RESTATEMENT_ROW_COVERAGE = 0.6;

/** 内容闸阈值：至少这么多行命中，才认形状判据（照旧 3 行的口径）。 */
const RESTATEMENT_MIN_ROWS = 3;

/**
 * 重叠度用的粗切词：英文按 ≥3 字符整词，中文按 bigram（双字滑窗）。
 * 全角先折半角、统一小写，标点全部丢弃 —— 只比「内容」，不比排版。
 */
const tokenizeForOverlap = (text: string): string[] => {
  const normalized = text
    .replace(/[！-～]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .toLowerCase();
  const tokens: string[] = [];
  for (const match of normalized.matchAll(/[a-z][a-z0-9'-]{2,}/g)) tokens.push(match[0]);
  const cjkOnly = normalized.replace(/[^一-鿿]+/g, ' ');
  for (const segment of cjkOnly.split(' ')) {
    if (segment.length === 0) continue;
    if (segment.length === 1) {
      tokens.push(segment);
      continue;
    }
    for (let i = 0; i + 1 < segment.length; i += 1) tokens.push(segment.slice(i, i + 2));
  }
  return tokens;
};

/** 这些编号行里有几行是真从唤醒消息里抄来的（覆盖率 ≥ 阈值）。 */
const countRestatedRows = (
  numberedLines: readonly string[],
  wakeMessageText: string | null | undefined,
): number => {
  if (!wakeMessageText) return 0;
  const referenceTokens = new Set(tokenizeForOverlap(wakeMessageText));
  if (referenceTokens.size === 0) return 0;
  let restated = 0;
  for (const line of numberedLines) {
    const tokens = tokenizeForOverlap(line);
    if (tokens.length === 0) continue;
    let hits = 0;
    for (const token of tokens) {
      if (referenceTokens.has(token)) hits += 1;
    }
    if (hits / tokens.length >= RESTATEMENT_ROW_COVERAGE) restated += 1;
  }
  return restated;
};

/**
 * @param wakeMessageText 本轮唤醒消息原文（`turn.userMessage.content`）。誊抄的
 *   比对源；缺省时任何段都不判誊抄（见上面「内容闸」段）。
 */
export const isCronThinkingRestatementSegment = (
  text: string | null | undefined,
  wakeMessageText?: string | null,
): boolean => {
  if (!text) return false;
  const lines = text.split('\n').map(line => line.trim()).filter(line => line !== '');
  if (lines.length === 0) return false;
  const numberedLines = lines.filter(line => NUMBERED_LINE_RE.test(line));
  if (numberedLines.length < RESTATEMENT_MIN_ROWS) return false;
  // 内容闸：编号行得真能在唤醒消息里找到，否则只是模型自己在列候选，不能吞。
  if (countRestatedRows(numberedLines, wakeMessageText) < RESTATEMENT_MIN_ROWS) return false;
  if (numberedLines.length / lines.length >= 0.4) return true;
  return RESTATEMENT_CUE_RE.test(text);
};

/** 该轮是不是定时任务轮（思考誊抄过滤只对 cron 轮开，普通会话思考照常展示）。 */
export const isScheduledTaskTurn = (turn: ConversationTurn | null | undefined): boolean =>
  Boolean(turn?.userMessage) && isScheduledTaskTurnStart(turn?.userMessage ?? undefined);

/**
 * 相邻的「同一轮定时任务 run」user 消息去重（仅展示层，不改落库数据）。
 *
 * 同一轮 run 会在会话里并排留下两条 user 消息：app 在 run 一开始就把任务提示词
 * 写进去，引擎跑完回灌的同一条带着 `[cron:<id> <name>]` 前缀、时间块和无人值守
 * 前言。渲染层剥掉这些包装后两条一模一样，用户看到的就是「任务消息发了两遍」。
 * 落库侧已不再产生新的重复，但早期会话里已经存在的那几对不会自己消失。
 *
 * 只在「一条是提前表面的、紧邻的另条是引擎回灌的」时才算重复：用户自己连发两条
 * 同样内容的消息照常显示两条；两轮 run 恰好首尾相接（中间没有回复）时，相邻的
 * 两条也都带 cron 标记，但它们各有各的任务消息，同样照常显示。
 */
export const dropDuplicateCronRunPrompts = (messages: CoworkMessage[]): CoworkMessage[] => {
  const kept: CoworkMessage[] = [];
  let previousUser: CoworkMessage | null = null;
  let previousUserText: string | null = null;

  for (const message of messages) {
    if (message.type !== 'user') {
      kept.push(message);
      previousUser = null;
      previousUserText = null;
      continue;
    }

    // 比的是剥掉 cron 包装后的正文，否则裸提示词和引擎回灌条永远不相等
    const normalized = stripCronMetadataPrefix(message.content ?? '');
    const sameTurnDuplicate = previousUser !== null
      && normalized !== ''
      && normalized === previousUserText
      && (
        (isSurfacedCronPrompt(message) && isEngineCronRunPrompt(previousUser))
        || (isEngineCronRunPrompt(message) && isSurfacedCronPrompt(previousUser))
      );
    if (sameTurnDuplicate) {
      continue;
    }

    previousUser = message;
    previousUserText = normalized || null;
    kept.push(message);
  }

  return kept;
};

/**
 * 「定时任务那一轮」的唤醒 user 消息：app 在 run 开始时表面的（pendingScheduledTaskRun）
 * 或引擎回灌的（带 openclawCronRunSessionKey），都算。返回它的 run key
 * （`cron:<jobId>:run:<runId>`），没有 key 的表面条返回 null。
 */
const cronWakeRunKey = (message: CoworkMessage): { isWake: boolean; key: string | null } => {
  if (message.type !== 'user') return { isWake: false, key: null };
  const pending = message.metadata?.pendingScheduledTaskRun === true;
  const key = message.metadata?.openclawCronRunSessionKey;
  if (!pending && typeof key !== 'string') return { isWake: false, key: null };
  return { isWake: true, key: typeof key === 'string' ? key : null };
};

/**
 * runId 锚点的时间戳与 run.startedAt 允许的最大偏差（毫秒）。
 * 唤醒条在 run started 事件后毫秒级落库，正常偏差只有秒级；留到 15 分钟是
 * 给「调度排队 + 执行窗」的余量（每 10 分钟调度一轮的 job 一轮最长也就是
 * 十几分钟）。超过它 = 锚到的是被写侧污染过的错位条（2026-11-09 e3f78708：
 * 03:22 的条挂着 17:20 轮的 key），按锚失效处理。
 */
const CRON_RUN_ANCHOR_MAX_DRIFT_MS = 15 * 60 * 1000;

/**
 * 把**整个会话**的消息切片成「指定那一轮 run」的消息（仅展示层，不改落库数据）。
 *
 * 为什么非有它不可（2026-11-05 定时娱乐新闻推荐 7e16bbaf 实测定案）：一个定时任务
 * 复用同一个 session，每轮 run 的消息（唤醒词、中间思考行、最终回复）全部顺序追加
 * 在同一份 chat.history 里。运行历史弹窗此前只拿 sessionId 加载整个会话——用户点开
 * 16:50 那一条，看到的是 17 轮 ×（重复的唤醒词 + 一串「深度思考」+ 输出）全叠在一起，
 * 表现为「点当前历史却出来一大堆重复内容」。
 *
 * 锚点怎么找：每轮 run 的**唤醒 user 消息**和**最终回复**在 metadata 里带
 * `openclawCronRunSessionKey`（`cron:<jobId>:run:<runId>`）——run 行从引擎拿到
 * runId 后按 `:run:<runId>` 后缀精确匹配唤醒消息。中间的思考行/工具行不带 key，
 * 所以切片是「从本轮唤醒消息到下一轮唤醒消息之前」的整段，过程消息原样保留
 * （与主聊天视图同口径，收起成「深度思考」折叠块）。
 *
 * 兜底（runId 缺席的老记录）：退回时间戳就近——取与 run.startedAt 最接近的唤醒消息
 * 当锚点。两个锚点都找不到（消息还没同步回来/会话里压根没有 cron 轮次）时返回原数组，
 * 维持切片之前的旧行为，宁可多显示也不能一条不显示。
 */
export const sliceMessagesForCronRun = (
  messages: CoworkMessage[],
  runId: string | null | undefined,
  runStartedAtMs: number | null | undefined,
): CoworkMessage[] => {
  if (messages.length === 0) return messages;

  const wakes: Array<{ index: number; key: string | null }> = [];
  for (let index = 0; index < messages.length; index += 1) {
    const { isWake, key } = cronWakeRunKey(messages[index]);
    if (isWake) wakes.push({ index, key });
  }
  if (wakes.length === 0) return messages;

  // 一级：runId 后缀精确匹配（runId 是 UUID，jobId 差异不影响后缀匹配）。
  let anchor = -1;
  if (runId) {
    const suffix = `:run:${runId}`;
    const wakePos = wakes.findIndex(wake => wake.key?.endsWith(suffix) === true);
    // findIndex 给的是 wakes 数组内位置，别当成消息索引用（测试第一轮就抓到了）。
    anchor = wakePos >= 0 ? wakes[wakePos].index : -1;
    // 2026-11-09 e3f78708 定案（存量数据防线）：写侧曾把别的轮的 runKey 并到
    // 这条唤醒消息上（见 openclawCronRunHistorySync.findCronRunHistoryLocalMatch
    // 的修复注释），按 key 锚到的可能是「内容/时间都属于别的轮」的污染条 ——
    // 实机 03:22 落库的条挂 17:20 轮的 key，点 17:20 弹窗切出来的是凌晨的
    // 余额不足报错。锚点时间戳与 run.startedAt 偏差超过一个调度周期+执行窗，
    // 就当锚失效，落回时间就近兜底（污染存量不会自愈，只能读侧防御）。
    if (
      anchor >= 0
      && typeof runStartedAtMs === 'number'
      && Number.isFinite(runStartedAtMs)
    ) {
      const anchorTimestamp = messages[anchor].timestamp;
      if (
        typeof anchorTimestamp !== 'number'
        || !(anchorTimestamp > 0)
        || Math.abs(anchorTimestamp - runStartedAtMs) > CRON_RUN_ANCHOR_MAX_DRIFT_MS
      ) {
        anchor = -1;
      }
    }
  }

  // 二级：时间戳就近（老记录没有 runId，或 runId 没匹配上——比如消息还没回灌）。
  if (anchor < 0 && typeof runStartedAtMs === 'number' && Number.isFinite(runStartedAtMs)) {
    let bestDiff = Infinity;
    for (const wake of wakes) {
      const timestamp = messages[wake.index].timestamp;
      if (typeof timestamp !== 'number' || !(timestamp > 0)) continue;
      const diff = Math.abs(timestamp - runStartedAtMs);
      if (diff < bestDiff) {
        bestDiff = diff;
        anchor = wake.index;
      }
    }
  }

  if (anchor < 0) return messages;

  const anchorKey = wakes.find(wake => wake.index === anchor)?.key ?? null;
  // 切到「下一条属于别的 run 的唤醒消息」为止。唤醒消息没有 key 的（早期只写
  // pendingScheduledTaskRun 的表面条）也算边界——否则下一轮的唤醒词会被切进本轮。
  let end = messages.length;
  for (let index = anchor + 1; index < messages.length; index += 1) {
    const { isWake, key } = cronWakeRunKey(messages[index]);
    if (isWake && key !== anchorKey) {
      end = index;
      break;
    }
  }
  return messages.slice(anchor, end);
};

export const buildDisplayItems = (messages: CoworkMessage[]): DisplayItem[] => {
  const items: DisplayItem[] = [];
  const groupsByToolUseId = new Map<string, ToolGroupItem>();
  let pendingAdjacentGroup: ToolGroupItem | null = null;

  for (const message of messages) {
    if (isSilentAssistantMessage(message)) {
      continue;
    }
    if (isInternalSessionBoundarySystemMessage(message)) {
      continue;
    }

    if (message.type === 'tool_use') {
      const group: ToolGroupItem = { type: 'tool_group', toolUse: message };
      items.push(group);

      const toolUseId = message.metadata?.toolUseId;
      if (typeof toolUseId === 'string' && toolUseId.trim()) {
        groupsByToolUseId.set(toolUseId, group);
      }
      pendingAdjacentGroup = group;
      continue;
    }

    if (message.type === 'tool_result') {
      let matched = false;
      const toolUseId = message.metadata?.toolUseId;
      if (typeof toolUseId === 'string' && groupsByToolUseId.has(toolUseId)) {
        const group = groupsByToolUseId.get(toolUseId);
        if (group) {
          group.toolResult = message;
          matched = true;
        }
      } else if (pendingAdjacentGroup && !pendingAdjacentGroup.toolResult) {
        pendingAdjacentGroup.toolResult = message;
        matched = true;
      }

      pendingAdjacentGroup = null;
      if (!matched) {
        items.push({ type: 'message', message });
      }
      continue;
    }

    pendingAdjacentGroup = null;
    items.push({ type: 'message', message });
  }

  const nestedToolGroups = items.flatMap((item, index) => {
    if (item.type !== 'tool_group') return [];
    const toolUseId = item.toolUse.metadata?.toolUseId;
    if (typeof toolUseId !== 'string' || !toolUseId.startsWith('tool_search_code:')) return [];
    return [{ group: item, index, toolUseId }];
  });

  return items.filter((item, index) => {
    if (item.type !== 'tool_group'
      || normalizeToolName(item.toolUse.metadata?.toolName ?? '') !== 'toolcall') {
      return true;
    }
    const toolUseId = item.toolUse.metadata?.toolUseId;
    if (typeof toolUseId !== 'string' || !toolUseId.trim()) return true;
    const parentId = toolUseId.trim().replace(/[^A-Za-z0-9_.:-]+/g, '_').slice(0, 120) || 'call';
    const nestedPrefix = `tool_search_code:${parentId}:`;
    const nestedGroups = nestedToolGroups
      .filter(candidate => candidate.index > index && candidate.toolUseId.startsWith(nestedPrefix))
      .map(candidate => candidate.group);
    if (nestedGroups.length === 0) return true;

    const wrapperFailed = item.toolResult?.metadata?.isError === true;
    const nestedFailureVisible = nestedGroups.some(group => group.toolResult?.metadata?.isError === true);
    return wrapperFailed && !nestedFailureVisible;
  });
};

export const buildConversationTurns = (items: DisplayItem[]): ConversationTurn[] => {
  const turns: ConversationTurn[] = [];
  let currentTurn: ConversationTurn | null = null;
  let orphanIndex = 0;

  const ensureTurn = (anchorMessageId?: string): ConversationTurn => {
    if (currentTurn) return currentTurn;
    const orphanTurn: ConversationTurn = {
      id: anchorMessageId ? `orphan-${anchorMessageId}` : `orphan-${orphanIndex++}`,
      userMessage: null,
      assistantItems: [],
    };
    turns.push(orphanTurn);
    currentTurn = orphanTurn;
    return orphanTurn;
  };

  for (const item of items) {
    if (item.type === 'message' && item.message.type === 'user') {
      currentTurn = {
        id: item.message.id,
        userMessage: item.message,
        assistantItems: [],
      };
      turns.push(currentTurn);
      continue;
    }

    if (item.type === 'tool_group') {
      const turn = ensureTurn(item.toolUse.id);
      turn.assistantItems.push({ type: 'tool_group', group: item });
      continue;
    }

    const message = item.message;
    if (isContextCompactionMessage(message) && currentTurn?.assistantItems.length) {
      currentTurn = null;
    }
    const turn = ensureTurn(message.id);

    if (message.type === 'assistant') {
      turn.assistantItems.push({ type: 'assistant', message });
      continue;
    }

    if (message.type === 'system') {
      turn.assistantItems.push({ type: 'system', message });
      continue;
    }

    if (message.type === 'tool_result') {
      turn.assistantItems.push({ type: 'tool_result', message });
      continue;
    }

    if (message.type === 'tool_use') {
      turn.assistantItems.push({
        type: 'tool_group',
        group: {
          type: 'tool_group',
          toolUse: message,
        },
      });
    }
  }

  return turns;
};

// ── Metadata helpers ─────────────────────────────────────────────────────────

export const getMessageModelLabel = (metadata?: CoworkMessageMetadata | null): string | null => {
  const model = typeof metadata?.model === 'string' ? metadata.model.trim() : '';
  if (!model) return null;
  // 引擎的记账标记不是模型名，宁可这段不显示也不能把「delivery-mirror」当模型名
  // 摆给用户看。入口（openclawHistory.extractGatewayHistoryEntry）已经拦了一道，
  // 这里再拦一道是为了**已经落库**的旧脏值 —— 那些消息不会再走一遍回灌，只有展示
  // 层能兜住。两处的定义与判据见 src/common/openclawModelMarkers.ts 文件头。
  if (isOpenClawBookkeepingModel(model)) return null;
  return model.includes('/') ? (model.split('/').pop() || model) : model;
};

export const messageMetaClassName = (
  visible: boolean,
  align: 'left' | 'right' = 'left',
  gapClass = 'gap-2',
  mtClass = 'mt-1',
): string => [
  'flex items-center text-[11px] text-muted select-none transition-opacity duration-200',
  mtClass,
  gapClass,
  align === 'right' ? 'justify-end' : '',
  visible ? 'opacity-100' : 'opacity-0 pointer-events-none',
].filter(Boolean).join(' ');

// ── Context compaction helpers ───────────────────────────────────────────────

/**
 * 这条上下文压缩消息该不该出现在对话流里。
 *
 * 目前只挡 `Failed` 一种（2026-10-15 用户口径）：「上下文压缩对于用户来说他不知道怎么压缩，
 * 你知道告诉他成功、压缩中就行了。这块其他的报错不要展示懂么？上下文压缩报错他不理解。
 * 有报错就是bug，咱自己修懂么？」—— 所以这条内部分隔线只留三种可见形态：
 * 压缩中、压缩已完成（含「已完成，正在继续任务」），没有「未完成」。
 *
 * 为什么隐藏是安全的，而不是掩盖问题：压缩是引擎的内部动作，用户既不能重试也修不了它。
 * 把「未完成」摆出来，用户手里没有任何动作可做；真正需要让用户知道的是压缩没成功**之后**
 * 会发生什么（下一轮照样溢出），而那件事自有另一条链路的报错去说，不该由这条内部状态替它发声。
 *
 * ⚠️ 隐藏**只发生在展示层**，落库的 `status: failed` 一个字都不动
 * （产生侧 openclawRuntimeAdapter 的 handleAgentCompactionEvent 与 :17656 那条
 * Running -> Failed 收尾兜底都不改）：诊断包与现场取证要靠它，「引擎到底压没压成」
 * 是排查溢出类故障的第一手证据，删掉就再也查不了了。
 *
 * 与下面 getContextCompactionMessageLabel 的分工：那条只负责「这条消息显示成什么字」，
 * 判「这条消息还要不要显示」在这一层，所以调用方要先问这里、再问那里。
 */
export const shouldHideContextCompactionMessage = (message: CoworkMessage): boolean => (
  isContextCompactionMessage(message)
  && message.metadata?.status === ContextCompactionStatus.Failed
);

export const getContextCompactionMessageLabel = (message: CoworkMessage, fallbackContent: string): string => {
  if (message.metadata?.mode === ContextCompactionMode.Manual && fallbackContent.trim()) {
    return fallbackContent;
  }

  switch (message.metadata?.status) {
    case ContextCompactionStatus.Running:
      return i18nService.t('coworkContextCompactionRunning');
    case ContextCompactionStatus.Retrying:
      return i18nService.t('coworkContextCompactionRetrying');
    case ContextCompactionStatus.Failed:
      // 到不了这里：shouldHideContextCompactionMessage 已经把 Failed 挡在渲染之前。
      // 留着这一支是为了 —— 万一将来 Failed 又需要可见，改的是上面那一个判据，
      // 而不是在这里临时换一句文案（换文案等于对用户撒谎说「已完成」）。
      return i18nService.t('coworkContextCompactionFailed');
    case ContextCompactionStatus.Completed:
      return i18nService.t('coworkContextCompactionCompleted');
    default:
      return fallbackContent.trim()
        ? fallbackContent
        : i18nService.t('coworkContextCompactionCompleted');
  }
};

// ── Media generation utilities ──────────────────────────────────────────────

// 与 MEDIA_TOKEN_DISPLAY_RE 同源：方括号版也要认，否则带方括号的媒体回执
// 会被判成普通正文，媒体完成提示漏掉。
const MEDIA_TOKEN_MARKER_RE = /(^|\n)\s*\[?MEDIA(?::\s*`?[^`\n]+?`?)?\]?\s*$/im;
const PARTIAL_MEDIA_TOKEN_MARKER_RE = /(^|\n)\s*\[?(?:M|ME|MED|MEDI|MEDIA)(?::\s*`?[^`\n]+?`?)?\]?\s*$/im;
const MEDIA_FILE_LINK_DISPLAY_RE = /\[([^\]]+)\]\((file:\/\/[^)]*\.(?:png|jpe?g|gif|webp|bmp|avif|mp4|webm|mov)(?:\?[^)]*)?)\)/gi;
const LOCAL_VIDEO_PATH_DISPLAY_RE = /(?:^|[\s"'`(：:])((?:\/|[A-Za-z]:\/)[^\n"'`()\[\]]+\.(?:mp4|webm|mov))(?:[\s"'`)]|$)/gi;
const SAVED_GENERATED_MEDIA_RE = /^Saved generated (?:video|image)s?:/i;
const GENERATED_MEDIA_SUCCEEDED_RE = /^(?:Video|Image) generation succeeded\./i;
const GENERATED_VIDEO_TEXT_RE = /(?:视频(?:已生成|生成完成)|video\s+(?:generated|generation\s+succeeded|generation\s+complete))/i;
const TERMINAL_MEDIA_STATUSES = new Set(['succeeded', 'failed', 'timeout', 'cancelled']);

export type MediaStreamingInfo = {
  taskId?: string;
  upstreamTaskId?: string;
  pollCount?: number;
};

export type ConsolidatedItem = AssistantTurnItem | { type: 'media_polling_group'; group: MediaPollingGroup };

const stripMediaDisplayTokens = (value: string): string =>
  value.replace(MEDIA_TOKEN_DISPLAY_RE, '').trimEnd();

const getDisplayPathFromFileUrl = (url: string): string => {
  let filePath = url.trim();
  if (filePath.startsWith('file:///')) {
    filePath = filePath.slice(7);
  } else if (filePath.startsWith('file://')) {
    filePath = filePath.slice(7);
  } else if (filePath.startsWith('file:/')) {
    filePath = filePath.slice(5);
  }
  const queryIndex = filePath.search(/[?#]/);
  if (queryIndex >= 0) {
    filePath = filePath.slice(0, queryIndex);
  }
  try {
    filePath = decodeURIComponent(filePath);
  } catch {
    // keep original
  }
  if (/^\/[A-Za-z]:/.test(filePath)) {
    filePath = filePath.slice(1);
  }
  return filePath.replace(/\\/g, '/');
};

const stripMediaFileLinksForDisplay = (value: string): string =>
  value
    .replace(MEDIA_FILE_LINK_DISPLAY_RE, (_match, _label: string, url: string) => getDisplayPathFromFileUrl(url))
    .replace(/([:：])\s*\n\s*((?:\/|[A-Za-z]:\/)[^\n]+\.(?:png|jpe?g|gif|webp|bmp|avif|mp4|webm|mov))/gi, '$1 $2')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();

export const getAssistantMessageDisplayText = (content: string): string =>
  stripCanvasEmbedMarkers(stripMediaDisplayTokens(stripMediaFileLinksForDisplay(content)));

const extractLocalVideoPathsFromText = (content: string): string[] => {
  const paths: string[] = [];
  const fileLinkRe = new RegExp(MEDIA_FILE_LINK_DISPLAY_RE.source, 'gi');
  let fileLinkMatch: RegExpExecArray | null;
  while ((fileLinkMatch = fileLinkRe.exec(content)) !== null) {
    const url = fileLinkMatch[2];
    if (/\.(?:mp4|webm|mov)(?:\?[^)]*)?$/i.test(url)) {
      paths.push(getDisplayPathFromFileUrl(url));
    }
  }
  const barePathRe = new RegExp(LOCAL_VIDEO_PATH_DISPLAY_RE.source, 'gi');
  let barePathMatch: RegExpExecArray | null;
  while ((barePathMatch = barePathRe.exec(content)) !== null) {
    paths.push(getDisplayPathFromFileUrl(barePathMatch[1]));
  }
  return [...new Set(paths.filter(Boolean))];
};

export const getVideoPathArtifacts = (artifacts: Artifact[] | undefined): Artifact[] => {
  if (!artifacts?.length) return [];
  const result: Artifact[] = [];
  const seen = new Set<string>();
  for (const artifact of artifacts) {
    if (artifact.type !== 'video' || !artifact.filePath) continue;
    const key = normalizeFilePathForDedup(artifact.filePath);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(artifact);
  }
  return result;
};

// 2026-11-25 报障（你好-3c7bcb2d）「视频生成轮底部没模型名」：真凶不是模型名丢了
// （消息 metadata 带着真名、CoworkModelLabel 全链绿），而是这条消息整条被
// isDuplicateGeneratedVideoAssistantMessage 误吞——正文、meta 行（模型名/时间/
// 复制/分叉）一起消失。引擎 system-prompt 契约（openclaw/src/agents/system-prompt.ts
// 「MEDIA 指令与 markdown 文件链接两条交付路都要钉住」）要求模型最终回复自带
// MEDIA: 行 + 文件链接，与旧判据想吞的「引擎补的重复播报行」完全同貌。
// 豁免口径：把正文剥到只剩「播报壳」（MEDIA token 行 / 视频文件链接 / 裸视频
// 路径 / 播报短语）后还剩实质文字的，是模型真实最终回复，不吞。
const VIDEO_ANNOUNCEMENT_PHRASES_RE = /视频(?:已生成|生成完成)|video\s+(?:generated|generation\s+succeeded|generation\s+complete)|saved\s+generated\s+(?:video|image)s?|(?:video|image)\s+generation\s+succeeded/gi;
const MARKDOWN_ANY_LINK_LINE_RE = /\[[^\]]*\]\([^)]*\)/g;
const VIDEO_PATH_INLINE_RE = new RegExp(LOCAL_VIDEO_PATH_DISPLAY_RE.source, 'gi');

const stripVideoAnnouncementShellLines = (rawContent: string): string[] => {
  const kept: string[] = [];
  for (const line of rawContent.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // MEDIA token 行（含流式期半截 token）整行是附件指令，不带正文信息。
    if (/^\[?MEDIA(?::|\b|$)/i.test(trimmed)) continue;
    // 剥掉行内的 markdown 链接、裸视频路径、播报短语，剩余若只有标点/空白，
    // 这一行就是纯播报壳。
    const residual = trimmed
      .replace(MARKDOWN_ANY_LINK_LINE_RE, '')
      .replace(VIDEO_PATH_INLINE_RE, '')
      .replace(VIDEO_ANNOUNCEMENT_PHRASES_RE, '')
      .replace(/[\s\p{P}\p{S}]/gu, '');
    if (residual) kept.push(line);
  }
  return kept;
};

export const isDuplicateGeneratedVideoAssistantMessage = (
  message: CoworkMessage,
  videoArtifacts: Artifact[],
): boolean => {
  if (videoArtifacts.length === 0) return false;
  const rawContent = message.content || '';
  const textPaths = extractLocalVideoPathsFromText(rawContent);
  if (textPaths.length === 0) return false;

  const artifactPaths = new Set(
    videoArtifacts
      .map(artifact => artifact.filePath)
      .filter((filePath): filePath is string => Boolean(filePath))
      .map(filePath => normalizeFilePathForDedup(filePath)),
  );
  const referencesGeneratedVideo = textPaths.some(filePath => artifactPaths.has(normalizeFilePathForDedup(filePath)));
  if (!referencesGeneratedVideo) return false;

  const looksLikeAnnouncement = GENERATED_VIDEO_TEXT_RE.test(rawContent)
    || MEDIA_TOKEN_MARKER_RE.test(rawContent)
    || PARTIAL_MEDIA_TOKEN_MARKER_RE.test(rawContent);
  if (!looksLikeAnnouncement) return false;

  // 剥掉播报壳后还有实质文字 = 模型按引擎契约写的完整最终回复（场景描述、
  // 后续建议等），不是引擎补的重复播报行——放行，让正文与 meta 行照常渲染。
  return stripVideoAnnouncementShellLines(rawContent).length === 0;
};

export const getMediaCompletionDisplayText = (
  message: CoworkMessage,
  content: string,
): string | null => {
  if (!hasToolResultMediaAssets(message)) return null;
  const trimmed = content.trim();
  const details = message.metadata?.toolResultDetails as Record<string, unknown> | undefined;
  const status = typeof details?.status === 'string' ? details.status.trim().toLowerCase() : '';
  if (
    !SAVED_GENERATED_MEDIA_RE.test(trimmed) &&
    !GENERATED_MEDIA_SUCCEEDED_RE.test(trimmed) &&
    status !== 'succeeded'
  ) {
    return null;
  }
  return i18nService.t('mediaGenerationComplete');
};

export const isMediaStatusPoll = (group: ToolGroupItem): boolean => {
  const toolName = group.toolUse.metadata?.toolName;
  if (!toolName) return false;
  // 媁体工具名按 getMediaToolKind 全集判定（lobsterai / nextclaw / nextwork 三品牌，
  // 2026-11-26 测试机报障：nextclaw_video_generate 的 status 轮询不被旧白名单
  // 认识，媒体轮询识别失效，最后作为普通步骤行留在活动组里与 generate 行合并）。
  const mediaKind = getMediaToolKind(toolName);
  if (mediaKind !== 'image' && mediaKind !== 'video') return false;
  const input = group.toolUse.metadata?.toolInput as Record<string, unknown> | undefined;
  return input?.action === 'status' && typeof input?.taskId === 'string';
};

const getMediaStatusDetails = (group: ToolGroupItem): Record<string, unknown> | undefined => {
  const liveDetails = group.toolUse.metadata?.mediaStatusDetails as Record<string, unknown> | undefined;
  const resultDetails = group.toolResult?.metadata?.toolResultDetails as Record<string, unknown> | undefined;
  if (!liveDetails) return resultDetails;
  if (!resultDetails) return liveDetails;
  const livePollCount = typeof liveDetails.pollCount === 'number' ? liveDetails.pollCount : undefined;
  const resultPollCount = typeof resultDetails.pollCount === 'number' ? resultDetails.pollCount : undefined;
  const pollCount = livePollCount == null
    ? resultPollCount
    : resultPollCount == null
      ? livePollCount
      : Math.max(livePollCount, resultPollCount);
  return {
    ...liveDetails,
    ...resultDetails,
    ...(pollCount != null ? { pollCount } : {}),
  };
};

const readMediaPollCount = (value: unknown): number | undefined => (
  typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : undefined
);

export const getDisplayMediaPollCount = (value: number | undefined): number | undefined => (
  value != null && value > 1 ? value : undefined
);

const getMediaStatusDetailPollCount = (group: ToolGroupItem): number | undefined => {
  const details = getMediaStatusDetails(group);
  return readMediaPollCount(details?.pollCount);
};

const getMediaPollCount = (group: ToolGroupItem): number | undefined => {
  const detailPollCount = getMediaStatusDetailPollCount(group);
  if (detailPollCount == null) return group.mediaPollOrdinal;
  if (group.mediaPollOrdinal == null) return detailPollCount;
  return Math.max(detailPollCount, group.mediaPollOrdinal);
};

export const isMediaGenerateRunning = (group: ToolGroupItem): boolean => {
  const toolName = group.toolUse.metadata?.toolName;
  // 品牌全集判定，与 isMediaStatusPoll 同批（2026-11-26）。
  if (getMediaToolKind(toolName) !== 'video') return false;
  const input = group.toolUse.metadata?.toolInput as Record<string, unknown> | undefined;
  const action = input?.action;
  if (action !== 'generate' && action !== undefined) return false;
  if (!group.toolResult) return true;
  const meta = group.toolResult.metadata;
  if (meta?.isStreaming && !meta?.isFinal) return true;
  return false;
};

export const isMediaStatusPollRunning = (group: ToolGroupItem): boolean => {
  if (!isMediaStatusPoll(group)) return false;
  if (!group.toolResult) return true;
  const meta = group.toolResult.metadata;
  if (meta?.isStreaming && !meta?.isFinal) return true;
  return false;
};

const getMediaTaskIdKeys = (info: Pick<MediaStreamingInfo, 'taskId' | 'upstreamTaskId'>): string[] => {
  const keys = [info.taskId, info.upstreamTaskId]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map(value => value.trim());
  return [...new Set(keys)];
};

const setRetainedMediaPollCount = (
  counts: Map<string, number>,
  info: Pick<MediaStreamingInfo, 'taskId' | 'upstreamTaskId'>,
  pollCount: number | undefined,
): void => {
  const displayPollCount = getDisplayMediaPollCount(pollCount);
  if (displayPollCount == null) return;
  for (const key of getMediaTaskIdKeys(info)) {
    counts.set(key, Math.max(counts.get(key) ?? 0, displayPollCount));
  }
};

export const getRetainedMediaPollCount = (
  info: Pick<MediaStreamingInfo, 'taskId' | 'upstreamTaskId'>,
  retainedCounts?: Map<string, number>,
): number | undefined => {
  if (!retainedCounts) return undefined;
  let pollCount: number | undefined;
  for (const key of getMediaTaskIdKeys(info)) {
    const retained = retainedCounts.get(key);
    if (retained != null) {
      pollCount = Math.max(pollCount ?? 0, retained);
    }
  }
  return getDisplayMediaPollCount(pollCount);
};

export const parseMediaStreamingInfo = (group: ToolGroupItem): MediaStreamingInfo => {
  const input = group.toolUse.metadata?.toolInput as Record<string, unknown> | undefined;
  const inputTaskId = typeof input?.taskId === 'string' && input.taskId.trim()
    ? input.taskId.trim()
    : undefined;
  const statusFallbackPollCount = input?.action === 'status' ? group.mediaPollOrdinal : undefined;
  const details = getMediaStatusDetails(group);
  const pollCount = getDisplayMediaPollCount(getMediaPollCount(group) ?? statusFallbackPollCount);
  if (details?.taskId || inputTaskId) {
    return {
      taskId: details?.taskId ? String(details.taskId) : inputTaskId,
      upstreamTaskId: details?.upstreamTaskId ? String(details.upstreamTaskId) : undefined,
      ...(pollCount != null ? { pollCount } : {}),
    };
  }
  if (!group.toolResult) {
    return inputTaskId
      ? { taskId: inputTaskId, ...(pollCount != null ? { pollCount } : {}) }
      : {};
  }
  return {};
};

export const collectMediaPollCounts = (items: ConsolidatedItem[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (item.type === 'media_polling_group') {
      setRetainedMediaPollCount(
        counts,
        { taskId: item.group.taskId, upstreamTaskId: item.group.upstreamTaskId },
        item.group.pollCount,
      );
      continue;
    }
    if (item.type !== 'tool_group') continue;
    const info = parseMediaStreamingInfo(item.group);
    setRetainedMediaPollCount(counts, info, info.pollCount);
  }
  return counts;
};

/**
 * 本轮实际用的媒体生成模型（生图/生视频工具结果里那份），没有则 null。
 *
 * 用途：对话底部那行模型标签，在媒体生成轮要显示**媒体模型**而不是驱动这一轮的
 * 对话模型（2026-10-10 用户要求：「我要生图，对话后面模型显示只能是图片/视频
 * 模型」）。标签本身读的是 metadata.model（= 本轮的对话模型），所以这里从本轮的
 * 工具结果里把真正干活的媒体模型捞出来，由 AssistantMessageMeta 覆盖显示。
 *
 * 取值点是工具结果 details.model（main.ts 的 mediaModelIdForOutput 写入，写的是**最终
 * 生效**的模型：调用方显式点名的优先，没点名才落到会话 selection）。一轮里有多条媒体
 * 结果时取最后一条；
 * 只查询/取消这类没生成模型的工具会被 'default' 挡掉。
 */
export const collectTurnMediaDisplayModel = (items: ConsolidatedItem[]): string | null => {
  let model: string | null = null;
  for (const item of items) {
    if (item.type !== 'tool_group') continue;
    const { group } = item;
    const toolName = group.toolUse.metadata?.toolName;
    if (!getMediaToolKind(typeof toolName === 'string' ? toolName : undefined)) continue;
    const details = getMediaStatusDetails(group);
    const value = typeof details?.model === 'string' ? details.model.trim() : '';
    if (value && value !== 'default') {
      model = value;
    }
  }
  return model;
};

/**
 * 这一轮**失败收尾**时实际使用的模型：取自轮内报错条上的 `metadata.model`。
 *
 * 【2026-12-03 用户反馈】「底下失败的时候没显示模型名称」。现场（诊断包「docx 简述周五
 * 北京天气-超时无模型名」）：那一轮只有思考段、没有正文回复，随后超时。模型名只在
 * 正文段创建时写入消息，思考段不带 —— 所以最后一条助手消息没有模型名，回合头部
 * 那一行（「已完成 · 1h 0m」旁边）的模型名就是空的。
 *
 * 主进程现在会把这一轮的模型记在超时报错条上（见 openclawRuntimeAdapter 的
 * handleChatAborted）；这里把它取出来作为回退。只认 `type: 'system'` 且带 `error`
 * 的消息（报错条），不碰普通系统通知；与 collectTurnMediaDisplayModel 互不干扰
 * （那个只看工具组）。
 */
export const collectTurnFailureDisplayModel = (items: ConsolidatedItem[]): string | null => {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.type !== 'system') continue;
    const { metadata } = item.message;
    if (!metadata?.error) continue;
    const value = getMessageModelLabel(metadata);
    if (value) return value;
  }
  return null;
};

const extractMediaPollStatus = (poll: ToolGroupItem): string | null => {
  const details = getMediaStatusDetails(poll);
  if (typeof details?.status === 'string' && details.status.trim()) {
    return details.status.trim();
  }
  const result = poll.toolResult;
  if (!result) return null;
  const text = result.content || (result.metadata?.toolResult as string) || '';
  const match = text.match(/^Status:\s*(\S+)/m);
  return match ? match[1] : null;
};

const extractUpstreamTaskId = (poll: ToolGroupItem): string | undefined => {
  const details = getMediaStatusDetails(poll);
  return details?.upstreamTaskId ? String(details.upstreamTaskId) : undefined;
};

const extractMediaPollCount = (poll: ToolGroupItem): number | undefined => {
  return getMediaPollCount(poll);
};

export const consolidateMediaPolling = (items: AssistantTurnItem[]): ConsolidatedItem[] => {
  const pollsByTaskId = new Map<string, { toolName: string; indices: number[] }>();
  const mediaPollOrdinals = new Map<number, number>();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.type === 'tool_group' && isMediaStatusPoll(item.group)) {
      const toolName = item.group.toolUse.metadata!.toolName!;
      const input = item.group.toolUse.metadata!.toolInput as Record<string, string>;
      const taskId = input.taskId;
      const entry = pollsByTaskId.get(taskId);
      if (entry) {
        entry.indices.push(i);
      } else {
        pollsByTaskId.set(taskId, { toolName, indices: [i] });
      }
    }
  }

  for (const { indices } of pollsByTaskId.values()) {
    let cumulativePollCount = 0;
    for (const itemIndex of indices) {
      const group = (items[itemIndex] as { type: 'tool_group'; group: ToolGroupItem }).group;
      const detailPollCount = getMediaStatusDetailPollCount(group);
      const nextPollCount = detailPollCount == null
        ? cumulativePollCount + 1
        : detailPollCount > cumulativePollCount
          ? detailPollCount
          : cumulativePollCount + detailPollCount;
      cumulativePollCount = Math.max(cumulativePollCount, nextPollCount);
      mediaPollOrdinals.set(itemIndex, cumulativePollCount);
    }
  }

  const skipIndices = new Set<number>();
  const insertAfterIndex = new Map<number, MediaPollingGroup>();

  for (const [taskId, { toolName, indices }] of pollsByTaskId) {
    if (indices.length < 2) continue;
    const consolidatedPolls: ToolGroupItem[] = [];
    for (let k = 1; k < indices.length; k++) {
      skipIndices.add(indices[k]);
      const group = (items[indices[k]] as { type: 'tool_group'; group: ToolGroupItem }).group;
      consolidatedPolls.push({
        ...group,
        mediaPollOrdinal: mediaPollOrdinals.get(indices[k]),
      });
    }
    const lastPoll = consolidatedPolls[consolidatedPolls.length - 1];
    const lastStatus = extractMediaPollStatus(lastPoll);
    let isComplete = lastStatus != null && TERMINAL_MEDIA_STATUSES.has(lastStatus);

    if (!isComplete) {
      const completionPattern = new RegExp(
        `Task ID: ${taskId}[\\s\\S]*?generation (succeeded|failed|timed out|cancelled)`
        + `|generation (succeeded|failed|timed out|cancelled)[\\s\\S]*?Task ID: ${taskId}`,
        'i',
      );
      for (const item of items) {
        if (item.type === 'system' || item.type === 'tool_result') {
          if (completionPattern.test(item.message.content)) {
            isComplete = true;
            break;
          }
          const details = item.message.metadata?.toolResultDetails as Record<string, unknown> | undefined;
          if (details?.status && TERMINAL_MEDIA_STATUSES.has(details.status as string)) {
            isComplete = true;
            break;
          }
          if (/^Saved generated (video|image)s?:/m.test(item.message.content)) {
            isComplete = true;
            break;
          }
        }
      }
    }
    const lastIndex = indices[indices.length - 1];
    insertAfterIndex.set(lastIndex, {
      type: 'media_polling_group',
      toolName,
      taskId,
      upstreamTaskId: extractUpstreamTaskId(lastPoll),
      lastStatus,
      pollCount: extractMediaPollCount(lastPoll) ?? indices.length,
      polls: consolidatedPolls,
      isComplete,
    });
  }

  const result: ConsolidatedItem[] = [];
  for (let i = 0; i < items.length; i++) {
    if (!skipIndices.has(i)) {
      const item = items[i];
      const mediaPollOrdinal = mediaPollOrdinals.get(i);
      if (item.type === 'tool_group' && mediaPollOrdinal != null) {
        result.push({
          ...item,
          group: { ...item.group, mediaPollOrdinal },
        });
      } else {
        result.push(item);
      }
    }
    const group = insertAfterIndex.get(i);
    if (group) {
      result.push({ type: 'media_polling_group', group });
    }
  }

  return result;
};

// ── Activity grouping (collapsed consecutive tool/thinking steps) ────────────

export type ActivityChunkEntry = { item: ConsolidatedItem; index: number };

export type ConsolidatedRenderChunk =
  | { kind: 'item'; item: ConsolidatedItem; index: number }
  | { kind: 'activity_group'; entries: ActivityChunkEntry[] };

/**
 * Every run of consecutive work items collapses, even a run of one, so
 * assistant turns read as summary lines interleaved with text (Claude
 * Code app style) instead of mixing collapsed groups with raw tool rows.
 */
export const ACTIVITY_GROUP_MIN_ITEMS = 1;

/**
 * Work items that read as intermediate agent activity rather than answer
 * content: tool calls, orphan tool results, and thinking. Media polling
 * groups stay standalone — their indicator carries live progress and a
 * cancel action that must not disappear behind a collapsed header.
 *
 * 思考算不算「活动项」由调用方定：对话流（AssistantTurnBlock）会另行把思考项
 * 排除掉，让它逐条成块、穿插在步骤之间，而不是被收进组头（2026-10-19）。
 */
export const isActivityConsolidatedItem = (item: ConsolidatedItem): boolean => {
  if (item.type === 'tool_group' || item.type === 'tool_result') {
    return true;
  }
  return item.type === 'assistant' && (
    item.message.metadata?.isThinking === true
    || item.message.metadata?.isCommentary === true
  );
};

/**
 * 被自愈重驱作废的正文（2026-11-16 会话 ca7155df）：几何校验不过时同一轮会重画，
 * 旧正文 + 旧卡片原先留在正文区，界面成了「思考→卡片和结果→思考→卡片和结果」。
 *
 * 2026-11-17（会话 9d8bbe22）：曾把它收进可折叠过程区，结果展开后旧总结夹在
 * 「深度思考」之间、且与最终总结几乎同文，用户读成「思考过程里出现了总结」。
 * 作废总结对用户零价值 —— 渲染层直接不显示（库里保留，排查可查），它 embed 的
 * 旧卡片同样不渲染。
 */
export const isSupersededAssistantMessage = (message: CoworkMessage): boolean => (
  message.type === 'assistant' && message.metadata?.supersededByRecovery === true
);

/**
 * 对话流里整条不渲染的项：空思考块（只剩一行没正文的「深度思考」，还会把前后
 * 两段工具调用切成两组）与被自愈重驱作废的旧总结（见 isSupersededAssistantMessage）。
 */
export const isHiddenTurnItem = (item: ConsolidatedItem): boolean => (
  item.type === 'assistant'
  && (
    (item.message.metadata?.isThinking === true && !hasText(item.message.content))
    || isSupersededAssistantMessage(item.message)
  )
);

type ActivityPhaseKind = 'analysis' | 'creation' | 'validation' | 'delivery' | 'subtask' | 'other';

const getToolActivityPhaseKind = (
  rawToolName: string | undefined,
  toolInput: Record<string, unknown> | undefined,
): ActivityPhaseKind => {
  const normalized = rawToolName ? normalizeToolName(rawToolName) : '';
  if (READ_TOOL_NAMES.has(normalized)
    || normalized === 'glob'
    || normalized === 'grep'
    || normalized.includes('search')
    || normalized.includes('fetch')
    || normalized === 'browser') {
    return 'analysis';
  }
  if (WRITE_TOOL_NAMES.has(normalized) || EDIT_ONLY_TOOL_NAMES.has(normalized)) {
    return 'creation';
  }
  if (normalized === 'sessionsspawn' || normalized === 'sessionsyield' || normalized === 'agent') {
    return 'subtask';
  }
  if (!isBashLikeToolName(rawToolName)) return 'other';

  const command = toolInput
    ? getToolInputString(toolInput, ['command', 'cmd', 'script']) ?? ''
    : '';
  if (/\b(?:test|pytest|vitest|jest|check|verify|validate|lint|tsc)\b/i.test(command)
    || /(?:^|[\\/])[^\s"']*(?:test|check|verify|validate)[^\s"']*\.(?:py|js|cjs|mjs|ts|tsx)\b/i.test(command)) {
    return 'validation';
  }
  if (/\b(?:copy-item|copy|cp|move-item|move|mv|rename-item|ren)\b/i.test(command)) {
    return 'delivery';
  }
  if (/\b(?:python-docx|from\s+docx|Document\s*\(|reportlab|python-pptx|Presentation\s*\()\b/i.test(command)
    || /\b(?:new-item|mkdir|md|touch|set-content|out-file|add-content)\b/i.test(command)) {
    return 'creation';
  }
  if (/\b(?:read_excel|read_csv|load_workbook|pandas|openpyxl)\b/i.test(command)
    || /\.(?:xlsx|xls|csv)\b/i.test(command)) {
    return 'analysis';
  }
  return 'other';
};

const getItemActivityPhaseKind = (item: ConsolidatedItem): ActivityPhaseKind | null => {
  if (item.type !== 'tool_group') return null;
  const rawToolName = typeof item.group.toolUse.metadata?.toolName === 'string'
    ? item.group.toolUse.metadata.toolName
    : undefined;
  return getToolActivityPhaseKind(rawToolName, item.group.toolUse.metadata?.toolInput);
};

const shouldStartNewActivityPhase = (
  pending: ActivityChunkEntry[],
  nextItem: ConsolidatedItem,
): boolean => {
  if (pending.length === 0) return false;
  if (nextItem.type === 'assistant' && nextItem.message.metadata?.isCommentary === true) {
    return pending.some(entry => entry.item.type === 'tool_group');
  }
  const nextKind = getItemActivityPhaseKind(nextItem);
  if (!nextKind || nextKind === 'other') return false;
  const previousKinds = pending
    .map(entry => getItemActivityPhaseKind(entry.item))
    .filter((kind): kind is ActivityPhaseKind => Boolean(kind && kind !== 'other'));
  const previousKind = previousKinds[previousKinds.length - 1];
  return Boolean(previousKind && previousKind !== nextKind);
};

export const chunkConsolidatedItemsForDisplay = (
  items: ConsolidatedItem[],
  isGroupable: (item: ConsolidatedItem, index: number) => boolean = isActivityConsolidatedItem,
): ConsolidatedRenderChunk[] => {
  const chunks: ConsolidatedRenderChunk[] = [];
  let pending: ActivityChunkEntry[] = [];

  const flushPending = () => {
    if (pending.length === 0) return;
    if (pending.length >= ACTIVITY_GROUP_MIN_ITEMS) {
      chunks.push({ kind: 'activity_group', entries: pending });
    } else {
      for (const entry of pending) {
        chunks.push({ kind: 'item', item: entry.item, index: entry.index });
      }
    }
    pending = [];
  };

  items.forEach((item, index) => {
    if (isGroupable(item, index)) {
      if (shouldStartNewActivityPhase(pending, item)) {
        flushPending();
      }
      pending.push({ item, index });
      return;
    }
    flushPending();
    chunks.push({ kind: 'item', item, index });
  });
  flushPending();
  return chunks;
};

/**
 * Where the turn's final answer begins: the trailing run of plain assistant
 * text (and system notices) at the end of the chunk list. Everything before
 * it is intermediate process that folds away once the turn completes.
 */
export const getTurnAnswerStartIndex = (chunks: ConsolidatedRenderChunk[]): number => {
  let index = chunks.length;
  while (index > 0) {
    const chunk = chunks[index - 1];
    if (chunk.kind !== 'item') break;
    const item = chunk.item;
    const isAnswerItem = item.type === 'system'
      || (item.type === 'assistant' && item.message.metadata?.isThinking !== true);
    if (!isAnswerItem) break;
    index -= 1;
  }
  return index;
};

/**
 * Whether a non-streaming turn's process may fold behind the duration line.
 * Folding requires both a process to hide and a visible trailing answer —
 * a turn that still ends with work items (e.g. waiting for subagents to
 * hand control back, or the gap before the parent run resumes afterwards)
 * has produced no result yet, and folding it would leave only an empty
 * duration line that reads as a failure.
 */
export const canFoldTurnProcess = (
  chunks: ConsolidatedRenderChunk[],
  answerStartIndex: number,
): boolean => answerStartIndex > 0 && answerStartIndex < chunks.length;

export type ActivityGroupSummary = {
  stepCount: number;
};

const getActivityItemStepCount = (item: ConsolidatedItem): number => {
  if (item.type === 'media_polling_group') {
    return Math.max(1, item.group.polls.length);
  }
  return 1;
};

export const getActivityGroupSummary = (items: ConsolidatedItem[]): ActivityGroupSummary => {
  let stepCount = 0;
  for (const item of items) {
    stepCount += getActivityItemStepCount(item);
  }
  return { stepCount };
};

/**
 * 同一个目标被反复操作时，组内的步骤行会一字排开重复 N 遍 —— 「查看 ChatView.vue」
 * 连着刷十几行，看着像卡在死循环里（2026-10-21 用户报「别人以为死循环」）。语义
 * 文案相同的相邻步骤收成一行、行尾挂次数，是纯展示层聚合，不影响这轮真正跑过的
 * 调用次数。
 *
 * 只有「跑完且没出错」的步骤参与合并：还在跑的步骤要留着自己的行，否则进度就没了；
 * 出错的行按组内既有约定单独占一行（错误详情得看得见）。媒体轮询与生图同理不并 ——
 * 它们的行里有实时进度和取消入口。
 *
 * 键直接取 completed 态的语义文案本身（「查看 ChatView.vue」），文案一样就说明是
 * 同一类操作打在同一目标上，不再另拼文件名。
 */
export const getActivityRepeatKey = (item: ConsolidatedItem): string | null => {
  if (item.type !== 'tool_group') return null;
  const { toolUse, toolResult } = item.group;
  if (!toolResult) return null;
  if (toolResult.metadata?.isError || toolResult.metadata?.error) return null;
  if (isMediaStatusPoll(item.group) || isMediaGenerateRunning(item.group)) return null;
  const rawToolName = typeof toolUse.metadata?.toolName === 'string'
    ? toolUse.metadata.toolName
    : undefined;
  if (isTodoWriteToolName(rawToolName)) return null;
  return getToolActivityText(rawToolName, toolUse.metadata?.toolInput, 'completed');
};

export type ActivityRenderUnit = {
  entry: ActivityChunkEntry;
  /** 语义与代表条目相同、被收进这一行的其余条目，保持原顺序。 */
  repeated: ActivityChunkEntry[];
};

/** 把组内相邻的重复步骤收成一个渲染单元；没重复的单元 repeated 为空数组。 */
export const buildActivityRenderUnits = (entries: ActivityChunkEntry[]): ActivityRenderUnit[] => {
  const units: ActivityRenderUnit[] = [];
  let openKey: string | null = null;
  for (const entry of entries) {
    const key = getActivityRepeatKey(entry.item);
    const open = units[units.length - 1];
    if (key && open && openKey === key) {
      open.repeated.push(entry);
      continue;
    }
    units.push({ entry, repeated: [] });
    openKey = key;
  }
  return units;
};

const READ_TOOL_NAMES = new Set(['read', 'readfile']);
const WRITE_TOOL_NAMES = new Set(['write', 'writefile']);
const EDIT_ONLY_TOOL_NAMES = new Set(['edit', 'editfile', 'multiedit']);
const EDIT_TOOL_NAMES = new Set([...WRITE_TOOL_NAMES, ...EDIT_ONLY_TOOL_NAMES]);

const getFileBasename = (value: string): string => {
  const normalized = value.replace(/\\/g, '/');
  const lastSlash = normalized.lastIndexOf('/');
  return lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
};

/**
 * 工具行的语义类型，图标专用。判定顺序与 getCommandSemanticActivityText 严格一致，
 * 改一处必须同时改另一处：文案和图标同语义，否则会出现「已删除 xxx」配搜索图标。
 */
type ToolSemanticKind =
  | 'view' | 'create' | 'edit' | 'analyze' | 'fetch' | 'browse'
  | 'search' | 'delete' | 'copy' | 'move' | 'run' | 'task';

const getCommandSemanticKind = (command: string): ToolSemanticKind => {
  // 测试/装依赖/构建/git 查看这类命令走命令级文案，语义上都是「执行」。
  if (getCommandActivityKey(command) !== 'coworkActivityRunCommand') return 'run';

  const target = getSafeCommandTarget(command);
  if (/\b(?:read_excel|read_csv|load_workbook)\b/i.test(command)) return 'analyze';
  if (/\b(?:python-docx|from\s+docx|Document\s*\(|reportlab|python-pptx|Presentation\s*\()\b/i.test(command)) {
    return 'create';
  }
  // `md` 只在作为命令出现时才算创建：裸的 \bmd\b 会把「读取 提案.md」这类扩展名
  // 一起吃进来（.md 前是非单词字符，词边界照样成立），读文件就会挂上创建图标。
  if (/(?<!\.)\b(?:new-item|mkdir|md|touch)\b|\b(?:set-content|out-file)\b/i.test(command)) {
    return 'create';
  }
  if (/\b(?:curl|wget|invoke-webrequest|invoke-restmethod)\b/i.test(command)) return 'fetch';
  if (/\b(?:get-content|cat|type|head|tail)\b/i.test(command)) return 'view';
  if (/\b(?:add-content)\b/i.test(command)) return 'edit';
  if (/\b(?:python(?:3)?|node|deno)\b/i.test(command) && target) {
    return /\b(?:check|test|verify|validate|lint)\b/i.test(command)
      || /\.(?:py|spec\.|test\.)/i.test(target)
      ? 'run'
      : 'task';
  }
  if (/\b(?:rg|grep|findstr|select-string|get-childitem|ls|dir)\b/i.test(command)) return 'search';
  if (/\b(?:remove-item|rm|del|erase)\b/i.test(command)) return 'delete';
  if (/\b(?:copy-item|copy|cp)\b/i.test(command)) return 'copy';
  if (/\b(?:move-item|move|mv|rename-item|ren)\b/i.test(command)) return 'move';
  return 'task';
};

const getToolSemanticKind = (
  rawToolName: string | undefined,
  toolInput: Record<string, unknown> | undefined,
): ToolSemanticKind | null => {
  const normalized = rawToolName ? normalizeToolName(rawToolName) : '';
  if (normalized === 'read' || normalized === 'readfile' || normalized === 'notebookread') return 'view';
  if (normalized === 'write' || normalized === 'writefile') return 'create';
  if (normalized === 'edit' || normalized === 'editfile' || normalized === 'multiedit') return 'edit';
  if (isBashLikeToolName(rawToolName)) {
    const command = toolInput
      ? getToolInputString(toolInput, ['command', 'cmd', 'script']) ?? ''
      : '';
    return getCommandSemanticKind(command);
  }
  if (
    normalized === 'glob'
    || normalized === 'grep'
    || normalized.includes('websearch')
    || normalized.includes('memorysearch')
    || normalized === 'search'
  ) {
    return 'search';
  }
  // 打开浏览器（网站管理）与「抓取网页内容」是两回事，图标分开。
  if (normalized === 'browser') return 'browse';
  if (normalized.includes('webfetch')) return 'fetch';
  return null;
};

/**
 * 行标题是否属于「查看」语义（读文件 / cat / type / head / tail）。调用方据此把这些
 * 行的标题降为常规字重：查看只是瞄一眼，跟写、改、执行并排时用同一档中粗会显得过重
 * （2026-10-09）。判据复用 getToolSemanticKind，跟图标、文案的语义判定保持同一个源头。
 */
export const isViewSemanticTool = (
  rawToolName: string | undefined,
  toolInput: Record<string, unknown> | undefined,
): boolean => getToolSemanticKind(rawToolName, toolInput) === 'view';

const TOOL_SEMANTIC_ICONS: Record<ToolSemanticKind, string> = {
  view: ExecutionIconName.View,
  create: ExecutionIconName.Create,
  edit: ExecutionIconName.Edit,
  analyze: 'icon-NW_icon_duihua_fenxi',
  fetch: ExecutionIconName.Fetch,
  browse: ExecutionIconName.NetworkFetch,
  search: ExecutionIconName.Search,
  delete: ExecutionIconName.Delete,
  copy: ExecutionIconName.Copy,
  run: ExecutionIconName.Run,
  move: ExecutionIconName.Move,
  task: ExecutionIconName.Task,
};

const DEFAULT_TOOL_ICON = ExecutionIconName.Default;

export const getToolRowStatusIcon = (
  rawToolName: string | undefined,
  toolInput: Record<string, unknown> | undefined,
): string => {
  if (rawToolName && normalizeToolName(rawToolName) === normalizeToolName('web_fetch')) {
    return ExecutionIconName.NetworkFetch;
  }
  const kind = getToolSemanticKind(rawToolName, toolInput);
  return kind ? TOOL_SEMANTIC_ICONS[kind] : DEFAULT_TOOL_ICON;
};

type ActivityCategoryCounts = {
  commands: number;
  reads: number;
  edits: number;
  tools: number;
  thinking: number;
};

const countActivityCategories = (items: ConsolidatedItem[]): ActivityCategoryCounts => {
  const counts: ActivityCategoryCounts = { commands: 0, reads: 0, edits: 0, tools: 0, thinking: 0 };
  for (const item of items) {
    if (item.type === 'tool_group') {
      const rawName = item.group.toolUse.metadata?.toolName;
      const normalized = typeof rawName === 'string' ? normalizeToolName(rawName) : '';
      if (isBashLikeToolName(typeof rawName === 'string' ? rawName : undefined)) {
        counts.commands += 1;
      } else if (READ_TOOL_NAMES.has(normalized)) {
        counts.reads += 1;
      } else if (EDIT_TOOL_NAMES.has(normalized)) {
        counts.edits += 1;
      } else {
        counts.tools += 1;
      }
      continue;
    }
    if (item.type === 'media_polling_group') {
      counts.tools += Math.max(1, item.group.polls.length);
      continue;
    }
    if (item.type === 'tool_result') {
      counts.tools += 1;
      continue;
    }
    counts.thinking += 1;
  }
  return counts;
};

/**
 * 单条步骤的语义得分：分数越高越能代表整组在干什么。
 * 组头文案（getActivityGroupHeaderLabel）和组头图标（getActivityGroupStatusIcon）
 * 共用这套评分与「同分取后者」的规则，保证两者永远指向同一条步骤。
 */
const getToolActivitySemanticScore = (
  rawToolName: string | undefined,
  toolInput: Record<string, unknown> | undefined,
): number => {
  const normalized = rawToolName ? normalizeToolName(rawToolName) : '';
  const kind = getToolActivityPhaseKind(rawToolName, toolInput);
  return kind === 'validation'
    ? 100
    : kind === 'creation'
      ? WRITE_TOOL_NAMES.has(normalized) ? 95 : 90
      : kind === 'delivery'
        ? 85
        : kind === 'analysis'
          ? isBashLikeToolName(rawToolName) ? 80 : 70
          : kind === 'subtask'
            ? 60
            : 20;
};

/**
 * Natural-language summary for a collapsed activity group, e.g.
 * "运行了 3 个命令、读取了 2 个文件" / "Ran 3 commands, read 2 files".
 * A single-step group shows the concrete action ("Read App.tsx") instead.
 */
/**
 * 展开态组头：步骤计数摘要（「执行了 N 个命令、读取了 N 个文件」）。
 *
 * 组头语义文案（getActivityGroupHeaderLabel 的 semanticCandidate）是从组内
 * 语义分最高的条目抄来的行文案——单条目（或同语义）组一旦展开，组头与组内
 * 第一行一字不差，用户看到同一句「搜索 xxx」上下两层（2026-11-06 测试公司
 * 内部模型会话定案：组头「搜索 Users…ript」+ 组内行「搜索 Users…ript」+
 * 行内「执行命令」三层堆叠）。展开态组头改用计数摘要消除重复；折叠态与
 * 流式镜像态仍走语义文案——在那种状态下它是摘要而不是重复。
 */
export const getActivityGroupExpandedHeaderLabel = (items: ConsolidatedItem[]): string => {
  const counts = countActivityCategories(items);
  const segment = (count: number, oneKey: string, manyKey: string): string =>
    i18nService.t(count === 1 ? oneKey : manyKey).replace('{count}', String(count));

  const segments: string[] = [];
  if (counts.commands > 0) {
    segments.push(segment(counts.commands, 'coworkActivitySegmentCommand', 'coworkActivitySegmentCommands'));
  }
  if (counts.reads > 0) {
    segments.push(segment(counts.reads, 'coworkActivitySegmentFileRead', 'coworkActivitySegmentFilesRead'));
  }
  if (counts.edits > 0) {
    segments.push(segment(counts.edits, 'coworkActivitySegmentEdit', 'coworkActivitySegmentEdits'));
  }
  if (counts.tools > 0) {
    segments.push(segment(counts.tools, 'coworkActivitySegmentTool', 'coworkActivitySegmentTools'));
  }
  if (segments.length === 0) {
    return i18nService.t('coworkActivityThoughtProcess');
  }
  const joined = segments.join(i18nService.t('coworkActivitySegmentSeparator'));
  return joined.charAt(0).toUpperCase() + joined.slice(1);
};

export const getActivityGroupHeaderLabel = (items: ConsolidatedItem[]): string => {
  let semanticCandidate: { label: string; score: number } | null = null;
  for (const item of items) {
    if (item.type !== 'tool_group') continue;
    const rawToolName = typeof item.group.toolUse.metadata?.toolName === 'string'
      ? item.group.toolUse.metadata.toolName
      : undefined;
    const input = item.group.toolUse.metadata?.toolInput;
    const label = getToolActivityText(rawToolName, input, 'completed');
    const score = getToolActivitySemanticScore(rawToolName, input);
    if (!semanticCandidate || score >= semanticCandidate.score) {
      semanticCandidate = { label, score };
    }
  }
  if (semanticCandidate) {
    return semanticCandidate.label;
  }
  return getActivityGroupExpandedHeaderLabel(items);
};

/**
 * 折叠头的展示图标：取组内语义得分最高那条步骤的图标（与组头文案同一个候选），
 * 组里没有工具步骤（纯思考组）时返回 null，由调用方决定用思考图标。
 */
export const getActivityGroupStatusIcon = (items: ConsolidatedItem[]): string | null => {
  let candidate: { icon: string; score: number } | null = null;
  for (const item of items) {
    if (item.type !== 'tool_group') continue;
    const rawToolName = typeof item.group.toolUse.metadata?.toolName === 'string'
      ? item.group.toolUse.metadata.toolName
      : undefined;
    const input = item.group.toolUse.metadata?.toolInput;
    const score = getToolActivitySemanticScore(rawToolName, input);
    const icon = getToolRowStatusIcon(rawToolName, input);
    if (!candidate || score >= candidate.score) {
      candidate = { icon, score };
    }
  }
  return candidate?.icon ?? null;
};

export type ActivityStepDisplay = { name: string; summary: string | null };

/**
 * Compact one-line row label for a tool step; file tools show just the
 * basename, and a described shell call reads as its summary alone（抄自上游
 * LobsterAI：模型给了 description 就只显说明，不带工具名）.
 */
export const getToolStepDisplay = (
  rawToolName: string | undefined,
  toolInput: Record<string, unknown> | undefined,
): ActivityStepDisplay => {
  const commandDescription = getShellCommandDescription(rawToolName, toolInput);
  if (commandDescription) {
    return { name: commandDescription, summary: null };
  }
  const name = getToolDisplayName(rawToolName);
  let summary = getToolInputSummary(rawToolName, toolInput);
  if (summary) {
    const normalized = rawToolName ? normalizeToolName(rawToolName) : '';
    if (READ_TOOL_NAMES.has(normalized) || EDIT_TOOL_NAMES.has(normalized)) {
      summary = getFileBasename(summary);
    }
    summary = truncatePreview(summary.split('\n')[0].trim(), 96);
    // 展开态步骤行同一条口径：抠出来的如果不剩名字（只剩「（」这类残片），
    // 干脆不挂摘要，别把半截符号当文件名显示。
    summary = normalizeTargetName(summary);
  }
  return { name, summary: summary ?? null };
};

export const getActivityStepDisplay = (item: ConsolidatedItem): ActivityStepDisplay => {
  if (item.type === 'tool_group') {
    const rawName = item.group.toolUse.metadata?.toolName;
    return getToolStepDisplay(
      typeof rawName === 'string' ? rawName : undefined,
      item.group.toolUse.metadata?.toolInput,
    );
  }
  if (item.type === 'media_polling_group') {
    return { name: getToolDisplayName(item.group.toolName), summary: null };
  }
  if (item.type === 'tool_result') {
    return { name: i18nService.t('coworkToolResult'), summary: null };
  }
  return { name: i18nService.t('reasoning'), summary: null };
};

/**
 * Live header text while the current step is still running: a verb phrase
 * mirroring the Claude Code app ("Editing Settings.tsx", "正在运行 npm test").
 */
export const getActivityCurrentActionText = (item: ConsolidatedItem): string => {
  if (item.type === 'assistant') {
    return i18nService.t('coworkActivityThinkingNow');
  }
  const mediaToolName = item.type === 'media_polling_group'
    ? item.group.toolName
    : item.type === 'tool_group' && isMediaStatusPoll(item.group)
      ? item.group.toolUse.metadata?.toolName
      : null;
  if (typeof mediaToolName === 'string') {
    // 品牌全集判定，与 isMediaStatusPoll 同批（2026-11-26）。
    const isVideo = getMediaToolKind(mediaToolName) === 'video';
    return i18nService.t(isVideo ? 'mediaGeneratingVideo' : 'mediaGeneratingImage');
  }
  if (item.type === 'tool_group') {
    const rawName = item.group.toolUse.metadata?.toolName;
    const toolName = typeof rawName === 'string' ? rawName : undefined;
    const normalized = toolName ? normalizeToolName(toolName) : '';
    if (normalized === 'sessionsyield') {
      return i18nService.t('coworkActivityLiveWaitSubagents');
    }
    if (normalized === 'sessionsspawn') {
      return i18nService.t('coworkActivityLiveSpawnSubagent');
    }
    const toolInput = item.group.toolUse.metadata?.toolInput;
    // shell 步骤永远不在这里点名裸命令；命令本体在详情里（抄自上游 LobsterAI）。
    if (isBashLikeToolName(toolName)) {
      return getShellCommandDescription(toolName, toolInput)
        ?? i18nService.t('coworkActivityLiveCommandGeneric');
    }
    const { summary } = getToolStepDisplay(toolName, toolInput);
    const verb = (templateKey: string, genericKey: string): string => (
      summary
        ? i18nService.t(templateKey).replace('{target}', summary)
        : i18nService.t(genericKey)
    );
    if (READ_TOOL_NAMES.has(normalized)) {
      return verb('coworkActivityLiveRead', 'coworkActivityLiveReadGeneric');
    }
    if (WRITE_TOOL_NAMES.has(normalized)) {
      return verb('coworkActivityLiveWrite', 'coworkActivityLiveWriteGeneric');
    }
    if (EDIT_ONLY_TOOL_NAMES.has(normalized)) {
      return verb('coworkActivityLiveEdit', 'coworkActivityLiveEditGeneric');
    }
    return i18nService.t('coworkActivityLiveTool').replace('{target}', getToolDisplayName(toolName));
  }
  const { name, summary } = getActivityStepDisplay(item);
  return summary ? `${name} ${summary}` : name;
};

// ── Live activity helpers（抄自上游 LobsterAI，供步骤行/live 窗口/实时 diff 用）──

const PLAN_TOOL_NAMES = new Set(['progresscard', 'updateplan', 'todowrite']);

export const isPlanToolName = (toolName: string | undefined): boolean => (
  toolName !== undefined && PLAN_TOOL_NAMES.has(normalizeToolName(toolName))
);

const PROCESS_OUTPUT_ACTIONS = new Set(['poll', 'log', 'list']);

/**
 * 只读后台命令输出的 `process` 调用（poll/log/list）：在等一条已上屏的命令，
 * 不算新步骤。抄自上游 LobsterAI isProcessOutputCheck。
 */
export const isProcessOutputCheck = (group: ToolGroupItem): boolean => {
  const rawName = group.toolUse.metadata?.toolName;
  if (typeof rawName !== 'string' || normalizeToolName(rawName) !== 'process') return false;
  const action = getToolInputString(group.toolUse.metadata?.toolInput ?? {}, ['action']);
  return action !== null && PROCESS_OUTPUT_ACTIONS.has(action.trim().toLowerCase());
};

export const isToolGroupSettled = (group: ToolGroupItem): boolean => {
  const meta = group.toolResult?.metadata;
  if (!group.toolResult) return false;
  return !(meta?.isStreaming && !meta?.isFinal);
};

/**
 * 参数还在流式生成中的工具调用（引擎 phase: input_delta）的实时
 * +N/-N 行数计数。只在 isGenerating 期间有意义；匹配的 start 事件
 * 到来后占位退役。抄自上游 LobsterAI getLiveEditDiff。
 */
export const getLiveEditDiff = (message: CoworkMessage): { added: number; removed: number } | null => {
  if (!message.metadata?.isGenerating) return null;
  const diff = message.metadata.liveEditDiff;
  if (!diff || typeof diff.added !== 'number' || typeof diff.removed !== 'number') return null;
  return { added: diff.added, removed: diff.removed };
};

export type ActivityLiveDetail =
  | { kind: 'reasoning'; text: string }
  | { kind: 'output'; text: string };

const ACTIVITY_LIVE_DETAIL_MAX_CHARS = 220;

const getTextTail = (value: string, maxChars: number): string => {
  const collapsed = value.replace(/\s+/g, ' ').trim();
  return collapsed.length <= maxChars ? collapsed : `…${collapsed.slice(-maxChars)}`;
};

const getLastNonEmptyLine = (value: string): string => {
  const lines = value.split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (line) return line;
  }
  return '';
};

/**
 * 活动行头下方那行弱化文案：正在跑的步骤眼下在干什么——流式思考的尾部，
 * 或命令刚打印的最后一行。它让一段跑里最长的两个静默段屏幕仍在动。
 * 头部文案已经说清的返回 null。抄自上游 LobsterAI getActivityLiveDetail。
 */
export const getActivityLiveDetail = (item: ConsolidatedItem): ActivityLiveDetail | null => {
  if (item.type === 'assistant') {
    if (!item.message.metadata?.isThinking) return null;
    const text = getTextTail(item.message.content, ACTIVITY_LIVE_DETAIL_MAX_CHARS);
    return text ? { kind: 'reasoning', text } : null;
  }
  if (item.type !== 'tool_group' || !item.group.toolResult) return null;
  const rawName = item.group.toolUse.metadata?.toolName;
  if (!isBashLikeToolName(typeof rawName === 'string' ? rawName : undefined)) return null;
  const line = getLastNonEmptyLine(normalizeToolResultText(getToolResultRawText(item.group.toolResult)));
  return line ? { kind: 'output', text: truncatePreview(line, ACTIVITY_LIVE_DETAIL_MAX_CHARS) } : null;
};

/**
 * 一个工作项是否还带着自己的运行态：没有结果或结果还在流的工具步骤、
 * 进行中的媒体生成，或仍在流式的 assistant 消息。
 * 抄自上游 LobsterAI isActivityItemLive。
 */
export const isActivityItemLive = (item: ConsolidatedItem): boolean => {
  if (item.type === 'tool_group') {
    return !isToolGroupSettled(item.group)
      || isMediaGenerateRunning(item.group)
      || isMediaStatusPollRunning(item.group);
  }
  if (item.type === 'media_polling_group') {
    return !item.group.isComplete;
  }
  return item.type === 'assistant' && Boolean(item.message.metadata?.isStreaming);
};

/**
 * 一条还在流式的思考/回复的身份与长度标识，其余为 null。文本每增长一次
 * 它就变一次，卡顿计时器以它为键测模型多久没再写。
 * 抄自上游 LobsterAI getStreamingTextSignature。
 */
export const getStreamingTextSignature = (item: ConsolidatedItem | null): string | null => {
  if (!item || item.type !== 'assistant' || !item.message.metadata?.isStreaming) return null;
  return `${item.message.id}:${item.message.content.length}`;
};

/**
 * 参数流式期间上屏、但工具从未开始的文件步骤：run 在生成中途停了，
 * 什么都没写。turn 不再运行后它没有可展示的东西。
 * 抄自上游 LobsterAI isAbandonedToolPlaceholder。
 */
export const isAbandonedToolPlaceholder = (item: AssistantTurnItem): boolean => (
  item.type === 'tool_group'
  && item.group.toolUse.metadata?.isGenerating === true
  && !item.group.toolResult
);

/**
 * 只在运行期间有意义的工作项：一条思考、一次对后台命令输出的等待、
 * 一次进度卡更新。settle 后它们离开运行中 turn 的窗口（后续步骤从它们
 * 接着算），完整列表里仍保留。抄自上游 LobsterAI isTransientActivityItem。
 */
export const isTransientActivityItem = (item: ConsolidatedItem): boolean => {
  if (item.type === 'assistant') return item.message.metadata?.isThinking === true;
  if (item.type !== 'tool_group') return false;
  const rawName = item.group.toolUse.metadata?.toolName;
  return isPlanToolName(typeof rawName === 'string' ? rawName : undefined)
    || isProcessOutputCheck(item.group);
};

/** 运行中的 turn 在屏幕上保留的最新步骤数。抄自上游 LobsterAI。 */
export const ACTIVITY_LIVE_WINDOW_STEPS = 5;

export type LiveActivityWindow = {
  /** 窗口之前的全部，折在一行「更早的步骤」后面。 */
  earlier: ActivityChunkEntry[];
  /** 那行折走的步骤数（不含思考与等待）。 */
  earlierStepCount: number;
  /** 最新的步骤，尾部项是 transient 时也保留。 */
  recent: ActivityChunkEntry[];
};

/**
 * 运行中 turn 的尾段显示什么：最新几步各占一行，更早的折进一行，
 * 长 run 不再无限增长。settle 的 transient 项掉出窗口；尾部项永远
 * 留着，所以「agent 眼下在干什么」那行永不消失。
 * 抄自上游 LobsterAI getLiveActivityWindow。
 */
export const getLiveActivityWindow = (
  entries: ActivityChunkEntry[],
  maxSteps: number = ACTIVITY_LIVE_WINDOW_STEPS,
): LiveActivityWindow => {
  const steps = entries.filter((entry) => !isTransientActivityItem(entry.item));
  const earlierStepCount = Math.max(0, steps.length - maxSteps);
  const recent = steps.slice(earlierStepCount);
  const lastEntry = entries[entries.length - 1];
  if (lastEntry && isTransientActivityItem(lastEntry.item)) {
    recent.push(lastEntry);
  }
  const earlier = earlierStepCount > 0 ? entries.slice(0, entries.indexOf(recent[0])) : [];
  return { earlier, earlierStepCount, recent };
};

const MCP_TOOL_NAME_SEPARATOR = '__';

/** 是否 MCP 工具名（含 `__` 分隔符）。抄自上游 LobsterAI isMcpToolName。 */
export const isMcpToolName = (toolName: string | undefined): boolean => (
  Boolean(toolName?.includes(MCP_TOOL_NAME_SEPARATOR))
);

/** MCP 工具名的动作半段（读者关心的部分）。抄自上游 LobsterAI。 */
const getMcpToolActionName = (toolName: string): string => (
  toolName.slice(toolName.lastIndexOf(MCP_TOOL_NAME_SEPARATOR) + MCP_TOOL_NAME_SEPARATOR.length)
);

const FILE_SEARCH_TOOL_NAMES = new Set(['glob', 'grep', 'find', 'ls', 'search', 'searchfiles', 'filesearch', 'listdir']);
const WEB_SEARCH_TOOL_NAMES = new Set(['websearch', 'searchweb']);
const WEB_FETCH_TOOL_NAMES = new Set(['webfetch', 'fetch', 'fetchurl', 'fetchpage']);
const BROWSER_TOOL_NAMES = new Set(['browser', 'agentbrowser']);
const MEMORY_TOOL_NAMES = new Set(['memorysearch', 'memoryget']);
const SUBAGENT_IO_TOOL_NAMES = new Set(['sessionssend', 'sessionsread', 'sessionshistory', 'sessionslist', 'sessionsresume']);
const MEDIA_GENERATE_TOOL_NAMES = new Set([...VIDEO_MEDIA_TOOL_NAMES, ...IMAGE_MEDIA_TOOL_NAMES]);
const SUBAGENT_TOOL_NAMES = new Set(['sessionsspawn', 'sessionsyield', ...SUBAGENT_IO_TOOL_NAMES]);
const IMAGE_VIEW_TOOL_NAMES = new Set(['image', 'viewimage']);
/** 内置 web 搜索，或 MCP 搜索类工具（如 `tavily__tavily_search`）。 */
const isWebSearchToolName = (toolName: string | undefined): boolean => {
  if (!toolName) return false;
  if (WEB_SEARCH_TOOL_NAMES.has(normalizeToolName(toolName))) return true;
  return isMcpToolName(toolName) && normalizeToolName(getMcpToolActionName(toolName)).includes('search');
};

/** 辅助步骤：进度卡/计划更新、后台命令输出轮询——摘要行不数它们。 */
const isAuxiliaryActivityStep = (item: ConsolidatedItem): boolean => (
  item.type === 'tool_group' && isTransientActivityItem(item)
);

/**
 * 活动流单行步骤的语义类型判定（决定行首图标）。抄自上游 LobsterAI
 * getActivityStepKind。
 */
export const getActivityStepKind = (item: ConsolidatedItem): ActivityStepKind => {
  if (item.type === 'assistant') return ActivityStepKind.Thinking;
  if (item.type === 'media_polling_group') return ActivityStepKind.Media;
  if (item.type !== 'tool_group') return ActivityStepKind.Tool;
  const rawName = item.group.toolUse.metadata?.toolName;
  const toolName = typeof rawName === 'string' ? rawName : undefined;
  const normalized = toolName ? normalizeToolName(toolName) : '';
  if (isBashLikeToolName(toolName) || normalized === 'process') return ActivityStepKind.Command;
  if (READ_TOOL_NAMES.has(normalized)) return ActivityStepKind.Read;
  if (EDIT_TOOL_NAMES.has(normalized) || normalized === 'applypatch') return ActivityStepKind.Edit;
  if (FILE_SEARCH_TOOL_NAMES.has(normalized) || MEMORY_TOOL_NAMES.has(normalized)) return ActivityStepKind.Search;
  if (
    isWebSearchToolName(toolName)
    || WEB_FETCH_TOOL_NAMES.has(normalized)
    || BROWSER_TOOL_NAMES.has(normalized)
  ) {
    return ActivityStepKind.Web;
  }
  if (MEDIA_GENERATE_TOOL_NAMES.has(normalized) || IMAGE_VIEW_TOOL_NAMES.has(normalized)) return ActivityStepKind.Media;
  if (SUBAGENT_TOOL_NAMES.has(normalized)) return ActivityStepKind.Agent;
  if (isPlanToolName(toolName)) return ActivityStepKind.Todo;
  if (isCronToolName(toolName)) return ActivityStepKind.Schedule;
  return ActivityStepKind.Tool;
};

/**
 * 折叠 run 摘要行的图标：其文案领头的类型（命令、读文件、编辑，同
 * getActivityGroupHeaderLabel 的排序），否则第一个其它工具步骤的类型。
 * 抄自上游 LobsterAI getActivityGroupStepKind。
 */
export const getActivityGroupStepKind = (items: ConsolidatedItem[]): ActivityStepKind => {
  const workItems = items.filter((item) => !isAuxiliaryActivityStep(item));
  const kinds = (workItems.some((item) => item.type !== 'assistant') ? workItems : items)
    .map(getActivityStepKind);
  const leadKind = [ActivityStepKind.Command, ActivityStepKind.Read, ActivityStepKind.Edit]
    .find((kind) => kinds.includes(kind));
  return leadKind ?? kinds.find((kind) => kind !== ActivityStepKind.Thinking) ?? ActivityStepKind.Thinking;
};


const ASK_USER_TOOL_NAMES = new Set(['askuser', 'askuserquestion', 'btw']);
const MESSAGE_TOOL_NAMES = new Set(['message', 'sendmessage']);
const FILE_PATH_INPUT_KEYS = ['file_path', 'path', 'filePath', 'target_file', 'targetFile'];

/** skills 目录下的读取是 agent 在研读自己的说明，不是在读用户的文件。 */
const isSkillInstructionPath = (value: string | null): boolean => (
  value !== null && /(^|[\/])skills[\/]/i.test(value)
);

/**
 * 状态行的短文案：正在跑的步骤眼下在干什么（「正在运行命令」「正在读取
 * 技能说明」）。与活动行头文案分工——行头已经点名目标，这里只报动作。
 * 抄自上游 LobsterAI getActivityLiveStatusText。
 */
export const getActivityLiveStatusText = (item: ConsolidatedItem): string => {
  if (item.type === 'assistant') {
    return i18nService.t(item.message.metadata?.isThinking ? 'coworkThinking' : 'coworkActivityStatusReplying');
  }
  if (item.type === 'media_polling_group') {
    return i18nService.t(
      getMediaToolKind(item.group.toolName) === 'video' ? 'mediaGeneratingVideo' : 'mediaGeneratingImage',
    );
  }
  if (item.type !== 'tool_group') {
    return i18nService.t('coworkActivityStatusTool');
  }
  const rawName = item.group.toolUse.metadata?.toolName;
  const toolName = typeof rawName === 'string' ? rawName : undefined;
  const normalized = toolName ? normalizeToolName(toolName) : '';
  if (MEDIA_GENERATE_TOOL_NAMES.has(normalized)) {
    return i18nService.t(
      parseMediaStreamingInfo(item.group).taskId
        ? (getMediaToolKind(toolName) === 'video' ? 'mediaGeneratingVideo' : 'mediaGeneratingImage')
        : 'mediaTaskPreparing',
    );
  }
  const toolInput = item.group.toolUse.metadata?.toolInput;
  if (item.group.toolUse.metadata?.isGenerating) {
    return i18nService.t(
      WRITE_TOOL_NAMES.has(normalized) ? 'coworkActivityStatusWriting' : 'coworkActivityStatusEditing',
    );
  }
  if (isBashLikeToolName(toolName)) return i18nService.t('coworkActivityStatusCommand');
  if (normalized === 'process') return i18nService.t('coworkActivityStatusCommandOutput');
  if (READ_TOOL_NAMES.has(normalized)) {
    const path = toolInput ? getToolInputString(toolInput, FILE_PATH_INPUT_KEYS) : null;
    return i18nService.t(isSkillInstructionPath(path) ? 'coworkActivityStatusReadingSkill' : 'coworkActivityStatusReading');
  }
  if (WRITE_TOOL_NAMES.has(normalized)) return i18nService.t('coworkActivityStatusWriting');
  if (EDIT_ONLY_TOOL_NAMES.has(normalized) || normalized === 'applypatch') return i18nService.t('coworkActivityStatusEditing');
  if (FILE_SEARCH_TOOL_NAMES.has(normalized)) return i18nService.t('coworkActivityStatusSearchingFiles');
  if (isWebSearchToolName(toolName)) return i18nService.t('coworkActivityStatusSearchingWeb');
  if (WEB_FETCH_TOOL_NAMES.has(normalized)) return i18nService.t('coworkActivityStatusFetchingWeb');
  if (BROWSER_TOOL_NAMES.has(normalized)) return i18nService.t('coworkActivityStatusBrowser');
  if (MEMORY_TOOL_NAMES.has(normalized)) return i18nService.t('coworkActivityStatusMemory');
  if (isPlanToolName(toolName)) return i18nService.t('coworkActivityStatusTodo');
  if (ASK_USER_TOOL_NAMES.has(normalized)) return i18nService.t('coworkActivityStatusAsking');
  if (isCronToolName(toolName)) return i18nService.t('coworkActivityStatusCron');
  if (normalized === 'sessionsspawn') return i18nService.t('coworkActivityLiveSpawnSubagent');
  if (normalized === 'sessionsyield') return i18nService.t('coworkActivityLiveWaitSubagents');
  if (SUBAGENT_IO_TOOL_NAMES.has(normalized)) return i18nService.t('coworkActivityStatusSubagentIo');
  if (MESSAGE_TOOL_NAMES.has(normalized)) return i18nService.t('coworkActivityStatusMessaging');
  if (IMAGE_VIEW_TOOL_NAMES.has(normalized)) return i18nService.t('coworkActivityStatusViewingImage');
  return i18nService.t('coworkActivityStatusTool');
};
