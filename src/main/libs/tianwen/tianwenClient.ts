/**
 * 天问知识库 HTTP 客户端 — 检索、上传、知识库管理。
 *
 * 依赖 X-API-Key 认证（tenant 级别），不依赖 JWT。
 * 用于能力二（上传入库）和能力三（检索）。
 *
 * 认证流程（能力一）见 tianwenAuthClient.ts。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { ProductBrand } from '../../../shared/branding/product';
import {
  TIANWEN_DEFAULT_BASE_URL,
  type TianwenConfig,
  type TianwenDeleteResult,
  type TianwenDownloadResult,
  type TianwenKbChunk,
  type TianwenKbChunksResponse,
  type TianwenKbDetail,
  type TianwenKbDocument,
  type TianwenKbDocumentsRequest,
  type TianwenKbDocumentsResponse,
  type TianwenKbTag,
  type TianwenSearchChunk,
  type TianwenSearchRequest,
  type TianwenSearchResponse,
  type TianwenUploadResult,
  type TianwenWikiGraphData,
  type TianwenWikiGraphRequest,
  type TianwenWikiIndex,
  type TianwenWikiLogRequest,
  type TianwenWikiLogResponse,
  type TianwenWikiPage,
  type TianwenWikiPageListRequest,
  type TianwenWikiPageListResponse,
  type TianwenWikiStats,
} from '../../../shared/tianwen/constants';

// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------

const DEFAULT_TIMEOUT_MS = 30_000;
/**
 * 天问单删是同步级联清理（切片、向量、图谱、wiki 引用跑完才响应），
 * 服务端无自超时且清理链绑定请求连接 —— 30s 客户端超时会当场打断清理。
 * 删除是用户显式确认的低频操作、不阻塞 UI，放宽到 120s 给慢清理跑完的机会。
 */
const DELETE_TIMEOUT_MS = 120_000;
const SEARCH_TOP_K_MAX = 10;
const PRODUCT_KNOWLEDGE_BASE = { Current: 'KoniKoni知识库', Legacy: 'NextWork知识库' } as const;

type TianwenRawSearchResponse = {
  success?: boolean;
  data?: TianwenSearchChunk[] | {
    chunks?: TianwenSearchChunk[];
  };
};

interface TianwenModelSummary {
  id: string;
  type: 'KnowledgeQA' | 'Embedding' | 'VLLM' | string;
  is_default?: boolean;
  status?: string;
}

interface TianwenKbVlmConfig {
  enabled?: boolean;
  model_id?: string;
}

/** 从 config 中解析出有效的 baseUrl。 */
function resolveBaseUrl(config: TianwenConfig): string {
  return (config.baseUrl || TIANWEN_DEFAULT_BASE_URL).replace(/\/+$/, '');
}

/** 统一的请求头（X-API-Key 认证）。 */
function authHeaders(config: TianwenConfig): Record<string, string> {
  return {
    'X-API-Key': config.apiKey,
    'Content-Type': 'application/json',
  };
}

