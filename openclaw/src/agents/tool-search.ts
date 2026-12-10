/** Tool Search catalog compaction for large OpenClaw, MCP, and client tool inventories. */
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeStringEntries } from "@openclaw/normalization-core/string-normalization";
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { Type } from "typebox";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import type { HookContext } from "./agent-tools.before-tool-call.js";
import { asToolParamsRecord } from "./tools/common.js";
import { ToolInputError } from "./tool-input-error.js";
import type { AgentToolResult, AgentToolUpdateCallback } from "./runtime/index.js";
import type { ToolDefinition } from "./sessions/index.js";
import { resolveToolResultFailureKind } from "./tool-result-error.js";
import {
  addClientToolsToToolCatalog,
  applyToolCatalogCompaction,
  isDirectVisibleCatalogTool,
  resolveCatalog,
} from "./tool-search-catalog.js";
import { readToolSearchCode, runCodeMode, runCodeModeChild } from "./tool-search-code-mode.js";
import {
  isToolSearchCodeModeSupported,
  resolveToolSearchConfig,
  setToolSearchCodeModeSupportedForTest,
  setToolSearchMinCodeTimeoutMsForTest,
} from "./tool-search-config.js";
import {
  applyToolSchemaDirectoryCatalog,
  MAX_TOOL_SCHEMA_DIRECTORY_PROMPT_CHARS,
} from "./tool-search-directory.js";
import { readToolSearchRequest } from "./tool-search-request.js";
import {
  formatToolSearchControlError,
  formatToolSearchControlResult,
  prepareToolSearchDispatcherArguments,
  readToolSearchCallArgs,
  readToolSearchId,
  ToolSearchRuntime,
} from "./tool-search-runtime.js";
import {
  MAX_TOOL_SEARCH_BATCH_QUERIES,
  MAX_TOOL_SEARCH_BATCH_QUERY_BYTES,
  MAX_TOOL_SEARCH_BATCH_QUERY_GRAPHEMES,
  MAX_TOOL_SEARCH_BATCH_RESPONSE_CHARS,
  MAX_TOOL_SEARCH_RESULTS,
  TOOL_CALL_RAW_TOOL_NAME,
  TOOL_DESCRIBE_RAW_TOOL_NAME,
  TOOL_SEARCH_CODE_MODE_TOOL_NAME,
  TOOL_SEARCH_CONTROL_TOOL_NAMES,
  TOOL_SEARCH_RAW_TOOL_NAME,
  type ToolSearchCatalogRef,
  type ToolSearchCatalogSession,
  type ToolSearchMode,
  type ToolSearchToolContext,
} from "./tool-search-types.js";
import { jsonResult, type AnyAgentTool } from "./tools/common.js";

export {
  clearToolSearchCatalog,
  collectUniqueCatalogToolNames,
  createToolSearchCatalogRef,
  registerHeadlessToolSearchCatalog,
  restrictToolSearchCatalog,
} from "./tool-search-catalog.js";
export { resolveToolSearchConfig } from "./tool-search-config.js";
export {
  buildToolSchemaDirectoryPrompt,
  resolveToolSearchCatalogTool,
} from "./tool-search-directory.js";
export {
  TOOL_CALL_RAW_TOOL_NAME,
  TOOL_DESCRIBE_RAW_TOOL_NAME,
  TOOL_SEARCH_CODE_MODE_TOOL_NAME,
  TOOL_SEARCH_RAW_TOOL_NAME,
} from "./tool-search-types.js";
export type {
  ToolSearchCatalogEntry,
  ToolSearchCatalogRef,
  ToolSearchCatalogToolExecutor,
  ToolSearchConfig,
  ToolSearchToolContext,
} from "./tool-search-types.js";

type ToolSearchCandidate = Awaited<ReturnType<ToolSearchRuntime["search"]>>[number];
type ToolSearchBatchGroup = {
  query: string;
  candidates: ToolSearchCandidate[];
  truncated?: true;
};
const MAX_BATCH_CANDIDATE_DESCRIPTION_CHARS = 180;
const MAX_BATCH_CANDIDATE_DESCRIPTION_SCAN_CHARS = MAX_BATCH_CANDIDATE_DESCRIPTION_CHARS * 4;
const MAX_BATCH_CANDIDATE_METADATA_CHARS = 2_000;

