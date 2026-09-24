# 01 · 修改前后字符与 Token 统计

日期：2026-09-20（增量补正版）
适用代码库：`nextclaw-electron-web/`
原始交付基线：分支 `feature/8.1-merge-initial`，提交 `900491bafa2be413d9a832a0bdf7ceceb6d631ff`
**当前复核基线：分支 `feature/8.1-merge-initial`，提交 `bbed15b068e2d1a197e44ae3b14c453cd9205d8b`**
统计算法：Unicode code point 数（等价于 Node.js `Array.from(text).length`），不是 UTF-16 `text.length`。
交付模式：文案方案交付。本轮没有修改任何业务源码，全部建议稿只存在于本 output 目录。

> **本版相比第一版的三处口径修正**（详见 §2.3、§2.4、§4）：
> 1. 第一版的「提示词侧可确认的常驻上下文净减少 6,527 字符 / 4,308 估算 token」（原文如此）是把建议稿当作已生效代码后的**理论文件级收益**，不是运行时实测值；本版改名为「理论文件级收益」，并补上新增段的成本。第一版的 6,527 由 Core 46、身份 78、语言 188 和两段钉钉规则 6,215 相加得到，**没有扣除新增的 242 字符钉钉最小规则**；本版 Core 收益又由 46 调整为 11，因此正确的已连接场景理论净减少是 `6,527 - 242 - 35 = 6,250` 字符（见 §4.2）。默认模板基线不参与这项合计，单独见场景 C。
> 2. 第一版的默认模板基线取自历史请求快照（6,312 字符），当时误判「本工作区不存在 `openclaw/` 源码与 `vendor/openclaw-runtime/`」。当前 HEAD 两者都存在，本版改用源码仓真实模板重算（见 §2.4）。
> 3. 第一版只报减少、未报新增。本版把当前 HEAD 已实现的两项真实变化拆到 §4.1 单独列出，其中一项是**增加**（`950c2357` 的 580 字符文件交付规则）。

---

## 1. 统计口径声明

### 1.1 字符数

统一使用 **Unicode code point 数**，即 `Array.from(text).length`。历史样本 `系统提示词.txt` / `你好完整请求.txt` 中出现的中文全部落在 BMP 内，因此 code point 数与 UTF-16 code unit 数相同；本轮建议稿同样未使用任何 BMP 外字符。两套口径在本轮数据上数值一致，但报告口径仍统一声明为 code point。

**换行归一**：仓库内多个文件使用 CRLF。统计前统一把 `\r\n` 归一为 `\n`（`SKILL.md`、`SYSTEM_PROMPT.md` 等），使前后两次统计可比。若按磁盘原始字节口径统计，CRLF 文件会多出与行数相同的 `\r` 字符（例如 `SKILLs/skill-creator/SKILL.md` 归一后 32,778 字符，原始 33,270 字符）。本报告不混用两套口径。

### 1.2 Token 数（**估算值，不是精确值**）

- 当前机器已安装 `node_modules`，`npm` / `npx` / Vitest 均可用；但 `package.json` 没有与实际运行模型明确绑定的 tokenizer。`package-lock.json` 中虽存在传递依赖 `@tokenizer/token`，没有证据表明它对应本产品每轮实际选用模型的分词器，因此本报告不把它产生的数字冒充精确 token。
- 按执行规划要求「若无法获得实际模型 tokenizer，输出估算 token，明确算法和误差」，本报告全部 token 数字标记为 **估算 token**。
- 估算算法（修改前后使用同一算法）：
  ```text
  estimatedTokens = ceil(ASCII字符数 / 4) + CJK字符数 * 1 + ceil(其他非ASCII字符数 / 2)
  ```
  其中 CJK 指 `U+3000–U+303F`、`U+3400–U+4DBF`、`U+4E00–U+9FFF`、`U+F900–U+FAFF`、`U+FF00–U+FFEF`。本轮各项均使用这一公式计算；交付包不依赖未随附的统计脚本。
