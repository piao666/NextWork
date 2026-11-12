# 参考资料B：矛盾检测与冲突检测的工程实践现状

> 调研日期：2026-11-08。调研方式：联网检索（web_search 发现 + 正文抓取/PDF 解析核对）。
> 覆盖范围：矛盾检测/NLI、事实表示与提取质量、RAG 多源冲突、去重与版本演进、评测方法学、企业知识治理。
> 引用编号见附录来源清单；正文中 `[S1]` 形式标注。凡标「二手」者为非一手页面（数据集卡、聚合站），其余为一手论文/官方文档/官方仓库。

---

## 一、结论先行

1. **矛盾检测不是 NLI 的子任务，而是一组异质子任务。** de Marneffe 等 2008 把矛盾分成 10 个类型、两大类：反义/否定/数值日期不匹配属"可用封闭词表或数据自动判"的易类；factive/modal、结构、词汇、世界知识属"需要句子语义模型"的难类。在 RTE3 test 上，难类召回只有 0%–21.1%（词汇类 0/12），易类 28.6%–60%[S1]。本产品把「规则预筛」与「模型裁决」分层的方向与文献一致，但当前 7 种关系是自建本体，缺"矛盾类型"这一层，导致无法按类型配置阈值与话术。

2. **高精度、保守标注是这一任务的行业共识，不是本产品的保守。** de Marneffe 明确写"mark contradictions conservatively"，因为真实语料中冲突率极低，否则假阳性会淹没系统；其系统 RTE1 test P=42.22/R=26.21，RTE3 test P=22.95/R=19.44，仍显著高于 RTE3 12 个参赛系统的均值（P=10.72/R=11.69）[S1]。因此"宁可 uncertain 不误报"有直接实证支持。

3. **"条件矛盾"必须显式建模时间与范围，否则无法与"版本演进"区分。** 2008 年的类型学没有 valid-time 维度；而工业界的标准解法是 bitemporal：区分"事实何时为真（actual/valid time）"与"我们何时知道（record time）"，两者独立演进[S13]。本产品把 `effectiveFrom` 当日期值、supersedes 靠批次顺序，正是缺这一层的典型症状。

4. **LLM 自报置信度不能直接当阈值用。** Xiong 等（ICLR 2024）在 5 类数据集、5 个模型上实测：LLM 口述置信普遍过度自信；即便用一致性/人类启发式提示缓解，黑盒方法失败预测 AUROC 仅 0.522–0.605，且没有一种方法稳定占优[S4]。本产品"不用模型自报置信度、用外部信号交叉"的既有决策有直接证据。

5. **LLM 做"提取 + 裁决"有效，但必须允许弃权。** Claimify（ACL 2025）三阶段（选择→消歧→分解）在 6,490 句人工标注上达到句级覆盖准确率 91.8%/macro-F1 91.2，元素级 87.9%/83.7，抽取 claim 的蕴含率 99.0%；关键设计是把"无法消歧"的句子直接丢弃（最多 5.4%）而不是猜[S5]。对本产品的含义：uncertain 应是一个**有明确触发条件的弃权态**，而不是分数落在中段的副产品。

6. **现成 NLI 模型不能直接拿 claim 对 claim 判。** Claimify 附录报告：用 roberta-large SNLI/MNLI/FEVER/ANLI 模型，以原句为前提、claim 为假设，会把蕴含判成 neutral——因为原句里的"it"没有指明指代对象，缺少 decontextualization[S5]。这解释了为什么"同义词/指代/省略"未归一化时，双路裁决会大量产生假 neutral 或假矛盾。

7. **抽取质量的瓶颈是覆盖与去语境化，不是"抽得准"。** FActScore（ChatGPT 传记事实支持率仅 58%）[S6]、SAFE（与人工一致率 72%，在 100 例分歧上胜 76%）[S7]、Claimify 都把评测拆成"原子性/可支持性/覆盖/去语境化"四维[S5]。本产品 claim 置信恒 0.6、maxClaims=50 且无覆盖率指标，无法回答"这段文档有多少可核事实被漏掉"。

8. **数值/单位/时间要在抽取时归一化，并保留原值。** SUTime 在 TempEval-3 上识别 relaxed F1 90.32，但**值归一化准确率只有 74.60**（HeidelTime 78.58）[S11]——"识别容易、归一化难"是量化事实的普遍规律。知识库侧的 QL 方法则把数量事实按 KB schema 的目标单位输出为 normalized quantity facts[S12]。这两条直接对应本产品待办的"区间/约数/相对时间/单位"。

9. **去重必须分三层，三层不可互相替代。** 字节哈希（已有 SHA-1/SHA-256）解决"同一文件"；近似指纹（MinHash/SimHash）解决"改了几句话的副本"；记录级 Fellegi-Sunter + blocking 解决"同一实体不同写法"[S14][S15]。Elasticsearch 的 min_hash 过滤器默认 512 桶、对 k-shingle 取每桶最小哈希[S14]，是可落地的近似层参数起点。

10. **冲突检测的评测集应当"人造注入 + 人工复核"，并同时报告 P/R、弃权率与校准误差。** de Marneffe 用人标注的 RTE 对（NIST 与其复核 κ=0.81）[S1]；ClashEval 用 1,200+ 问题、对答案做"从细微到 blatant"的定向扰动[S9]；Claimify 用 3 人标注、Krippendorff α 从 0.44 练到 0.72（高置信子集 0.86）[S5]。校准侧用 ECE，温度缩放是最小代价的有效基线[S10]。