function compactBatchCandidateDescription(candidate: ToolSearchCandidate): ToolSearchCandidate {
  // Remote catalog descriptions are untrusted. Bound the scanned prefix before
  // normalization so repeated batch matches cannot amplify attacker-sized text.
  const prefix = truncateUtf16Safe(
    candidate.description,
    MAX_BATCH_CANDIDATE_DESCRIPTION_SCAN_CHARS,
  );
  const normalized = prefix.replace(/\s+/g, " ").trim();
  if (
    prefix.length === candidate.description.length &&
    normalized.length <= MAX_BATCH_CANDIDATE_DESCRIPTION_CHARS
  ) {
    return { ...candidate, description: normalized };
  }
  const compacted = truncateUtf16Safe(
    normalized,
    MAX_BATCH_CANDIDATE_DESCRIPTION_CHARS - 3,
  ).trimEnd();
  return {
    ...candidate,
    description: `${compacted}...`,
  };
}

function compactBatchCandidate(candidate: ToolSearchCandidate): ToolSearchCandidate | undefined {
  // Callable identity must stay exact. Optional provenance/display metadata is
  // omitted when it would make a repeated batch candidate attacker-sized.
  const mandatoryChars =
    candidate.id.length + candidate.source.length + candidate.name.length + candidate.input.length;
  if (mandatoryChars > MAX_BATCH_CANDIDATE_METADATA_CHARS) {
    return undefined;
  }
  let remaining = MAX_BATCH_CANDIDATE_METADATA_CHARS - mandatoryChars;
  const retain = (value: string | undefined): string | undefined => {
    if (value === undefined || value.length > remaining) {
      return undefined;
    }
    remaining -= value.length;
    return value;
  };
  const sourceName = retain(candidate.sourceName);
  const label = retain(candidate.label);
  const mcpChars = candidate.mcp
    ? candidate.mcp.serverName.length +
      candidate.mcp.safeServerName.length +
      candidate.mcp.toolName.length +
      candidate.mcp.operation.length
    : 0;
  const mcp = candidate.mcp && mcpChars <= remaining ? candidate.mcp : undefined;
  if (mcp) {
    remaining -= mcpChars;
  }
  const output = retain(candidate.output);
  return {
    ...compactBatchCandidateDescription(candidate),
    sourceName,
    label,
    mcp,
    output,
  };
}

function boundToolSearchBatchResponse(results: ToolSearchBatchGroup[]): {
  results: ToolSearchBatchGroup[];
  truncated?: true;
} {
  const bounded: ToolSearchBatchGroup[] = results.map((result) => {
    const candidates = result.candidates
      .map(compactBatchCandidate)
      .filter((candidate): candidate is ToolSearchCandidate => candidate !== undefined);
    const groupTruncated = candidates.length < result.candidates.length;
    return {
      ...result,
      candidates,
      ...(groupTruncated ? { truncated: true as const } : {}),
    };
  });
  let truncated = bounded.some((result) => result.truncated);
  const render = () => ({ results: bounded, ...(truncated ? { truncated: true as const } : {}) });
  while (JSON.stringify(render(), null, 2).length > MAX_TOOL_SEARCH_BATCH_RESPONSE_CHARS) {
    const removable = bounded
      .map((result, index) => ({
        index,
        rank: result.candidates.length,
        candidate: result.candidates.at(-1),
      }))
      .filter(
        (item): item is { index: number; rank: number; candidate: ToolSearchCandidate } =>
          item.candidate !== undefined,
      )
      .toSorted(
        (a, b) =>
          b.rank - a.rank ||
          JSON.stringify(b.candidate).length - JSON.stringify(a.candidate).length ||
          a.index - b.index,
      )[0];
    if (!removable) {
      break;
    }
    const group = bounded[removable.index];
    group?.candidates.pop();
    if (group) {
      group.truncated = true;
    }
    truncated = true;
  }
  return render();
}