- 误差范围：英文为主文本约 ±10%，中文为主文本约 ±15%。**任何 token 数字都不得用于计费、SLA 或与供应商账单核对。**
- 精确 token 必须由工程侧在真实环境下用与实际模型匹配的 tokenizer 或运行时 usage 字段补齐（见 `08-工程接入交接说明与真实环境回归清单.md`）。

### 1.3 请求快照可用性说明（重要）

执行规划与提示词工程师任务单都引用了 `docs/error/first-turn-prompt/long_text_B4DAFDEB-41BE-44F7-BFC1-A4A5CE22F2DD.txt` 作为「当前完整上下文样本」。**该文件在当前工作区不存在**（`docs/error/first-turn-prompt/` 下只有 `first-turn-prompt-assembly-v2026.8.1.md`、`first-turn-prompt-refactor-test-cases-v2026.8.1.md`、`question.md` 三个文件）。因此本报告的「修改前」有两条证据链，二者不混用：

- **历史样本锚点**（§6）：`docs/首轮提示词二次瘦身/系统提示词.txt`（system prompt，反转义后 32,492 字符）与 `docs/首轮提示词二次瘦身/你好完整请求.txt`（完整首轮请求，130,070 字符，含工具 schema）。这两份来自历史 commit，**只能作为历史问题样本**。
- **当前 HEAD 源码实测**（§2、§2.4、§3）：直接读当前工作区真实文件，用于描述「现在到底有多少」。本版新增的模板、session cwd、文件交付三类数字全部走这条链。

工程侧接入后必须用全新用户目录重新抓取最新版首轮请求，见 `08-工程接入交接说明与真实环境回归清单.md`。

---

## 2. 常驻来源 prompt：修改前后对比

### 2.1 主表（**理论文件级**，接入建议稿后才成立）

| 来源 | 来源文件 | 修改前字符 | 修改后字符 | 减少字符 | 减少比例 | 修改前估算 token | 修改后估算 token | 减少估算 token |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Core Prompt | `resources/SYSTEM_PROMPT.md` | 867 | 856 | 11 | 1.3% | 694 | 714 | −20（即增加 20） |
| 产品身份策略 | `src/shared/branding/identityPrompt.ts` | 407 | 329 | 78 | 19.2% | 359 | 293 | 66 |
| 语言纪律（managed） | `src/main/libs/openclawConfigSync.ts:542 · MANAGED_LANGUAGE_POLICY_PROMPT` | 188 | 0 | 188 | 100.0% | 145 | 0 | 145 |
| 钉钉回执保真（managed） | `src/main/libs/openclawConfigSync.ts:551 · MANAGED_DINGTALK_RECEIPT_FIDELITY_PROMPT` | 945 | 0 | 945 | 100.0% | 822 | 0 | 822 |
| 钉钉能力双轨（managed） | `src/main/libs/openclawConfigSync.ts:574 · MANAGED_DINGTALK_MESSAGING_PROMPT` | 5270 | 0 | 5270 | 100.0% | 3258 | 0 | 3258 |
| 钉钉最小条件规则（新增） | `src/main/libs/openclawConfigSync.ts（建议新增常量）` | 0 | 242 | −242（即增加 242） | 新增 | 0 | 222 | −222（即增加 222） |

上表「减少字符」列为正的才是净减少；最后一行为**净增加**（`242` 字符 / `222` 估算 token），必须在结算时减去。

### 2.2 未变动的无条件常驻段（本轮不动，仅登记）

| 来源 | 来源文件 | 字符 | 估算 token | 本轮处置 |
| --- | --- | ---: | ---: | --- |
| Multi-Step Task Plan Discipline | `openclawConfigSync.ts:439 · MANAGED_MULTISTEP_PLAN_DISCIPLINE_PROMPT` | 1397 | 351 | 未修改（见 `05`） |
| Ask Before Assuming | `openclawConfigSync.ts:475 · MANAGED_ASK_BEFORE_ASSUME_PROMPT` | 705 | 177 | 未修改（见 `05`） |

### 2.3 默认工作区模板（工程侧接入后才生效，不计入提示词侧当前收益）

