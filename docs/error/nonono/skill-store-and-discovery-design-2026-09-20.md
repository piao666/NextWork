# 技能库统一与按需发现设计方案（2026-09-20 · v3.1）

> 依据：2026-09-20 真机排查（网关日志 `[skills] Applying/After skill filter`、会话快照 `session_nodes.entry_json.skillsSnapshot`、`openclaw skills check --json`）。
> 结论一句话：**当前每轮由主进程路由器决定"只放行 1 个技能"，路由放弃时下发 `skillFilter: []`，OpenClaw 会据此清空整个技能目录 → 模型看不见任何本地技能。**
>
> 已并入的决策：
> ① OpenClaw 内置技能**一个都不删**（保留全部 51 个文件），只做**可见性分层**；
> ② 旧的第二段 `routeTurnSkill` **直接删除**，采用单段路由新形态。
> ③ v3.1 补充：对"谁还在写技能状态 / 谁还在拼技能路径 / 谁会话里还有第二份技能数据"做了代码审计，遗漏项见 **§十四 补遗清单**。

---

## 一、现状问题清单（都有实测证据）

| # | 问题 | 证据 |
| --- | --- | --- |
| 1 | **空 filter = 零技能**：`turnSkillIds = selectedSkillId ? [id] : []`，`[]` 被当作显式 allowlist 发给 OpenClaw | 网关日志 `Applying skill filter: (none)` → `After skill filter: (none)` ×8；会话快照 `filter: []` → `prompt` 长度 0 |
| 2 | **id 空间不一致**：索引 id = 目录名（`skillManager.ts:2765`），OpenClaw 按 frontmatter `name` 匹配（`agent-filter.ts:44`） | `remotion`→`remotion-best-practices`、`technology-news-search`→`technology-search`、`88char-search`→`88企业调研` |
| 3 | **索引 ⊄ 目录**：索引来自 LobsterAI 扫盘，加载集合来自 OpenClaw | `qwen-image`/`technology-search` 在 `skills/` 但不在 `skills.config.json`，永不被同步进库 → 路由器能选中、OpenClaw 没有 |
| 4 | **多份真相**：`skills.config.json` + kv `skills_state` + 目录扫描 + `openclaw.json:skills.entries` | `skin-creator` manifest 默认关闭、探针强制选中 → `(none)` |
| 5 | **双 root**：dev 用仓库 `skills/`（5 个候选路径探测），打包用 `Resources/SKILLs`/`app.asar`；运行期两个 root 都参与 `listSkills()` | `skillManager.ts:2864-2894`、`1601-1660` |
| 6 | **运行时内置技能抢优先级 + 可见性无分层**：OpenClaw 自带 `cfmind/skills`（51 个）优先于 `extraDirs`；其中 35 个当前进不了模型目录，但 UI/索引里看不出"可用/缺依赖/已禁用"的区别 | `Skill precedence collision: winner=openclaw-bundled…`；`skills check`：total 85 / modelVisible 49 / missingRequirements 34 / disabled 2 |
| 7 | **提示词成本两极**：filter 命中 = 1 个技能（~700 字符），filter 省略 = 全量 49 个（16,390 字符） | 会话快照对比 |

---

## 二、设计目标与不变量

**目标**
1. 技能只有一个存放位置，dev 与打包后完全一致（同一路径、同一加载方式）。
2. 执行时模型**总能发现**本机拥有的技能，不依赖路由器是否命中。
3. 系统提示词里的技能部分**恒定小**（默认 ≤ 1 KB 量级），全量目录只在模型主动查看时付成本。

**不变量（实现时必须成立）**
- I1：任何一轮 `chat.send` **不得**出现 `skillFilter: []`。语义只有两种——省略（不过滤）或非空 allowlist。
- I2：路由索引 ⊆ OpenClaw 实际可加载集合（`skills.status` 的 modelVisible 集合）。
- I3：per-turn `skillFilter` ⊆ 该 agent 的配置级 allowlist（`mergeSkillFilters` 取交集，写反了会互相抵消）。
- I4：`skill-catalog` 元技能永远在 allowlist 里（发现入口不可被路由裁掉）。
- I5：`skillFilter` 的取值一律是 **skillKey（= frontmatter name）**，永不使用目录名。