---

## 二、分主题综述

### 2.1 矛盾检测与 NLI

#### 2.1.1 定义与类型学：什么算"矛盾"

de Marneffe, Rafferty & Manning（ACL-08）给出的操作性定义不是严格逻辑定义，而是"两句话同时为真的可能性极低"（extremely unlikely to be true simultaneously）：例如 "Sally sold a boat to John" 与 "John sold a boat to Sally" 被判为矛盾，尽管逻辑上可能互售[S1]。这个宽松定义**恰好匹配"同一事件的不同描述之间找不一致"的工程场景**，也是本产品"冲突"而非"逻辑矛盾"的学术依据。

该文另一个被广泛忽略的贡献是**事件共指是矛盾检测的前置条件**：两句话必须指同一事件才可能矛盾；在缺上下文时，兼容的名词短语应默认共指（"a woman" 默认同一人）。此外它主张识别**嵌入式矛盾**（"John 认为自己无能" vs "老板认为 John 没得到机会"）——两句可同时为真，但被引述的内容互相冲突[S1]。这对企业文档很关键：会议纪要转述、周报引用他人结论都会产生这种"引用内矛盾"。

类型学与实测召回（RTE3 test）[S1]：

| 大类 | 类型 | 判据 | RTE3 test 召回 |
| --- | --- | --- | --- |
| 易（封闭资源可判） | 反义词 | WordNet/VerbOcean 反义 | 42.9%（3/7） |
| 易 | 否定 | 极性/否定词 | 60.0%（3/5） |
| 易 | 数值/日期不匹配 | 数值比较 | 28.6%（2/7） |
| 难（需语义模型） | factive/modal | 叙实动词、情态 | 10.0%（1/10） |
| 难 | 结构/论元角色 | 谁对谁做了什么 | 21.1%（4/19） |
| 难 | 词汇对比 | 蕴含式反义短语 | 0.0%（0/12） |
| 难 | 世界知识 | 外部常识 | 8.3%（1/12） |

两个可直接借鉴的工程结论：① **易类用规则、难类用模型**，且两类的阈值应不同；② 结构类特征贡献了 RTE3 test 中超过 75% 的精度错误（36 个非矛盾被判矛盾）[S1]——本产品"主语+谓语字符串精确相等"的匹配，恰恰最容易在结构类上产生假匹配。

#### 2.1.2 从句子级到文档级

DocNLI（Yin, Radev & Xiong，Findings ACL 2021）把 premise 固定为**整篇文档**，hypothesis 从单句到数百词的段落；数据由多种 NLP 任务转换而来、覆盖多体裁，并刻意压低句级 NLI 数据集常见的 artifact。实验显示：不做微调、仅用 DocNLI 预训练的模型在句级基准上仍有竞争力，并能泛化到需要文档级推理的域外任务[S2]。

对本地知识库的直接含义：**"整篇 vs 整篇"比较是可行且被验证过的任务形式**，不必先切成句对；但文档级前提会稀释证据位置，因此需要"证据句定位"配合（DocInfer 一类工作用句间图 + 段落剪枝做证据选择，可作为后续优化方向，本次未展开核验）。

#### 2.1.3 中文 NLI 资源与可用性

OCNLI（Findings EMNLP 2020）是第一个大规模**原生中文** NLI 数据集：约 56,000 个人工标注句对，标注者为语言学专业母语者，不使用机器翻译或非专家标注；即便最好的中文预训练模型也比人类低约 12 个绝对点[S3]。这一点很重要：**中文 NLI 的模型上限仍明显低于人类**，把中文 NLI 模型当"自动裁判"会系统性漏判。

配套资源（二手整理，仅用于规模对照）[S19]：OCNLI train 50,437 / dev 2,950；CMNLI（译自 XNLI+MNLI）train 391,783 / dev 12,241，已被 OCNLI 取代作为 CLUE 主 NLI 任务；CSNLI（译自 SNLI）约 54.6 万。工程上：**原生中文数据量小两个数量级**，直接用翻译数据训练会引入翻译腔 artifact，这与 DocNLI 强调的 artifact 问题同源。

#### 2.1.4 LLM 当裁判的可靠性与校准

Xiong 等（ICLR 2024）系统拆解了黑盒置信诱导的三要素：提示策略、采样方法、一致性聚合；在 5 类数据集 × 5 个模型（含 GPT-4、LLaMA 2 Chat）上评测校准与失败预测[S4]。关键结论：

- 口述置信**系统性过度自信**，作者归因于模仿人类表达习惯；
- 模型能力越强，校准与失败预测越好，但**专业领域仍最差**；
- 人类启发式提示、多响应一致性、更好的聚合可缓解，但**没有一种方法在所有设置下占优**；
- 白盒（logprob）优于黑盒，但差距不大：AUROC 0.522 vs 0.605[S4]。

校准的度量与基线来自 Guo 等（ICML 2017）：现代神经网络"深度/宽度/weight decay/BatchNorm"都会恶化校准；**温度缩放**（单参数 Platt scaling 变体）在多数数据集上出奇有效[S10]。这是 ECE 在事实抽取里最常用的落地方式：在自有标注集上拟合一个温度，把模型分转成可用概率，而不是直接采信模型给的 0–1。

