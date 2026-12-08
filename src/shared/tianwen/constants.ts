/**
 * 天问知识库集成 — 共享常量、类型与 IPC 通道定义。
 *
 * 此文件同时被主进程（src/main）和渲染进程（src/renderer）引用，
 * 类似 src/shared/mcp/constants.ts 的定位。
 */

import { ProductBrand } from '../branding/product';

// ---------------------------------------------------------------------------
// API 基址
// ---------------------------------------------------------------------------

/** 天问生产环境 REST API 默认基址（可由运维环境变量覆盖）。 */
export const TIANWEN_DEFAULT_BASE_URL = 'https://ai-kb.maas.com.cn/api/v1';

/** NextWork development builds use the Tianwen development service. */
export const TIANWEN_DEV_BASE_URL = 'https://ai-kb-dev.maas.com.cn/api/v1';

/** NextWork test packages use the Tianwen pre-release service. */
export const TIANWEN_PRE_BASE_URL = 'https://ai-kb-pre.maas.com.cn/api/v1';

/** 产品专用知识库名称；Legacy 仅用于兼容品牌迁移前创建的知识库。 */
export const PRODUCT_KNOWLEDGE_BASE_NAME = {
  Current: `${ProductBrand.Name}知识库`,
  Legacy: `${ProductBrand.LegacyName}知识库`,
} as const;

/** 将远端遗留名称映射成当前品牌名称，避免旧库名继续出现在界面中。 */
export const getProductKnowledgeBaseDisplayName = (name: string): string =>
  name === PRODUCT_KNOWLEDGE_BASE_NAME.Legacy ? PRODUCT_KNOWLEDGE_BASE_NAME.Current : name;

/** Document formats that NextWork automatically sends to Tianwen for parsing. */
export const TIANWEN_AUTO_UPLOAD_EXTENSIONS = [
  'md',
  'markdown',
  'txt',
  'csv',
  'json',
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
] as const;

// ---------------------------------------------------------------------------
// IPC 通道
// ---------------------------------------------------------------------------

/**
 * 天问 IPC 通道枚举。
 *
 * 渲染进程通过 window.electron.tianwen.* 调用，主进程在
 * src/main/ipcHandlers/tianwen/handlers.ts 注册对应的 ipcMain.handle。
 */