---

## 三、总体架构

```mermaid
graph TB
  subgraph 磁盘
    SEED["种子源（只读）<br/>dev: repo/skills<br/>pkg: Resources/SKILLs"]
    STORE["技能库（唯一可写）<br/>&lt;userData&gt;/SKILLs<br/>+ catalog.json<br/>+ skill-catalog/INDEX.md"]
    RT["运行时内置技能<br/>cfmind/skills（全量保留·只读）"]
    OC["OpenClaw 加载器"]
  end
  SEED -->|seed/升级，按 version+hash| STORE
  STORE -->|extraDirs| OC
  RT -->|bundled 源| OC
  OC -->|skills.status| IDX["SkillCatalogService（主进程）<br/>name/skillKey/path/source/eligible"]
  IDX --> ROUTER["路由器：shortlist 1-3 个候选"]
  IDX --> INDEXMD["生成 INDEX.md"]
  IDX --> UI["技能页 UI"]
  ROUTER --> FILTER["chat.send.skillFilter<br/>= 候选 skillKey + skill-catalog"]
```

要点：**加载归 OpenClaw，索引归 `skills.status`，两者之间不再有第三份扫盘逻辑。**

---

## 四、单一技能库（路径统一）

### 4.1 目录布局

```
<userData>/SKILLs/                     ← 唯一可写技能根，也是唯一 extraDir
├── catalog.json                       ← 应用生成：库清单（来源/版本/hash/启用态）
├── skill-catalog/                     ← 应用生成的元技能（发现入口，见 §6）
│   ├── SKILL.md                       ← "何时读 INDEX.md"，描述 ≤ 100 字
│   └── INDEX.md                       ← 全量技能目录（生成物）
├── docx/                              ← source=bundled
├── pdf/
└── <user-installed>/                  ← source=market / user
```

- 目录名保留 `SKILLs`（已被 AGENTS.md 托管段、config sync、打包脚本引用；改名收益低于迁移风险）。
- 新增两个**唯一**解析函数（`src/shared/skills/paths.ts`），全仓统一调用：
  - `resolveSkillStoreRoot()` → `<userData>/SKILLs`
  - `resolveSkillSeedRoot()` → dev: 仓库 `skills/`；打包: `process.resourcesPath/SKILLs`
- 删除 `getBundledSkillsRoot()` 的 5 候选路径探测：运行期**只认 store**，种子目录不再参与 `listSkills()`。

### 4.2 来源与同步规则

| source | 来源 | 同步规则 |
| --- | --- | --- |
| `bundled` | 种子目录 | 启动/升级按 `version` + `contentHash` 比对，变化则整目录覆盖；应用拥有 |
| `market` | 技能市场下载 | 仅安装/升级时写入，应用不覆盖 |
| `user` | 用户或模型自建（skill-creator 产出） | 应用永不覆盖；删除只走用户操作 |
| `generated` | `skill-catalog`（INDEX.md） | 技能集合变化后重写；UI 不可删除 |
| `openclaw` | 运行时内置（见 4.3） | 只读、全量保留；可见性由 OpenClaw eligibility + `skills.entries` 决定，不做文件删除 |

`catalog.json`（取代 `skills.config.json` + kv `skills_state`）：

```json
{
  "version": 2,
  "generatedAt": "2026-09-20T08:00:00.000Z",
  "skills": [
    {
      "dir": "docx",
      "name": "docx",
      "skillKey": "docx",
      "source": "bundled",
      "version": "1.2.0",
      "contentHash": "sha256:…",
      "enabled": true,
      "description": "…",
      "descriptionZh": "…",
      "skillPath": "C:/Users/…/SKILLs/docx/SKILL.md"
    }
  ]
}
```

- 启用态只有一个写入口（改 `catalog.json` → 同步刷新 `openclaw.json:skills.entries`），消除"UI 说启用、配置说禁用"的分裂。
- `skills.config.json` 降级为**纯种子清单**（`defaults.enabled`/`order` 只用于首次落库），不再参与运行期判断。
- 构建期校验：种子清单与实际目录一一对应（当前 `qwen-image`、`technology-search` 就是漏项）。

