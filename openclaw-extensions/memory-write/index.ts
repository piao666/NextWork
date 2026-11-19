import path from 'node:path';

import type { OpenClawPluginApi } from 'openclaw/plugin-sdk';
import {
  resolveAgentWorkspaceDir,
  resolveSessionAgentIdsStrict,
} from 'openclaw/plugin-sdk/agent-scope-runtime';

/**
 * memory_write —— 受控的 MEMORY.md 写入工具。
 *
 * ## 为什么不在这里自己写文件
 *
 * MEMORY.md 的语义去重判据（阈值 0.94、「只差数字」否决、归一化长度下限 16）
 * 目前唯一一份实现活在 Electron 主进程的 `src/main/libs/openclawMemoryFile.ts`
 * 的 `addMemoryEntry` 里。插件跑在**网关进程**，`src/main` 是另一个进程、
 * 另一份构建产物，插件既不能 import 也不能 require 它。
 *
 * 如果在插件侧复刻一份判据，两份实现必然随时间漂移——阈值改了、插件侧没跟，
 * agent 写进去的记忆就和设置页写的走不同的去重标准，而这正是本方案要消灭的
 * 问题。所以这里只做**转发**：把工具参数 POST 给主进程的 loopback 回调
 * （`McpBridgeServer` 的 `/memory/write`），由主进程调用 `addMemoryEntry`
 * 走完整 gate。插件自身不解析、不判重、不落盘。
 *
 * ## 与其它桥接插件同一套约定
 *
 * 回调 URL 由主进程的配置同步下发到
 * `plugins.entries['memory-write'].config.callbackUrl`，secret 走
 * `${LOBSTER_MCP_BRIDGE_SECRET}` 占位替换（与 ask-user-question、
 * nextwork-web-search 一致）。URL 缺失或不是 loopback 时**整体不注册**工具：
 * 宁可让模型看不到这个能力，也不要给它一个注定失败的空壳。
 *
 * ## 参数 schema 用普通对象
 *
 * 不用 `@sinclair/typebox`：本插件零运行时依赖，因此 esbuild 预编译时不需要
 * 外部依赖解析，打包树里少一个可能缺失的裸包（`memory-core` 的 `intent`
 * 工具同样是普通对象 schema）。
 */

type PluginConfig = {
  callbackUrl: string;
  secret: string;
  requestTimeoutMs: number;
};

const PLUGIN_ID = 'memory-write';
const DEFAULT_TIMEOUT_MS = 30_000;
const MEMORY_WRITE_TOOL_NAME = 'memory_write';
const MEMORY_FILE_NAME = 'MEMORY.md';
/** 会被按「目标路径 = MEMORY.md」拦下的通用写工具。 */
const GUARDED_WRITE_TOOLS = new Set(['write', 'edit', 'apply_patch']);

type MemoryWriteEntry = {
  id?: unknown;
  text?: unknown;
};

type MemoryWriteResponse = {
  success?: unknown;
  /** 本次是否真的新增（false + success=true 表示命中判重）。 */
  written?: unknown;
  /** 命中判重时已有的那条记忆。 */
  entry?: MemoryWriteEntry | null;
  matchScore?: unknown;
  duplicate?: unknown;
  /** 文件在读写窗口内被别的写入方改动，可重试。 */
  conflict?: unknown;
  error?: unknown;
};

const MemoryWriteSchema = {
  type: 'object',
  properties: {
    text: {
      type: 'string',
      description:
        'One durable memory written as a complete sentence: a user preference, a project fact, '
        + 'or a standing decision. Never a bare keyword.',
    },
  },
  required: ['text'],
  additionalProperties: false,
} as const;

const isRecord = (value: unknown): value is Record<string, unknown> => (
  !!value && typeof value === 'object' && !Array.isArray(value)
);

const parsePluginConfig = (value: unknown): PluginConfig => {
  const raw = isRecord(value) ? value : {};
  const requestTimeoutMs = typeof raw.requestTimeoutMs === 'number' && Number.isFinite(raw.requestTimeoutMs)
    ? Math.max(1_000, Math.trunc(raw.requestTimeoutMs))
    : DEFAULT_TIMEOUT_MS;
  return {
    callbackUrl: typeof raw.callbackUrl === 'string' ? raw.callbackUrl.trim() : '',
    secret: typeof raw.secret === 'string' ? raw.secret.trim() : '',
    requestTimeoutMs,
  };
};

/**
 * 只信任 loopback 回调。
 *
 * 记忆文本是用户隐私；配置一旦被改写成外部主机，这个转发就成了外泄通道。
 * 与 nextwork-web-search 使用同一条判据。
 */
const isTrustedLoopbackCallback = (callbackUrl: string): boolean => {
  try {
    const url = new URL(callbackUrl);
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' && Boolean(url.port);
  } catch {
    return false;
  }
};