/** 带 30s 超时的 fetch 封装。 */
async function tianwenFetch(
  url: string,
  options: RequestInit,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// 能力三：语义检索
// ---------------------------------------------------------------------------

/**
 * 将天问当前的 data 数组响应和旧版 { data: { chunks } } 响应统一为数组。
 */
export function normalizeTianwenSearchResponse(payload: unknown): TianwenSearchResponse {
  const response = (payload && typeof payload === 'object'
    ? payload
    : {}) as TianwenRawSearchResponse;
  const chunks = Array.isArray(response.data)
    ? response.data
    : response.data?.chunks ?? [];

  return {
    success: response.success === true,
    data: chunks,
  };
}

/**
 * 调用天问 POST /knowledge-search 进行语义检索。
 *
 * @param config 天问配置（需要 apiKey）
 * @param request 检索请求
 * @returns 检索响应（含切片列表）
 */
export async function searchKnowledge(
  config: TianwenConfig,
  request: TianwenSearchRequest,
): Promise<TianwenSearchResponse> {
  const baseUrl = resolveBaseUrl(config);
  const topK = Math.min(request.top_k ?? 5, SEARCH_TOP_K_MAX);

  const body: Record<string, unknown> = {
    query: request.query,
  };
  if (request.knowledge_base_id || config.kbId) {
    body.knowledge_base_id = request.knowledge_base_id || config.kbId;
  }

  const resp = await tianwenFetch(`${baseUrl}/knowledge-search`, {
    method: 'POST',
    headers: authHeaders(config),
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error(`天问检索失败: HTTP ${resp.status} ${text}`);
  }

  const normalized = normalizeTianwenSearchResponse(await resp.json());
  return {
    ...normalized,
    data: normalized.data?.slice(0, topK),
  };
}

// ---------------------------------------------------------------------------
// 能力二：上传文档到知识库
// ---------------------------------------------------------------------------

/**
 * 上传文件到天问知识库（POST /knowledge-bases/:id/knowledge/file，multipart）。
 *
 * 天问会根据 MD5 hash 去重：相同文件返回 HTTP 409 duplicate_file，
 * 此时函数返回 success: true, duplicate: true（视为成功复用）。
 *
 * @param config 天问配置（需要 apiKey + kbId）
 * @param filePath 本地文件绝对路径
 * @returns 上传结果
 */
export async function uploadFileToKb(
  config: TianwenConfig,
  filePath: string,
): Promise<TianwenUploadResult> {
  if (!config.kbId) {
    return {
      success: false,
      message: '未配置知识库 ID（kbId），请先创建或绑定知识库',
    };
  }

  const baseUrl = resolveBaseUrl(config);
  const fileName = path.basename(filePath);

  if (!fs.existsSync(filePath)) {
    return { success: false, message: `文件不存在: ${filePath}` };
  }

  const fileBuffer = fs.readFileSync(filePath);

  // multipart/form-data
  const formData = new FormData();
  const blob = new Blob([fileBuffer]);
  formData.append('file', blob, fileName);

  const resp = await tianwenFetch(
    `${baseUrl}/knowledge-bases/${config.kbId}/knowledge/file`,
    {
      method: 'POST',
      headers: {
        'X-API-Key': config.apiKey,
        // multipart 不手动设 Content-Type，让 fetch 自动带 boundary
      },
      body: formData,
    },
    120_000, // 文件上传给 2 分钟超时
  );

  // 409 重复文件 → 视为成功复用：天问按内容 MD5 去重，云端已有同一份内容，
  // 本地记录绑定那份已存在的文档即可（列表据此显示「已解析」）。
  if (resp.status === 409) {
    return resolveDuplicateUpload(resp, fileName);
  }

  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    return {
      success: false,
      message: `天问上传失败: HTTP ${resp.status} ${text}`,
    };
  }

  const data = (await resp.json().catch(() => ({}))) as {
    success?: boolean;
    code?: string;
    data?: { id?: string; title?: string; knowledge_id?: string; knowledge?: { id?: string } };
  };

  // 后端也可能用 200 + code=duplicate_file 表达同一件事（见 handleDuplicateKnowledgeError）。
  if (data.code === 'duplicate_file') {
    const documentId = readUploadedDocumentId(data.data);
    if (!documentId) {
      console.warn('[Tianwen] duplicate file response carried no document id:', JSON.stringify(data));
      return { success: false, message: `重复文件但未返回文档信息: ${fileName}` };
    }
    return { success: true, duplicate: true, documentId, message: `文件已存在（重复复用）: ${fileName}` };
  }

  return {
    success: true,
    documentId: data.data?.id ?? data.data?.knowledge_id ?? data.data?.knowledge?.id,
    message: `已入库: ${fileName}`,
  };
}

/** 天问 409 的 data 是"已存在的那条 knowledge"，id 字段名以实际返回为准，这里逐级兜底。 */
function readUploadedDocumentId(data: unknown): string | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const record = data as { id?: unknown; knowledge_id?: unknown; knowledge?: { id?: unknown } };
  for (const candidate of [record.id, record.knowledge_id, record.knowledge?.id]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate;
  }
  return undefined;
}

async function resolveDuplicateUpload(resp: Response, fileName: string): Promise<TianwenUploadResult> {
  const body = (await resp.json().catch(() => ({}))) as { code?: string; data?: unknown };
  const documentId = readUploadedDocumentId(body.data);
  if (!documentId) {
    // 宁可当作失败可重试，也不要出现"上传成功但本地永远显示未解析"的幽灵态：
    // 没有云端文档 id，列表就无法与云端那份配对。
    console.warn('[Tianwen] duplicate file (409) response carried no document id:', JSON.stringify(body));
    return { success: false, message: `重复文件但未返回文档信息: ${fileName}` };
  }
  return { success: true, duplicate: true, documentId, message: `文件已存在（重复复用）: ${fileName}` };
}

