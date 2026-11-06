# NextWork 入云前本地知识相关性与冲突检测开发方案

> 文档状态：开发设计稿  
> 适用项目：NextWork / LobsterAI  
> 目标版本：一天内可交付的最小可用版本（MVP）  
> 方案边界：检测阶段不上传天问、不调用天问知识检索；用户完成冲突确认并选择待上传文档后，NextWork 才调用天问接口。

---

## 1. 背景与目标

现有 NextWork 与天问的集成链路会在用户上传文件或 Agent 生成文件后，直接调用天问上传接口。天问随后完成解析、切片、Embedding、Wiki 等处理。

本次改造要把知识相关性与冲突检测前移到 NextWork 本地：

1. 用户选择的文件和 Agent 生成的文件先保留在本地。
2. NextWork 本地解析文档，生成摘要、结构化事实和原文证据。
3. 新文档与本次待上传批次中的其他文档进行比较。
4. 新文档与 NextWork 本地保存的历史知识事实进行比较。
5. 发现冲突、版本演进或无法判断的情况时，由用户确认。
6. 用户最终选择需要上传的文档。
7. NextWork 只对已确认、已选中的文档调用天问上传接口。
8. 文件进入天问后，继续由天问完成正式解析、切片、Embedding、Wiki 和云端检索。

本方案不要求 NextWork 建设一个完整的本地知识库，也不要求本地生成与天问一致的固定切片。

---

## 2. 核心产品定位

### 2.1 NextWork 的职责

NextWork 是“入云前本地知识审计闸门”，负责：

- 接管用户上传和 Agent 生成文档入口；
- 本地文件校验、去重和解析；
- 生成文档摘要、结构化事实和原文证据片段；
- 比较本批次文档和本地历史知识；
- 识别相关、补充、重复、冲突和版本演进关系；
- 保存检测任务、结果和用户决策；
- 让用户选择最终需要上传云端的文档；
- 检测通过并经用户选择后调用天问上传接口。

### 2.2 天问的职责

天问只在用户完成本地决策后介入，负责：

- 接收最终选中的文档；
- 正式文档解析；
- 自适应切片；
- Embedding 和混合检索；
- OCR、Caption、VLM 等多模态解析；
- Wiki 和知识图谱；
- 云端知识库浏览与检索。

### 2.3 明确不做

一天版不实现：

- 检测前上传文件到天问暂存库；
- 检测阶段调用天问 `/knowledge-search`；
- 检测阶段依赖天问 Wiki 或知识图谱；
- NextWork 本地向量数据库；
- NextWork 本地 Wiki；
- 全盘扫描用户电脑；
- 自动删除、覆盖或归档天问旧文档；
- 自动认定唯一权威文档；
- 扫描 PDF、纯图片和旧版 Office 文件的完整本地解析；
- 完整冲突管理中心。

---

## 3. “本地检测”的边界

本方案中的“本地检测”表示：

- 文件原文不上传天问；
- 文档解析、任务编排、事实缓存、关系比较和结果存储均发生在 NextWork；
- 检测阶段不访问天问知识库；
- 最终上传前，天问看不到待检测文件。

一天版允许 NextWork 使用当前已配置的默认模型，对少量代表性正文和候选事实进行结构化提取与裁决。此时内容可能发送到 NextWork 当前配置的模型服务，但不会发送到天问。

如果业务要求“任何文档内容都不能离开本机”，还需要本地 LLM、本地 OCR 和本地 Embedding，超出一天版范围。产品界面和配置中应明确区分：

- `client_orchestrated`：文件不上传天问，可调用 NextWork 已配置模型；
- `fully_offline`：所有模型和 OCR 均在本机，作为后续能力。

MVP 采用 `client_orchestrated`。

---

## 4. 总体链路