#### 2.1.5 小结：本产品可用的判定分工

| 判定对象 | 可用手段 | 证据 |
| --- | --- | --- |
| 否定/反义/数值日期 | 规则 + 归一化后比较 | 易类召回 28.6–60%[S1] |
| 结构/论元颠倒 | 需要 subject-object 角色校验，不能字符串相等 | 结构类占精度错误 >75%[S1] |
| 引用内矛盾 | 需识别转述/归属（factive/modal） | 难类召回 10%[S1] |
| 跨句/跨段 | 文档级 premise（DocNLI 形式） | [S2] |
| 中文语义相近但不等 | 中文 NLI 模型（低于人类 ~12 点，只作辅助） | [S3] |
| 最终裁决 | LLM + 强制弃权 + 外部信号，不采信自报分 | [S4][S5] |

### 2.2 事实表示与提取质量

#### 2.2.1 Claim decomposition：三种被验证过的拆法

**FActScore**（EMNLP 2023）把长文拆成"原子事实"，计算被可靠知识源支持的比例；人工评测显示 ChatGPT 人物传记仅 58% 原子事实有支持，说明二元好坏判断不足；其自动化版本用检索 + 强模型估计 FActScore，误差 <2%[S6]。可借鉴的是**指标形态**：不是"文档是否冲突"，而是"文档里有多少条可核事实、其中多少条被支持/被反驳"。

**SAFE**（NeurIPS 2024）用 LLM agent 把长回答拆成独立事实，再对每条事实发搜索查询、多步判定是否被搜索结果支持；在约 1.6 万条事实上与众包标注者一致率 72%，在 100 例随机分歧中 SAFE 胜 76%；并提出用 F1 聚合（precision=被支持事实占比，recall=相对用户期望长度的提供率）[S7]。可借鉴的是**"逐条事实独立取证"**，以及 recall 需要一个"期望长度"超参——对本产品即"每篇文档应抽多少事实"的基准。

**Claimify**（ACL 2025）是三者中工程约束最强的：句子切分 → **Selection**（这句有没有可核内容；有混合内容则改写只留可核部分）→ **Disambiguation**（有歧义时，能否用问题+上下文唯一消解；不能则整句丢弃）→ **Decomposition**（拆成去语境化 claim，可用方括号补全隐含信息，如 "John [a celebrity] has called for peace [in the Middle East]"）[S5]。评测在 BingCheck 的 396 个 Copilot 长回答、6,490 句上进行，三个人工标注（Krippendorff α 最终 0.72，高置信子集 0.86）：

| 指标 | Claimify | 次优基线 |
| --- | --- | --- |
| 句级覆盖准确率 / macro-F1 | 91.8 / 91.2 | AFaCTA 81.6 准确率；VeriScore F1 78.9 |
| 元素级覆盖准确率 / macro-F1 | 87.9 / 83.7 | DnD 76.9；VeriScore 62.5 |
| 抽取 claim 的蕴含率 | 99.0% | DnD 89.1；SAFE 96.6 |
| 判为"无法消歧"比例 | ≤5.4% | — |
| 分解后无 claim 比例 | 0.8% | — |

消融很关键：去掉 Selection，元素级覆盖从 83.7 掉到 54.4；去掉 Disambiguation 掉到 75.9[S5]。**"先判断这句该不该抽"比"抽得更细"更能提升质量**——这直接支持本产品"规则产出少时再启用模型提取"的分流，而不是全量模型抽取。

#### 2.2.2 表格事实

TAT-QA（ACL 2021）从真实财报构造"表格 + 文本"混合 QA，答案需要加减乘除、计数、比较排序等数值推理；其 TAGOP 模型用序列标注抽表格单元格与文本 span，再用聚合算子做符号推理，F1 58.0，比此前最好基线绝对提升 11.1 点，但仍远低于人类专家[S8]。可借鉴的是**表示形态**：一行 = 一个 (行实体, 列属性, 单元格值, 单位) 的四元组，而不是把表格拍平成句子再切句——后者正是本产品当前的做法，会把表头与数据行切断，产生"2024 | 30%"这类无主事实。

#### 2.2.3 时间表达式解析与归一化

SUTime（Chang & Manning）是规则型 temporal tagger，基于 token 上的正则模式与有限自动机，输出 TIMEX3 及归一化 value；在 TempEval-3 Task A（英文）上：识别 relaxed F1 90.32、strict F1 79.57；**value 归一化准确率 74.60**、type F1 80.29[S11]。同表的 HeidelTime 归一化更好（value 78.58），说明"识别"与"归一化"是两个可分开优化的子问题，且归一化是瓶颈。

中文侧，Time-NLP（GitHub，661 stars）是中文语句时间语义识别的常用开源实现，定位就是"分析中文语句，识别话语中提到的时间"[S16]。工程上它解决的是"下月起/本周五/三个月后"这类相对表达 → 绝对区间；但**它不解决"这个时间是事实的有效期还是文档的发布时间"**——这需要 schema 层区分（见 2.4）。

#### 2.2.4 单位与数值归一化