// ---------------------------------------------------------------------------
// 知识库管理
// ---------------------------------------------------------------------------

/**
 * 删除天问文档（DELETE /knowledge/:id）。
 *
 * 天问会级联清理该文档的切片、向量索引与 wiki 来源引用。
 * 用于覆盖重传：上传新内容成功后删除云端旧版本。
 */
export async function deleteKbDocument(
  config: TianwenConfig,
  documentId: string,
): Promise<TianwenDeleteResult> {
  const baseUrl = resolveBaseUrl(config);
  const resp = await tianwenFetch(
    `${baseUrl}/knowledge/${documentId}`,
    {
      method: 'DELETE',
      headers: { 'X-API-Key': config.apiKey },
    },
    DELETE_TIMEOUT_MS,
  );
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    return { success: false, message: `删除天问文档失败: HTTP ${resp.status} ${text}`.trim() };
  }
  return { success: true };
}

/**
 * 列出天问知识库（GET /knowledge-bases）。
 */
export async function listKnowledgeBases(
  config: TianwenConfig,
): Promise<{ id: string; name: string; type?: string }[]> {
  const baseUrl = resolveBaseUrl(config);
  const resp = await tianwenFetch(`${baseUrl}/knowledge-bases`, {
    method: 'GET',
    headers: authHeaders(config),
  });

  if (!resp.ok) {
    throw new Error(`列出知识库失败: HTTP ${resp.status}`);
  }

  const data = (await resp.json()) as {
    data?: { id: string; name: string; type?: string }[];
  };
  return data.data ?? [];
}

/**
 * 创建个人知识库（POST /knowledge-bases）。
 *
 * 用于绑定流程中自动创建用户的第一个知识库并回填 kbId。
 */