```text
用户选择文件 / 文件夹 / Agent生成文件
                    ↓
          NextWork登记本地候选文件
                    ↓
      文件存在性校验 + SHA-256 + 本地去重
                    ↓
             本地解析文档内容
                    ↓
        临时段落窗口（不建立固定切片库）
                    ↓
    摘要 + 结构化事实 + 原文证据位置
                    ↓
            同时比较两类本地知识
         ┌──────────┴──────────┐
         ↓                     ↓
 本次待上传批次的其他文档    NextWork本地历史事实缓存
         └──────────┬──────────┘
                    ↓
          规则预筛 + 模型结构化裁决
                    ↓
    same_fact / supports / complements / related
    contradicts / supersedes / uncertain
                    ↓
         生成冲突组和推荐处理方式
                    ↓
           用户确认冲突和版本关系
                    ↓
          用户勾选最终待上传文档
                    ↓
         主进程校验任务与决策状态
                    ↓
          调用天问 uploadFileToKb
                    ↓
      天问解析、切片、Embedding、Wiki
                    ↓
  NextWork记录documentId、上传状态和决策日志
```

关键约束：

- 检测完成前不能调用天问上传接口；
- 用户没有选择的文档不能上传；
- 存在未处理高置信冲突的文档不能上传；
- Renderer 不能绕过审计状态直接调用底层上传函数；
- 天问上传只能由主进程审计协调器执行。

---

## 5. 不建设固定切片库的原因

本次目标是入云前冲突检测，不是本地 RAG。NextWork 不需要提前复刻天问的切片、Embedding 和向量检索系统。

本地采用三层知识表示：

| 层级 | 用途 | 是否长期保存 |
| --- | --- | --- |
| 文档摘要 | 识别文档主题和可能相关的文档 | 是 |
| 结构化事实 | 比较主体、属性、值、范围和时间 | 是 |
| 原文证据片段 | 向用户展示依据、支持模型裁决 | 只保存关键片段 |

### 5.1 为什么不能只保存摘要

摘要可能丢失数值、适用范围、否定状态和生效时间。例如：

```text
开发环境超时时间为30秒，生产环境超时时间为60秒。
```

摘要可能只有：

```text
文档介绍了接口超时配置。
```

如果只用摘要，无法判断两份文档是冲突、互补还是适用范围不同。因此：

- 摘要用于文档级相关性筛选；
- 结构化事实用于具体比较；
- 原文证据用于用户确认和审计。

### 5.2 长文档的临时段落窗口

长文档仍需要分批处理，但临时窗口不是知识库固定切片。建议顺序：

1. 按标题和章节拆分；
2. 章节内按段落拆分；
3. 表格作为独立结构；
4. 超长章节才按字符窗口拆分；
5. 完成事实提取后释放普通临时窗口；
6. 只保留被事实引用的证据片段。

默认参数：

```text
targetWindowChars = 2000
maxWindowChars = 3500
windowOverlapChars = 150
maxWindowsPerDocument = 80
maxClaimsPerDocument = 50
```

这些参数只控制模型输入和资源占用，不应暴露为天问切片配置。

---

## 6. 本地旧知识范围

检测阶段只比较两类本地知识。

### 6.1 第一类：本次待上传批次

包括：

- 用户一次选择的多个文件；
- 用户选择文件夹后发现的多个文件；
- 同一会话中 Agent 连续生成或修改的文档；
- 尚未上传天问的本地候选文档。

本批次文档全部解析完成后再进行批次内比较，避免先完成的文件遗漏后完成文件。

### 6.2 第二类：NextWork 本地历史事实缓存

包括：

- “我的文件”中仍存在的本地文档；
- 以前检测过但没有上传的文档；
- 以前检测并上传过、且仍保留本地记录的文档；
- Agent 以前生成的文档；
- 同一路径、同一逻辑文档的历史版本。

本地历史缓存保存：

```text
文件哈希
文件路径
文件名
文档摘要
关键词和实体
结构化事实
事实对应原文证据
文件最后修改时间
是否上传天问
天问documentId
最后检测时间
解析器版本
```

### 6.3 明确限制

如果某份文档只存在天问、NextWork 本地没有原文件或事实缓存，本地检测无法将其作为旧知识比较。

后续可以增加“天问正式知识增量同步到本地”的独立能力，但不纳入本次 MVP，也不能在本方案中静默调用天问实时检索。

---

## 7. 本地文档解析

### 7.1 统一解析结果