| 来源 | 来源文件 | 修改前字符 | 修改后字符 | 减少字符 | 减少比例 | 说明 |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| 源码仓 OpenClaw 默认模板 | `openclaw/docs/reference/templates/AGENTS.md`（当前 HEAD 实测，含 frontmatter） | 8058 | 380 | 7678 | 95.3% | 需工程侧先实现模板最小化与迁移（见 `04` 第 5 节） |
| 同上 · 去掉 frontmatter 后 | 同上（`stripTemplateFrontMatter` 之后） | 7926 | 380 | 7546 | 95.2% | 同上 |
| 同上 · **实际写入工作区的本体** | 同上（再去掉 Heartbeat/Automations 段之后） | **6254** | 380 | 5874 | 93.9% | **这是唯一有意义的「修改前」基线** |
| `FALLBACK_OPENCLAW_AGENTS_TEMPLATE` | `openclawConfigSync.ts:688` | 1341 | 380 | 961 | 71.7% | 同上；仅当读不到模板文件时使用 |

### 2.4 默认 `AGENTS.md` 模板基线的三类证据（**本版重写**）

第一版这里写的是「本工作区不存在 `vendor/openclaw-runtime/`，也不存在同级 `openclaw/` 源码检出」。**该结论在当前 HEAD 已不成立，本版撤销该结论。** 当前 HEAD 下三类证据都存在，且必须分开陈述，**不得把其中任意两类未经验证地视为相同**：

| # | 证据类别 | 当前 HEAD 下的实际路径 | 实测字符 | 关系 |
| --- | --- | --- | ---: | --- |
| A | **源码仓 OpenClaw 默认模板** | `openclaw/docs/reference/templates/AGENTS.md` | 8058 | 开发者可编辑的源 |
| B | **App fallback 常量** | `openclawConfigSync.ts:688 · FALLBACK_OPENCLAW_AGENTS_TEMPLATE` | 1341 | 与 A **完全不同**的一份文本，仅在读不到模板文件时使用 |
| C | **打包后运行时内模板** | `vendor/openclaw-runtime/current/docs/reference/templates/AGENTS.md` | 8058 | 与 A **已校验为逐字节相同**（`md5 e8ef29d4d6f474dfe7c2f2349e2eb618`，两份文件一致），但这是**本次实测的结论**，不是可以默认成立的前提 |

三类证据的校验命令与结果：

```text
$ md5sum openclaw/docs/reference/templates/AGENTS.md \
         vendor/openclaw-runtime/current/docs/reference/templates/AGENTS.md
e8ef29d4d6f474dfe7c2f2349e2eb618 *openclaw/docs/reference/templates/AGENTS.md
e8ef29d4d6f474dfe7c2f2349e2eb618 *vendor/openclaw-runtime/current/docs/reference/templates/AGENTS.md
```

**为什么 A 与 C 一致也仍要分开写**：`vendor/openclaw-runtime/current/` 是构建产物（同目录另有 `win-x64/`），下一次打包可能升级 OpenClaw 版本并替换该文件。工程侧做模板最小化时，**必须以届时实际打包进去的那一份重新核对一次基线**，不能引用本节的历史 md5。

**A 到「实际写入工作区」的四段流水线**（每段的字符数都是当前 HEAD 实测）：

| 阶段 | 处理函数 | 字符 | 相比上一阶段 |
| --- | --- | ---: | ---: |
| 1. 模板文件原文（含 frontmatter） | — | 8058 | — |
| 2. 去掉 frontmatter | `stripTemplateFrontMatter()`（`openclawConfigSync.ts:737`） | 7926 | −132 |
| 3. 去掉 Heartbeat / Automations 段 | `stripProactiveHeartbeatSection()`（`openclawHeartbeatRepair.ts`；标题集合 `['## 💓 Heartbeats - Be Proactive!', '## Automations - Be Proactive']`） | **6254** | −1672 |
| 4. 若阶段 1 读不到文件 | `FALLBACK_OPENCLAW_AGENTS_TEMPLATE`（`openclawConfigSync.ts:688`） | 1341 | 另一条分支，不进入 2、3 |

**结论**：本报告此后一律以 **6254 字符** 作为「默认模板修改前」的基线，以 **380 字符** 作为建议稿。历史请求快照里的 6,282 / 6,312 字符只能保留为历史实测（见 §6），不得再用来替代当前源码模板基线。