const readOptionalString = (value: unknown): string | undefined => (
  typeof value === 'string' && value.trim() ? value.trim() : undefined
);

/** 把主进程的 JSON 响应翻译成工具结果。 */
const buildToolResult = (payload: MemoryWriteResponse) => {
  if (payload.success !== true) {
    const reason = readOptionalString(payload.error) ?? 'memory write failed';
    return {
      content: [{ type: 'text' as const, text: `Memory was not saved: ${reason}` }],
      isError: true,
      details: { success: false, error: reason, conflict: payload.conflict === true },
    };
  }

  // 命中判重不是失败：记忆已经在文件里，模型需要知道的是「这条已存在」，
  // 而不是「写入失败、去重试」。区分两个分支，模型才能给出正确的一句话。
  if (payload.duplicate === true) {
    const existingText = readOptionalString(payload.entry?.text) ?? '';
    const score = typeof payload.matchScore === 'number' ? payload.matchScore.toFixed(3) : '1.000';
    return {
      content: [{
        type: 'text' as const,
        text: existingText
          ? `A near-duplicate memory already exists (similarity ${score}); nothing new was written. `
            + `Existing entry: "${existingText}"`
          : `A near-duplicate memory already exists (similarity ${score}); nothing new was written.`,
      }],
      details: {
        success: true,
        written: false,
        duplicate: true,
        entry: isRecord(payload.entry) ? payload.entry : null,
        matchScore: payload.matchScore ?? null,
      },
    };
  }

  const savedText = readOptionalString(payload.entry?.text) ?? '';
  return {
    content: [{
      type: 'text' as const,
      text: savedText ? `Saved to MEMORY.md: "${savedText}"` : 'Saved to MEMORY.md.',
    }],
    details: {
      success: true,
      written: true,
      duplicate: false,
      entry: isRecord(payload.entry) ? payload.entry : null,
    },
  };
};

const callMemoryWriteBridge = async (
  config: PluginConfig,
  text: string,
  signal?: AbortSignal,
): Promise<ReturnType<typeof buildToolResult>> => {
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  const timeout = setTimeout(
    () => controller.abort(new Error('memory_write timed out')),
    config.requestTimeoutMs,
  );

  try {
    signal?.throwIfAborted();
    const response = await fetch(config.callbackUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-mcp-bridge-secret': config.secret,
      },
      body: JSON.stringify({ text }),
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => ({} as MemoryWriteResponse));
    signal?.throwIfAborted();
    if (!response.ok) {
      return buildToolResult({
        success: false,
        error: readOptionalString((payload as MemoryWriteResponse).error) ?? `HTTP ${response.status}`,
      });
    }
    return buildToolResult(payload as MemoryWriteResponse);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', onAbort);
  }
};

const plugin = {
  id: PLUGIN_ID,
  name: 'NextWork Memory Write',
  description: 'Controlled MEMORY.md writes gated by the NextWork main-process dedupe pipeline.',
  configSchema: {
    parse(value: unknown): PluginConfig {
      return parsePluginConfig(value);
    },
  },
  register(api: OpenClawPluginApi) {
    const config = parsePluginConfig(api.pluginConfig);
    if (!config.secret) {
      api.logger.warn('[memory-write] skipped: bridge secret is not configured.');
      return;
    }
    if (!isTrustedLoopbackCallback(config.callbackUrl)) {
      api.logger.warn('[memory-write] skipped: callback URL is not a trusted loopback URL.');
      return;
    }

    api.registerTool({
      name: MEMORY_WRITE_TOOL_NAME,
      label: 'Memory Write',
      description: [
        'Append one durable fact, preference, or decision to MEMORY.md through the controlled write gate.',
        'Use it instead of `write`/`edit` for MEMORY.md; the gate rejects near-duplicates and reports the existing entry.',
        'Only call it when the user explicitly wants something remembered across sessions.',
      ].join(' '),
      parameters: MemoryWriteSchema,
      async execute(_id: string, params: unknown, signal?: AbortSignal) {
        const args = isRecord(params) ? params : {};
        const text = typeof args.text === 'string' ? args.text.trim() : '';
        if (!text) {
          return {
            content: [{ type: 'text' as const, text: 'Memory text is required.' }],
            isError: true,
            details: { success: false, error: 'memory text is required' },
          };
        }
        try {
          return await callMemoryWriteBridge(config, text, signal);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return {
            content: [{ type: 'text' as const, text: `Memory write failed: ${message}` }],
            isError: true,
            details: { success: false, error: message },
          };
        }
      },
    });

    api.logger.info('[memory-write] registered memory_write tool.');

    // ---- before_tool_call：切断对 MEMORY.md 的裸写 ----
    //
    // 引擎没有路径级写保护（`tools.deny` 只认工具名，write/edit 是通用工具，
    // 按名字禁掉会连普通文件一起废掉）。所以只能在这一层按「工具 + 目标路径」
    // 做拦截：write / edit 命中工作区根目录的 MEMORY.md 时直接 veto，并告诉
    // 模型改用 memory_write。apply_patch 的路径藏在补丁正文里，host 的
    // `derivedPaths` 只在 apply_patch 上派生，这里直接解析 `*** Add/Update/
    // Delete File:` 与 `*** Move to:` 标记。
    //
    // 为什么 fail-closed：拿不到工作区目录就**不拦**——宁可少拦一次（还有
    // 提示词与 gate 兜底），也不能因为解析失败把普通文件写入全部拒掉。但一旦
    // 确认目标是 MEMORY.md，必须拦：这是 agent 侧唯一的写入闸门。
    api.on(
      'before_tool_call',
      async (event: { toolName?: unknown; params?: unknown }) => {
        const toolName = typeof event.toolName === 'string' ? event.toolName : '';
        if (!GUARDED_WRITE_TOOLS.has(toolName)) {
          return undefined;
        }
        const workspaceDir = resolveWorkspaceDirForHook(api);
        if (!workspaceDir) {
          return undefined;
        }
        const params = isRecord(event.params) ? event.params : {};
        const targets = toolName === 'apply_patch'
          ? extractApplyPatchTargets(params)
          : [readStringParam(params, 'path')];
        if (!targets.some((target) => isMemoryFilePath(target, workspaceDir))) {
          return undefined;
        }
        return {
          block: true,
          blockReason:
            `MEMORY.md is write-protected for \`${toolName}\`. `
            + 'Call `memory_write` with the single memory text instead; it runs the dedupe gate '
            + 'and reports when the fact already exists.',
        };
      },
      { matcher: [...GUARDED_WRITE_TOOLS] },
    );
  },
};