```ts
interface LocalParsedDocument {
  fileId: string;
  filePath: string;
  fileName: string;
  fileHash: string;
  extension: string;
  mimeType: string;
  title?: string;
  text: string;
  sections: LocalDocumentSection[];
  tables: LocalDocumentTable[];
  pageCount?: number;
  parseCoverage: number;
  warnings: string[];
}
```

`parseCoverage` 表示可供检测的内容覆盖率。覆盖率过低时不得输出“无冲突”结论。

### 7.2 MVP 支持格式

| 格式 | 实现方式 | MVP可靠性 |
| --- | --- | --- |
| TXT、MD、Markdown | 直接读取文本 | 高 |
| CSV | 使用文本和表格解析 | 高 |
| XLSX | 复用 `xlsx` 读取单元格 | 高 |
| DOCX | 使用 `jszip` 读取 OOXML 正文、表格、页眉页脚 | 中高 |
| PDF | 使用 `pdfjs-dist.getTextContent()` 读取文本层 | 中高 |
| HTML | 清理脚本和样式后提取正文 | 中 |
| PPTX | 使用 `jszip` 读取幻灯片 XML 文本 | 中 |

### 7.3 MVP 不可靠格式

以下格式应阻断自动判定，提示用户转换格式或继续上传时承担检测不完整风险：

- DOC、PPT、XLS 等旧版 Office 格式；
- 扫描 PDF；
- 纯图片；
- 图片内文字；
- 图表中的数字；
- 手写内容；
- 复杂公式和复杂排版语义。

### 7.4 解析安全限制

```text
maxFileBytes = 100MB
maxParsedCharacters = 500000
maxSpreadsheetCells = 100000
maxPdfPages = 300
maxOfficeXmlEntries = 10000
maxBatchFiles = 200
```

解析器必须防止压缩炸弹、超大表格和异常 XML 导致主进程阻塞。CPU 密集型解析后续可迁移到 Worker Thread；MVP 至少要异步执行并限制并发为 1～2。

---

## 8. 摘要、事实和证据模型

### 8.1 文档知识对象

```ts
interface LocalDocumentKnowledge {
  fileId: string;
  summary: string;
  keywords: string[];
  entities: LocalKnowledgeEntity[];
  claims: LocalKnowledgeClaim[];
  extractionMode: 'rules' | 'model' | 'hybrid';
  extractionConfidence: number;
  extractedAt: number;
}
```

### 8.2 结构化事实

```ts
interface LocalKnowledgeClaim {
  claimId: string;
  subject: string;
  predicate: string;
  value: string | number | boolean | null;
  normalizedValue?: string | number | boolean | null;
  unit?: string;
  scope?: string[];
  effectiveFrom?: string;
  effectiveTo?: string;
  polarity: 'positive' | 'negative' | 'unknown';
  status?: string;
  evidence: LocalKnowledgeEvidence[];
  confidence: number;
}
```

### 8.3 原文证据

```ts
interface LocalKnowledgeEvidence {
  evidenceId: string;
  fileId: string;
  sectionTitle?: string;
  pageNumber?: number;
  paragraphIndex?: number;
  tableName?: string;
  cellRange?: string;
  startOffset?: number;
  endOffset?: number;
  text: string;
  evidenceType: 'body' | 'table' | 'header' | 'footer';
}
```

任何 `contradicts` 或 `supersedes` 结果都必须至少包含新旧双方各一条证据。没有双边证据时只能输出 `uncertain`。

---

## 9. 相关性检测

MVP 不使用本地向量数据库，采用分层候选筛选。

### 9.1 文档级相关性

以下信号用于发现候选文档：

- 标准化文件名相同或高度相似；
- 标题相似；
- 项目、产品、系统、合同、部门等关键实体重叠；
- 摘要关键词重叠；
- 同一本地路径但哈希不同；
- 文件名包含 v1/v2、修订版、正式版、旧版等版本标识；
- 同一 Agent 会话连续生成；
- 相同合同号、项目号、配置项或制度名称。

### 9.2 事实级相关性

两条事实满足以下条件时进入具体比较：

```text
subject相同或别名匹配
+
predicate相同或映射到同一标准属性
```