**同时必须保留的一条硬约束**：模板最小化与迁移逻辑**不得覆盖用户自定义的 `AGENTS.md`、`SOUL.md`、`USER.md`、`IDENTITY.md`**。当前 `syncAgentsMd()` 会把托管标记 `<!-- LobsterAI managed: do not edit below this line -->` 上方内容提取为 `userContent`，除 `stripProactiveHeartbeatSection()` 精确剥离已知主动心跳段外予以保留，并重建标记下方的 managed 段（`openclawConfigSync.ts:4190-4204`）。因此：新工作区可直接改用最小默认模板；历史工作区若要清理标记上方的旧默认模板，不能只靠标记边界，必须先可靠识别为“未被用户修改的已知默认版本”才可替换，无法确认时一律保留。

---

## 3. Skill 索引成本：修改前后对比

运行时 Skill 索引取值规则（`src/main/main.ts:4157`）：`descriptionZh?.trim() || description`，随后在 `turnSkillRouter.ts` 中压平空白并截断到 320 字符。

**本轮按「不改变现有取值字段、不引入新字段」的口径改写描述**，字段选择规则见 §3.2。下表按该口径计算。

| 指标 | 修改前 | 修改后 | 变化 |
| --- | ---: | ---: | ---: |
| 进入索引的已启用 Skill 数 | 30 | 30 | 0 |
| 索引 description 字符合计（按运行时截断规则） | 5011 | 4218 | −793 |
| 索引 description 估算 token 合计 | 1442 | 1276 | −166 |
| 索引 description 平均字符数 | 167.0 | 140.6 | −26.4 |

### 3.1 单个 Skill 的对照

| Skill 目录 | 修改前索引取值字段 | 建议写入字段 | 修改前索引字符 | 修改后索引字符 | 变化 |
| --- | --- | --- | ---: | ---: | ---: |
| `article-writer` | `description` | `description` | 149 | 144 | −5 |
| `canvas-design` | `description` | `description` | 126 | 135 | +9 |
| `content-planner` | `description` | `description` | 152 | 121 | −31 |
| `create-plan` | `description` | `description` | 91 | 153 | +62 |
| `daily-trending` | `description` | `description` | 159 | 119 | −40 |
| `develop-web-game` | `description` | `description` | 298 | 165 | −133 |
| `dingtalk-orchestrator` | `descriptionZh` | `descriptionZh` | 96 | 136 | +40 |
| `docx` | `description` | `description` | 96 | 126 | +30 |
| `films-search` | `description` | `description` | 244 | 146 | −98 |
| `frontend-design` | `description` | `description` | 127 | 119 | −8 |
| `imap-smtp-email` | `description` | `description` | 281 | 160 | −121 |
| `local-tools` | `description` | `description` | 151 | 121 | −30 |
| `music-search` | `description` | `description` | 228 | 138 | −90 |
| `pdf` | `description` | `description` | 252 | 126 | −126 |
| `playwright` | `description` | `description` | 209 | 176 | −33 |
| `pptx` | `description` | `description` | 108 | 139 | +31 |
| `qwen-image` | `description` | `description` | 120 | 143 | +23 |
| `remotion` | `description` | `description` | 53 | 104 | +51 |
| `seedance` | `description` | `description` | 127 | 116 | −11 |
| `seedream` | `description` | `description` | 155 | 175 | +20 |
| `skill-creator` | `description` | `description` | 320 | 164 | −156 |
| `skill-vetter` | `description` | `description` | 181 | 155 | −26 |
| `stock-analyzer` | `description` | `description` | 318 | 174 | −144 |
| `stock-announcements` | `description` | `description` | 112 | 85 | −27 |
| `stock-explorer` | `description` | `description` | 232 | 156 | −76 |
| `technology-search` | `description` | `description` | 112 | 168 | +56 |
| `weather` | `description` | `description` | 128 | 152 | +24 |
| `web-search` | `description` | `description` | 159 | 179 | +20 |
| `xlsx` | `description` | `description` | 110 | 131 | +21 |
| `youdaonote` | `description` | `description` | 117 | 92 | −25 |
| **合计** | | | **5011** | **4218** | **−793** |