export async function createKnowledgeBase(
  config: TianwenConfig,
  name: string,
): Promise<{ id: string; name: string }> {
  const baseUrl = resolveBaseUrl(config);
  const [modelsResponse, storageResponse] = await Promise.all([
    tianwenFetch(`${baseUrl}/models`, {
      method: 'GET',
      headers: authHeaders(config),
    }),
    tianwenFetch(`${baseUrl}/tenants/kv/storage-engine-config`, {
      method: 'GET',
      headers: authHeaders(config),
    }),
  ]);

  if (!modelsResponse.ok) {
    throw new Error(`读取天问模型配置失败: HTTP ${modelsResponse.status}`);
  }

  const modelsBody = (await modelsResponse.json()) as {
    data?: TianwenModelSummary[];
  };
  const models = modelsBody.data ?? [];
  const selectModel = (type: TianwenModelSummary['type']): TianwenModelSummary | undefined => {
    const activeModels = models.filter((model) => model.type === type && model.status === 'active');
    return activeModels.find((model) => model.is_default) ?? activeModels[0];
  };
  const embeddingModelId = config.embeddingModelId || selectModel('Embedding')?.id;
  const knowledgeQaModelId = selectModel('KnowledgeQA')?.id;
  const vlmModelId = selectModel('VLLM')?.id;

  if (!embeddingModelId) {
    throw new Error('天问尚未配置可用的 Embedding 模型，请管理员先在天问模型管理中完成配置');
  }
  if (!knowledgeQaModelId) {
    throw new Error('天问尚未配置可用的 KnowledgeQA 模型，请管理员先在天问模型管理中完成配置');
  }

  let storageProvider = config.storageProvider || 'minio';
  if (storageResponse.ok) {
    const storageBody = (await storageResponse.json().catch(() => ({}))) as {
      data?: { default_provider?: string };
    };
    storageProvider = storageBody.data?.default_provider || storageProvider;
  }

  const body = {
    name,
    type: 'document',
    chunking_config: {
      chunk_size: 512,
      chunk_overlap: 80,
      separators: ['\n\n', '\n', '。', '！', '？', ';', '；'],
      parser_engine_rules: [
        {
          file_types: ['md', 'markdown', 'txt', 'csv', 'json'],
          engine: 'simple',
        },
        {
          file_types: ['pdf', 'doc', 'docx', 'xls', 'xlsx'],
          engine: 'builtin',
        },
        {
          file_types: ['ppt', 'pptx'],
          engine: 'mineru',
        },
      ],
      enable_parent_child: true,
      parent_chunk_size: 4096,
      child_chunk_size: 384,
      strategy: 'auto',
      token_limit: 0,
      languages: [] as string[],
    },
    embedding_model_id: embeddingModelId,
    summary_model_id: knowledgeQaModelId,
    storage_provider_config: { provider: storageProvider },
    storage_config: { provider: storageProvider },
    // VLLM only participates in image understanding. A tenant without VLLM
    // must still be able to ingest and retrieve ordinary documents.
    vlm_config: { enabled: Boolean(vlmModelId), model_id: vlmModelId || '' },
    asr_config: { enabled: false, model_id: '', language: '' },
    question_generation_config: { enabled: true, question_count: 3 },
    wiki_config: {
      synthesis_model_id: knowledgeQaModelId,
      max_pages_per_ingest: 0,
      extraction_granularity: 'standard',
    },
    indexing_strategy: {
      vector_enabled: true,
      keyword_enabled: true,
      wiki_enabled: true,
      graph_enabled: false,
      pdf_drawing_enabled: false,
    },
  };

  const resp = await tianwenFetch(`${baseUrl}/knowledge-bases`, {
    method: 'POST',
    headers: authHeaders(config),
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error(`创建知识库失败: HTTP ${resp.status} ${text}`);
  }

  const data = (await resp.json()) as {
    data?: { id: string; name: string };
  };
  if (!data.data?.id) {
    throw new Error('创建知识库失败: 响应缺少 id');
  }
  return data.data;
}

async function ensureKnowledgeBaseVlm(
  config: TianwenConfig,
  kbId: string,
  currentVlmConfig?: TianwenKbVlmConfig,
): Promise<void> {
  const baseUrl = resolveBaseUrl(config);
  let vlmConfig = currentVlmConfig;

  if (!vlmConfig) {
    const kbResponse = await tianwenFetch(`${baseUrl}/knowledge-bases/${kbId}`, {
      method: 'GET',
      headers: authHeaders(config),
    });
    if (!kbResponse.ok) {
      throw new Error(`读取天问知识库配置失败: HTTP ${kbResponse.status}`);
    }
    const kbBody = (await kbResponse.json()) as {
      data?: { vlm_config?: TianwenKbVlmConfig };
    };
    vlmConfig = kbBody.data?.vlm_config;
  }

  if (vlmConfig?.enabled && vlmConfig.model_id) {
    return;
  }

  const modelsResponse = await tianwenFetch(`${baseUrl}/models`, {
    method: 'GET',
    headers: authHeaders(config),
  });
  if (!modelsResponse.ok) {
    console.warn(`[Tianwen] Unable to inspect VLLM models: HTTP ${modelsResponse.status}`);
    return;
  }
  const modelsBody = (await modelsResponse.json()) as { data?: TianwenModelSummary[] };
  const activeVllmModels = (modelsBody.data ?? []).filter(
    (model) => model.type === 'VLLM' && model.status === 'active',
  );
  const vlmModel = activeVllmModels.find((model) => model.is_default) ?? activeVllmModels[0];
  if (!vlmModel) {
    console.warn('[Tianwen] No active VLLM model; continuing with document-only knowledge base');
    return;
  }

  const updateResponse = await tianwenFetch(
    `${baseUrl}/initialization/config/${kbId}/vlm`,
    {
      method: 'PUT',
      headers: authHeaders(config),
      body: JSON.stringify({ model_id: vlmModel.id }),
    },
  );
  if (!updateResponse.ok) {
    const text = await updateResponse.text().catch(() => '');
    console.warn(
      `[Tianwen] Unable to enable VLLM for knowledge base: HTTP ${updateResponse.status} ${text}`.trim(),
    );
  }
}

/**
 * 确保当前天问租户有一个 NextWork 专用知识库（没有就创建），返回 kbId。
 *
 * 绑定流程的最后一步：拿到 API key 后调此函数，自动建库并回填 kbId。
 * 已保存的 kbId 只有在仍指向同名专用库时才复用，避免旧版本继续把
 * NextWork 文档上传到“我的知识库”或其他天问知识库。
 */
export async function ensureNextWorkKb(
  config: TianwenConfig,
): Promise<string> {
  // 如果已配置 kbId，先验证它是否仍指向 NextWork 专用知识库。
  if (config.kbId) {
    try {
      const baseUrl = resolveBaseUrl(config);
      const resp = await tianwenFetch(
        `${baseUrl}/knowledge-bases/${config.kbId}`,
        {
          method: 'GET',
          headers: authHeaders(config),
        },
      );
      if (resp.ok) {
        const body = (await resp.json().catch(() => ({}))) as {
          data?: { name?: string; vlm_config?: TianwenKbVlmConfig };
        };
        if (body.data?.name === PRODUCT_KNOWLEDGE_BASE.Current || body.data?.name === PRODUCT_KNOWLEDGE_BASE.Legacy) {
          await ensureKnowledgeBaseVlm(config, config.kbId, body.data.vlm_config);
          return config.kbId;
        }
      }
    } catch {
      // kbId 无效或不可读，继续按固定名称查找/创建。
    }
  }

  // 当前天问环境/租户中有同名专用库就复用，确保始终只有一个上传目标。
  const kbs = await listKnowledgeBases(config);
  const existing = kbs.find(
    (kb) => kb.name === PRODUCT_KNOWLEDGE_BASE.Current || kb.name === PRODUCT_KNOWLEDGE_BASE.Legacy,
  );
  if (existing) {
    await ensureKnowledgeBaseVlm(config, existing.id);
    return existing.id;
  }

  const created = await createKnowledgeBase(config, PRODUCT_KNOWLEDGE_BASE.Current);
  return created.id;
}

// ---------------------------------------------------------------------------
// 能力四：知识库浏览（资料库「知识库」tab）
// ---------------------------------------------------------------------------

/** 天问统一响应包装（success/data/...）。 */
interface TianwenEnvelope<T> {
  success?: boolean;
  message?: string;
  data?: T;
}

/** 统一的 GET JSON 请求（能力四内部复用）。 */
async function getJson<T>(
  config: TianwenConfig,
  url: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  const resp = await tianwenFetch(url, {
    method: 'GET',
    headers: authHeaders(config),
  }, timeoutMs);
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error(`天问请求失败: HTTP ${resp.status} ${text}`.trim());
  }
  return (await resp.json()) as T;
}