/**
 * 解析本次调用所属 agent 工作区。
 *
 * 钩子上下文里没有 workspaceDir（`PluginHookToolContext` 只给 agentId /
 * sessionKey），但插件的 `config` 是完整的引擎配置，用与引擎相同的
 * `resolveAgentWorkspaceDir` 就能得到同一个目录 —— 不能拿 process.cwd()
 * 凑数：网关的 cwd 是 runtime 根，不是 agent 工作区。
 */
function resolveWorkspaceDirForHook(api: OpenClawPluginApi): string | null {
  try {
    const config = api.runtime?.config?.current?.() ?? api.config;
    if (!config) {
      return null;
    }
    // 钩子里只有 agentId 可用（tool context 不带 workspaceDir），默认取主
    // agent：桌面产品所有 MEMORY.md 写入都落在主 agent 工作区。
    const { sessionAgentId } = resolveSessionAgentIdsStrict({
      config,
      agentId: 'main',
    });
    const dir = resolveAgentWorkspaceDir(config, sessionAgentId);
    return typeof dir === 'string' && dir.trim() ? dir : null;
  } catch {
    return null;
  }
}

function readStringParam(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  return typeof value === 'string' ? value.trim() : '';
}

/** apply_patch 的路径标记（与引擎 `extractApplyPatchTargetPaths` 同语法）。 */
const APPLY_PATCH_PATH_MARKER = /^\s*\*\*\*\s*(?:Add|Update|Delete) File:\s*(.+?)\s*$/u;
const APPLY_PATCH_MOVE_MARKER = /^\s*\*\*\*\s*Move to:\s*(.+?)\s*$/u;

function extractApplyPatchTargets(params: Record<string, unknown>): string[] {
  const input = typeof params.input === 'string' ? params.input : '';
  if (!input.trim()) {
    return [];
  }
  const targets: string[] = [];
  for (const line of input.split(/\r?\n/u)) {
    const match = line.match(APPLY_PATCH_PATH_MARKER) ?? line.match(APPLY_PATCH_MOVE_MARKER);
    const candidate = match?.[1]?.trim();
    if (candidate) {
      targets.push(candidate);
    }
  }
  return targets;
}

/**
 * 目标路径是否就是工作区根目录的 MEMORY.md。
 *
 * 大小写不敏感：Windows 文件系统不区分大小写，`memory.md` 与 `MEMORY.md`
 * 是同一个文件；如果按区分大小写判，改个大小写就能绕过闸门。
 */
function isMemoryFilePath(target: string, workspaceDir: string): boolean {
  if (!target) {
    return false;
  }
  const normalizedTarget = path.resolve(workspaceDir, target).replace(/\\/g, '/').toLowerCase();
  const normalizedMemory = path.join(workspaceDir, MEMORY_FILE_NAME).replace(/\\/g, '/').toLowerCase();
  return normalizedTarget === normalizedMemory;
}

export default plugin;