变短 18 项、变长 12 项、持平 0 项。变长的条目都是原文完全没有排除边界、或含无关身份词与底层实现细节的条目（如 `create-plan`、`remotion`、`technology-search`）；这些新增字符换的是路由准确率，不是描述臃肿。

### 3.2 索引描述的字段选择规则

运行时索引取 `descriptionZh?.trim() || description`（`src/main/main.ts:4157`）。本轮按「不改变现有取值字段、不引入新字段」的原则处理：

1. **当前索引文本已是中文的条目，保持中文、留在原字段**：`stock-announcements` 与 `youdaonote` 的 `description` 本来就是中文，`dingtalk-orchestrator` 靠 `descriptionZh` 生效。这三项继续写中文，既更短也更稳。
2. **当前索引文本是英文的 27 项，提供压缩后的英文 `description`**，不新增 `descriptionZh`。
3. 路由能力没有损失：`turnSkillRouter.ts` 的筛选提示词已显式要求 `Match across languages by meaning, not only exact words.`，中文提问对英文描述是既有且已在生产运行的匹配路径。执行规划第 5.6 节要求的是「保留中英文语义可匹配性」，不是改成中文。
4. 若产品后续要求「中文优先路由」，可按 `03-Skill-description修改清单与触发边界.md` 第 3 章的「可选中文附录」逐项写入 `descriptionZh`——运行时取值规则会自动优先使用它，不需要改路由代码。注意这不是免费的：中文按 code point 计更短（本轮 32 份建议稿英文合计 4775 字符、中文合计 2742 字符），但按 §1.2 的估算算法，中文每字计 1 估算 token，英文每 4 字符才计 1，折算后中文版本反而更贵（英文约 1203、中文约 2511 估算 token）。本轮因此按英文交付；若产品接受用 token 换中文优先路由，直接采用附录即可。

### 3.3 真正的收益在别处

索引本身的字符变化（−793）不是本轮 Skill 侧的主要收益。主要收益是：

- **边界明确后减少误命中**。修改前 `pdf` 描述里写着 `When Claude needs to fill in a PDF form…`、`develop-web-game` 描述里写着 `Use when Codex is building…`，这类无关身份词会干扰筛选模型；`technology-search` 与 `technology-news-search` 描述几乎同义且同名，会让筛选模型无法区分。
- **误命中的代价极高**：一旦选中，整份 `SKILL.md` 进入上下文——`weather` 3,092 字符、`dingtalk-orchestrator` 5,375 字符、`web-search` 17,704 字符、`skill-creator` 32,778 字符（含 frontmatter 的文件总字符数，换行已统一按 LF 归一；只算正文的口径见 `03-Skill-description修改清单与触发边界.md` 第 5 章）。一次误命中就是索引全量的数倍。
- 因此本节按「索引字符 + 每 Skill 正文长度」两个口径同时评估，后者见 `03-Skill-description修改清单与触发边界.md` 第 4 章。

---

## 4. 收益口径：把「已实现」和「理论」分开

### 4.1 当前 HEAD **已实现**的运行时变化（不需要工程侧再做任何事）

这一节是**能在代码里指认的真实变化**，与建议稿是否被采纳无关。

| 变化 | 来源提交 | 触发条件 | 字符 | 估算 token |
| --- | --- | --- | ---: | ---: |
| 未连接钉钉时不再注入两段钉钉正文 | `bbed15b`（钉钉连接状态条件注入） | `includeDingTalkPolicies === false`，即未连接钉钉 | **−6,215** | −4,080 |
| 已连接钉钉时两段仍完整注入 | `bbed15b` | `includeDingTalkPolicies === true` | 0（无变化） | 0 |
| `[Session working directory]` 段新增 8 行文件交付规则 | `950c2357`（交付文件 markdown 链接纪律） | 存在 session cwd 时（当前实现下**几乎每轮都成立**，见 `04` 第 6 章） | **+580** | +146 |