任务提到的"百度 QFact"未检索到可核实的一手页面，不作引用。可核实的一手工作是把**数量事实**写入知识库的 QL 方法（WWW 2022，Enhancing Knowledge Bases with Quantity Facts）：输入语料 + KB + 待填充的数量关系及其目标单位集合（如 meter/feet/kilometer），输出**按 KB schema 目标单位归一化后的 quantity facts**，以 Wikidata 为 KB 验证[S12]。其工程含义有三点：

1. 归一化不是"转成 SI"，而是"转成**目标知识库 schema 声明的单位**"；
2. 必须保留原值、原单位、归一化值与换算依据（否则用户看到的 30% 与 0.3 会被当成冲突）；
3. 区间与约数（"约 50 人"、"50–60 人"）需要区间表示，不能压成点值——这一点在 TAT-QA 的数值推理里同样是前提[S8]。

### 2.3 RAG 多源冲突的工程处理

#### 2.3.1 学术侧：冲突的三种来源

Xu 等（EMNLP 2024）把 LLM 的知识冲突分为三类：**context-memory**（检索到的上下文 vs 参数知识）、**inter-context**（多篇检索文档之间）、**intra-memory**（模型内部知识自相矛盾）[S17]。本产品的场景主要是 inter-context（本地文档之间）与少量 context-memory（模型世界知识 vs 文档），这决定了：

- 不需要解决"模型信自己还是信文档"的偏好问题（那是 context-memory 的核心），
- 但**必须解决"两篇文档谁更可信"**，而这不是 NLI 能回答的，是来源分级与时间新鲜度问题。

#### 2.3.2 模型对冲突证据的脆弱性

ClashEval（NeurIPS 2024）构造了 1,200+ 问题、覆盖 6 个域（药物剂量、奥运记录、地点等），对上下文中答案做"从细微到 blatant"的定向扰动，测 6 个强模型（含 GPT-4o）[S9]。三个可直接引用的结论：

1. 当检索内容错误时，模型**超过 60% 的概率采纳错误内容、覆盖自己原本正确的先验**；
2. 错误越离谱（偏离真值越大），模型反而越不易采纳；
3. 模型对初始答案越不自信（token 概率越低），越容易采纳检索内容[S9]。

对本产品的含义：**"模型裁决"在证据片段本身含错时会放大错误**，所以"双边证据 + 原文可见"的硬约束是必要的；同时"细微错误"（差 1 个单位、差 1 个版本号）恰恰是最危险的一类，而它正是归一化能解决的。

#### 2.3.3 检索端处理：文献与框架现状

可核实的一手材料集中在"入库前去重"而非"检索时消解冲突"：Elasticsearch 的 min_hash token filter 在索引分析阶段为 token 流生成 MinHash 签名（默认 512 桶、每桶保留 1 个最小哈希，输入建议为 k-shingle），用于估计文档相似度[S14]；Haystack 的 DocumentStore 用 `DuplicatePolicy`（NONE/OVERWRITE/FAIL/SKIP）按文档 ID 定义写入冲突策略[S18]。

**诚实说明**：本次未检索到 Glean/Weaviate/Azure 官方文档中关于"知识冲突裁决"的机制性描述（公开博客多为产品叙事，不含阈值/流程细节），因此不引用为证据。可确认的行业事实是：主流框架把冲突处理放在**写入策略**（skip/overwrite/fail）与**新鲜度排序**（时间衰减）两层，而不是语义裁决层。

### 2.4 去重与版本演进

#### 2.4.1 三层去重

| 层 | 方法 | 解决 | 代价 | 来源 |
| --- | --- | --- | --- | --- |
| 字节 | SHA-1/SHA-256 | 同一文件重复上传 | 零 | 本产品已有 |
| 近似 | MinHash / SimHash | 改了几段、格式转换、另存 | 低 | [S14] |
| 实体/记录 | Fellegi-Sunter + blocking | 同一实体不同写法/不同表 | 中 | [S15] |

Splink 是 Fellegi-Sunter 模型的开源实现：为每个比较字段估计 **m 概率**（真实匹配对中该字段一致的概率）与 **u 概率**（非匹配对中一致的概率），由二者导出 match weight，再用 EM 或标签估计参数；blocking 用于把 O(n²) 比较降到可承受规模[S15]。其文档强调"probabilistic vs deterministic"的分工：确定性规则用于高置信字段（如统一社会信用代码），概率模型用于姓名/地址这类噪声字段。

#### 2.4.2 版本演进：bitemporal 与 supersede

Fowler 的 bitemporal 表述最清晰：**actual time**（事实在现实中何时为真）与 **record time**（我们的记录何时得知）是两个独立维度；补录一次"2 月 15 日已涨薪"会在 record time 上新增一条，而不改写 actual time 的历史[S13]。这正好对应本产品的两个失败模式：

- `effectiveFrom` 被当作日期值本身 → 混淆了 actual time 与"文档里写的日期"；
- supersedes 方向靠批次顺序/ mtime → 用 record time 冒充 actual time。

工程落地建议（结合 [S13][S15]）：文档表保留 `valid_from/valid_to`（内容声称的有效期）与 `recorded_at/superseded_by`（系统认知时间与替代指针），冲突判定时先按 valid time 判断"是否同一时间窗"，再按 record time 判断"谁更新"。

#### 2.4.3 写入策略