/** 拼接 query string（跳过空值）。 */
function buildQuery(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') {
      search.set(key, String(value));
    }
  }
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

/**
 * 知识库详情（GET /knowledge-bases/:id）。
 *
 * 渲染层用 indexing_strategy.wiki_enabled 决定 Wiki/图谱子 tab 是否展示。
 */
export async function getKbDetail(
  config: TianwenConfig,
  kbId: string,
): Promise<TianwenKbDetail | null> {
  const baseUrl = resolveBaseUrl(config);
  const data = await getJson<TianwenEnvelope<TianwenKbDetail>>(
    config,
    `${baseUrl}/knowledge-bases/${kbId}`,
  );
  return data.data ?? null;
}

/**
 * 列出知识库文档（GET /knowledge-bases/:id/knowledge，分页 + 筛选）。
 */
export async function listKbDocuments(
  config: TianwenConfig,
  request: TianwenKbDocumentsRequest,
): Promise<TianwenKbDocumentsResponse> {
  const baseUrl = resolveBaseUrl(config);
  const qs = buildQuery({
    page: request.page,
    page_size: request.pageSize,
    keyword: request.keyword,
    file_type: request.fileType,
    parse_status: request.parseStatus,
    source: request.source,
    tag_id: request.tagId,
    start_time: request.startDate,
    end_time: request.endDate,
  });
  const data = await getJson<TianwenEnvelope<TianwenKbDocument[]> & {
    total?: number;
    page?: number;
    page_size?: number;
  }>(
    config,
    `${baseUrl}/knowledge-bases/${request.knowledgeBaseId}/knowledge${qs}`,
  );
  return {
    success: data.success !== false,
    data: data.data ?? [],
    total: data.total ?? 0,
    page: data.page,
    page_size: data.page_size,
  };
}

/**
 * 文档详情（GET /knowledge/:id）。
 */