### 4.3 OpenClaw 内置技能：一个都不删，只做可见性分层（决策 ①）

**规则**：`cfmind/skills` 下的 51 个内置技能**全部保留在磁盘上**，不做任何删除或裁剪。可见性完全交给 OpenClaw 自身的判定 + 配置开关：

| 分类 | 数量 | 模型可见 | 提示词成本 | 处理 |
| --- | --- | --- | --- | --- |
| modelVisible（当前可用） | 16 | 是 | 0（指针模式下不渲染，只在 INDEX.md 里占一行） | 保留；进入路由候选与 INDEX.md |
| missingRequirements（缺 bin/env/config） | 34 | 否（OpenClaw 自动过滤） | 0 | **保留在磁盘**；补齐依赖后自动生效，无需重新打包 |
| ├ 其中 os 不含 win32（darwin 专属） | 7 | 否 | 0 | 同上（Windows 上保持静默） |
| config disabled | 1（`mcporter`） | 否 | 0 | 保留；保持 disabled，用户可自行开启 |

- **不删的理由**：删了就永久失去能力（`ffmpeg`/`jq`/`tmux` 装了就可用；`trello`/`openai-whisper` 配上 key 就可用），而保留的成本是 0 —— 不合格技能在 `filterSkillEntries` 阶段就被剔除，**不会进入系统提示词**（实测：85 个发现项里只有 49 个 modelVisible）。
- **"太多太乱"用分层展示解决，不用删除**：技能页按 `可用 / 缺依赖 / 已禁用` 三组渲染，缺依赖项显示缺什么（`openclaw skills check` 已给出 `missing.bins/env/config` 与安装建议），并给"一键安装依赖"入口。
- **索引与路由只看 modelVisible**（I2），所以内置技能再多也不会让路由候选变脏。
- 取消 v2 的裁剪清单/CI 断言，改为**可见性审计**：启动时记录 `[SkillCatalog] visible=<n> missingRequirements=<n> disabled=<n>`，数值异常（例如可见数突增）打 warn。

**同名冲突（`skill-creator`、`weather`）**：OpenClaw 的合并优先级固定为 workspace > project > personal > managed > **bundled > extraDirs**（`workspace-skill-loader.ts:503-540`），所以运行时副本永远赢过技能库副本。既然不删文件，处理方式是**把"库里那份内容"写进运行时副本，且从运行期移到构建期**：

- 新增构建步骤 `scripts/sync-openclaw-runtime-skills.cjs`：运行时构建完成后，对同名技能（当前 `weather`、`skill-creator`）把技能库/种子目录的内容同步进 `cfmind/skills/<name>/`（整目录覆盖，含 `references/` 等资源）。
- 删除运行期 hack `openclawConfigSync.syncWeatherSkillManagedSection()` 与 `annotateWeatherSkillFile()`（`:4255-4330`）：不再每轮 config sync 反写文件，不再依赖 `<!-- LobsterAI managed skill section -->` 标记。
- 好处：运行时副本仍存在（满足"不删"），内容与库一致，且运行时重建/覆盖由构建期步骤兜住。

---

## 五、索引：唯一真相 = 网关 `skills.status`

**不再用 LobsterAI 扫盘结果当路由索引。** 新增主进程服务 `SkillCatalogService`：

- 数据源：网关 `skills.status`（已有 IPC 在用：`src/main/ipcHandlers/skills/handlers.ts:224`），字段 `{ name, skillKey, description, filePath, baseDir, source, disabled }` + 可见性判定。
- 刷新时机：引擎就绪、技能安装/删除/启停、config sync 之后、网关重连。结果缓存供同步读取（`getEnabledSkillIndex()` 改为读缓存）。
- 对外接口：
  - `listRoutable()` → modelVisible 且非 disabled，供路由候选与 INDEX.md 使用；
  - `assertSubset(ids)` → 校验 I2/I3，孤儿直接丢弃并告警 `[SkillCatalog] dropped unknown id=…`。