Haystack 的四种策略可直接映射为本产品的入库动作[NONE=交给存储默认；OVERWRITE=新覆盖旧；FAIL=报错；SKIP=保留旧][S18]。本产品当前的"排除优先 + 用户选择"相当于人工版 OVERWRITE/SKIP，但缺"版本链"——覆盖后无法回溯"这条事实被谁替代"。

### 2.5 评测方法学

#### 2.5.1 评测集怎么造

三种被验证的做法：

1. **复用既有标注对 + 事后复核**：de Marneffe 直接用 RTE1/2/3 的 dev/test，统计其中矛盾对数量（如 RTE1 dev1 48/287、RTE2 dev 111/800、RTE3 test 72/800），并与 NIST 标注做一致性检验（κ=0.81）[S1]。优点是可比、便宜；缺点是矛盾类型分布不受控。
2. **定向扰动注入**：ClashEval 对正确答案做"细微→ blatant"的分级扰动，从而能画"错误程度 vs 采纳率"曲线[S9]。对本产品：可对已入库文档做"改一个数字/改一个日期/改一个否定词/换主客体"四类注入，得到按类型的召回。
3. **人工全标 + 一致性控制**：Claimify 用 3 名标注者、两轮练习、Krippendorff α 从 0.44 提升到 0.72（高置信 0.86）[S5]。说明**冲突/可核性标注本身需要训练**，不能临时拉人标。

#### 2.5.2 指标

- **P/R 而非准确率**：冲突率极低时准确率无意义（全判"无冲突"即可 99%）。de Marneffe 只报 P/R 就是这个原因[S1]。
- **弃权率**：Claimify 把"无法消歧"单列（≤5.4%）[S5]；本产品应把 uncertain 单列，并报告"uncertain 中有多少经人工复核为真冲突"。
- **校准误差 ECE**：把"置信度分桶 → 桶内实际正确率"与对角线比较；温度缩放是最小代价基线[S10]。在事实抽取里，ECE 应作用于"claim 被支持"的概率，而不是文档级分数。
- **覆盖率**：FActScore 的"原子事实被支持比例"[S6] 与 Claimify 的"元素级覆盖"[S5] 都说明：只报 precision 会奖励"少抽"。

### 2.6 企业知识治理实践

可核实的一手证据有限，能确认的三条：

1. **写入期治理是主流**：Elasticsearch 在 ingest/analysis 阶段做 MinHash 指纹[S14]，Haystack 在 DocumentStore 层定义 DuplicatePolicy[S18]——即"先保证库里没有重复/过期副本"，而不是"查询时裁决"。
2. **时间维度是治理的核心**：bitemporal 把"事实有效"与"记录可知"分开，是审计与回溯的通用解法[S13]；知识库的"新鲜度加权"本质是 record time 的单调函数。
3. **知识图谱一致性**：本次未能取得 SHACL/Wikibase 约束等规范页面的可读正文（403/超时），故不引用具体条款；可确认的是 LLM 知识冲突研究把 intra-memory 冲突单列为一类问题[S17]，说明"同一 KB 内部自相矛盾"是被承认的独立治理对象。

**结论性判断**：企业侧公开材料普遍停留在"连接器 + 权限 + 新鲜度排序"，**语义级冲突裁决没有可引用的公开机制文档**。这既是本产品可以做差异化的空间，也意味着不能靠"对标某厂商"来论证方案，只能靠自建评测。

---

## 三、交叉综合：对本产品管线的逐环节建议

> 说明：以下"预期收益"为依据文献的定性推断，不是本产品实测；落地前需用 2.5 的方法自建小评测集验证。

### 3.1 提取（`localKnowledgeExtractor.ts`）

| 现状问题 | 可借鉴手段 | 来源 | 预期收益 | 代价/风险 |
| --- | --- | --- | --- | --- |
| 纯规则词典，claim 置信恒 0.6 | 引入 Claimify 式三阶段：先判"这句有没有可核内容"，再消歧，再分解；规则命中作为 Selection 的高置信通道 | [S5] | 元素级覆盖可从"未知"变为可测；减少把不可核句子（寒暄、计划）抽成 claim | 需模型调用；需为中文写 Selection 提示 |
| maxClaims=50 截断且无覆盖指标 | 记录"每段可核事实覆盖率"，超限时降覆盖率而非静默截断 | [S5][S6] | 让"检测不完整"可量化，替代二值 `parseCoverage` | 需定义"可核"的中文判定标准 |
| 表格拍平成文本切句 | 一行 → (行实体, 列属性, 值, 单位) 四元组；表头作为属性名注入 | [S8] | 消除"30%"无主事实；数值比较可用 | 需处理合并单元格、多级表头 |
| 日期谓词兜底"时间"，`effectiveFrom` 当值 | 抽 triple 时区分 `valid_from/valid_to`（内容声称）与 `observed_at`（文档时间） | [S13] | supersedes 与 contradicts 可分 | 需改 schema 与下游卡片 |

### 3.2 归一化（当前缺失）