export const TianwenIpc = {
  // —— 配置 ——
  /** 读取 tianwen_config（apiKey/kbId/autoUpload 等）。 */
  GetConfig: 'tianwen:getConfig',
  /** 写入完整 tianwen_config（绑定流程结束时调用）。 */
  Configure: 'tianwen:configure',
  /** 校验 API key、确保个人知识库存在，并原子完成绑定配置。 */
  CompleteBinding: 'tianwen:completeBinding',
  /** 清除天问配置（解绑）。 */
  ClearConfig: 'tianwen:clearConfig',

  // —— 认证（能力一）——
  /** 探测天问部署模式（GET /auth/config）。 */
  CheckAuthConfig: 'tianwen:checkAuthConfig',
  /** 使用当前 NextWork 登录令牌一键连接，并自动初始化账号和知识库。 */
  Connect: 'tianwen:connect',
  /** 发送短信验证码（POST /auth/send-sms-code）。 */
  SendSmsCode: 'tianwen:sendSmsCode',
  /** 手机号 + 验证码登录（POST /auth/phone-login）。 */
  PhoneLogin: 'tianwen:phoneLogin',
  /** 多企业两阶段登录确认（POST /auth/phone-login-confirm）。 */
  PhoneLoginConfirm: 'tianwen:phoneLoginConfirm',
  /** 列出用户的 tenant（GET /tenants）。 */
  GetTenants: 'tianwen:getTenants',
  /** 切换 active tenant（POST /auth/switch-tenant）。 */
  SwitchTenant: 'tianwen:switchTenant',
  /** 重置/获取 tenant API key（POST /tenants/:id/api-key）。 */
  ResetApiKey: 'tianwen:resetApiKey',
  /** 查询绑定状态（是否已绑定、是否私有部署）。 */
  GetBindStatus: 'tianwen:getBindStatus',

  // —— 知识库操作（能力二 + 三）——
  /** 列出知识库（GET /knowledge-bases）。 */
  ListKnowledgeBases: 'tianwen:listKnowledgeBases',
  /** 创建个人知识库（POST /knowledge-bases）。 */
  CreateKnowledgeBase: 'tianwen:createKnowledgeBase',
  /** 上传文档到知识库（POST /knowledge-bases/:id/knowledge/file）。 */
  UploadFile: 'tianwen:uploadFile',
  /** 弹出系统文件多选对话框（知识库「新增文档→上传文档」），返回选中的文件路径数组。 */
  SelectKbUploadFiles: 'tianwen:selectKbUploadFiles',
  /** 弹出系统文件夹选择对话框并递归收集可上传文件（跳过隐藏文件/node_modules），返回文件路径数组。 */
  SelectKbUploadFolder: 'tianwen:selectKbUploadFolder',
  /** 语义检索（POST /knowledge-search）。 */
  Search: 'tianwen:search',
  /** 构建天问文档的查看链接。 */
  BuildDocumentLink: 'tianwen:buildDocumentLink',

  // —— 知识库浏览（能力四：资料库「知识库」tab）——
  /** 知识库详情（GET /knowledge-bases/:id，含 wiki_enabled 判断）。 */
  GetKbDetail: 'tianwen:getKbDetail',
  /** 列出知识库文档（GET /knowledge-bases/:id/knowledge，分页+筛选）。 */
  ListKbDocuments: 'tianwen:listKbDocuments',
  /** 文档详情（GET /knowledge/:id）。 */
  GetKbDocument: 'tianwen:getKbDocument',
  /** 文档切片列表（GET /chunks/:knowledge_id，分页）。 */
  ListKbDocumentChunks: 'tianwen:listKbDocumentChunks',
  /** 知识库标签列表（GET /knowledge-bases/:id/tags）。 */
  ListKbTags: 'tianwen:listKbTags',
  /** 下载知识库文件到本地临时目录（GET /knowledge/:id/download）。 */
  DownloadKbDocument: 'tianwen:downloadKbDocument',
  /** 删除知识库文档及其解析结果（DELETE /knowledge/:id，级联清理切片与向量）。 */
  DeleteKbDocument: 'tianwen:deleteKbDocument',
  /** 预览知识库文件（GET /knowledge/:id/preview，文本类返回 text，其余落盘）。 */
  PreviewKbDocument: 'tianwen:previewKbDocument',
  /** Wiki 结构化索引（GET /knowledgebase/:kbId/wiki/index，支持 types/limit/cursor）。 */
  GetKbWikiIndex: 'tianwen:getKbWikiIndex',
  /** Wiki 页面分页列表（GET /knowledgebase/:kbId/wiki/pages?page_type=&page=）。 */
  GetKbWikiPageList: 'tianwen:getKbWikiPageList',
  /** Wiki 单页详情（GET /knowledgebase/:kbId/wiki/pages/:slug）。 */
  GetKbWikiPage: 'tianwen:getKbWikiPage',
  /** Wiki 页面搜索（GET /knowledgebase/:kbId/wiki/search?q=）。 */
  SearchKbWiki: 'tianwen:searchKbWiki',
  /** Wiki 统计（GET /knowledgebase/:kbId/wiki/stats）。 */
  GetKbWikiStats: 'tianwen:getKbWikiStats',
  /** Wiki 操作日志（GET /knowledgebase/:kbId/wiki/log）。 */
  GetKbWikiLog: 'tianwen:getKbWikiLog',
  /** Wiki 链接关系图谱（GET /knowledgebase/:kbId/wiki/graph）。 */
  GetKbWikiGraph: 'tianwen:getKbWikiGraph',
} as const;
export type TianwenIpc = (typeof TianwenIpc)[keyof typeof TianwenIpc];

// ---------------------------------------------------------------------------
// 配置类型（持久化到 sqlite kv 的 tianwen_config 键）
// ---------------------------------------------------------------------------

/**
 * 天问集成配置，序列化为 JSON 存入 sqlite kv 表（key = 'tianwen_config'）。
 */