- `TurnSkillIndexEntry` 扩展为 `{ id, skillKey, name, description }`：`id` = 目录名（日志/UI），`skillKey` = 下发契约键（I5）。
- UI 技能页同样读该服务，按 `source` + 可见性分组：**可用 / 缺依赖（显示缺什么）/ 已禁用**，与模型可见集合永远一致（这也是"技能太多太乱"的正面解法：不删文件，只把状态说清楚）。

---

## 六、发现层：三层 + 提示词预算

| 层 | 内容 | 每轮提示词成本 | 触发 |
| --- | --- | --- | --- |
| **L0 常驻指针** | `skill-catalog` 元技能（描述 ≤ 100 字，指向 `INDEX.md`） | ~200 字符 | 永远在 |
| **L1 路由放行** | shortlist 命中的 ≤ 3 个技能（OpenClaw 渲染 name+描述+路径） | ~700 字符/个 | 路由器命中 |
| **L2 按需全量** | 模型 `read skill-catalog/INDEX.md` 拿全量目录（50 技能 ≈ 4–6 KB） | 0（未读不计入提示词） | 模型判断需要时 |

- 兜底恒等式：`filter = [候选…, 'skill-catalog']`；**没有候选时 `filter = ['skill-catalog']`**，绝不发 `[]`。
- `skill-catalog/SKILL.md`（生成物）：

```markdown
---
name: skill-catalog
description: 本机已安装技能的完整目录。当任务可能需要专门流程、或你不确定是否存在对应技能时，先读 INDEX.md 再决定；不要一次读多个 SKILL.md。
---

# 技能目录

本机共 {{count}} 个可用技能，清单在 `INDEX.md`（与本文件同目录）。

- 需要专门流程时：`read` 本目录的 `INDEX.md`，按"一句话说明"挑出最匹配的一项，再 `read` 其 SKILL.md 执行。
- 一次只读一个 SKILL.md；只有它明确引用其它技能时才继续读。
- INDEX.md 是本机生成物，不要编辑。
```

- `INDEX.md`（生成物，每行一条，便于 `grep`）：

```markdown
| skill | 一句话 | SKILL.md 绝对路径 |
| --- | --- | --- |
| docx | 创建/编辑/分析 .docx，含修订与批注 | C:/Users/…/SKILLs/docx/SKILL.md |
```

- 为什么不用"技能检索工具"：OpenClaw 核心无本地技能检索工具（已核对 `tools/` 与当前启用的插件；`skills search` 是 ClawHub 远端检索）。目录文件方案零新增工具、零常驻提示词、天然可 grep。

---

## 七、`skillFilter` 契约（修复核心）

| 场景 | 现在 | 新设计 |
| --- | --- | --- |
| 用户显式选择 1..n 个技能 | `[selected…]` | `[selected…, 'skill-catalog']` |
| 自动路由命中 | `[routed]`（只放 1 个，选错即全瞎） | `[候选1..候选3, 'skill-catalog']` |
| 自动路由未命中 / 超时 / 解析失败 | `[]` ← **清空目录** | `['skill-catalog']` |
| 非主 agent、无显式选择 | `undefined`（全量 16 KB） | `['skill-catalog']` |
| plan 模式 | `[]` | `['skill-catalog']` |
| 媒体生成 / workflow / prewarm | 已有独立分支 | 不变（仍走媒体专属指令） |

- 代码落点：`openclawRuntimeAdapter.ts:6236`（`turnSkillIds` 赋值）与 `:6416`（`skillFilter` 转发）；`coworkCapabilitySelection.ts:20-43`（renderer 侧默认值）。
- IM / 原生通道会话（不经 LobsterAI 转发）无法注入 per-turn filter → 在 config sync 里给 `agents.entries.<id>.skills = ['skill-catalog', ...agentSkillIds]`；**注意 I3**，两边都由 `SkillCatalogService` 生成即可保证子集关系。
- 安全网：`agents.entries.main.skillsLimits.maxSkillsPromptChars = 6000`，异常时让 OpenClaw 自动降级为 compact 渲染，而不是按字母序截断（截断会随机丢技能，只作最后防线）。

---

## 八、路由策略：删除 `routeTurnSkill`，改单段路由（决策 ②）