| 现状问题 | 可借鉴手段 | 来源 | 预期收益 | 代价/风险 |
| --- | --- | --- | --- | --- |
| 谓词/主体无同义词表 | 三张别名表先做，规则匹配即可受益（不依赖模型） | [S1]（易类靠封闭资源）+ 工程常识 | 匹配召回直接提升 | 维护成本；需版本化 |
| 相对时间"下月起/至 2026-12" | 引入中文时间解析（Time-NLP 类）→ 绝对区间；保留原文 | [S16][S11] | 时间类冲突可判 | 解析错会把"约"变成"精确"，需保留原文并标 derived |
| 数值仅严格相等 | 归一化到 schema 目标单位 + 区间表示；比较时区分"不等"与"不相容" | [S12][S8] | 30% vs 0.3 不再误报 | 单位词表需覆盖业务域 |
| 无"约/至少/最多"修饰 | 修饰词 → 区间/下界/上界；冲突判定用区间相交 | [S12] | 减少"约 50"vs"50"的假冲突 | 中文修饰词歧义（"以上"含不含本数） |

### 3.3 候选匹配（`localKnowledgeMatcher.ts`）

| 现状问题 | 可借鉴手段 | 来源 | 预期收益 | 代价/风险 |
| --- | --- | --- | --- | --- |
| `subject|predicate` 字符串精确相等 | 归一化后 key + 倒排；同 key 多事实全配（修 break） | [S15]（blocking 思想） | 消除"只配第一条"的漏配 | 需控制笛卡尔积 |
| 同义词配不上 | 别名表 + 编辑距离/字符 n-gram 兜底 | [S14]（shingle 思路） | 超时时间/timeout 可配 | 误配上升，需阈值 |
| 文档级粗筛靠同名/同路径 | 用"同目录 + 同类型 + 高相似"作 supersede 候选先验（团队文档已有此假设） | [S13] | 减少全量两两比较 | 依赖分类侧标签质量 |

### 3.4 规则预筛与裁决（`localConflictJudge.ts`）

| 现状问题 | 可借鉴手段 | 来源 | 预期收益 | 代价/风险 |
| --- | --- | --- | --- | --- |
| 七条件真冲突，无类型标签 | 加"矛盾类型"维度：否定/反义/数值/结构/引用内/世界知识；按类型配阈值 | [S1] | 可解释、可分别调参；结构类单独收紧 | 需改内部结构（展示不变） |
| 结构类（主客颠倒）易假匹配 | 校验 subject/object 角色，不只看词面 | [S1]（结构类占精度错误 >75%） | 降低最危险的一类误报 | 需依存/角色信息，规则难做 |
| supports 永不输出 | 可先做"同值同单位 → supports"，再扩到"包含关系" | [S5]（蕴含判定） | 关系分布更真实 | 需避免把 complements 判成 supports |
| supersedes 不分方向 | valid time 重叠判断 + record time 比较 + 版本号数值 | [S13] | 方向正确率提升 | 需文档元数据（mtime 不可靠） |

### 3.5 模型第二意见与置信融合（`knowledgeAuditModelClient.ts`）

| 现状问题 | 可借鉴手段 | 来源 | 预期收益 | 代价/风险 |
| --- | --- | --- | --- | --- |
| 模型分与规则分直接融合 | **保守取低**（min）或按来源加权；模型分只在上调时需额外证据 | [S4] | 避免模型过度自信拉高总分 | 可能压低召回 |
| 无自一致性校验 | 同输入采样 3 次，一致才采信；不一致降为 uncertain | [S4] | 失败预测 AUROC 可提升（0.52→0.61 量级） | 3 倍成本，需限流 |
| 采信模型自报置信 | 不采信；改用"证据是否双边、单位是否归一、是否类型可判"等外部信号 | [S4][S5] | 置信更可校准 | 需定义信号 |
| 模型只见片段 | 给模型"归一化后的三元组 + 原文句 + 文档时间"，而非纯片段 | [S5]（去语境化） | 减少因缺指代判 neutral | 输入变长，需截断策略 |

### 3.6 卡片与放行

| 现状 | 建议 | 来源 |
| --- | --- | --- |
| 卡片只显两侧原文（K02 决策） | 保持；但内部记录"矛盾类型 + 归一化差异（如 30% vs 0.3）"用于放行校验与复盘 | [S1][S12] |
| uncertain 是分数副产品 | 改为**有触发条件的弃权态**：不可消歧、证据不全、单位不可比、类型属难类且模型不确定 | [S5] |
| 无版本链 | 记录 `superseded_by` 指针，覆盖后可回溯 | [S13][S18] |

### 3.7 评测（当前空白）

建议最小可行评测集（1–2 天可做）：

1. 从现有 230 篇中抽 30 篇，人工造 60 对：20 对真冲突（否定/数值/日期/结构各 5）、20 对版本演进（supersede）、20 对互补/无关。
2. 另做 40 对"扰动注入"：对同一文档改数字、改日期、加否定、换主客体（借鉴 ClashEval 的分级扰动）[S9]。
3. 指标：按类型的 P/R、uncertain 占比、uncertain 中真冲突比例；规则 vs 规则+模型两档对照。
4. 校准：把内部置信分 5 桶，算 ECE；若 >0.1，先做温度缩放再谈阈值[S10]。
5. 一致性：两人独立标 20% 样本，报 Cohen's κ；低于 0.6 先改标注手册（Claimify 经验：α 0.44→0.72 靠两轮练习）[S5]。

---

## 附录：来源清单