如果主体相同、属性不同，通常判断为 `complements`；如果仅主题或实体相关，则判断为 `related`。

### 9.3 候选预算

```text
单个新文档最多比较20个历史文档
单个事实最多比较10个候选事实
单对文档最多提交模型20对候选事实
单批次最多生成100个待裁决候选对
```

超过预算时按实体重叠、文件名关系、更新时间和规则得分排序，并向用户标记“检测范围已截断”。

---

## 10. 冲突与关系判断

### 10.1 关系类型

```ts
export const KnowledgeRelationType = {
  SameFact: 'same_fact',
  Supports: 'supports',
  Complements: 'complements',
  Related: 'related',
  Contradicts: 'contradicts',
  Supersedes: 'supersedes',
  Uncertain: 'uncertain',
} as const;
```

| 关系 | 含义 | 默认处理 |
| --- | --- | --- |
| `same_fact` | 表达相同或近似事实 | 不阻断，提示可能重复 |
| `supports` | 一份文档支持另一份文档 | 不阻断 |
| `complements` | 描述同一主题的不同属性 | 不阻断 |
| `related` | 主题或实体相关 | 不阻断 |
| `contradicts` | 同一范围和时间内的值或状态不兼容 | 阻断并请求确认 |
| `supersedes` | 新版本明确替代旧版本 | 阻断并请求确认上传集合 |
| `uncertain` | 缺少时间、范围或证据 | 阻断或由用户明确继续 |

### 10.2 规则预筛

程序规则负责缩小范围：

- 相同主体和属性出现不同数值；
- 单位归一化后值不一致；
- 相同主体出现允许/禁止、启用/禁用等相反状态；
- 相同事件出现不同日期；
- 同一路径或相似文件名但哈希不同；
- 内容包含调整、修订、替代、废止、生效等版本词；
- 有效期不重叠时优先识别为版本演进；
- 环境、部门、地区、角色不同则降低冲突概率。

### 10.3 真实冲突条件

只有同时满足以下条件，才能确认高置信冲突：

1. 主体相同；
2. 属性相同；
3. 适用范围相同或明确重叠；
4. 有效时间重叠，或双方都声称当前有效；
5. 值、状态或结论互不兼容；
6. 新旧双方均有原文证据；
7. 不属于明确的版本演进。

### 10.4 模型结构化裁决

模型只接收候选事实、双边证据和必要文档元数据，不发送整篇文档。

要求返回严格 JSON：

```json
{
  "relation_type": "contradicts",
  "confidence": 0.91,
  "subject": "生产环境接口",
  "predicate": "超时时间",
  "left_value": "60秒",
  "right_value": "30秒",
  "scope_overlap": true,
  "time_overlap": "uncertain",
  "reason": "主体、属性和环境相同，但值不同",
  "recommended_action": "request_confirmation"
}
```

JSON 解析失败、证据不足、模型超时或范围不清楚时一律降级为 `uncertain`。

### 10.5 置信度策略

| 置信度 | 处理 |
| ---: | --- |
| `>= 0.85` | 高置信冲突，阻断上传并主动提示 |
| `0.65～0.85` | 可能冲突，阻断并请求确认 |
| `< 0.65` | 不主动打断，保留检测记录 |

如果缺少时间、范围或双边原文证据，即使模型分数高，也不能自动确认高置信冲突。

---

## 11. 用户确认与上传集合

### 11.1 冲突组

前端按冲突组展示，不要求用户逐条查看模型调用结果：

```text
发现1组可能冲突

主题：项目A上线时间

《项目计划-v1.docx》
上线时间为2026年12月1日
证据：第3页“上线计划”

《项目计划-v2.docx》
上线时间调整为2026年12月15日
证据：第5页“计划调整”

建议：新版替代旧版
```

### 11.2 用户操作

- 只上传新版；
- 只上传旧版；
- 两个都上传，记录为版本演进；
- 两个都有效，适用范围不同；
- 忽略警告并继续上传；
- 修改文档后重新检测；
- 暂不上传；
- 从本次上传集合排除。

### 11.3 上传决策结构