旧形态是两段式 LLM 调用：`shortlistTurnSkills`（31 项索引 → ≤3 候选）→ `routeTurnSkill`（3 选 1 或 null）。第二段只花 ~1.5 s 把候选砍到 1 个，却是第二个失败点，并且"砍错 = 全瞎"。**直接删除，不做开关保留。**

**新形态（单段）**

```
SkillCatalogService.listRoutable()
  → shortlistTurnSkills（1 次 LLM，temperature 0，≤3 候选）
  → skillFilter = [候选 skillKey…, 'skill-catalog']
  → 失败/超时/空候选：skillFilter = ['skill-catalog']
```

**删除清单（精确）**

| 文件 | 删除内容 |
| --- | --- |
| `src/main/libs/agentEngine/turnSkillRouter.ts` | `routeTurnSkill()`、`ROUTER_PROMPT`、`validateSelection()`、`RouteTurnSkillOptions`；保留 `shortlistTurnSkills()`（候选上限改名 `MAX_SHORTLIST = 3`） |
| `src/main/libs/agentEngine/openclawRuntimeAdapter.ts` | 注入项 `routeTurnSkill?`（`:601`）、调用块（`:6221-6229`）；`turnSkillIds` 改为 `candidates.map(c => c.skillKey)`，空则 `[SKILL_CATALOG_ID]` |
| `src/main/libs/agentEngine/turnSkillRouter.test.ts` | 全部 `routeTurnSkill` 用例；保留并扩充 shortlist 用例（含空候选、超时、非 JSON、跨语言匹配） |
| `src/main/libs/agentEngine/openclawRuntimeAdapter.test.ts` | 测试夹具 `routeTurnSkill` 注入（`:3180-3183`、`:3268-3271`）与相关断言（`:7126`、`:7142-7144`、`:7185`、`:7203-7205`、`:7216`、`:7235`、`:7252`） |
| `src/main/libs/agentEngine/turnToolPolicy.ts` + test | 诊断字段 `selectedSkillId` → `skillFilterIds`（直接反映 I1，便于断言） |

**其他调整**
- 候选描述截断 320 → 200 字符（中文技能名 + 一句话足够）。
- 降级原因分档记录：`declined` / `timeout` / `error` / `empty-index`（现在三者都打印 `Candidates none`，无法区分）。
- 路由决策（候选、最终 filter、耗时、降级原因）写入 `routing-ledger`（已有 jsonl 机制），供命中率回归。

---

## 九、openclaw.json 目标片段

```jsonc
{
  "skills": {
    "load": { "extraDirs": ["C:/Users/<u>/AppData/Roaming/<App>/SKILLs"], "watch": true },
    "entries": {
      // 由 catalog.json 派生（内置技能按其当前 enabled 状态写入），键 = frontmatter name
      "docx": { "enabled": true },
      "skill-catalog": { "enabled": true }
      // …
    },
    "limits": { "maxSkillsPromptChars": 6000 }
  },
  "agents": {
    "entries": {
      "main": { "skillsLimits": { "maxSkillsPromptChars": 6000 } }
    }
  }
}
```

---

## 十、分阶段落地