| # | 题目 | Venue/仓库 | 年份 | URL | 要点 |
| --- | --- | --- | --- | --- | --- |
| S1 | Finding Contradictions in Text | ACL-08 HLT, pp.1039–1047 | 2008 | https://aclanthology.org/P08-1118/ | 矛盾的操作性定义（"同时为真极不可能"）；10 类型/两大类；事件共指与嵌入式矛盾；RTE3 test P22.95/R19.44 高于参赛均值 10.72/11.69；结构类占精度错误 >75%；难类召回 0–21.1% |
| S2 | DocNLI: A Large-scale Dataset for Document-level NLI | Findings ACL-IJCNLP 2021, pp.4913–4922 | 2021 | https://arxiv.org/abs/2106.09449 | premise 恒为整篇文档、hypothesis 单句到数百词；多任务转换、artifact 少；不微调也可迁移句级基准与域外文档级任务；代码 github.com/salesforce/DocNLI |
| S3 | OCNLI: Original Chinese Natural Language Inference | Findings EMNLP 2020 | 2020 | https://aclanthology.org/2020.findings-emnlp.314/ | 首个大规模原生中文 NLI，约 56,000 句对，母语语言学标注者、无翻译；最好中文模型仍低于人类约 12 绝对点 |
| S4 | Can LLMs Express Their Uncertainty? An Empirical Evaluation of Confidence Elicitation in LLMs | ICLR 2024 | 2024 | https://arxiv.org/abs/2306.13063 | 口述置信系统性过度自信；5 数据集×5 模型；白盒 vs 黑盒失败预测 AUROC 0.522 vs 0.605；无方法稳定占优；专业领域最差 |
| S5 | Towards Effective Extraction and Evaluation of Factual Claims（Claimify） | ACL 2025 Long, pp.6996–7045 | 2025 | https://aclanthology.org/2025.acl-long.348/ | 三阶段 选择/消歧/分解；6,490 句、396 个 Copilot 回答；句级 91.8/91.2、元素级 87.9/83.7、蕴含 99.0%；不可消歧 ≤5.4%；去 Selection 元素覆盖 83.7→54.4；附录报告现成 NLI 因缺指代误判 neutral |
| S6 | FActScore: Fine-grained Atomic Evaluation of Factual Precision | EMNLP 2023 | 2023 | https://arxiv.org/abs/2305.14251 | 拆原子事实、算被可靠源支持比例；ChatGPT 传记仅 58%；自动估计误差 <2% |
| S7 | Long-form factuality in large language models（LongFact + SAFE） | NeurIPS 2024 | 2024 | https://arxiv.org/abs/2403.18802 | LLM agent 逐条事实发搜索查询判定；约 1.6 万事实与人工一致率 72%，100 例分歧胜 76%；提出 precision/recall 的 F1 聚合 |
| S8 | TAT-QA: QA Benchmark on Hybrid Tabular and Textual Content in Finance | ACL 2021 | 2021 | https://arxiv.org/abs/2105.07624 | 真实财报表格+文本，需加减乘除/计数/排序；TAGOP 抽单元格与 span + 聚合算子，F1 58.0（+11.1 绝对），仍远低于专家 |
| S9 | ClashEval: Quantifying the tug-of-war between internal prior and external evidence | NeurIPS 2024 | 2024 | https://arxiv.org/abs/2404.10198 | 1,200+ 问题/6 域，对上下文答案做细微→blatant 扰动；模型 >60% 采纳错误检索内容覆盖正确先验；错误越离谱越不采纳；初始越不自信越易采纳 |
| S10 | On Calibration of Modern Neural Networks | ICML 2017 | 2017 | https://arxiv.org/abs/1706.04599 | 现代网络校准差；深度/宽度/weight decay/BatchNorm 影响校准；温度缩放（单参数）多数数据集上有效；ECE 的事实标准来源 |
| S11 | SUTime: Evaluation in TempEval-3 | *SEM/SemEval 2013, pp.78–82 | 2013 | https://aclanthology.org/S13-2013.pdf | 规则型 temporal tagger；识别 relaxed F1 90.32、strict 79.57；value 归一化准确率 74.60、type F1 80.29；HeidelTime 归一化更好（78.58）→ 识别易、归一化难 |
| S12 | Enhancing Knowledge Bases with Quantity Facts（QL） | WWW 2022 | 2022 | https://dl.acm.org/doi/10.1145/3485447.3511932 | 输入语料+KB+目标单位集合，输出按 schema 目标单位归一化的 quantity facts；以 Wikidata 验证；说明归一化目标是 KB schema 而非 SI |
| S13 | Bitemporal History | martinfowler.com | 2021 | https://www.martinfowler.com/articles/bitemporal-history.html | actual time（事实何时为真）与 record time（何时得知）两维；补录不改写历史；追溯性变更的处理与存储 |
| S14 | MinHash token filter | Elasticsearch Reference | 持续更新 | https://www.elastic.co/guide/en/elasticsearch/reference/current/analysis-minhash-tokenfilter.html | 对 token 流生成 MinHash 签名估相似度；默认 bucket_count=512、hash_count=1、hash_set_size=1；建议输入为 k-shingle；提高 bucket 提精度、提 hash_count 提召回 |
| S15 | The Fellegi-Sunter Model（Splink 文档） | Splink / Ministry of Justice UK | 持续更新 | https://moj-analytical-services.github.io/splink/topic_guides/theory/fellegi_sunter.html | m 概率/u 概率→match weight→match probability；EM 或标签估参；blocking 降复杂度；确定性规则与概率模型分工 |
| S16 | Time-NLP（中文时间语义识别） | GitHub shinyke/Time-NLP | — | https://github.com/shinyke/Time-NLP | 中文语句相对时间识别（"下月起"类）；661 stars；仅解决识别，不解决"有效期 vs 发布时间" |
| S17 | Knowledge Conflicts for LLMs: A Survey | EMNLP 2024 | 2024 | https://aclanthology.org/2024.emnlp-main.486 | 冲突三分：context-memory / inter-context / intra-memory；本产品主要处 inter-context；intra-memory 说明 KB 内部自相矛盾是独立治理对象 |
| S18 | Document Store / DuplicatePolicy | Haystack 3.x 官方文档 | 持续更新 | https://docs.haystack.deepset.ai/docs/document-store | 同 ID 文档写入策略 NONE/OVERWRITE/FAIL/SKIP；写入期治理而非查询期裁决 |
| S19 | chinese-semantic-textual-similarity 数据集卡（二手） | Hugging Face / DMetaSoul | — | https://huggingface.co/datasets/DMetaSoul/chinese-semantic-textual-similarity | OCNLI 50,437/2,950；CMNLI 391,783/12,241（已被 OCNLI 取代为 CLUE 主 NLI）；CSNLI 545,833/9,314/9,176；仅用于规模对照 |