实现位置：`openclawConfigSync.ts:4185` `if (includeDingTalkPolicies) { sections.push(MANAGED_DINGTALK_RECEIPT_FIDELITY_PROMPT); sections.push(MANAGED_DINGTALK_MESSAGING_PROMPT); }`；session cwd 段在 `src/main/libs/agentEngine/openclawRuntimeAdapter.ts` 的 `[Session working directory]` 数组。

**这两项必须同时陈述**：`bbed15b` 是净减少，`950c2357` 是净增加。第一版报告只写了减少，漏掉了后者。

### 4.2 工程完整接入 Core、身份、语言合并和钉钉下沉建议稿后的**理论文件级收益**

> **口径声明**：下表是**文件级理论值**，前提是工程侧尚未落库的建议稿全部被采纳、条件注入按设计生效。它**不是**运行时实测结果，**不得**写成「当前请求减少了多少」。真实端到端数值必须由工程侧新构建抓包，见 `08` 第 3 节六项指标。

**场景 A：未连接钉钉（普通 WebChat）**

| 段 | 接入前 | 接入后 | 差 |
| --- | ---: | ---: | ---: |
| Core Prompt | 867 | 856 | −11 |
| 产品身份策略 | 407 | 329 | −78 |
| 语言纪律（managed） | 188 | 0 | −188 |
| 钉钉两段 | 0（本场景本就不注入） | 0 | 0 |
| **常驻合计** | **1,462** | **1,185** | **−277** |

**场景 B：已连接钉钉**

| 段 | 接入前 | 接入后 | 差 |
| --- | ---: | ---: | ---: |
| Core Prompt | 867 | 856 | −11 |
| 产品身份策略 | 407 | 329 | −78 |
| 语言纪律（managed） | 188 | 0 | −188 |
| 钉钉回执保真（managed） | 945 | 0 | −945 |
| 钉钉能力双轨（managed） | 5,270 | 0 | −5,270 |
| 钉钉最小条件规则（新增） | 0 | 242 | **+242** |
| **常驻合计** | **7,677** | **1,427** | **−6,250** |

**场景 C：默认工作区模板（与 A/B 独立，需工程侧先做模板最小化与迁移）**

| 段 | 接入前 | 接入后 | 差 |
| --- | ---: | ---: | ---: |
| 默认 `AGENTS.md` 模板本体（实际写入工作区的 6,254 字符） | 6,254 | 380 | −5,874 |
| **模板合计** | **6,254** | **380** | **−5,874** |

**场景 D：`950c2357` 文件交付规则建议稿（与 A/B/C 独立，尚未接入）**

| 段 | 当前实现 | 建议稿 | 理论差值 | 估算 token 差值 |
| --- | ---: | ---: | ---: | ---: |
| session cwd 常驻交付规则 | 580 | 347 | −233 | −59 |
| `FILE_DELIVERY_PROMPT` 条件段 | 193 | 148 | −45 | −41 |

其中常驻段几乎每轮存在；条件段只有命中文件交付门控时才注入。两项不能无条件相加为每轮收益，完整建议稿与合并策略见 `04` 第 6 章。

### 4.3 与历史首轮完整请求的比例（**仅作数量级参照**）

历史样本 `你好完整请求.txt` 的完整首轮请求为 130,070 字符（其中工具 schema 约 96,461、system prompt 32,434、用户消息 1,175）。场景 B 理论减少的 6250 字符约占该历史完整请求的 4.8%，场景 C 的 5874 字符约占 4.5%。

**必须强调**：这是拿历史样本做数量级参照，**不是**在本轮真实请求上测出来的比例。条件注入、模板迁移、Tool Search 目录化落地后的真实端到端数值，必须由工程侧在新构建上重新抓包并按 `08` 第 3 节的六项指标记录。

---

## 5. 不计入常驻成本、但已确认可清理的死代码文案

以下常量在当前 HEAD 源码中只有定义、没有任何生产调用点，因此**不计入本轮节流收益**，只登记为可删除的死代码：