| 阶段 | 内容 | 改动面 | 风险 |
| --- | --- | --- | --- |
| **P0 止血** | 禁止 `[]`（未命中/失败 → `['skill-catalog']`）；索引改 `skillKey`（I5）；`assertSubset` 丢弃孤儿（I2）；删除 `routeTurnSkill` 及其调用与用例；能力提示词集合统一 skillKey（A5）；加 `toolOverrides.skills` 断言（A8） | `turnSkillRouter.ts`、`openclawRuntimeAdapter.ts`、`turnToolPolicy.ts`、`turnCapabilityPrompt.ts`、`main.ts` 索引映射、两个测试文件 | 低，单点可回滚 |
| **P1 统一库** | `resolveSkillStoreRoot/SeedRoot`、`catalog.json`、种子同步改造（manifest 与实际目录构建期校验）、删除多 root 扫描；**删除死代码 `src/main/skillManager.ts`+`skillServices.ts`（A1）**；替换 17 处硬编码路径（A2）；企业同步改走 catalog（A3）；`agents.skillIds` 与 kit 引用迁移 skillKey（A9/A10） | `skillManager.ts`、`openclawConfigSync.ts`、`enterpriseConfigSync.ts`、`coworkUtil.ts`、`computerUseKit.ts`、`ipcHandlers/kits`、`scripts/` | 中，需一次性迁移 + 保留旧 root 兼容读一个版本 |
| **P2 发现层** | `SkillCatalogService`（`skills.status` 缓存）、生成 `skill-catalog/` 与 `INDEX.md`、filter 带候选集、`routing-ledger` 落决策；反向同步规则（A4）；AGENTS.md 托管段改写（A7）；渲染层 location 注入改走服务（A6）；cron/子代理回归（B1/B2） | 新增 `src/main/skills/skillCatalogService.ts`、`openclawConfigSync.ts`、adapter、`selectedSkillRoutingPrompt.ts` | 中 |
| **P3 内置技能治理** | 构建期同名技能同步脚本（`weather`/`skill-creator`）；删除 `syncWeatherSkillManagedSection()`/`annotateWeatherSkillFile()`；技能页三态分组（可用/缺依赖/已禁用）+ 缺依赖一键安装入口；启动可见性审计日志 | `scripts/`、`openclawConfigSync.ts`、`src/renderer/components/skills/` | 中，需打包后冒烟（browser/dingtalk/媒体各一轮） |

---

## 十一、验收标准（可测）

1. `chat.send` 全量扫描：**不存在** `skillFilter: []`（I1）。
2. 索引与 `skills.status` 的 modelVisible 集合差集为空（I2）；构造一个孤儿技能，路由器不得选中它。
3. 当轮系统提示词技能部分：默认 ≤ 1.5 KB；显式选择 ≤ 2 KB；模型主动读 INDEX.md 的轮次 ≤ 8 KB。
4. 提问"你有哪些技能"→ 单轮内能列出全部可用技能（读 INDEX.md 即达）。
5. 路由降级（declined/timeout/error）后，模型仍能在同轮通过 INDEX.md 找到并执行正确技能。
6. 内置技能**零删除**：打包产物 `cfmind/skills` 的目录数与构建输入一致；`openclaw skills check --json` 的 `notInjected`/`blocked` 为空；`disabled` 与 UI 显示一致；`visible + missingRequirements + disabled == total`。
7. `routeTurnSkill` 在仓库内零引用（`rg routeTurnSkill src/` 无结果）。
8. 探针新增"自动发现"用例（不传 `activeSkillIds`，只给自然语言任务），纳入 `docs/skill-live-probe-<date>.json` 对比基线。
9. **提示词缓存**：连续 3 轮普通对话的 `[prompt-cache]` 不再出现 `systemPrompt(system prompt digest changed)` 导致的 cache read 掉底（C1）。
10. **定时任务 / 子代理**：各跑一轮，技能可见集合与主会话一致（B1/B2）；存量会话部署后首轮 `skillsSnapshot.prompt` 非空（B3）。

---

## 十二、风险与回滚

| 风险 | 缓解 |
| --- | --- |
| `skill-catalog` 描述不足以触发模型读取 | P2 先跑 20 轮真机 A/B（有/无指针），把"模型未读目录却硬答"计入指标；不足则在 SKILL.md 描述里加触发词 |
| 内置技能全量保留后可见数突增（例如依赖被装上）导致提示词变大 | 指针模式下提示词只渲染 1–3 + 1 个条目，与总数无关；另有 `maxSkillsPromptChars=6000` 安全网 + 启动审计日志 |
| 同名技能（`weather`/`skill-creator`）内容与技能库不一致 | 构建期整目录同步脚本 + 打包后断言两边 `contentHash` 一致 |
| 用户看到"缺依赖"技能却以为功能坏了 | 技能页三态分组 + 显示缺什么（bin/env/config）+ 一键安装入口 |
| 统一库迁移丢用户技能 | 迁移只移动 `bundled` 来源；`market`/`user` 原地保留；迁移前整目录备份，失败自动回退旧 root |
| 企业配置 overwrite 模式误删用户/市场技能（A3） | 改造后 overwrite 只清 `market`/`user` 且 UI 二次确认；企业技能记 `source=enterprise` |
| 反向同步造成"影子副本"进 UI/索引（A4） | `source=openclaw` 默认不反向同步；入库的记 `source=mirrored` 并在 UI 标注"运行时提供" |
| per-turn filter 与 agent allowlist 交集抵消（I3） | 两者都由 `SkillCatalogService` 生成，config sync 断言 `filter ⊆ allowlist` |
| 全量目录被别的路径带进提示词 | 验收 3 的提示词长度断言纳入 CI 快照测试 |