export async function getKbDocument(
  config: TianwenConfig,
  documentId: string,
): Promise<TianwenKbDocument | null> {
  const baseUrl = resolveBaseUrl(config);
  const data = await getJson<TianwenEnvelope<TianwenKbDocument>>(
    config,
    `${baseUrl}/knowledge/${documentId}`,
  );
  return data.data ?? null;
}

/**
 * 文档切片列表（GET /chunks/:knowledge_id?page=&page_size=）。
 */
export async function listKbDocumentChunks(
  config: TianwenConfig,
  documentId: string,
  page = 1,
  pageSize = 25,
): Promise<TianwenKbChunksResponse> {
  const baseUrl = resolveBaseUrl(config);
  const qs = buildQuery({ page, page_size: pageSize });
  const data = await getJson<TianwenEnvelope<TianwenKbChunk[]> & {
    total?: number;
    page?: number;
    page_size?: number;
  }>(
    config,
    `${baseUrl}/chunks/${documentId}${qs}`,
  );
  return {
    success: data.success !== false,
    data: data.data ?? [],
    total: data.total ?? 0,
    page: data.page,
    page_size: data.page_size,
  };
}

/**
 * 知识库标签列表（GET /knowledge-bases/:id/tags）。
 */
export async function listKbTags(
  config: TianwenConfig,
  kbId: string,
): Promise<TianwenKbTag[]> {
  const baseUrl = resolveBaseUrl(config);
  const data = await getJson<TianwenEnvelope<TianwenKbTag[]>>(
    config,
    `${baseUrl}/knowledge-bases/${kbId}/tags`,
  );
  return data.data ?? [];
}

/**
 * 临时下载目录：历史行为，内部调用方（预览、知识审计收编）与兜底沿用。
 */
const TIANWEN_TEMP_DOWNLOAD_DIR = path.join(os.tmpdir(), `${ProductBrand.Slug}-tianwen-downloads`);

/**
 * 解析落盘目录。
 *
 * 优先用户可见的「NextWork 下载目录」（preferredDir，即系统下载目录）；未提供或
 * 不可写时回退到临时目录，保持旧行为兼容。返回值里的 userVisible 用来决定是否对
 * 同名文件去重——内部临时目录保持覆盖语义不变。
 */
function resolveDownloadDir(preferredDir?: string): { dir: string; userVisible: boolean } {
  const trimmed = preferredDir?.trim();
  if (trimmed) {
    try {
      fs.mkdirSync(trimmed, { recursive: true });
      return { dir: trimmed, userVisible: true };
    } catch {
      // 用户可见目录不可写（权限/路径失效等）：回退到临时目录。
    }
  }
  fs.mkdirSync(TIANWEN_TEMP_DOWNLOAD_DIR, { recursive: true });
  return { dir: TIANWEN_TEMP_DOWNLOAD_DIR, userVisible: false };
}

/**
 * 生成不覆盖既有文件的落盘路径：`report.pdf` → `report (1).pdf`。
 * 只用于用户可见目录，避免静默覆盖用户的同名文件。
 */
function uniqueDownloadPath(dir: string, safeName: string): string {
  const ext = path.extname(safeName);
  const base = ext ? safeName.slice(0, -ext.length) : safeName;
  let candidate = path.join(dir, safeName);
  for (let index = 1; fs.existsSync(candidate); index += 1) {
    candidate = path.join(dir, `${base} (${index})${ext}`);
  }
  return candidate;
}

/**
 * 下载知识库文件（GET /knowledge/:id/download，blob 落盘）。
 *
 * `options.targetDir` 传用户可见的 NextWork 下载目录（系统下载目录）时落盘到该目录，
 * 并对同名文件去重；未传时沿用历史临时目录行为（内部调用方使用）。
 *
 * @returns 下载后的本地文件绝对路径
 */