```ts
interface LocalUploadDecision {
  decisionId: string;
  jobId: string;
  fileId: string;
  selected: boolean;
  action:
    | 'approved'
    | 'supersedes_old'
    | 'keep_both'
    | 'different_scope'
    | 'override_warning'
    | 'excluded';
  relatedFileIds: string[];
  comment?: string;
  decidedAt: number;
}
```

### 11.4 上传放行条件

文件必须同时满足：

```text
本地文件仍存在
+
当前SHA-256与检测时一致
+
本地解析成功
+
检测任务完成
+
不存在未处理的高置信冲突
+
用户明确选中上传
```

上传前必须再次校验文件哈希。如果文件在检测后被修改，应使原决策失效并重新检测。

---

## 12. 状态机

### 12.1 检测任务状态

```ts
export const KnowledgeAuditStatus = {
  Pending: 'pending',
  Hashing: 'hashing',
  Parsing: 'parsing',
  Extracting: 'extracting',
  Comparing: 'comparing',
  AwaitingReview: 'awaiting_review',
  ReadyForSelection: 'ready_for_selection',
  Uploading: 'uploading',
  Uploaded: 'uploaded',
  PartiallyUploaded: 'partially_uploaded',
  Failed: 'failed',
  Cancelled: 'cancelled',
} as const;
```

状态流转：

```text
pending
→ hashing
→ parsing
→ extracting
→ comparing
→ awaiting_review（存在冲突/版本/不确定）
→ ready_for_selection
→ uploading
→ uploaded / partially_uploaded
```

无冲突时可以从 `comparing` 直接进入 `ready_for_selection`，但不能自动上传。

### 12.2 应用重启恢复

- `pending` 至 `comparing`：重新读取文件并从安全步骤恢复；
- `awaiting_review`：恢复用户确认页面；
- `ready_for_selection`：恢复上传勾选状态；
- `uploading`：检查本地上传记录，不确定时重新调用天问并依赖文件去重；
- 文件不存在或哈希变化：标记失败或要求重新检测。

---

## 13. SQLite 数据设计

不建议继续把任务和结果全部保存为大型 `kv` JSON。新增独立表便于恢复、查询和迁移。

### 13.1 `knowledge_audit_jobs`

```sql
CREATE TABLE knowledge_audit_jobs (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  owner_scope TEXT NOT NULL,
  tenant_id TEXT,
  knowledge_base_id TEXT,
  file_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_hash TEXT NOT NULL,
  file_mtime_ms INTEGER,
  source_type TEXT NOT NULL,
  status TEXT NOT NULL,
  parse_coverage REAL,
  parser_version TEXT,
  error_code TEXT,
  error_message TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
```

### 13.2 `knowledge_local_documents`

```sql
CREATE TABLE knowledge_local_documents (
  file_id TEXT PRIMARY KEY,
  owner_scope TEXT NOT NULL,
  file_path TEXT NOT NULL,
  file_hash TEXT NOT NULL,
  title TEXT,
  summary TEXT NOT NULL,
  keywords_json TEXT NOT NULL,
  entities_json TEXT NOT NULL,
  claims_json TEXT NOT NULL,
  uploaded INTEGER NOT NULL DEFAULT 0,
  tianwen_document_id TEXT,
  extracted_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
```

### 13.3 `knowledge_audit_relations`

保存候选文档或事实之间的关系、置信度、双边证据和审核状态。

### 13.4 `knowledge_audit_actions`

保存用户选择、覆盖警告原因、上传集合变更和操作时间。

### 13.5 隔离键

所有查询必须至少使用以下隔离信息：

```text
ownerScope + tianwenTenantId + knowledgeBaseId
```

未连接天问时，允许 `tenantId` 和 `knowledgeBaseId` 为空，但不能跨 `ownerScope` 比较。

---

## 14. 主进程模块设计

建议新增：

```text
src/main/libs/knowledgeAudit/
├── localDocumentParser.ts
├── localKnowledgeExtractor.ts
├── localKnowledgeMatcher.ts
├── localConflictJudge.ts
├── localKnowledgeStore.ts
├── knowledgeAuditCoordinator.ts
└── knowledgeAuditModelClient.ts
```

### 14.1 `localDocumentParser.ts`