---

## 十三、Non-goals

- 不做技能市场/安装链路改造（仅保证落库位置与元数据统一）。
- **不删除任何现有技能文件**（含 OpenClaw 内置的 51 个与缺依赖项）：只做可见性分层与展示治理。
- 不做向量/embedding 检索：先用"目录文件 + LLM 短名单"，命中率不足再评估。
- 不改 IM 通道的技能业务逻辑，只统一 allowlist 来源。
- 不重命名 `SKILLs` 目录（另开迁移任务）。

---

## 十四、补遗清单（v3.1 审计补充）

> 对 v3 做了一轮"谁还在写技能状态 / 谁还在拼技能路径 / 谁会话里还有第二份技能数据"的代码审计，以下为遗漏项，均已定位到文件行号，并标注落到哪个阶段。

### 14.1 代码面遗漏（P0/P1 必须一起做）

| # | 遗漏 | 证据 | 落点 |
| --- | --- | --- | --- |
| A1 | **两套技能管理器，其中一套是死代码**：`src/main/skillManager.ts`（2480 行）与 `src/main/skillServices.ts`（490 行）全仓无引用，各自还带一份 `SKILLs` 路径逻辑 | `rg skillManager src` 仅命中 `src/main/skills/*`；`main.ts:585-586` 只用 `./skills/*` | P1：删除死代码，否则"统一路径"改一处还留一处 |
| A2 | **17 处硬编码 `'SKILLs'` 路径**，绕过任何统一解析 | `openclawRuntimeAdapter.ts:6248`（capability prompt 的 `skillsDirPath`）、`coworkUtil.ts:1320`、`openclawConfigSync.ts:450/4110`、`enterpriseConfigSync.ts:850`、`computerUseKit.ts:21`、`ipcHandlers/kits/handlers.ts:39`、`skills/skillServices.ts:208/462-468`、`skills/skillManager.ts:472` | P1：全部改走 `resolveSkillStoreRoot()` |
| A3 | **第四个写库者**：企业配置同步在 overwrite 模式会 `rmSync` 掉库里所有非 bundled 技能，再拷入企业技能 | `enterpriseConfigSync.ts:850-880` | P1：改为走 `catalog.json`；overwrite 只清 `source=market/user` 并需 UI 明示；企业技能记为 `source=enterprise` |
| A4 | **反向同步会造影子副本**：`syncSkillsFromOpenClaw` 把 OpenClaw 技能按 `skillKey` 拷进库，并写 `_meta.json:openclawSourceDir`；运行时内置副本优先级更高，影子副本永远不生效却会进 UI/索引 | `skills/skillManager.ts:1955-2000` | P2：内置技能（`source=openclaw`）默认不反向同步；确需入库时标 `source=mirrored` 并在 UI 标注；`_meta.json` 并入 `catalog.json` |
| A5 | **能力提示词是"半套 name"**：`OFFICE_SKILL_IDS/WEB_SEARCH_SKILL_IDS/WEATHER_SKILL_ID/SKILL_CREATION_SKILL_IDS` 里 `technology-search` 是 frontmatter name，而 `docx/xlsx/pptx` 恰好同名 —— 混用两种 id 空间 | `turnCapabilityPrompt.ts:23-28` | P0：集合统一为 skillKey，并纳入 I5 校验 |
| A6 | **第二条提示词注入路径**：渲染层 `buildSelectedSkillRoutingPrompt` 把选中技能的 `<location>`（来自 LobsterAI 扫盘）写进 systemPrompt，与 L1 重复且路径可能过期 | `selectedSkillRoutingPrompt.ts:17-45`、`CoworkView.tsx:819/1182` | P2：改读 `SkillCatalogService`，并计入提示词预算表 |
| A7 | **AGENTS.md 托管段写死库路径**：要求"新技能建到 `<userData>/SKILLs`"，未提 INDEX.md 与来源规则 | `openclawConfigSync.ts:450-467` | P2：改写为 store root + 来源/INDEX 约定 |
| A8 | **会话级 override 隐患**：`sessionEntry.toolOverrides.skills` 的 `override=false` 优先于 filter，会把路由结果按掉 | `openclaw/src/auto-reply/reply/get-reply.ts:710`、`skills/discovery/agent-filter.ts:44-56` | P0：验收加"会话不得带 `toolOverrides.skills`"断言（当前无写入方，属潜在风险） |
| A9 | **`agents.skillIds` 也是目录 id 空间**：agent 表/`AgentSkillSelector` 存的技能 id 会被直接下发成 filter | `agents` 表、`AgentSkillSelector.tsx`、`openclawRuntimeAdapter.ts:6172-6187` | P1：迁移为 skillKey（含 IM 绑定 agent） |
| A10 | **kit 按 id 引用技能**：如 `skin-creator` 这类内置 kit 技能 id | `src/shared/skin/kit.ts:10`、`skills/handlers.ts` | P1：规范化到 skillKey 后统一校验 |

