# 天问知识库集成bug修复与优化

> 本文汇总天问（ai-knowledge）↔ NextWork 集成一线的工作：**冲突检测误报修复**、**自动归位自循环修复**、**新增「设置 → 知识库」**。
> 每节按「现象 → 根因 → 处理 → 验证 → 涉及文件」组织。
>
> 由三份文档合并而成：`冲突检测优化_验证与修复说明.md`、`真实资料测试报告.md`（原在仓库根目录）、`2026-11-24-天问知识库-自动归位循环与知识库设置.md`（原在 `docs/`）。

---

## 1. 冲突检测误报修复

### 1.1 一句话结论

同事的冲突检测优化整体有效（原有 379 个用例全过），但**两个八竿子打不着的项目，只要标题撞名、日期不同，还是会被误报**成「同一文档的新旧版本」（supersedes）——换条路径还会报成「日期冲突」（contradicts）。已定位根因、改好代码、加了防回归测试，全部验证通过。

### 1.2 现象

两份文档：

| | 文档A | 文档B |
|---|---|---|
| 标题 | 项目计划 | 项目计划（一样） |
| 内容 | 甲公司**预算**100万，张三负责 | 乙公司**采购**服务器50台，李四负责 |
| 上线时间 | 2026-01-10 | 2026-06-20 |

内容毫不相干，就因为**标题撞名 + 都有「上线时间」+ 日期不同**，被判成「同一份文档的新旧版本」，弹出一条告警。真实知识库里，不同产品/项目的文档共用「产品发布说明」「项目计划」这类通用标题非常常见。

### 1.3 根因（代码层面）

出在 `knowledgeAuditCoordinator.ts` 的一个判断上：

> 「如果两篇文档**标题主题一样**，而且**各自有个生效日期、日期还不一样**，就说明是后一份替代前一份（版本演进）。」

想法本身没错（比如 A口径/B口径 的场景），但它有个致命漏洞：**只看了标题和日期，完全没看正文内容是不是同一件事**。误报还藏了两层：

- **第一层**：协调器先判成「版本演进」（supersedes）——`documentFamilyForPair`（约第 978–996 行）见到「同主题 + 日期不同」直接 `return 'version'`；
- **第二层**：就算第一层没拦住，到事实比对环节，「项目」这个主体又没被识别成通用词，于是「项目|上线时间」这对事实被拿去比，判成「日期冲突」（contradicts）。

所以「日期冲突误报」在同事的优化后**换了个马甲还在**。

### 1.4 修法

**只改了一处**：`src/main/libs/knowledgeAudit/knowledgeAuditCoordinator.ts`（`documentFamilyForPair`，约第 978–996 行）。

改之前：

```ts
// 同主题、不同生效日期 → 直接判为版本演进
if (leftFrom && rightFrom && leftFrom !== rightFrom) return 'version';
```

改之后：

```ts
if (leftFrom && rightFrom && leftFrom !== rightFrom) {
  // 先证明两篇真是「同一份东西」：
  //   1. 共享事实键 >= 2（至少两个相同的「主体+属性」）；或
  //   2. 正文内容相似度达到阈值
  const sharedKeys = sharedClaimCount(left.knowledge.claims, right.knowledge.claims);
  const contentSimilarity = documentSimilarity(...);
  if (sharedKeys >= 2 || contentSimilarity >= DOCUMENT_SIMILARITY_THRESHOLD) return 'version';
  return 'variant';  // 内容无关，只当不同侧面，跳过冲突比较
}
```

**为什么这么改是安全的**：真正该报的版本演进场景（测试里的 G4、G8）不受影响——G4 靠**文件名带 v1/v2** 判定，G8 靠**正文里有「更新/替代」这类版本词**判定，都不走这条规则。这条被加把关的规则，在实际用例里**只有制造误报的份，没有帮过任何正常场景**。

### 1.5 真实公开资料 A/B 对照

为回应「之前用例是 AI 编的，找点真实资料实际测一下」，用真实公开事实做了 A/B 对照。

**资料（都是公开可核查的真实事实）**：

| 资料 | 真实事实 | 来源 |
|---|---|---|
| Windows 10 | 2015-07-29 正式发布 | 维基百科 / 微软官网生命周期说明 |
| Windows 11 | 2021-10-05 正式发布 | 维基百科 / 微软官网 |
| iPhone 15 | 2023-09-12（美）/ 09-13（国行） | Apple Newsroom |
| iPhone 16 | 2024-09-09 发布 | Apple Newsroom |