export interface TianwenConfig {
  /** 天问 tenant API key（sk-xxx），X-API-Key 认证用。 */
  apiKey: string;
  /** 个人知识库 ID（首次自动创建后回填）。 */
  kbId?: string;
  /** 天问 REST API 基址，默认 TIANWEN_DEFAULT_BASE_URL。 */
  baseUrl?: string;
  /** 存储引擎（默认 oss），创建知识库时传给天问。 */
  storageProvider?: string;
  /** 向量化模型 ID，创建知识库时传给天问。 */
  embeddingModelId?: string;
  /**
   * 「聊天文档自动加入知识库」：聊天中选择的文件、AI 产生/修改的文件是否自动提交
   * 入云前本地审计（默认 true）。关闭后这些文件不再自动收集，用户仍可在知识库页面
   * 手动「添加文档」。
   */
  autoUpload?: boolean;
  /**
   * 「自动冲突检查」：入库前是否跑冲突检查（比较阶段，默认 false）。
   * 关闭时跳过比较、不写任何冲突关系，文档直接放行入本地知识库。
   */
  autoConflictCheck?: boolean;
  /** 天问用户 ID（绑定后记录）。 */
  tianwenUserId?: string;
  /** 天问 tenant ID。 */
  tianwenTenantId?: string;
  /** 天问 tenant 名称（用于 UI 展示）。 */
  tianwenTenantName?: string;
  /** 绑定时间（ISO 8601）。 */
  boundAt?: string;
  /** 天问部署模式（探测结果缓存）。 */
  privateDeploy?: boolean;
}

/** tianwen_config 为空 / 未绑定时的判断辅助。 */
export function isTianwenConfigured(config: TianwenConfig | undefined | null): config is TianwenConfig {
  return !!config && !!config.apiKey;
}

// ---------------------------------------------------------------------------
// 天问 API 响应类型（认证流程用）
// ---------------------------------------------------------------------------

/** 天问用户精简信息（多企业登录时返回）。 */
export interface TianwenEnterpriseSimple {
  /** 天问当前接口字段。 */
  deptId: number;
  enterpriseName: string;
  /** 兼容旧部署返回的 snake_case 字段。 */
  dept_id?: number;
  dept_name?: string;
  userId?: number;
  role?: string;
  nickname?: string;
}

/** 天问用户。 */
export interface TianwenUser {
  id: string;
  phone: string;
  name?: string;
  avatar?: string;
}

/** 天问 tenant。 */
export interface TianwenTenant {
  id: number | string;
  name: string;
  role?: string;
  is_home?: boolean;
}

/** 天问 Membership（LoginResponse.memberships 的元素类型）。 */
export interface TianwenMembership {
  tenant: TianwenTenant;
  role: string;
}

/** POST /auth/phone-login 的响应（LoginResponse）。 */
export interface TianwenLoginResponse {
  success: boolean;
  message?: string;
  user?: TianwenUser;
  active_tenant?: TianwenTenant;
  memberships?: TianwenMembership[];
  /** JWT — 在 body.token，不在 header。 */
  token?: string;
  refresh_token?: string;
  // 多企业两阶段登录字段
  nextAction?: string;
  preLoginToken?: string;
  enterprises?: TianwenEnterpriseSimple[];
}

/** POST /tenants/:id/api-key 的响应。 */
export interface TianwenResetApiKeyResponse {
  success: boolean;
  data?: {
    api_key: string;
  };
}

/** POST /auth/nextwork-connect 的可信身份连接结果。 */
export interface TianwenConnectResult {
  userId: string;
  tenantId: string;
  tenantName: string;
  apiKey: string;
  createdUser: boolean;
  createdTenant: boolean;
}

/** POST /knowledge-search 的请求体。 */
export interface TianwenSearchRequest {
  query: string;
  knowledge_base_id?: string;
  /**
   * 天问当前接口尚不消费 top_k；保留该字段用于兼容旧部署，
   * NextWork 会在收到候选结果后执行最终截断。
   */
  top_k?: number;
}

/** 允许触发天问知识库检索的场景。 */
export const TianwenSearchTriggerReason = {
  VisualFact: 'visual_fact',
  CrossDocumentSynthesis: 'cross_document_synthesis',
  CrossDocumentRelation: 'cross_document_relation',
  ConflictResolution: 'conflict_resolution',
} as const;
export type TianwenSearchTriggerReason =
  (typeof TianwenSearchTriggerReason)[keyof typeof TianwenSearchTriggerReason];

/** 用户问题所询问的时间范围，用于本地文件与知识库冲突裁决。 */
export const TianwenQuestionScope = {
  Current: 'current',
  History: 'history',
  Unknown: 'unknown',
} as const;
export type TianwenQuestionScope =
  (typeof TianwenQuestionScope)[keyof typeof TianwenQuestionScope];