### 14.2 会话面遗漏（P2 验收必须覆盖）

| # | 遗漏 | 证据 | 落点 |
| --- | --- | --- | --- |
| B1 | **定时任务（cron isolated）走同一套 skillsSnapshot**，I3 改造后 agent allowlist 会同时约束它 | `openclaw/src/cron/isolated-agent/run.ts:242` | P2：回归"定时任务里原有技能仍可用"；必要时给 cron 会话单独 allowlist |
| B2 | **子代理 / `sessions_spawn` 会话**同理，需确认 filter 与 allowlist 一致 | 同上（agent 准备路径） | P2：冒烟 + 验收断言 |
| B3 | **存量会话的 skillsSnapshot 缓存**：filter 变化会自然触发重建，但需断言不会读到旧的空目录快照 | `session_nodes.entry_json.skillsSnapshot`（实测 `filter: []` → `prompt: ""`） | P2：部署后强制刷新一次并断言 `prompt` 非空 |

### 14.3 收益面遗漏（写进方案，用于立项说服）

| # | 遗漏 | 证据 | 落点 |
| --- | --- | --- | --- |
| C1 | **每轮 filter 变化会打断提示词缓存**：系统提示词 digest 一变，缓存整段失效 | 实测 `[prompt-cache] cache read dropped 207872 -> 2048 … systemPrompt(system prompt digest changed)` | 指针模式下 skills 段恒定（`['skill-catalog']`）→ 缓存稳定；列为可测指标（cache read 回升） |
| C2 | **上下文抖动量化**：现状 0 或 16,390 字符二选一，新设计恒定 ~200 字符 + 按需 4–6 KB | 会话快照 + §6 预算表 | 纳入验收 3 的基线对比 |

### 14.4 工程面遗漏

| # | 遗漏 | 落点 |
| --- | --- | --- |
| D1 | **测试改动清单未列全** | P0–P3 各阶段同步改：`skills/skillManager.test.ts`、`openclawConfigSync.runtime.test.ts`、`selectedSkillRoutingPrompt.test.ts`、`coworkCapabilitySelection.test.ts`、`turnCapabilityPrompt.test.ts`、`turnSkillRouter.test.ts`、`openclawRuntimeAdapter.test.ts`；新增 `skillCatalogService.test.ts` |
| D2 | **首启迁移步骤未写细** | P1：生成 `catalog.json` 的算法（扫库 → 合并 kv `skills_state`/`_meta.json`/`skills.entries` → 冲突以用户态优先）、迁移前备份、失败回退旧 root |
| D3 | **灰度开关** | P2：指针模式按 agent 灰度（IM 通道先保持现状），开关进 `cowork_config` |
| D4 | **日志与台账字段约定** | P0/P2：统一 `[SkillCatalog]` / `[SkillRouter]` 前缀；routing-ledger 增加 `filterIds`、`degradeReason`、`promptSkillsChars` |