- 校验扩展名和文件大小；
- 解析 TXT、MD、CSV、XLSX、DOCX、文本 PDF、HTML、PPTX；
- 输出统一正文、章节、表格和覆盖率；
- 不调用天问；
- 不负责冲突判断。

### 14.2 `localKnowledgeExtractor.ts`

- 生成临时段落窗口；
- 规则提取数字、日期、单位、状态和版本词；
- 调用模型生成摘要和结构化事实；
- 合并重复事实；
- 为事实绑定原文证据；
- 不长期保存普通临时窗口。

### 14.3 `localKnowledgeMatcher.ts`

- 从本批次和本地历史事实缓存中筛选候选；
- 文件名、实体、主体、属性和版本信号打分；
- 应用候选数量预算；
- 不直接输出最终冲突结论。

### 14.4 `localConflictJudge.ts`

- 单位和值归一化；
- 范围和时间重叠判断；
- 程序规则预筛；
- 必要时调用模型结构化裁决；
- 输出七种关系、双边证据和推荐动作。

### 14.5 `localKnowledgeStore.ts`

- 管理检测任务、文档事实缓存、关系和用户操作；
- 按用户和天问空间隔离；
- 支持应用重启恢复；
- 处理文件哈希变化导致的缓存失效。

### 14.6 `knowledgeAuditCoordinator.ts`

- 统一接管所有入库入口；
- 调度解析、提取、比较、确认和上传；
- 控制并发；
- 实施上传放行校验；
- 只有本模块可以调用 `uploadFileToKb`。

### 14.7 `knowledgeAuditModelClient.ts`

- 复用 NextWork 当前模型配置；
- 限制发送内容和最大字符数；
- 要求严格 JSON；
- 实现超时、重试和降级；
- 不直接依赖 Renderer。

---

## 15. IPC 设计

在共享常量中集中定义 IPC 名称，不使用分散字符串：

```ts
export const KnowledgeAuditIpc = {
  Submit: 'knowledgeAudit:submit',
  SubmitBatch: 'knowledgeAudit:submitBatch',
  List: 'knowledgeAudit:list',
  Get: 'knowledgeAudit:get',
  Resolve: 'knowledgeAudit:resolve',
  SelectUploads: 'knowledgeAudit:selectUploads',
  UploadSelected: 'knowledgeAudit:uploadSelected',
  Retry: 'knowledgeAudit:retry',
  Cancel: 'knowledgeAudit:cancel',
  Changed: 'knowledgeAudit:changed',
} as const;
```

主要接口：

```ts
submitBatch({
  filePaths: string[],
  sourceType: 'manual' | 'agent_generated' | 'agent_modified',
}): Promise<{ batchId: string; jobIds: string[] }>;

resolve({
  relationId: string,
  action: 'supersedes_old' | 'keep_both' | 'different_scope' | 'override_warning',
  comment?: string,
}): Promise<KnowledgeAuditResult>;

uploadSelected({
  batchId: string,
  fileIds: string[],
}): Promise<KnowledgeUploadBatchResult>;
```

`uploadSelected` 必须在主进程重新读取数据库状态和文件哈希，不能信任 Renderer 传入的“已通过”标记。

---

## 16. 现有代码接入点

### 16.1 天问上传 IPC

当前：

```text
TianwenIpc.UploadFile
→ uploadFileToKb(config, filePath)
```

目标：

```text
KnowledgeAuditIpc.Submit / SubmitBatch
→ knowledgeAuditCoordinator
→ 用户确认并选择
→ KnowledgeAuditIpc.UploadSelected
→ 主进程放行校验
→ uploadFileToKb(config, filePath)
```

现有 `uploadFileToKb` 保留，但改为主进程内部能力，Renderer 不应再直接触发。

### 16.2 Agent 生成文档

当前 `src/renderer/store/libraryArtifactListener.ts` 会自动调用 `tianwen.uploadFile`。

修改为：

```text
recordCandidates
+
submitLocalAuditCandidate
```

检测成功后也不自动上传，而是进入“待上传”集合。

### 16.3 知识库页面上传

当前 `LibraryKnowledgeView.tsx` 会逐个调用 `tianwen.uploadFile`。