| 常量 | 来源文件（当前 HEAD 行号） | 字符 | 估算 token | 证据 |
| --- | --- | ---: | ---: | --- |
| `_MANAGED_PPTX_BUILD_PROMPT` | `openclawConfigSync.ts:508` | 865 | 219 | `grep -rn` 全仓仅有定义行 |
| `_MANAGED_DELIVERABLE_LINKS_PROMPT` | `openclawConfigSync.ts:523` | ~1,350 | ~350 | 同上（常量含模板插值，未逐字提取） |
| `_MANAGED_MATH_FORMAT_PROMPT` | `openclawConfigSync.ts:636` | 686 | 173 | 同上 |
| `_MANAGED_MEMORY_POLICY_PROMPT` | `openclawConfigSync.ts:652` | 2013 | 541 | 同上 |
| `_buildManagedSkillCreationPrompt` | `openclawConfigSync.ts:459` | — | — | 有定义、无任何调用点（函数） |
| `buildScheduledTaskEnginePrompt` | `src/scheduledTask/enginePrompt.ts` | 949 | 238 | 仅被自身的 `.test.ts` 引用；`syncAgentsMd()` 中没有 push 该 prompt |

**共 6 项，不是 7 项。** 第一版曾把 `MANAGED_WEATHER_TOOL_POLICY_PROMPT`（`openclawConfigSync.ts:492`，464 字符）也列在本表里，**这是错的**：它**有生产调用点**——被 `:4336` 写进**已部署的天气 Skill 文件**（`userData/SKILLs/weather/SKILL.md` 与运行时的 `skills/weather/SKILL.md`）的托管标记下方，源码注释写明「Injected into the DEPLOYED weather skill file … This is the tool prompt layer」。它之所以在第一版被误判，是因为它**走的是「部署 Skill 文件」这条路径，不出现在 `syncAgentsMd()` 的 `sections` 数组里**，所以在首轮常驻统计中看不到它。**「不在统计里」不等于「没有调用点」。**

**但要说清它的当前生效状态（避免反向误导）**：这条写入**被城市澄清门控**。`annotateWeatherSkillFile()` 的第一段就是 `if (!isCityClarifyGateEnabled())`，走的是**剥离**分支——把托管段从已部署文件里删掉（`openclawConfigSync.ts:4322-4334`）。门控开关是 `process.env.COWORK_CITY_CLARIFY_GATE === '1'`，**默认 OFF**（`clarifyGate.ts:113-121`，产品决策 2026-09-15，注释明确写着「The gate code below stays intact so the decision is reversible with one env var」）。所以在默认配置下，这个常量**既不注入、也不常驻，而且会被主动剥离**。

**三段结论**：① 它不是死代码，**不得当死代码删除**；② 默认配置下它不占用任何常驻成本，**不计入本轮收益**；③ 门打开后会注入到天气 Skill 正文（不是 system prompt），同样不给首轮加成本。见 `04` 第 7、8 节与 `05` 第 2.11 节（`05` 该节专门登记了这个门控）。

> **行号口径说明**：上表行号是当前 HEAD `bbed15b068e2d1a197e44ae3b14c453cd9205d8b` 的实测值。第一版报告里的 508/523/636/652/459 在这两个提交后**恰好未发生位移**，但 07/08 中引用的 `sections.push` 位置已从 4175 移到 **4179**。行号仅作辅助，**常量名、函数名与提交号必须同时保留**。

删除这些常量属于工程侧代码清理，不是提示词侧交付条件；提示词侧仅确认「它们当前不在首轮常驻内容里」。

---

## 6. 历史样本锚点（供工程侧复核统计口径）

> **口径警告**：本节全部数字来自历史快照 `docs/首轮提示词二次瘦身/系统提示词.txt`（JSON 反转义后按二级标题切分，code point 计），**不是当前 HEAD 的实测值**。它用来说明「首轮里最大的两块可压缩内容是什么」，**不得**用来替代当前源码模板基线（当前基线见 §2.4，为 6254 字符）。