语料是这些真实事实的简短中文转述（`tests/fixtures/knowledgeAudit/real-*.md`）。之所以选「发布日期」，是因为它正是领导举例的问题类型——**不相关的东西因为日期不同被误报成冲突**；而且项目提取器原生支持日期谓词，能真实走完整条判定链路。

**A/B 对照**（同一批数据，分别跑「修复前」「修复后」）：

| 场景 | 数据 | 修复前（同事原代码） | 修复后（含修复） |
|---|---|---|---|
| ① Windows 10 vs Windows 11 | 两份不同产品、真实发布日不同，标题就是产品名 | 无关系 ✅ | 无关系 ✅ |
| ② iPhone 15 vs iPhone 16 | 同上 | 无关系 ✅ | 无关系 ✅ |
| ③ **标题撞名**：Windows 11 vs iPhone 16 | 两份内容毫无关系（微软系统 vs 苹果手机），但共用「产品发布说明」这个通用标题，日期不同 | **误报 supersedes（假版本演进）❌** | 无关系 ✅ |

场景③复现了领导说的问题。

> 补充：也尝试过下载 FEVER 学术事实核查数据集（fever.ai，19,998 条带标注），但它是英文语料，而本项目的规则提取器只认中文日期/单位，英文测不出真实效果，故未采用。

### 1.6 验证

| 项目 | 结果 |
|---|---|
| 优化前基线（同事的代码） | 23 文件 / 379 用例通过 |
| bug 场景 | ❌ **复现误报**（先报 supersedes，后报 contradicts） |
| 修复后 knowledgeAudit 全套 | ✅ **24 文件 / 383 用例全部通过（1 跳过）**（多出来的是新增的回归 + 真实资料用例） |
| 真版本演进场景（G4/G8） | 仍正确判 supersedes，未被误伤 ✅ |
| 全项目测试 | 有失败，但都是**渲染层 UI 样式断言 + 环境里 reg.exe 被拦截**导致，跟本次改动无关 |

### 1.7 涉及文件

| 文件 | 改动 |
|---|---|
| `src/main/libs/knowledgeAudit/knowledgeAuditCoordinator.ts` | 核心修复：给「同主题+日期不同判版本演进」加了内容相关性把关（约 978–996 行） |
| `src/main/libs/knowledgeAudit/conflictFalsePositive.regression.test.ts` | 新增：无关项目撞标题不误报的回归测试 |
| `src/main/libs/knowledgeAudit/realWorldData.test.ts` | 新增：真实资料测试（3 个用例，注释里写了来源） |
| `tests/fixtures/knowledgeAudit/real-win10.md` | 真实资料语料 |
| `tests/fixtures/knowledgeAudit/real-win11.md` | 真实资料语料 |
| `tests/fixtures/knowledgeAudit/real-iphone15.md` | 真实资料语料 |
| `tests/fixtures/knowledgeAudit/real-iphone16.md` | 真实资料语料 |
| `tests/fixtures/knowledgeAudit/real-release-win11.md` | 标题撞名场景 |
| `tests/fixtures/knowledgeAudit/real-release-iphone16.md` | 标题撞名场景 |

复跑命令：

```bash
./node_modules/.bin/vitest run src/main/libs/knowledgeAudit/realWorldData.test.ts
```

### 1.8 汇报口径

> 「我把同事的冲突检测优化测了一遍，原有 379 个用例全过，优化是有效的。但我发现一个没堵住的边界：两个无关项目只要标题撞名、日期不同，还是会被误报成版本冲突。我定位到是协调器里『同主题+日期不同就判版本演进』这条规则只看了标题没看内容，就给它加了内容相关性校验，并且补了回归测试。改完 383 个用例全过，真版本演进的场景不受影响。」

---

## 2. 自动归位自循环修复

### 2.1 现象

知识库里有一批文档的源文件被删除或移动后，界面弹出提示条：

> 有 4 篇文档的源文件不可用（已删除或移动），本次已跳过；可在文档列表里删除这些记录。

点提示条右侧的「×」能关掉，但**几秒后又弹回来**，页面持续闪烁，无法稳定关闭。

### 2.2 根因

`LocalKbService.autoPlaceWanted()` 用「存在 `status === New` 的文档」代表「还有可归位内容」，而**源文件缺失的文档会一直停在 `New`**（记录保留是产品语义，见去副本方案 D5）。

于是形成一个 3 秒一轮的自循环：

```
addFiles / afterJob(Done) → scheduleAutoPlace() → 3s → fireAutoPlace() → startPlace()
  → readInputs() 跳过缺失源文件（missingCount++）→ inputs.length === 0 → 任务 Done
  → runJob().finally() → emit() → afterJob(Done) → scheduleAutoPlace() → …循环
```