function shouldExposeControlTool(name: string, mode: ToolSearchMode): boolean {
  if (name === TOOL_SEARCH_CODE_MODE_TOOL_NAME) {
    return mode === "code";
  }
  if (
    name === TOOL_SEARCH_RAW_TOOL_NAME ||
    name === TOOL_DESCRIBE_RAW_TOOL_NAME ||
    name === TOOL_CALL_RAW_TOOL_NAME
  ) {
    return mode === "tools";
  }
  return false;
}

/**
 * 目标工具是否有必填参数（2026-12-09，算法侧回复文档 3.2 的修正）。
 *
 * `tool_call` 只收到 `id`、没带任何参数时，只有当目标工具**确实需要参数**，才提示模型
 * 「参数要放在 args 里」。不需要参数的工具，只传 id 就是合法调用，不能拦。
 *
 * 参数结构是 JSON Schema（目录条目的 `parameters`）：`required` 是非空数组即有必填参数。
 * 拿不到结构、或结构不是对象时，按「没有必填参数」处理 —— 宁可放行交给目标工具自己
 * 报错，也不凭猜测拦截。
 * 按 id 或 name 在目录里找条目，与 readToolSearchCallArgs 认选择器的方式一致。
 */
function catalogToolHasRequiredParameters(
  catalog: ToolSearchCatalogSession,
  idOrName: string,
): boolean {
  const entry = catalog.entries.find((candidate) => candidate.id === idOrName || candidate.name === idOrName);
  if (!entry?.parameters) {
    return false;
  }
  const required = isRecord(entry.parameters) ? entry.parameters.required : undefined;
  return Array.isArray(required) && required.length > 0;
}
export function applyToolSearchCatalog(params: {
  tools: AnyAgentTool[];
  config?: OpenClawConfig;
  sessionId?: string;
  sessionKey?: string;
  agentId?: string;
  runId?: string;
  catalogRef?: ToolSearchCatalogRef;
  toolHookContext?: HookContext;
  shouldCatalogTool?: (tool: AnyAgentTool) => boolean;
  directToolNames?: Iterable<string>;
}) {
  const config = resolveToolSearchConfig(params.config);
  const directToolNames = new Set(normalizeStringEntries(Array.from(params.directToolNames ?? [])));
  return applyToolCatalogCompaction({
    ...params,
    enabled: config.enabled,
    isVisibleControlTool: (tool) =>
      TOOL_SEARCH_CONTROL_TOOL_NAMES.has(tool.name) &&
      shouldExposeControlTool(tool.name, config.mode),
    isVisibleCatalogTool: (tool) => isDirectVisibleCatalogTool(tool, directToolNames),
  });
}

export { applyToolSchemaDirectoryCatalog };

/** Move client-provided tools into an existing Tool Search catalog. */
export function addClientToolsToToolSearchCatalog(params: {
  tools: ToolDefinition[];
  config?: OpenClawConfig;
  sessionId?: string;
  sessionKey?: string;
  agentId?: string;
  runId?: string;
  catalogRef?: ToolSearchCatalogRef;
}): { tools: ToolDefinition[]; compacted: boolean; catalogToolCount: number } {
  const config = resolveToolSearchConfig(params.config);
  if (config.mode === "directory") {
    return { tools: params.tools, compacted: false, catalogToolCount: 0 };
  }
  return addClientToolsToToolCatalog({ ...params, enabled: config.enabled });
}