| 区块 | 字符数 | 备注 |
| --- | ---: | --- |
| OpenClaw 原生 system prompt 主体（`## Tooling` 至 `## Assistant Output Directives`） | 8,686 | 不属于提示词侧可改范围 |
| `# Project Context` 标题块 | 231 | |
| `workspace-main/AGENTS.md`（默认模板 + 全部托管段，含标记行） | 16,220 | 与执行规划第 3 节的 16,212 口径一致 |
| ├ 其中默认 `AGENTS.md` 模板本体 | 6,312 | **历史实测**；当前 HEAD 实际写入值为 6254（§2.4） |
| ├ 其中「产品身份」 | 408 | 本轮建议压到 329 |
| ├ 其中「System Prompt」（含 Core Prompt） | 885 | 本轮建议 Core 压到 856 |
| ├ 其中「语言纪律」 | 189 | 本轮建议删除（语义合并进 Core 的 `## Language`） |
| ├ 其中「Multi-Step Task Plan Discipline」 | 1,398 | 本轮不动（当前实测 1397） |
| ├ 其中「Ask Before Assuming」 | 706 | 本轮不动（当前实测 705） |
| ├ 其中「钉钉回执保真」 | 946 | 本轮建议下沉（当前实测 945） |
| └ 其中「钉钉能力双轨全量清单」 | 5,270 | 本轮建议下沉（当前实测 5270） |
| `SOUL.md` | 1,606 | 用户可自定义，不得覆盖；当前 HEAD 源码模板 1637 字符（见 `04` 第 5 章） |
| `IDENTITY.md` | 347 | 用户可自定义，不得覆盖；当前 HEAD 源码模板 1395 字符 |
| `USER.md` | 967 | 用户可自定义，不得覆盖；当前 HEAD 源码模板 1011 字符 |
| 其余（Silent Replies / Messaging / Conversation Context / Runtime 等） | 4,420 | 不属于提示词侧可改范围 |
| **合计** | **32,492** | 去掉 JSON 转义后的 system prompt 实测值 |

该表证明：钉钉两段（946 + 5,270 = **6215** 字符）与默认 `AGENTS.md` 模板确实是首轮 system prompt 中最大的两块可压缩内容，与执行规划第 5.1、5.2 节判断一致。历史与当前的口径差异见各行备注（例如「钉钉回执保真」历史 946 / 当前实测 945，差 1 字符）。

---

## 7. 结论

1. **当前 HEAD 已实现的变化**（不需要工程侧再做，`§4.1`）：未连接钉钉时不注入两段合计 **6,215 字符 / 4,080 估算 token** 的钉钉正文；已连接时两段仍完整注入。同时 `950c2357` 在存在 session cwd 时**新增** **580 字符 / 146 估算 token** 的文件交付规则。
2. **工程完整接入 Core、身份、语言合并和钉钉下沉建议稿后的理论文件级收益**（`§4.2`，尚未实现，不是实测值）：
   - 未连接钉钉场景：常驻 **1,462 → 1,185**，净减少 **277 字符 / 191 估算 token**。
   - 已连接钉钉场景：常驻 **7,677 → 1,427**，净减少 **6,250 字符 / 4,049 估算 token**。
   - 该净减少**已经扣掉**新增的钉钉最小条件规则（242 字符）。
3. **默认模板最小化**（`§4.2` 场景 C，需工程侧先做迁移）：默认工作区从 **6,254 → 380**，净减少 **5,874 字符**。用户自定义的 `AGENTS.md`、`SOUL.md`、`USER.md`、`IDENTITY.md` 不得被覆盖。
4. **文件交付规则合并建议稿**（`§4.2` 场景 D，尚未实现）：常驻段理论减少 **233 字符 / 59 估算 token**；条件段命中时另减少 **45 字符 / 41 估算 token**。这是 `950c2357` 新增项的独立优化，不并入 Core/钉钉收益。
5. 全部 token 数字为估算值；精确值必须由工程侧在真实环境补齐（`08` 第 3 节）。
6. 第一版的「常驻净减少 6,527 字符 / 4,308 估算 token」**已作废**：① 口径未声明为理论值；② 合计没有扣除新增的 242 字符钉钉最小规则；③ Core 修订后收益由 46 调整为 11；④ Core 的语言语义当时写成了「中文优先」，与 §9.1 要求不符。默认模板基线是另一项独立统计，不参与 6,527 的计算；其历史 6,312 与当前 6,254 的差异见场景 C。本版对应的正确数字见 §4.2。