/** 单条检索切片。 */
export interface TianwenSearchChunk {
  id?: string;
  content: string;
  score?: number;
  /** 兼容旧版 NextWork/天问适配层字段。 */
  document_title?: string;
  document_id?: string;
  /** 天问当前 /knowledge-search 接口字段。 */
  knowledge_title?: string;
  knowledge_id?: string;
  knowledge_filename?: string;
  knowledge_base_id?: string;
  knowledge_source?: string;
  knowledge_channel?: string;
  knowledge_description?: string;
  chunk_index?: number;
  chunk_type?: string;
  image_info?: string;
  route?: string;
  match_type?: string;
  metadata?: Record<string, string>;
  chunk_metadata?: Record<string, unknown>;
}

/** POST /knowledge-search 的响应。 */
export interface TianwenSearchResponse {
  success: boolean;
  /** 已归一化为数组；天问真实接口直接在 data 中返回切片数组。 */
  data?: TianwenSearchChunk[];
}

/** 上传文档结果。 */
export interface TianwenUploadResult {
  success: boolean;
  message?: string;
  /** 天问返回的文档 ID。 */
  documentId?: string;
  /** 是否为重复文件复用（HTTP 409 时 success 也为 true）。 */
  duplicate?: boolean;
}

/** 删除天问文档结果（DELETE /knowledge/:id，级联清理切片与向量索引）。 */
export interface TianwenDeleteResult {
  success: boolean;
  message?: string;
}

// ---------------------------------------------------------------------------
// 能力四：知识库浏览（资料库「知识库」tab）
// ---------------------------------------------------------------------------

/** 天问文档（Knowledge）— 渲染层展示所需的字段子集。 */
export interface TianwenKbDocument {
  id: string;
  /** 标题。 */
  title: string;
  /** 摘要（AI 生成，可能为空）。 */
  description?: string;
  /** 类型：file / url / manual。 */
  type?: string;
  /** 文件名。 */
  file_name?: string;
  /** 文件扩展名（md/pdf/docx/...）。 */
  file_type?: string;
  /** 文件大小（字节）。 */
  file_size?: number;
  /** 解析状态：pending/processing/completed/failed。 */
  parse_status?: string;
  /** 摘要生成状态。 */
  summary_status?: string;
  /** 来源渠道：web/api/manual/url/...。 */
  channel?: string;
  /** 分类标签 ID。 */
  tag_id?: string;
  /** 解析失败原因。 */
  error_message?: string;
  created_at?: string;
  updated_at?: string;
}

/** 知识库文档列表请求参数。 */
export interface TianwenKbDocumentsRequest {
  knowledgeBaseId: string;
  page?: number;
  pageSize?: number;
  /** 关键词（匹配 file_name / title）。 */
  keyword?: string;
  /** 文件类型筛选（md/pdf/docx/...）。 */
  fileType?: string;
  /** 解析状态筛选。 */
  parseStatus?: string;
  /** 来源渠道筛选。 */
  source?: string;
  /** 分类标签 ID。 */
  tagId?: string;
  /** 更新时间范围起点（YYYY-MM-DD，映射后端 start_time）。 */
  startDate?: string;
  /** 更新时间范围终点（YYYY-MM-DD，映射后端 end_time）。 */
  endDate?: string;
}

/** 知识库文档列表响应（分页）。 */
export interface TianwenKbDocumentsResponse {
  success: boolean;
  message?: string;
  data?: TianwenKbDocument[];
  total?: number;
  page?: number;
  page_size?: number;
}

/** 天问文档切片（Chunk）— 渲染层展示所需字段。 */
export interface TianwenKbChunk {
  id: string;
  knowledge_id?: string;
  /** 切片文本内容。 */
  content: string;
  /** 在原文中的索引。 */
  chunk_index?: number;
  /** 原文起始/结束字符位置。 */
  start_at?: number;
  end_at?: number;
  /** 元数据（char_count / token_count / generated_questions 等）。 */
  metadata?: Record<string, unknown>;
  created_at?: string;
  updated_at?: string;
}

/** 切片列表响应（分页）。 */
export interface TianwenKbChunksResponse {
  success: boolean;
  message?: string;
  data?: TianwenKbChunk[];
  total?: number;
  page?: number;
  page_size?: number;
}

/** 知识库标签。 */
export interface TianwenKbTag {
  id: string;
  name: string;
  description?: string;
}

/** 知识库详情（含 wiki 开关判断）。 */
export interface TianwenKbDetail {
  id: string;
  name: string;
  description?: string;
  /** 索引策略（wiki_enabled 决定 Wiki/图谱 tab 是否展示）。 */
  indexing_strategy?: { wiki_enabled?: boolean };
  document_count?: number;
  created_at?: string;
  updated_at?: string;
}