每次循环都 `emit()` 推一个新 job（`getJobKey = kind:startedAt`），渲染层
`LibraryLocalKnowledgeView` 的 job-transitions effect 对新 job key 重新弹
`localKbMissingSources`（Error tone 不自动隐藏）→ 表现为「叉掉了还是在 + 界面一直闪」。

关键代码：

| 落点 | 说明 |
| --- | --- |
| `src/main/libs/docClassify/localKbService.ts` `autoPlaceWanted()` | 只按 `status === New` 判断，缺源文件时恒为 true |
| 同文件 `startPlace()` / `readInputs()` | 缺源文件跳过并计数，`inputs.length === 0` 直接 return |
| 同文件 `afterJob(Done)` → `scheduleAutoPlace()` | 正常结束就再排一次自动归位 |
| `src/renderer/components/library/localKnowledge/LibraryLocalKnowledgeView.tsx` | 对新 job key 重弹提示；Error 提示不自动隐藏 |

代码注释里那句「每次都要有新加的文档，不会自己循环」正是被缺失源文件打破的假设。

### 2.3 处理

**主进程（唯一必要改动）**：`autoPlaceWanted()` 改为只把「**源文件读得到**的 `New` 文档」
当作可归位对象（新增私有方法 `hasPlaceableNewDocument()`，判据用 `fs.existsSync`，
与 `readInputs()` 的缺失判定逐字一致）；同步更新文件头行为说明。

- 缺失源文件的文档**保持 `New`**（记录保留、归入「待整理」，删不删由用户决定），只是不再触发自动归位；
- 混合场景：可归位的那批跑完变 `Placed/Pending`，缺失的仍是 `New` 但无可用源 → 不再排定时器 → 循环停止；
- 渲染层不改：X 能关掉的根因是主进程不再重复推 job。

### 2.4 验证

- 回归测试 `src/main/libs/docClassify/localKbService.test.ts` 新增两条：
  - 全缺失源文件时不再循环（**修复前失败：20 vs 17 次 `onChanged`**，修复后通过）；
  - 混合场景下缺失源文件不阻塞可读文档的归位（钉住 `.some(...)` 语义）。
- `docClassify` + `knowledgeAudit` 全组 426 passed / 1 skipped；渲染层 `localKnowledge` + `knowledge` 全组 127 passed。
- 改动文件 ESLint `--max-warnings 0` 零告警；`tsc --project electron-tsconfig.json --noEmit` 通过。
- 独立 review 子 agent 复核通过（确认 `fs.existsSync` 判据一致、无残留自循环、测试有效）。

### 2.5 涉及文件

- `src/main/libs/docClassify/localKbService.ts`
- `src/main/libs/docClassify/localKbService.test.ts`

---

## 3. 新增「设置 → 知识库」

### 3.1 需求

设置面板新增「知识库」tab（位于「插件」之后），两个开关：

| 开关 | 默认 | 行为 |
| --- | --- | --- |
| 聊天文档自动加入知识库 | 开 | 聊天中选择的文件、AI 产生/修改的文件自动提交入云前本地审计；关闭后不再自动收集，仍可在知识库页面手动「添加文档」 |
| 自动冲突检查 | 关 | 入库前是否跑冲突检查（比较阶段）；关闭时跳过比较、不写任何冲突关系，直接放行入本地知识库 |

### 3.2 配置存储

两个开关都进 `TianwenConfig`（`src/shared/tianwen/constants.ts`），按账号存 `tianwen_config:<ownerKey>`（与天问绑定信息同源）：

- `autoUpload?: boolean`（已有字段，默认 true）→「聊天文档自动加入知识库」；
- `autoConflictCheck?: boolean`（新增，默认 false）→「自动冲突检查」。

读写走既有 `tianwen:getConfig` / `tianwen:configure` IPC。

### 3.3 改动