**来源统计**：19 条，其中一手论文/官方文档/官方仓库 18 条（94.7%），二手 1 条（S19）。检索与核对方式：web_search 发现 → 官方页面正文抓取 → 论文 PDF 解析核对数字（S1、S5、S11 为全文解析）。

**未取得/未引用的材料（留底）**：
- "百度 QFact"：未检索到可核实的一手页面，未引用。
- W3C SHACL 规范、schema.org `supersededBy`：抓取返回 403/超时，未引用条款细节。
- Glean / Weaviate / Azure AI Search 关于"知识冲突"的机制文档：公开页面为产品叙事，无阈值/流程细节，未作为证据。
- LlamaIndex IngestionPipeline 去重文档：抓取超时，未引用；其 docstore 去重属同类机制，可用 [S18] 代表。

## 术语表

| 术语 | 中文名 | 一句解释 |
| --- | --- | --- |
| NLI | 自然语言推理 | 判断"前提"与"假设"是蕴含、中立还是矛盾的任务；矛盾检测是其分支 |
| premise / hypothesis | 前提 / 假设 | NLI 的两个输入：被依据的原文与待判定的陈述 |
| RTE | 文本蕴含识别 | NLI 的前身任务；RTE1/2/3 为其历届公开评测集 |
| SNLI / MNLI / ANLI | 三个经典 NLI 数据集 | 图像描述、多领域、对抗难例三种来源；后面模型常用它们预训练 |
| OCNLI | 原生中文 NLI | 约 5.6 万条中文母语标注的句对，中文任务的主要参照 |
| DocNLI | 文档级 NLI | premise 恒为整篇文档的 NLI 数据集 |
| 蕴含 / 中立 / 矛盾 | entailment / neutral / contradiction | NLI 的三分类标签；"前提成立时假设必然成立 / 不确定 / 两者不能同时为真" |
| 事实一致性（FC） | factual consistency | 生成文本与其来源信息不冲突的程度（与真实性互补） |
| relaxed / strict F1 | 宽松 / 严格 F1 | 评测口径：宽松允许边界小误差，严格要求完全一致；"识别容易、归一化难"即两口径的差距 |
| TIMEX3 | 时间标注标准 | 时间表达式的标准表示格式，时间解析器对外输出它的目标 |
| AUROC | ROC 曲线下面积 | "把对与错分开"的能力指标，0.5 约等于瞎猜，1 完美 |
| ECE / 温度缩放 | 期望校准误差 / 单参数校准法 | ECE：自报置信度与实际正确率的偏差；温度缩放：用一个参数把分数整体映射成可靠概率的最低成本校准 |
| Cohen's κ / Krippendorff α | 标注一致性指标 | 两个（组）人判断的一致程度：约 0 为随机，1 完全一致，低于 0.6 说明标注定义不清 |
| k-shingle | k 元片段 | 把文本切成连续 k 个单位的小片段序列，是近似重复比较的输入 |
| MinHash | 最小哈希 | 对片段集合生成指纹，用于近似判断两文本是否高度重合 |
| blocking / 倒排 | 分块 / 倒排索引 | 分块：把两两比较剪成只比同一块内候选；倒排：从词到包含它的文档列表，实现快速候选查找 |
| m / u 概率（Fellegi–Sunter） | 匹配 / 非匹配概率 | 某字段在真实匹配对与非匹配对中一致的概率；由两者算出该字段"值相同"在判重时的分量 |
| TAGOP | 表格数值推理模型 | TAT-QA 论文自带基线：标注表格单元格与文本片段再用算子做加减计数 |
| P / R / F1（macro） | 精确率 / 召回率 / 调和平均 | P：报出来的问题里多少是真的；R：真问题里多少被找到；macro 平均对每个类等重，小类影响大 |