/** Create Tool Search control tools for the current run/session context. */
export function createToolSearchTools(ctx: ToolSearchToolContext): AnyAgentTool[] {
  const config = resolveToolSearchConfig(ctx.runtimeConfig ?? ctx.config);
  const runtime = new ToolSearchRuntime(ctx, config, { validateInput: true });
  return [
    {
      name: TOOL_SEARCH_CODE_MODE_TOOL_NAME,
      label: "Tool Search Code",
      description:
        "Run JavaScript in an isolated Node subprocess over a large tool catalog. APIs: `openclaw.tools.search(query: string, options?)`, `openclaw.tools.describe(id: string)`, and `openclaw.tools.call(id: string, args?)`. Search takes a positional query string, which must be in English: matching is lexical against tool names and descriptions, which are written in English. Call returns `{ tool, result }`; JSON values normally live in `result.details`.",
      parameters: Type.Object({
        code: Type.String({
          description:
            "JavaScript body for an async function. Use return to return the final value. The openclaw.tools bridge is available.",
        }),
      }),
      execute: async (
        toolCallId: string,
        args: unknown,
        signal?: AbortSignal,
        onUpdate?: AgentToolUpdateCallback,
      ): Promise<AgentToolResult<unknown>> => {
        let executionRuntime: ToolSearchRuntime | undefined;
        try {
          const result = await runCodeMode({
            toolCallId,
            ctx,
            code: readToolSearchCode(args),
            config,
            signal,
            onUpdate,
            onRuntime: (value) => {
              executionRuntime = value;
            },
          });
          return formatToolSearchControlResult(result, executionRuntime);
        } catch (error) {
          throw formatToolSearchControlError(
            error,
            executionRuntime,
            toolCallId,
            signal ?? ctx.abortSignal,
          );
        }
      },
    },
    {
      name: TOOL_SEARCH_RAW_TOOL_NAME,
      label: "Tool Search",
      description:
        "Search the effective Tool Search catalog. Pass exactly one of query for one search or queries for several independent searches in one call. Batch results stay grouped in request order. Queries must be in English: matching is lexical against tool names and descriptions, which are written in English, so another language will usually match nothing. Pass an exact result id or name to tool_call; use tool_describe only when you need its input schema.",
      parameters: Type.Object({
        query: Type.Optional(
          Type.String({
            description:
              "Single search query, in English. Do not set this when queries is present.",
          }),
        ),
        limit: Type.Optional(
          Type.Integer({ minimum: 1, description: "Maximum number of single-search results." }),
        ),
        queries: Type.Optional(
          Type.Array(
            Type.Object({
              query: Type.String({
                minLength: 1,
                maxLength: MAX_TOOL_SEARCH_BATCH_QUERY_GRAPHEMES,
                description: "Search query, in English. Describe the capability you need.",
              }),
              limit: Type.Optional(
                Type.Integer({
                  minimum: 1,
                  description: `Maximum results for this query. Defaults to ${config.searchDefaultLimit} when omitted.`,
                }),
              ),
            }),
            {
              minItems: 1,
              maxItems: MAX_TOOL_SEARCH_BATCH_QUERIES,
              description: `Independent searches. Do not set query when this is present. Their effective limits may total at most ${MAX_TOOL_SEARCH_RESULTS}; an omitted item limit counts as ${config.searchDefaultLimit}. The serialized query strings may use at most ${MAX_TOOL_SEARCH_BATCH_QUERY_BYTES} UTF-8 bytes in total.`,
            },
          ),
        ),
      }),
      execute: async (_toolCallId: string, args: unknown): Promise<AgentToolResult<unknown>> => {
        const request = readToolSearchRequest(args, config);
        if (request.kind === "single") {
          return jsonResult(
            await runtime.search(request.search.query, { limit: request.search.limit }),
          );
        }
        const results = await Promise.all(
          request.searches.map(async (search) => ({
            query: search.query,
            candidates: await runtime.search(search.query, { limit: search.limit }),
          })),
        );
        return jsonResult(boundToolSearchBatchResponse(results));
      },
    },
    {
      name: TOOL_DESCRIBE_RAW_TOOL_NAME,
      label: "Tool Describe",
      description:
        "Load the full schema and metadata for one search result when its input is not already clear.",
      parameters: Type.Object({
        id: Type.String({ description: "Tool search result id or tool name." }),
      }),
      prepareArguments: prepareToolSearchDispatcherArguments,
      execute: async (_toolCallId: string, args: unknown): Promise<AgentToolResult<unknown>> =>
        jsonResult(await runtime.describe(readToolSearchId(args))),
    },
    {
      name: TOOL_CALL_RAW_TOOL_NAME,
      label: "Tool Call",
      // 2026-12-09（算法侧回复文档 3.1；现场：Mac 测试机会话 4cbe8ea8，kimi-k3.1-pro）：
      // 说明里写明「目标工具的参数必须放在 args 里」并给出示例。此前只有一句「通过
      // OpenClaw 调用某个工具」，模型只能从参数结构里自己猜怎么装参数；kimi-k3.1-pro
      // 在这个结构上稳定地把 args 丢掉（同会话 21 次调用全部只有 id），别的模型不受影响。
      description:
        "Call an exact Tool Search result id or name through OpenClaw. " +
        "Target tool arguments MUST be placed inside the `args` object. " +
        "Example: {\"id\": \"web_search\", \"args\": {\"query\": \"latest news\"}}. " +
        "Use tool_describe first if you don't know the target tool's parameter names.",
      parameters: Type.Object({
        id: Type.String({ description: "Tool search result id or tool name." }),
        args: Type.Optional(
          Type.Record(Type.String(), Type.Unknown(), {
            description:
              "Target tool's input arguments. REQUIRED when the target tool has parameters. " +
              "Example: for web_search, pass {\"query\": \"search term\"} here. " +
              "Omit only when the target tool truly requires no input.",
          }),
        ),
      }),
      prepareArguments: prepareToolSearchDispatcherArguments,
      execute: async (
        toolCallId: string,
        args: unknown,
        signal?: AbortSignal,
        onUpdate?: AgentToolUpdateCallback,
      ): Promise<AgentToolResult<unknown>> => {
        const call = readToolSearchCallArgs(args, resolveCatalog(ctx));
        // 2026-12-09（算法侧回复文档 3.2）：模型只传了 `id`、一个目标参数都没带时，直接
        // 告诉它正确的调用格式，不再把空参数转给目标工具。此前它收到的是目标工具的报错
        //（`web_search: query: must have required property 'query'`），会以为是搜索服务坏了，
        // 于是用同样的格式反复重试；现场连续 12 条失败、整轮被系统停止。
        //
        // ⚠️ 必须同时满足「目标工具**有必填参数**」。只传 id、不带参数，对不需要参数的工具
        // 是合法调用；算法文档 3.2 的建议代码只看「包装层有没有参数键」，会把这类调用一并
        // 拦下（同文件既有 36 条用例靠「只传 id」验证目标工具各自的报错处理，全部会被截胡）。
        // args 里有参数、只是缺了某个必填项的情形，仍由目标工具如实报错。
        if (isRecord(call.input) && Object.keys(call.input).length === 0) {
          const rawParams = asToolParamsRecord(args);
          const noWrapperArgs = !rawParams.args && !rawParams.input && !rawParams.parameters;
          if (noWrapperArgs && catalogToolHasRequiredParameters(resolveCatalog(ctx), call.id)) {
            throw new ToolInputError(
              `tool_call received only an id "${call.id}" without any target tool arguments. `
              + `Target tool arguments MUST be wrapped in the "args" object, `
              + `like: {"id": "${call.id}", "args": { /* target tool params */ }}. `
              + `Use tool_describe("${call.id}") to see the required parameter schema.`,
            );
          }
        }
        try {
          const callResult = await runtime.call(call.id, call.input, {
            parentToolCallId: toolCallId,
            signal,
            onUpdate,
          });
          const wrappedResult = formatToolSearchControlResult(callResult, runtime, toolCallId);
          const failureKind = resolveToolResultFailureKind(callResult.result);
          if (!failureKind) {
            return wrappedResult;
          }
          // Keep the model-visible `{ tool, result }` envelope stable while the
          // outer lifecycle reads its own canonical failure marker from details.
          return { ...wrappedResult, details: { ...callResult, status: failureKind } };
        } catch (error) {
          throw formatToolSearchControlError(error, runtime, toolCallId, signal ?? ctx.abortSignal);
        }
      },
    },
  ];
}

const testing = {
  maxToolSchemaDirectoryPromptChars: MAX_TOOL_SCHEMA_DIRECTORY_PROMPT_CHARS,
  resolveToolSearchConfig,
  isToolSearchCodeModeSupported,
  setToolSearchCodeModeSupportedForTest,
  setToolSearchMinCodeTimeoutMsForTest,
  applyToolSearchCatalog,
  addClientToolsToToolSearchCatalog,
  runCodeModeChild,
};

if (process.env.VITEST || process.env.NODE_ENV === "test") {
  (globalThis as Record<PropertyKey, unknown>)[Symbol.for("openclaw.toolSearchTestApi")] = testing;
}