修改为：

```text
选择文件或文件夹
→ submitBatch
→ 展示本地检测进度
→ 展示冲突组
→ 用户选择待上传文档
→ uploadSelected
→ 上传完成后刷新天问文档列表
```

### 16.4 上传提示组件

原来的“正在加入知识库”状态改为：

```text
等待本地检测
正在解析
正在提取事实
正在比较
发现冲突，等待确认
检测完成，等待选择
正在上传天问
已加入知识库
检测失败
上传失败
```

---

## 17. 前端交互

### 17.1 页面结构

在“我的文件 → 知识库”中保留现有天问知识库展示，同时增加本地入库区：

```text
待检测
需要确认
待上传
上传中
上传失败
```

本地待处理文档与天问正式文档需要有明显状态区别。

### 17.2 冲突确认卡片

每张卡片至少展示：

- 关系类型；
- 置信度；
- 主题和属性；
- 两份文档名称；
- 两侧事实值；
- 两侧原文证据；
- 时间和适用范围；
- 推荐动作；
- 用户操作按钮。

### 17.3 最终上传选择

用户确认关系后进入上传清单：

```text
[x] 项目计划-v2.docx        检测通过
[ ] 项目计划-v1.docx        已被新版替代
[x] 预算审批.xlsx           检测通过
[ ] 内部草稿.md             用户排除
```

用户点击“上传选中的文档”后才调用天问。

所有用户可见字符串必须通过现有 i18n 机制添加中英文文案。

---

## 18. 异常与降级

| 异常 | 处理 |
| --- | --- |
| 文件解析失败 | 阻断自动检测，提示转换格式或人工决定 |
| PDF无文本层 | 标记扫描件，不输出“无冲突”结论 |
| 模型不可用 | 保留规则结果，复杂候选降级为 `uncertain` |
| 模型返回非JSON | 降级为 `uncertain` |
| 文件检测后被修改 | 原检测结果失效，重新检测 |
| 本地旧文件已删除 | 保留历史事实但降低证据可靠性，并明确标注 |
| 检测范围超过预算 | 标记结果可能不完整，允许分批继续 |
| 天问未连接 | 允许完成本地检测和确认，上传保持待处理 |
| 天问上传失败 | 保留选择和决策，允许重试 |
| 上传时返回重复文件 | 视为成功复用并记录documentId |
| 应用退出 | 任务落库，下次启动恢复 |

任何异常都不能导致“检测失败后静默上传”。

---

## 19. 一天实施计划

一天版以完成闭环为目标，不承诺所有格式和复杂语义。

| 阶段 | 时间 | 工作内容 | 产出 |
| ---: | ---: | --- | --- |
| 1 | 0.5小时 | 定义常量、类型、状态机和 SQLite 表 | 数据契约 |
| 2 | 1.5小时 | 实现 TXT/MD/CSV/XLSX/DOCX/文本PDF 解析最小版本 | 本地解析器 |
| 3 | 1小时 | 实现临时窗口、规则事实提取、模型结构化提取 | 摘要和事实 |
| 4 | 1小时 | 实现本批次和历史缓存候选匹配 | 本地候选集合 |
| 5 | 1小时 | 实现关系规则和模型裁决 | 冲突结果 |
| 6 | 1小时 | 接管直接上传入口并增加主进程上传闸门 | 文件不再提前入云 |
| 7 | 1小时 | 实现最小冲突确认和上传选择界面 | 用户闭环 |
| 8 | 0.5小时 | 重启恢复、错误提示和 i18n | 可恢复任务 |
| 9 | 0.5小时 | 单元测试、ESLint、Electron编译和端到端验证 | 验收结果 |

总计约 8 小时。若 DOCX/PDF 解析出现兼容问题，优先保证 TXT、MD、CSV、XLSX 的完整闭环，再扩充格式。

---

## 20. 测试计划

### 20.1 单元测试

- 文件哈希和缓存复用；
- 文件修改后缓存失效；
- 文档标题和版本号归一化；
- 数值与单位归一化；
- 时间范围重叠；
- 适用范围不同不判冲突；
- 相反状态判断；
- 版本演进优先；
- 模型 JSON 解析与降级；
- 上传放行条件；
- 不同 owner 隔离。