export async function downloadKbDocument(
  config: TianwenConfig,
  documentId: string,
  fileName?: string,
  options?: { targetDir?: string },
): Promise<TianwenDownloadResult> {
  const baseUrl = resolveBaseUrl(config);
  const resp = await tianwenFetch(
    `${baseUrl}/knowledge/${documentId}/download`,
    {
      method: 'GET',
      headers: { 'X-API-Key': config.apiKey },
    },
    120_000,
  );
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    return { success: false, message: `下载失败: HTTP ${resp.status} ${text}`.trim() };
  }

  const buffer = Buffer.from(await resp.arrayBuffer());

  // 从 Content-Disposition 或入参推断文件名
  let resolvedName = fileName?.trim();
  if (!resolvedName) {
    const disposition = resp.headers.get('content-disposition') ?? '';
    const match = /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(disposition);
    resolvedName = match ? decodeURIComponent(match[1]) : `tianwen-${documentId}`;
  }
  // 清理文件名中的非法字符
  const safeName = resolvedName.replace(/[\\/:*?"<>|]/g, '_');

  const { dir: downloadDir, userVisible } = resolveDownloadDir(options?.targetDir);
  const filePath = userVisible
    ? uniqueDownloadPath(downloadDir, safeName)
    : path.join(downloadDir, safeName);
  fs.writeFileSync(filePath, buffer);
  return { success: true, filePath };
}

/** 文档预览结果：文本类返回 text，二进制类返回落盘路径。 */
export interface TianwenPreviewResult {
  success: boolean;
  message?: string;
  /** 文件名（来自 Content-Disposition）。 */
  fileName?: string;
  /** MIME 类型。 */
  mimeType?: string;
  /** 文本内容（md/txt/html/csv 等文本类文件）。 */
  text?: string;
  /** 非文本文件的本地落盘路径。 */
  filePath?: string;
}

/** 天问预览接口返回的文本类 MIME。 */
const TEXT_PREVIEW_MIME_PREFIXES = ['text/', 'application/json', 'application/xml'];

/**
 * 预览知识库文件（GET /knowledge/:id/preview，Content-Disposition: inline）。
 *
 * 文本类文件（md/txt/html/csv/json…）直接返回文本，供渲染层 Markdown 渲染；
 * 其余类型（pdf/docx…）落盘后返回本地路径。
 */
export async function previewKbDocument(
  config: TianwenConfig,
  documentId: string,
): Promise<TianwenPreviewResult> {
  const baseUrl = resolveBaseUrl(config);
  const resp = await tianwenFetch(
    `${baseUrl}/knowledge/${documentId}/preview`,
    {
      method: 'GET',
      headers: { 'X-API-Key': config.apiKey },
    },
    120_000,
  );
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    return { success: false, message: `预览失败: HTTP ${resp.status} ${text}`.trim() };
  }

  // 从 Content-Disposition 提取文件名（inline; filename="xxx.md"）
  const disposition = resp.headers.get('content-disposition') ?? '';
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(disposition);
  const fileName = match ? decodeURIComponent(match[1]) : '';
  const mimeType = (resp.headers.get('content-type') ?? '').split(';')[0].trim();
  const ext = path.extname(fileName || '').toLowerCase();

  const isText = TEXT_PREVIEW_MIME_PREFIXES.some((prefix) => mimeType.startsWith(prefix))
    || ['.md', '.markdown', '.txt', '.html', '.htm', '.csv', '.json', '.xml'].includes(ext);

  if (isText) {
    const text = await resp.text();
    return { success: true, fileName, mimeType, text };
  }

  // 非文本：落盘复用临时下载目录（仅用于应用内预览，不落到用户下载目录）
  const buffer = Buffer.from(await resp.arrayBuffer());
  const safeName = (fileName || `tianwen-${documentId}`).replace(/[\\/:*?"<>|]/g, '_');
  const { dir: downloadDir } = resolveDownloadDir();
  const filePath = path.join(downloadDir, safeName);
  fs.writeFileSync(filePath, buffer);
  return { success: true, fileName, mimeType, filePath };
}

// ---------------------------------------------------------------------------
// 能力四：Wiki 与知识图谱
// ---------------------------------------------------------------------------

/** Wiki API 前缀（注意：天问这里是不带连字符的 knowledgebase）。 */
function wikiBase(config: TianwenConfig, kbId: string): string {
  return `${resolveBaseUrl(config)}/knowledgebase/${kbId}/wiki`;
}

/**
 * Wiki 结构化索引（GET /knowledgebase/:kbId/wiki/index）。
 *
 * options.types 限定分组类型（逗号分隔传后端）；options.limit 限制每组条数；
 * options.cursor 续传。传 types=['__intro_only__'] 可廉价探测 intro。
 * 注意：天问 wiki 系列接口不做 envelope 包装，直接返回对象本身。
 */
export async function getKbWikiIndex(
  config: TianwenConfig,
  kbId: string,
  options?: { types?: string[]; limit?: number; cursor?: string },
): Promise<TianwenWikiIndex | null> {
  const qs = buildQuery({
    types: options?.types?.length ? options.types.join(',') : undefined,
    limit: options?.limit,
    cursor: options?.cursor,
  });
  const data = await getJson<TianwenWikiIndex>(
    config,
    `${wikiBase(config, kbId)}/index${qs}`,
  );
  return data ?? null;
}

/**
 * Wiki 页面分页列表（GET /knowledgebase/:kbId/wiki/pages?page_type=&page=&page_size=&query=）。
 *
 * 天问 sidebar 的数据源：按 page_type 分页拉取，返回 { pages, total, ... }（无 envelope）。
 */
export async function listKbWikiPages(
  config: TianwenConfig,
  request: TianwenWikiPageListRequest,
): Promise<TianwenWikiPageListResponse> {
  const qs = buildQuery({
    page_type: request.pageType || undefined,
    page: request.page,
    page_size: request.pageSize,
    query: request.query || undefined,
  });
  const data = await getJson<TianwenWikiPageListResponse>(
    config,
    `${wikiBase(config, request.knowledgeBaseId)}/pages${qs}`,
  );
  return data ?? { pages: [], total: 0 };
}

/**
 * Wiki 操作日志（GET /knowledgebase/:kbId/wiki/log?cursor=&limit=）。
 *
 * 返回 { entries, next_cursor }（无 envelope）；next_cursor 为空表示已到末尾。
 */
export async function getKbWikiLog(
  config: TianwenConfig,
  request: TianwenWikiLogRequest,
): Promise<TianwenWikiLogResponse> {
  const qs = buildQuery({
    cursor: request.cursor || undefined,
    limit: request.limit,
  });
  const data = await getJson<TianwenWikiLogResponse>(
    config,
    `${wikiBase(config, request.knowledgeBaseId)}/log${qs}`,
  );
  return data ?? { entries: [] };
}

/**
 * Wiki 单页详情（GET /knowledgebase/:kbId/wiki/pages/:slug）。
 */
export async function getKbWikiPage(
  config: TianwenConfig,
  kbId: string,
  slug: string,
): Promise<TianwenWikiPage | null> {
  const data = await getJson<TianwenWikiPage>(
    config,
    `${wikiBase(config, kbId)}/pages/${encodeURIComponent(slug)}`,
  );
  return data ?? null;
}

/**
 * Wiki 页面搜索（GET /knowledgebase/:kbId/wiki/search?q=）。
 *
 * 天问返回 { pages: [...] } 包装。
 */
export async function searchKbWiki(
  config: TianwenConfig,
  kbId: string,
  query: string,
): Promise<TianwenWikiPage[]> {
  const qs = buildQuery({ q: query });
  const data = await getJson<{ pages?: TianwenWikiPage[] }>(
    config,
    `${wikiBase(config, kbId)}/search${qs}`,
  );
  return data?.pages ?? [];
}

/**
 * Wiki 统计（GET /knowledgebase/:kbId/wiki/stats）。
 */
export async function getKbWikiStats(
  config: TianwenConfig,
  kbId: string,
): Promise<TianwenWikiStats | null> {
  const data = await getJson<TianwenWikiStats>(
    config,
    `${wikiBase(config, kbId)}/stats`,
  );
  return data ?? null;
}

/**
 * Wiki 链接关系图谱（GET /knowledgebase/:kbId/wiki/graph）。
 *
 * mode=overview 拉全图（默认 limit 500）；mode=ego 以 center 为中心展开 depth 层邻域。
 */
export async function getKbWikiGraph(
  config: TianwenConfig,
  request: TianwenWikiGraphRequest,
): Promise<TianwenWikiGraphData> {
  const qs = buildQuery({
    mode: request.mode ?? 'overview',
    center: request.center,
    depth: request.depth,
    limit: request.limit ?? 500,
  });
  const data = await getJson<TianwenWikiGraphData>(
    config,
    `${wikiBase(config, request.knowledgeBaseId)}/graph${qs}`,
  );
  return data ?? { nodes: [], edges: [] };
}