/** 下载文档结果（主进程落盘后返回本地路径）。 */
export interface TianwenDownloadResult {
  success: boolean;
  message?: string;
  /** 下载后的本地文件绝对路径（可用 shell.showItemInFolder）。 */
  filePath?: string;
}

/** Wiki 结构化索引（intro + groups 分组目录）。 */
/**
 * Wiki 索引（GET /knowledgebase/:kbId/wiki/index 的响应，无 envelope 包装）。
 * 天问后端 types.WikiIndexResponse：intro 是 LLM 生成的 markdown 字符串。
 */
export interface TianwenWikiIndex {
  /** LLM 生成的 wiki 概览 markdown。 */
  intro?: string;
  version?: number;
  groups?: {
    /** 页面类型：summary/entity/concept/synthesis/comparison 等。 */
    type?: string;
    total?: number;
    items?: { slug: string; title: string; summary?: string }[];
    next_cursor?: string;
  }[];
}

/** Wiki 页面分页列表请求（GET /knowledgebase/:kbId/wiki/pages）。 */
export interface TianwenWikiPageListRequest {
  knowledgeBaseId: string;
  /** 按页面类型过滤（summary/entity/concept/…），空 = 全部。 */
  pageType?: string;
  page?: number;
  pageSize?: number;
  /** 关键词过滤（后端 query 参数）。 */
  query?: string;
}

/**
 * Wiki 页面分页列表响应。
 * 天问直接返回该对象（无 envelope）：{ pages, total, page, page_size, total_pages }。
 */
export interface TianwenWikiPageListResponse {
  pages?: TianwenWikiPage[];
  total?: number;
  page?: number;
  page_size?: number;
  total_pages?: number;
}

/** Wiki 索引请求参数（对应天问 getWikiIndex 的 types/limit/cursor）。 */
export interface TianwenWikiIndexRequest {
  knowledgeBaseId: string;
  /** 限定返回的分组类型（逗号分隔传给后端），如 ['summary','entity']；'__intro_only__' 为廉价探测 intro。 */
  types?: string[];
  /** 每组返回条数上限。 */
  limit?: number;
  /** 续传游标。 */
  cursor?: string;
}

/** Wiki 操作日志条目（GET /knowledgebase/:kbId/wiki/log）。 */
export interface TianwenWikiLogEntry {
  id?: number;
  /** publish / retract 等操作。 */
  action?: string;
  knowledge_id?: string;
  doc_title?: string;
  summary?: string;
  pages_affected?: { slug: string; title?: string }[];
  created_at?: string;
}

/** Wiki 日志请求参数。 */
export interface TianwenWikiLogRequest {
  knowledgeBaseId: string;
  /** 续传游标（上一页响应的 next_cursor）。 */
  cursor?: string;
  limit?: number;
}

/** Wiki 日志响应（无 envelope）。 */
export interface TianwenWikiLogResponse {
  entries?: TianwenWikiLogEntry[];
  next_cursor?: string;
}

/** Wiki 单页。 */
export interface TianwenWikiPage {
  slug: string;
  title: string;
  /** summary/entity/concept/synthesis/comparison。 */
  page_type?: string;
  status?: string;
  /** Markdown 正文。 */
  content?: string;
  summary?: string;
  aliases?: string[];
  source_refs?: string[];
  in_links?: string[];
  out_links?: string[];
  version?: number;
  updated_at?: string;
}

/** Wiki 统计。 */
export interface TianwenWikiStats {
  page_count?: number;
  link_count?: number;
  orphan_count?: number;
  pending_tasks?: number;
  pending_issues?: number;
  indexing?: boolean;
}

/** Wiki 图谱节点。 */
export interface TianwenWikiGraphNode {
  slug: string;
  title: string;
  page_type?: string;
  link_count?: number;
}

/** Wiki 图谱边。 */
export interface TianwenWikiGraphEdge {
  source: string;
  target: string;
}

/** Wiki 图谱数据。 */
export interface TianwenWikiGraphData {
  nodes: TianwenWikiGraphNode[];
  edges: TianwenWikiGraphEdge[];
  meta?: {
    mode?: 'overview' | 'ego';
    total?: number;
    returned?: number;
    truncated?: boolean;
    center?: string;
    depth?: number;
  };
}

/** 图谱请求参数。 */
export interface TianwenWikiGraphRequest {
  knowledgeBaseId: string;
  mode?: 'overview' | 'ego';
  center?: string;
  depth?: number;
  limit?: number;
}