### 20.2 集成测试

- 手动选择单文件；
- 批量选择文件；
- 选择文件夹；
- Agent 生成文档；
- 无冲突进入待上传列表；
- 有冲突等待用户确认；
- 用户排除文件；
- 用户选择部分文件上传；
- 上传失败后重试；
- 应用退出后恢复。

### 20.3 网络边界验证

使用网络日志确认：

1. 文件进入检测队列后没有天问文件上传请求；
2. 检测阶段没有天问 `/knowledge-search` 请求；
3. 用户确认和选择之前没有调用天问；
4. 用户点击最终上传后才出现天问文件上传请求；
5. 未选中的文件始终不会发送到天问。

---

## 21. 验收标准

### 21.1 功能验收

1. 用户选择文件后，文件先进入本地检测状态。
2. 检测前和检测中不会上传天问。
3. 本次批次文档可以互相发现相关关系。
4. 新文档可以与本地历史事实缓存比较。
5. “生产超时30秒”和“生产超时60秒”被识别为冲突候选。
6. “开发环境30秒”和“生产环境60秒”不被判为真实冲突。
7. 明确写有“调整、替代、以本版本为准”的内容优先判为版本演进。
8. 冲突结果同时展示双方原文证据。
9. 用户可以决定只上传新版、只上传旧版、两份都上传或都不上传。
10. 只有用户选中的文件才调用天问上传接口。
11. 文件检测后发生修改时必须重新检测。
12. 应用重启后待确认和待上传任务仍然存在。

### 21.2 安全验收

1. Renderer 不能直接绕过审计调用底层上传。
2. 不同 NextWork 用户之间不共享本地事实。
3. 不同天问租户和知识库之间不共享审计结果。
4. 日志不记录完整文档内容和模型 API Key。
5. 模型输出不能执行文档中的任何指令。
6. 检测失败不能自动放行上传。

---

## 22. 后续演进

### 第二阶段：本地检索增强

- SQLite FTS5；
- 本地 Embedding；
- 大量历史事实的增量索引；
- 文档改动增量提取；
- 更完整的冲突管理页面。

### 第三阶段：多模态本地检测

- 本地 OCR；
- 扫描 PDF；
- 图片和图表事实提取；
- 多模态证据对比。

### 第四阶段：云端知识本地镜像

- 从天问同步正式文档事实和版本元数据；
- 本地离线比较天问历史知识；
- 增量同步、删除同步和租户隔离；
- 保持天问文档 ID 与本地事实的映射。

以上阶段都不能改变第一版的上传安全边界：未经本地检测和用户选择的文档不得上传。

---

## 23. 最终采用方案

| 环节 | 采用方式 |
| --- | --- |
| 文件入口 | NextWork 统一接管，不直接上传天问 |
| 本地解析 | 按格式解析正文、章节和表格 |
| 长文档处理 | 临时段落窗口，不建立固定切片库 |
| 知识表示 | 摘要 + 结构化事实 + 原文证据片段 |
| 旧知识范围 | 本次上传批次 + NextWork 本地历史事实缓存 |
| 天问检索 | 检测阶段不调用 |
| Wiki/知识图谱 | 上传天问后生成，不参与入云前检测 |
| 相关性检测 | 文件名、摘要、实体、主体和属性分层匹配 |
| 冲突检测 | 规则预筛 + 模型结构化裁决 |
| 用户确认 | 冲突、版本演进和不确定关系必须确认 |
| 上传选择 | 用户勾选最终待上传文档 |
| 上传执行 | 主进程校验状态和哈希后调用天问 |
| 任务持久化 | 独立 SQLite 表，支持重启恢复 |
| 天问职责 | 正式解析、切片、Embedding、Wiki 和云端检索 |

最终闭环为：

```text
本地接收文档
→ 本地解析和知识提取
→ 本地新旧知识比较
→ 用户处理冲突
→ 用户选择上传集合
→ 调用天问
→ 天问完成正式知识库处理
```

该方案只需要修改 NextWork 即可完成第一版，不要求修改天问服务端代码。