| 文件 | 改动 |
| --- | --- |
| `src/shared/tianwen/constants.ts` | `TianwenConfig` 加 `autoConflictCheck`，补 `autoUpload` 注释 |
| `src/renderer/components/settings/KnowledgeBaseSettings.tsx`（新） | 两个开关，token 样式对齐 `SettingsGroup`/`SettingsToggleRow` |
| `src/renderer/components/Settings.tsx` | `TabType` 加 `knowledgeBase`；`sidebarTabs` 在 `plugins` 后插入；`renderTabContent` 加 case；快捷键注册 |
| `src/renderer/services/i18n.ts` | 中英文案 |
| `src/renderer/config.ts` / `src/renderer/App.tsx` | 快捷键 `OpenSettingsKnowledgeBase` 注册 |
| `src/main/ipcHandlers/knowledgeAudit/handlers.ts` | 自动收集门禁：`Submit`（聊天附件）与 `SubmitBatch` 的非 `Manual` 来源（agent 生成/修改）在 `autoUpload === false` 时静默跳过；`Manual` 手动添加不受影响 |
| `src/main/main.ts` | 给 `registerKnowledgeAuditHandlers` 注入 `getTianwenConfig` |
| `src/main/libs/knowledgeAudit/knowledgeAuditCoordinator.ts` | 准入门禁：`autoConflictCheck !== true` 时 `doRunBatch` 阶段 1 走 `runMinimalAuditPhases`（只算 SHA-256 + 写最小事实行）→ `ready_for_selection`；比较阶段的比较循环同样受闸门控制（空跑） |
| `src/renderer/components/library/knowledge/KnowledgeAuditPanel.tsx` | 开关关时不渲染「分析中 · 提取事实」busy 进度卡（失败/异常行保留） |
| `src/main/ipcHandlers/tianwen/handlers.ts` | `Configure` 只在 apiKey/kbId 变化时同步 OpenClaw 配置（改偏好不触发网关重启） |
| `src/main/libs/tianwen/tianwenAutoConnect.ts` | 启动/重连只刷新绑定信息，保留用户的知识库偏好（`autoUpload`/`autoConflictCheck`）——否则每次重启都会被重置 |

### 3.4 设计要点

- **自动收集门禁在 IPC handler 层**：`Submit` 只服务聊天附件（`CoworkPromptInput` / 已停用的 `TianwenUploadPrompt`），`SubmitBatch` 的非 `Manual` 来源（agent 生成/修改）只服务 `libraryArtifactListener`；手动「添加文档」走 `Manual` 不受影响，`Retry` / `reuploadStale` 直接调协调器也不受影响。
- **冲突检查门禁在协调器准入阶段**：关闭时整条入库前流水线（正文解析 + 事实提取 + 比较）都跳过 —— `doRunBatch` 阶段 1 改走 `runMinimalAuditPhases`（**只算 SHA-256** + 写一条**最小事实行**：路径 + 哈希 + 结转云端句柄，`claims`/`keywords`/`entities` 为空），直接置 `ready_for_selection`；比较循环空跑、终态循环跳过，`admitCleanJobs` 照常入库。
  - 哈希与最小事实行**必须保留**：`admit()` 会重算 SHA-256 并要求与 `job.fileHash` 相等；「未同步」徽标与覆盖重传的云端句柄结转也读事实行。同内容去重属冲突检测，跳过。
- **在途文档不丢、不做自动放行**：切关时历史的 `awaiting_review` / 在途任务保持原样，由用户自己决策；不改算法（规则/模型裁决原样保留）。
- **UI**：「冲突检查」节点/页签**不隐藏**；开关关时不渲染 busy 进度卡（失败/异常行保留）。手动「解析」上传天问不受影响（与冲突检测隔离）。
- **改偏好不重启网关**：只有 `apiKey`/`kbId` 决定是否注入 `search_knowledge` 工具，`Configure` 因此只在两者变化时同步 OpenClaw 配置。

### 3.5 验证

- `knowledgeAudit` + `ipcHandlers/knowledgeAudit` + `docClassify` + `tianwen` + 渲染层 library/settings 全组：**484 passed / 1 skipped**（含新增的连接器偏好保留用例）。
- 新增门禁用例（均已确认**修复前失败、修复后通过**）：
  - 自动收集关：`Submit` / `SubmitBatch` 非 `Manual` 来源不提交，`Manual` 照常；
  - 自动收集开（默认）：聊天附件正常提交；
  - 冲突检查关：两份冲突文件直达 `ready_for_selection` 且**不写任何关系**；
  - 在途关：提交时开着、比较前关掉 → 在途批次被放行，审计任务与事实行都在（不丢文档）；
  - 关时不跑解析/提取：注入探针 `extractor` 未被调用，仍入库、事实行 `claims` 为空、`extractionMode: rules`。
- 既有冲突检查用例改为显式开启（`autoConflictCheck: true`），对齐新的默认值。
- 改动文件 ESLint `--max-warnings 0` 零告警；`tsc`（electron + renderer）通过。

---

## 附：环境坑（供参考，不影响结果）

- 项目要求 Node 24，本机是 Node 22，直接 `npm install` 会被版本限制挡住，用了 `--engine-strict=false --legacy-peer-deps` 绕过；
- npm 官方源太慢，换了国内镜像 `registry.npmmirror.com`；
- 这些只是装依赖的坎，**跟 bug 本身无关**。
