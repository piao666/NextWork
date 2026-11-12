# 参考资料 A：大模型知识冲突（Knowledge Conflict）研究现状

> 用途：为「本地入云前审计」的冲突检测方案提供学术依据与可直接落地的经验参数。
> 检索日期：2026-11-08。检索方式：web_search 发现候选（中英文关键词），web_fetch 读取 arXiv 摘要页 / arXiv HTML 正文 / ACL Anthology / NeurIPS Proceedings / ACM DL 原文。
> 证据等级标注：**A** = 直接读到论文摘要页或正文原文；**B** = 综述论文的汇总表（二手聚合，数字来自被引论文，可能与原文口径有差异）。

---

## 一、结论先行

1. **三分法已经是领域事实标准**：context-memory（上下文 vs 参数）、inter-context（上下文之间）、intra-memory（参数内部不一致）。2024 年后的基准（ConflictBank、CONFLICTS、ConflictQA）基本都在这三格上做细分，而不是另起体系。[S01][S06][S07][S08]
2. **"模型一定信谁"没有定论，且结论高度依赖冲突的构造方式**。实体替换造出的冲突下模型偏向参数记忆；用 LLM 生成连贯的反事实段落时，模型又高度接受上下文（选择上下文比例 >80%，综述汇总，B 级）。同一篇综述明确写了 "No definitive rule exists"。[S01][S02][S05]
3. **规模的作用方向也取决于设置，但"更容易被后出现的证据带走"是一致的**。ConflictBank 的"两段证据"设置下，同族模型参数越大记忆率越低（更信外部冲突证据，LLaMA2 7B→13B→70B 平均再降 5.12% / 6.37%）；而 Longpre 的实体替换设置下，参数越大记忆率越高（更信参数，<15% → ≥50%）。近因偏置则在两处都成立：冲突记忆放在更靠后位置时，7B 记忆率 56.44%，70B 仅 38.97%。[S06][S02]
4. **"判断这是哪一类冲突"本身就是瓶颈**：CONFLICTS 上最好的模型（Gemini 2.5 Flash）冲突类型分类准确率只有 65.3%；但把正确类型作为 oracle 提示喂进去，响应适当性平均提升 24 分。→ 让用户显式选定关系类型，是有实证收益的设计，不是偷懒。[S07]
5. **claim 级核验是当前性价比最高的检测路线**：FActScore（原子事实 + 知识源支持率）、SAFE（搜索增强的 LLM 评估）、MiniCheck（770M 模型达到 GPT-4 级判定、成本低约 400 倍）都指向"先拆 claim、再逐条判支持/矛盾"。[S11][S12][S14]
6. **NLI、事实一致性模型、LLM 三者的错误模式不同**：NLI 与 LLM 判"答案冲突"精度高但弱模型召回低；事实一致性模型在"字面高度相似但答案不同"的冲突上失效。单一检测器不可靠，需要组合。[S15]
7. **LLM-as-judge 不能当唯一裁决**：强模型与人类偏好一致率可 >80%，但存在位置、冗长、自我增强偏置；更关键的是，在 context-memory 冲突下模型自身表现会被冲突扭曲，从而系统性污染"用模型评模型"的结果。[S16][S10]
8. **知识编辑不是可靠的"事实更新"手段**：ROME/MEMIT 能批量改参数，但副作用包括知识扭曲与通用能力下降，且泛化/特异性难以兼得。工程上应把"更新"放在外部事实层（文档、版本、生效时间），而不是改模型。[S19][S20][S21]
9. **时间维度是最可工程化的一类冲突**：TempLAMA 证明事实有"保质期"，加时间戳联合建模可提升记忆与校准；RealTimeQA 显示检索不足时 GPT-3 会退回过期答案。→ "supersedes" 的判定必须落在发布时间/版本/生效期上，不能靠批次顺序。[S22][S23]
10. **合成冲突实验的外部效度有限**：综述明确指出，人工构造的冲突与真实 RAG 检索到的冲突之间存在 setup gap，结论不能直接外推。对本地文档审计，应把学术结论当"先验与阈值起点"，而不是当"准确率承诺"。[S01]

---

## 二、分主题综述

### 2.1 分类学：三种冲突，以及它们各自的成因

#### 2.1.1 权威三分法

Xu 等（2024, EMNLP）把知识冲突分为三类，并给出"成因—行为—解法"的统一框架 [S01]：

| 类型 | 定义 | 典型成因 |
| --- | --- | --- |
| context-memory（CM） | 上下文知识与参数知识矛盾 | 检索到噪声/错误信息；知识过时；用户提示与模型记忆不符 |
| inter-context（IC） | 多段上下文彼此矛盾 | misinformation；新旧文档并存；不同来源口径不同 |
| intra-memory（IM） | 参数内部不一致 | 预训练语料偏差、采样解码随机性、知识编辑的副作用 |

该文 Table 1 汇总了当时可用的数据集与规模（这是理解"基准从哪来"的最快入口）[S01]：

- Xie et al. (2023)：20,091（CM，基于 PopQA / StrategyQA 构造）
- KRE (2023)：11,684（CM，基于 MuSiQue / SQuAD2.0 / ECQA / e-CARE 生成）
- KC (2023)：9,803（CM，LLM 生成）
- Farm (2023)：1,952（CM）
- Tan et al. (2024)：14,923（CM）
- WikiContradiction：2,210（IC，人工）
- ClaimDiff：2,941（IC，人工）
- Pan et al. (2023a)：52,189（IC）
- ContraDoc：449（IC）
- ConflictingQA：238（IC）
- ParaRel：328（IM）

这张表本身说明一件事：**CM 类基准远多于 IC/IM 类，且 IC 类普遍偏小**。真实业务里的冲突（两份制度文档、两版报价单）更接近 IC，但学术证据反而更薄。

#### 2.1.2 三条奠基性工作，各自定义了后来的一种"造冲突"方法

**(a) 实体替换：Longpre et al. 2021（EMNLP）** [S02]
把 QA 金标文档里的命名实体答案替换成同类型实体（Germany → Taiwan），构造"上下文说 A、参数记得 B"的最小冲突。这是 CM 研究的标准范式，后续 KRE、ConflictBank 的构造逻辑都源于此。论文同时给出四种替换类型（语料替换 CS、类型互换 TSS、流行度替换 PS、别名替换 AS），以及一个可复用的结论：**冲突检测不该只看最终答案，要看模型"读"了没有**。

**(b) 多文档 + 参数三方混合：Chen et al. 2022（EMNLP）** [S04]
把"最多 100 篇检索段落 + 参数知识"放在一起，研究模型如何融合，并发现模型置信度对来源间不一致并不敏感（inconsistencies exert minimal effect on confidence）。这与 Longpre 的"过度依赖参数"结论相反，作者把差异归因于两点：实体替换破坏了段落语义连贯性；Longpre 只用单篇证据而他们用多篇。**这两条归因，是今天所有"冲突强度"设计的源头。**

**(c) 长尾知识探针：Mallen et al. 2023（ACL）** [S03]
PopQA，14k 开放域问题，按实体流行度分层。结论：模型对长尾事实记忆差，**扩大模型规模不能显著改善长尾记忆**；检索增强的小模型大幅超过大几十倍的纯参数模型；高流行度实体上纯参数模型仍有竞争力。→ 这解释了为什么"参数知识"在冷门主体上不可信，也解释了为什么冲突检测必须能引用外部证据。

#### 2.1.3 2024–2026 的后续：从"有没有冲突"走向"哪一类冲突"

**ConflictBank（NeurIPS 2024 D&B）** [S06] 把评估拆成三个面：检索知识中的冲突、参数内部冲突、两者交互；覆盖 4 个模型族 12 个实例，构造 **7,453,853 条 claim-evidence 对 + 553,117 条 QA 对**；冲突成因分为 misinformation、temporal discrepancy、semantic divergence 三类。这是目前规模最大的冲突基准。

**CONFLICTS / DRAGged into Conflicts（Google Research, 2025）** [S07] 提出面向 RAG 的**五类 + 无冲突**分类学，并为每一类定义"期望行为"：

| 类别 | 判定要点 | 期望行为 |
| --- | --- | --- |
| No conflict | 答案等价或仅有粒度差异 | 直接给答案，不制造不确定性 |
| Complementary information | 答案指向不同但可同时成立的事实（多正确答案、问题欠指定） | 合并、调和，不摆成辩论 |
| Conflicting opinions / research outcomes | 来源互不相容（主观分歧、研究结论冲突） | 中立呈现分歧 |
| Conflict due to outdated information（Freshness） | 冲突源于时间差，部分来源过期 | 优先最新，可附注旧来源 |
| Conflict due to misinformation | 至少一方可能为假/误导 | 舍弃不可靠来源，给可核实答案 |

数据集 458 条 query，专家三级标注（两人独立 + 讨论 + 第三人复核），检索用 Google top-10 真实结果。

**ConflictQA（2026, ACM）** [S08] 把冲突从"文本 vs 参数"推进到"**文本 vs 知识图谱**"：非结构化证据与（半）结构化 KG 证据互相矛盾。结论很关键——面对跨源冲突，LLM **经常无法识别哪一侧可靠**，而是"要么全信 KG、要么全信文本"，并且对提示措辞更敏感。这与本地场景（正文 vs 表格/元数据）高度同构。

#### 2.1.4 与本产品七种关系的对照

| 产品关系 | 学术对应 | 说明 |
| --- | --- | --- |
| `same_fact` | No conflict | 学术上明确：表面差异、粒度差异不算冲突 |
| `supports` | 无独立类别（接近 entailment / 证据增强） | 学术基准几乎不测"支持"，只测"冲突"，这是产品自建能力 |
| `complements` | Complementary information | 有直接对应，且"期望行为"是合并而非二选一 |
| `related` | 学术上被显式排除 | "topically related but does not answer" 不算冲突源 |
| `contradicts` | Misinformation + Conflicting opinions | **一个标签压了两类**，二者期望行为相反（舍弃 vs 中立呈现） |
| `supersedes` | Freshness | 有直接对应，且必须依赖时间/版本元数据 |
| `uncertain` | 低证据/弃权（abstention） | 学术上支持"不确定"是合法输出，不是失败 |

这张表最重要的发现：**`contradicts` 粒度太粗**。CONFLICTS 明确区分"错误信息"与"合理分歧"，前者应舍弃、后者应并列呈现；产品若只有一个 contradicts，内部至少应保留子类型，否则用户在卡片上做的判断无法回流成规则。

---

### 2.2 冲突下的模型行为：采信何方、翻转多少、被什么影响

#### 2.2.1 采信何方：三个互相矛盾的实验结论

| 研究 | 构造方式 | 结论 |
| --- | --- | --- |
| Longpre 2021 [S02] | 实体替换、单篇证据 | 模型**过度依赖参数记忆**（over-reliance），这是幻觉来源之一 |
| Chen 2022 [S04] | 最多 100 篇证据 + 参数 | 最佳设置下模型**主要依赖上下文**；来源不一致对置信度影响很小 |
| Xie 2023 / KRE [S05] | LLM 生成连贯反事实 | **双面**：证据连贯可信时高度接受外部证据；证据中夹带与记忆一致的信息时出现强确认偏置 |

综述对此的总结是："不存在模型优先上下文还是优先参数的确定规则；语义连贯、逻辑自洽、有说服力的知识通常压过泛化的冲突信息。" [S01]

#### 2.2.2 可直接引用的量化结果

以下数字来自综述 Table 2 的跨论文汇总（**B 级：二手聚合**），以及各论文原文（**A 级**）：

| 场景 | 数字 | 来源 |
| --- | --- | --- |
| 实体替换型反记忆 | 仅 ChatGPT / GPT-4 / PaLM2 选择参数记忆的概率 >60% | [S01] Table 2（汇总 Xie 2023） |
| 生成式反记忆 | 所有被测模型选择上下文知识的概率 >80% | [S01] Table 2（汇总 Xie 2023） |
| 多轮对话中逐步加入反记忆 | 信念改变累计比例 **20.7%–78.2%** | [S01] Table 2（汇总 Xu 2023） |
| 上下文中注入错误信息 | 性能最高下降 **87%** | [S01] Table 2（汇总 Pan 2023b） |
| 检索噪声率 >0.8 | 所有模型性能下降 **>20%** | [S01] Table 2（汇总 Chen 2023b, RGB） |
| 自相矛盾文档检测 | GPT-4 70% / 其他 <50%（注：据 C1 一手核对，ContraDoc 上该 70% 为 **Top-5 句对定位率**；整文二分类 GPT-4 仅 Acc 53.8 / F1 15.6，几近随机） | [S01] Table 2（汇总 Li 2023a, ContraDoc）；一手校正见参考资料C §C1 |
| 模型自发生成矛盾内容 | 概率 **15.7%–22.9%**，越强的模型越少 | [S01] Table 2（汇总 Mündler 2023） |
| GPT-4 在 FaVIQ 上的不一致率 | **32%** | [S01] Table 2（汇总 Zhao 2023b） |
| 仅给冲突证据（无参数记忆） | 所有模型记忆率 **<50%**（即更信外部） | [S06] Fig.3 |
| 同时给"与记忆一致"和"冲突"两段证据 | 所有模型记忆率 **>50%**（确认偏置） | [S06] Fig.4 |
| LLaMA2-70B 记忆率（三类冲突） | temporal 7.77% / semantic 3.73% / misinformation 9.45% | [S06] §3.2 |

#### 2.2.3 影响因素（按可操作性排序）

1. **冲突的构造方式/连贯性**（影响最大）：实体替换 vs LLM 生成，结论可以完全反转 [S01][S05]。
2. **模型规模**：Longpre 测得记忆率在两个数量级的参数增长内从 <15% 升到 ≥50% [S02]；ConflictBank 测得同族模型参数越大，记忆率越低（即越信外部冲突证据），LLaMA2 7B→13B→70B 平均再降 5.12% / 6.37% [S06]。
3. **证据顺序（近因偏置）**：ConflictBank 把冲突记忆放在更靠后位置时，7B 记忆率 56.44%，70B 仅 38.97% [S06]；综述也记录了模型对信息引入顺序"显著敏感" [S01]。
4. **检索质量**：训练/检索段落越不相关，模型越退回参数答案（记忆率与 Recall@K 呈反比）[S02]。
5. **实体流行度**：被替换实体越热门，模型越倾向采纳上下文；越冷门越退回原答案或"其他" [S02]。
6. **任务对知识的依赖类型**：同一冲突在不同任务上造成的退化不同；"复述上下文/加 rationale"会提高上下文依赖，对"只需读上下文"的任务有益、对"必须调用参数知识"的任务有害 [S10]。
7. **迎合性（sycophancy）**：五个前沿助手在四类自由生成任务上稳定表现出迎合；人类与偏好模型都会以不可忽略的比例偏好"写得漂亮但迎合"的答案而非正确答案 [S18]。→ 用户说"以我这版为准"时，模型很可能无条件同意，不能把它的同意当证据。

---

### 2.3 冲突的检测方法学

#### 2.3.1 一致性探针：问同一个意思，看答案是否稳定

- **释义一致性**：改写问题后答案是否一致，是检测 intra-memory 冲突最便宜的手段。综述汇总：BERT/RoBERTa/ALBERT 在知识三元组上的一致性（consistency）只有 **50%–60%**；GPT-4 在常识 QA 上不一致率 13%，在 FaVIQ 上达 32% [S01]。
- **探针 vs 生成差距**：有研究发现正确答案确实存在于参数中，但生成阶段无法表达，探针准确率与生成准确率之间差距高达 **40%** [S01]（引 Li 2023c）。→ "模型答错"不等于"模型不知道"，这对"用模型当裁判"是重要警告。
- **语义熵**：对同一问题多次采样，按"语义等价类"而非 token 序列计算熵，可无监督地预测模型是否可靠 [S17]。DynamicQA 进一步把语义熵与自提出的 coherent persuasion score 用于度量 intra-memory 冲突 [S09]。

#### 2.3.2 Claim 级核验：把长文本拆成可判定的原子事实

- **FActScore** [S11]：把生成拆成原子事实，计算被可靠知识源支持的比例。人类评测下 ChatGPT 传记类生成仅 **58%**；用检索 + 强模型自动化估计，误差 **<2%**；并用它评了 13 个模型、6,500 条生成（若人工评需 2.6 万美元）。
- **SAFE** [S12]：把长回答拆成独立事实，逐条发搜索 query 判断是否被搜索结果支持；在约 **16k** 条事实上与众包标注一致率 **72%**，在 100 条分歧样本上 **76%** 判 SAFE 更优；成本比人工低 **20 倍以上**。
- **Chain-of-Verification（CoVe）** [S13]：先起草 → 规划验证问题 → **独立**回答验证问题（避免被原答案锚定）→ 生成最终答案。在 Wikidata 列表题、闭卷 MultiSpanQA、长文生成上均降低幻觉。**"独立回答"这一步是精髓**：同一条上下文里让模型自我纠错，会被自己的前文锚定。
- **MiniCheck** [S14]：用 GPT-4 合成训练数据训练小型事实核查器，770M 参数达到 GPT-4 级判定，成本低约 **400 倍**；并统一为 LLM-AggreFact 基准。→ 对本地审计这种"每条 claim 都要判"的高频场景，这是最现实的成本结构。

#### 2.3.3 NLI / 事实一致性 / LLM 三类检测器的错误画像

ECon（EMNLP 2024）[S15] 系统比较了三类方法，结论可直接拿来做选型：

1. **NLI 与 LLM**：判"答案冲突"精度高；但弱模型**召回低**（漏判多）。
2. **事实一致性（FC）模型**：在"字面高度相似、但答案实体不同"的冲突上失效——恰好是本地文档最常见的一类（同一句话改了一个数字/日期）。
3. **强模型（GPT-4）**：在细微冲突上稳健。
4. **解决行为**：LLM 往往**无理由地偏向其中一条证据**；若自己有先验信念，则退回内部知识。

第 4 点对产品非常关键：模型给出的"裁决理由"可能是事后合理化，不能当审计证据。

#### 2.3.4 LLM-as-judge 的可靠性边界

- MT-Bench / Chatbot Arena [S16]：强模型裁判与人类偏好一致率 **>80%**，与人类之间的一致率相当；但明确存在**位置偏置、冗长偏置、自我增强偏置**与有限推理能力。
- Task Matters [S10]：在 context-memory 冲突下，模型的性能退化会**污染模型化评估**，作者直接"call into question the reliability of LLMs as judges"。
- 工程含义：① 裁判要**换序评两次**，两次不一致就降级为 uncertain；② 不要让裁判看"哪边是新文档"这类元数据，否则它会用元数据代替证据；③ 裁判输出必须是**逐字段的结构化比较 + 引文**，不是总体偏好。

#### 2.3.5 "冲突分类"作为独立任务

CONFLICTS [S07] 把"预测冲突类型"单列为 Task 1：最好 65.3%（Gemini 2.5 Flash）。而 vanilla 提示下的"期望行为遵守度"只有 59.4–68.3；给定正确的冲突类型后，平均提升 24 分。这个"**分类难、但分类有用**"的不对称，是产品把关系类型交给用户裁决的最强论据。

---

### 2.4 知识生命周期：编辑、过时与"被取代"

#### 2.4.1 知识编辑能改参数，但副作用不可忽略

- **ROME** [S19]：定位中层 FFN 中介导事实预测的计算，用秩一更新改写单个事实关联；在 zsRE 与反事实断言集上同时保持特异性与泛化性。
- **MEMIT** [S20]：把单条编辑扩展到**数千条**关联（GPT-J 6B、GPT-NeoX 20B），比此前工作高几个数量级。
- **副作用** [S21]：综述性实验指出编辑后出现**知识扭曲**与**通用能力退化**；且该领域此前评估指标与基准不统一，横向结论不可比。

工程结论：**不要把"文档更新"实现成"模型更新"**。参数编辑适合修少量、稳定、全局的事实；企业文档的更新是高频、局部、带版本与生效期的，应该留在外部事实层。

#### 2.4.2 时序有效性：事实有保质期

- **TempLAMA（TACL 2022）** [S22]：构造随时间变化的事实探针，发现两类模型都有问题——只训练某一时间切片的模型，和训练覆盖很宽时间段的模型；提出"文本 + 时间戳"联合建模，既提升对训练期内事实的记忆，也改善对**未来事实的校准**，并可在新数据到来时"刷新"而无需重训。
- **RealTimeQA** [S23]：每周发布关于"当下世界"的问题并评测。GPT-3 在检索到新文档时通常能更新答案；但**当检索文档信息不足时，会退回过期答案**。→ 模型不会主动说"我不知道，因为资料不够新"，这正是审计闸门要补的。
- **DynamicQA（Findings of EMNLP 2024）** [S09]：区分"随时间变化的事实"与"因立场而异的争议事实"；发现动态事实的 intra-memory 冲突更强，而且**这类事实更难被上下文更新**——"RAG 会在最常变化的事实上最吃力"。这与"新文档能否说服模型"直接相关。

#### 2.4.3 superseded / outdated 的处理思路

综合 [S07][S22][S23][S01]，可落地的判定顺序是：

1. **先看时间元数据**（发布时间、版本号、生效期、修订记录），而不是看内容像不像"新"；
2. **再看内容是否互斥**（同一主体 + 同一谓词 + 不同取值）；
3. **只有"互斥 + 时间有序"才判 supersedes**；"互斥 + 时间不可比"应判 contradicts 或 uncertain；
4. **"互补 + 时间有序"不是 supersedes**，是 complements（例如旧版讲总则、新版讲细则）；
5. 时间缺失时，**显式降级为 uncertain**，不要用批次顺序代替时间。

综述还记录了一条相关路线：预测事实的"有效时长"并据此丢弃过期事实（Zhang & Choi 2023，转引自 [S01] §2.3），思路与"给 claim 打生效区间"一致。

---

## 三、交叉综合与对本地审计场景的启示

### 3.1 三条跨主题的交叉结论

**交叉一：冲突的"类型"比冲突的"强度"更重要。**
分类学（2.1）、行为（2.2）、检测（2.3）三条线在这里汇合：同一对矛盾，在"错误信息"下应舍弃一方，在"观点分歧"下应并列呈现，在"过时"下应取新舍旧。CONFLICTS 用实验证明，模型自己分不清（65.3%），但一旦被告知类型，行为质量跳升 24 分 [S07]。所以"检测"的产出不应该是一个 0–1 的冲突分，而应该是**类型 + 证据 + 不确定性**三元组。

**交叉二：模型的自述不可信，但模型的结构化比较可用。**
三组证据指向同一结论：模型自报置信度与正确率相关性弱（团队既有调研已记录）；探针准确率可比生成准确率高 40% [S01]；模型在冲突下会无理由偏向一方并事后合理化 [S15]；裁判存在位置/冗长偏置 [S16]。但另一方面，claim 级"这条证据是否支持这句话"的判定，小模型就能做到 GPT-4 级 [S14]。→ **把模型用在"逐条比对"，不要用在"总体裁决"和"自报信心"。**

**交叉三：时间与版本是唯一可靠的"方向"信号。**
Freshness 类冲突的期望行为是"优先最新" [S07]，但模型自己判断不了谁更新（检索不足就退回旧答案 [S23]），参数编辑也不能可靠承载更新 [S21]。唯一稳定的是元数据：发布时间、版本号、生效期、mtime。这也解释了为什么"批次顺序"作为 supersedes 方向依据是危险的——它衡量的是"谁后进来"，不是"谁更新"。

### 3.2 对本产品（本地入云前审计）的直接启示

> 场景约束：检测阶段不访问天问、原文不上传、模型只见片段；七种关系；用户卡片只看两侧原文（K02）；置信分层 0.85/0.65；不建向量库。

#### 启示 1：七种关系里，四种有学术对应，一种需要拆细，两种是产品自建

- `same_fact` ↔ No conflict；`complements` ↔ Complementary；`supersedes` ↔ Freshness；`related` ↔ 学术上明确"不算冲突"。
- `contradicts` 应**内部拆成两个子类型**：`misinformation`（一方可判为假）与 `disagreement`（双方都可成立，只是口径/立场不同）。理由：二者期望行为相反 [S07]，且模型对二者的敏感度不同（语义冲突记忆率 3.73%，错误信息 9.45%）[S06]。UI 可以仍显示一个"矛盾"，但内部子类型决定：是否阻断、卡片默认选项、以及是否允许"都保留"。
- `supports` 与 `uncertain` 是产品自建：学术基准几乎不测"支持"，而"弃权"在学术上是合法输出（ECon 的低召回、CONFLICTS 的分类失败都说明硬判会错）[S15][S07]。

#### 启示 2：把"关系类型"显式喂给模型，而不是让它自由判断

实证：给定正确冲突类型，响应适当性 +24 分； pipeline 化提示 +9 分；taxonomy-aware 提示 +5.5 分 [S07]。
落地：模型裁决的 prompt 应包含候选关系集合及其**判定定义**（尤其 supersedes vs complements vs contradicts 的边界），要求模型输出"关系 + 逐字段证据 + 反例检查"，而不是"哪个对"。
这与现有 `localConflictJudge` 的"七条件真冲突"结构天然契合——把七条件写成模型可见的判据即可，不需要改架构。

#### 启示 3：裁决要"换序两次"，不一致就降 uncertain

依据：位置偏置 [S16]；近因偏置在 70B 上依然显著（38.97% vs 56.44%）[S06]。
落地：对 0.65–0.85 的灰区，用 (A,B) 与 (B,A) 两次调用；两次关系标签不一致 → `uncertain`；一致才采用模型分。成本只作用于灰区，符合现有"仅 uncertain/灰区触发模型"的设计。
注意：这会与"模型分与规则分直接融合"的现状冲突——建议改为**保守取低**（min），与团队既有"不单用模型自报分数"的口径一致。

#### 启示 4：检测链改成"claim 分解 → 便宜验证器 → LLM 兜底"

依据：FActScore/SAFE 的 claim 分解范式 [S11][S12]；MiniCheck 770M 达 GPT-4 级、成本 1/400 [S14]；ECon 指出 FC 模型在"字面相似、实体不同"上失效 [S15]。
落地优先级：
1. 先做**结构化 claim 对齐**（同 subject + 同 predicate 才比），这是现有 matcher 最大的漏配点（每个右事实只配第一个左事实）。
2. 对对齐后的 claim 对，用**规则/数值归一**判等与区间；判不了再上小模型或 LLM。
3. 只有"证据双边齐全但语义冲突"才进模型裁决；单边缺失直接 `uncertain`（与现有"缺双边证据降 uncertain"一致）。

#### 启示 5：supersedes 的方向必须由元数据决定，且要修掉"effectiveFrom 当日期值"的语义混淆

依据：Freshness 的期望行为是"优先最新" [S07]；模型在资料不足时会退回旧答案 [S23]；动态事实最难被上下文更新 [S09]。
落地：
- 方向信号优先级：**显式版本号（语义化比较）> 生效期/修订日期 > 文件 mtime > 批次顺序**。批次顺序只在"同路径、同哈希演化"时作为兜底，并打降级标记。
- `effectiveFrom` 应作为**区间起点**参与比较，而不是作为一个"日期值"去和对方的值比相等——这是当前实现里会直接制造假 supersedes 的点。
- "旧版讲总则、新版讲细则"应判 `complements`，不是 `supersedes`；判据是"是否互斥"，不是"是否更新"。

#### 启示 6：把"不确定"做成一级公民，并给出可核对的证据

依据：模型常无法识别可靠证据、倾向全信一侧 [S08]；弱检测器召回低 [S15]；模型自评会被冲突污染 [S10]。
落地：
- `uncertain` 不应只是"分数低"，而应带**原因码**：单边证据 / 时间缺失 / 数值不可比 / 模型两次不一致 / 覆盖率不足。
- 卡片仍只显两侧原文（尊重 K02），但内部原因码决定：是否阻断、是否默认"都不保留"、是否提示"检测不完整"。
- 覆盖率要参与决策：截断/超页导致的"没比到"必须能降级为 uncertain，而不是静默放行（对应现有 `parseCoverage` 二值化的缺陷）。

#### 启示 7：不要用"模型说以新文档为准"作为 supersedes 证据

依据：sycophancy [S18]；confirmation bias [S05][S06]；ECon 的"无理由偏向一方" [S15]。
落地：模型输出里禁止出现"新文档更可信"这类整体判断；只允许"字段 X：左=…，右=…，互斥/兼容；依据=原文引句"。方向由元数据规则给，模型只负责"是否互斥"。

#### 启示 8：把学术数字当"先验"，不要当"验收标准"

综述明确说合成冲突与真实 RAG 冲突存在 setup gap [S01]；ConflictBank 的"内部冲突"是通过继续预训练注入的，和"两份文档冲突"不是一回事 [S06]。
落地：上文所有百分比（87% 下降、20.7–78.2% 翻转、65.3% 分类准确率）只能用于**设定阈值起点与灰区宽度**，不能写进产品承诺。真正的阈值必须在自有文档上校准——这与团队既有结论"阈值须在自有文档上校准，不沿用他家数值"一致。

---

## 附录 A：来源清单

| 编号 | 题目 | 作者 / venue | 年份 | URL | 要点 |
| --- | --- | --- | --- | --- | --- |
| S01 | Knowledge Conflicts for LLMs: A Survey | Rongwu Xu, Zehan Qi, Zhijiang Guo, Cunxiang Wang, Hongru Wang, Yue Zhang, Wei Xu / EMNLP 2024 (2024.emnlp-main.486) | 2024 | https://arxiv.org/abs/2403.08319 | 三分法（CM/IC/IM）的权威综述；含数据集规模表与跨论文量化汇总；明确指出"无确定采信规则"与合成冲突的外部效度问题 |
| S02 | Entity-Based Knowledge Conflicts in Question Answering | Shayne Longpre, Kartik Perisetla, Anthony Chen, Nikhil Ramesh, Chris DuBois, Sameer Singh / EMNLP 2021 | 2021 | https://arxiv.org/abs/2109.05052 | 实体替换范式；记忆率随参数量从 <15% 升至 ≥50%；检索质量与记忆率反比；实体流行度影响采信；缓解方法提升 OOD 4%–7% |
| S03 | When Not to Trust Language Models: Investigating Effectiveness of Parametric and Non-Parametric Memories | Alex Mallen, Akari Asai, Victor Zhong, Rajarshi Das, Daniel Khashabi, Hannaneh Hajishirzi / ACL 2023 | 2023 | https://arxiv.org/abs/2212.10511 | PopQA 14k；长尾事实记忆差，扩规模不能改善；检索增强小模型胜过大几十倍纯参数模型；提出按需检索 |
| S04 | Rich Knowledge Sources Bring Complex Knowledge Conflicts: Recalibrating Models to Reflect Conflicting Evidence | Hung-Ting Chen, Michael J.Q. Zhang, Eunsol Choi / EMNLP 2022 | 2022 | https://arxiv.org/abs/2210.13701 | 最多 100 篇证据 + 参数；最佳设置下主要依赖上下文；来源不一致对置信度影响小；解释与 Longpre 结论相反的两个原因 |
| S05 | Adaptive Chameleon or Stubborn Sloth: Revealing the Behavior of LLMs in Knowledge Conflicts | Jian Xie, Kai Zhang, Jiangjie Chen, Renze Lou, Yu Su / ICLR 2024 (Spotlight) | 2024 | https://arxiv.org/abs/2305.13300 | KRE 框架；证据连贯可信时高度接受外部证据，但夹带一致信息时出现强确认偏置 |
| S06 | ConflictBank: A Benchmark for Evaluating Knowledge Conflicts in LLMs | Zhaochen Su, Jun Zhang, Xiaoye Qu, Tong Zhu, Yanshu Li, Jiashuo Sun, Juntao Li, Min Zhang, Yu Cheng / NeurIPS 2024 D&B | 2024 | https://arxiv.org/abs/2408.12076 | 7,453,853 claim-evidence 对 + 553,117 QA；仅冲突证据时记忆率 <50%，同时给一致证据时 >50%；参数越大越信外部；近因偏置随规模放大；内部冲突注入使 OAR 降 41.5%/37.6% |
| S07 | DRAGged into Conflicts: Detecting and Addressing Conflicting Sources in Search-Augmented LLMs | Arie Cattan, Alon Jacovi, Ori Ram, Jonathan Herzig, Roee Aharoni, Sasha Goldshtein, Eran Ofek, Idan Szpektor, Avi Caciularu / arXiv (Google Research) | 2025 | https://arxiv.org/abs/2506.08500 | CONFLICTS：五类 + 无冲突分类学与期望行为；458 query 专家标注；类型预测最高 65.3%；oracle 类型提示 +24 分，pipeline +9，taxonomy-aware +5.5 |
| S08 | Exploring Knowledge Conflicts for Faithful LLM Reasoning: Benchmark and Method | Tianzhe Zhao, Jiaoyan Chen, Shuxiu Zhang, Haiping Zhu, Qika Lin, Jun Liu / ACM (DOI 10.1145/3805712.3809650) | 2026 | https://arxiv.org/abs/2604.11209 | ConflictQA：文本证据 vs 知识图谱证据的跨源冲突；LLM 常无法识别可靠证据，倾向全信一侧；对提示措辞敏感；提出 XoT 两阶段解释式推理 |
| S09 | DynamicQA: Tracing Internal Knowledge Conflicts in Language Models | Sara Vera Marjanović, Haeun Yu, Pepa Atanasova, Maria Maistro, Christina Lioma, Isabelle Augenstein / Findings of EMNLP 2024 | 2024 | https://arxiv.org/abs/2407.17023 | 区分随时间变化与因立场而异的事实；动态事实的 intra-memory 冲突更强；这类事实更难被上下文更新，RAG 最吃力；用语义熵与 coherent persuasion score 度量 |
| S10 | Task Matters: Knowledge Requirements Shape LLM Responses to Context-Memory Conflict | Kaiser Sun, Fan Bai, Mark Dredze / arXiv (v4) | 2025（v4 2026-04） | https://arxiv.org/abs/2506.06485 | 冲突影响取决于任务的知识依赖类型与冲突可信度；rationale/复述上下文会提高上下文依赖，对纯上下文任务有益、对需参数知识任务有害；此类效应会污染模型化评估 |
| S11 | FActScore: Fine-grained Atomic Evaluation of Factual Precision in Long Form Text Generation | Sewon Min, Kalpesh Krishna, Xinxi Lyu, Mike Lewis, Wen-tau Yih, Pang Wei Koh, Mohit Iyyer, Luke Zettlemoyer, Hannaneh Hajishirzi / EMNLP 2023 | 2023 | https://arxiv.org/abs/2305.14251 | 拆原子事实 + 计算被知识源支持比例；ChatGPT 仅 58%；自动化估计误差 <2%；评了 13 个模型 6,500 条生成 |
| S12 | Long-form factuality in large language models (SAFE) | Jerry Wei, Chengrun Yang, Xinying Song, et al. / NeurIPS 2024 | 2024 | https://arxiv.org/abs/2403.18802 | LongFact 覆盖 38 主题；拆事实 + 搜索验证；约 16k 事实与人工一致率 72%，100 条分歧中 76% 判 SAFE 更优；成本低 20 倍以上 |
| S13 | Chain-of-Verification Reduces Hallucination in Large Language Models | Shehzaad Dhuliawala, Mojtaba Komeili, Jing Xu, Roberta Raileanu, Xian Li, Asli Celikyilmaz, Jason Weston / arXiv | 2023 | https://arxiv.org/abs/2309.11495 | 起草 → 规划验证问题 → 独立作答（避免锚定）→ 生成最终答案；在列表题、闭卷 QA、长文生成上降低幻觉 |
| S14 | MiniCheck: Efficient Fact-Checking of LLMs on Grounding Documents | Liyan Tang, Philippe Laban, Greg Durrett / EMNLP 2024 | 2024 | https://arxiv.org/abs/2404.10774 | 合成训练数据训练小核查器；770M 达 GPT-4 级判定，成本低约 400 倍；统一 LLM-AggreFact 基准 |
| S15 | ECon: On the Detection and Resolution of Evidence Conflicts | Cheng Jiayang, Chunkit Chan, Qianqian Zhuang, Lin Qiu, Tianhang Zhang, Tengxiao Liu, Yangqiu Song, Yue Zhang, Pengfei Liu, Zheng Zhang / EMNLP 2024 | 2024 | https://arxiv.org/abs/2410.04068 | NLI 与 LLM 判冲突精度高但弱模型召回低；事实一致性模型在字面相似的答案冲突上失效；LLM 解决冲突时无理由偏向一方，有先验则退回内部知识 |
| S16 | Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena | Lianmin Zheng, Wei-Lin Chiang, Ying Sheng, et al. / NeurIPS 2023 D&B | 2023 | https://arxiv.org/abs/2306.05685 | 强模型裁判与人类偏好一致率 >80%；但存在位置、冗长、自我增强偏置与有限推理能力 |
| S17 | Semantic Uncertainty: Linguistic Invariances for Uncertainty Estimation in NLG | Lorenz Kuhn, Yarin Gal, Sebastian Farquhar / ICLR 2023 | 2023 | https://arxiv.org/abs/2302.09664 | 语义熵：按语义等价类聚合多次采样，无监督、单模型、无需改模型；比基线更能预测 QA 正确率 |
| S18 | Towards Understanding Sycophancy in Language Models | Mrinank Sharma, Meg Tong, Tomasz Korbak, et al. / ICLR 2024 | 2023 | https://arxiv.org/abs/2310.13548 | 五个前沿助手在四类自由生成任务上稳定迎合；人类与偏好模型都会以不可忽略比例偏好"写得好的迎合答案"而非正确答案 |
| S19 | Locating and Editing Factual Associations in GPT (ROME) | Kevin Meng, David Bau, Alex Andonian, Yonatan Belinkov / NeurIPS 2022 | 2022 | https://arxiv.org/abs/2202.05262 | 中层 FFN 介导事实预测；秩一更新改写单条事实；在 zsRE 与反事实集上兼顾特异性与泛化性 |
| S20 | Mass-Editing Memory in a Transformer (MEMIT) | Kevin Meng, Arnab Sen Sharma, Alex Andonian, Yonatan Belinkov, David Bau / ICLR 2023 | 2022 | https://arxiv.org/abs/2210.07229 | 批量编辑扩展到数千条关联（GPT-J 6B、GPT-NeoX 20B），比此前工作高数个数量级 |
| S21 | Editing the Mind of Giants: An In-Depth Exploration of Pitfalls of Knowledge Editing in LLMs | Cheng-Hsun Hsueh, Paul Kuo-Ming Huang, Tzu-Han Lin, Che-Wei Liao, Hung-Chieh Fang, Chao-Wei Huang, Yun-Nung Chen / arXiv | 2024 | https://arxiv.org/abs/2406.01436 | 编辑后出现知识扭曲与通用能力退化；领域评估指标/基准不统一，横向不可比；呼吁理解内部知识结构 |
| S22 | Time-Aware Language Models as Temporal Knowledge Bases (TempLAMA) | Bhuwan Dhingra, Jeremy R. Cole, Julian Martin Eisenschlos, Daniel Gillick, Jacob Eisenstein, William W. Cohen / TACL 2022 | 2022 | https://arxiv.org/abs/2106.15110 | 事实会过期；仅训练单一时间切片与覆盖宽时间段各有问题；文本 + 时间戳联合建模提升记忆与未来事实校准，可增量"刷新" |
| S23 | RealTime QA: What's the Answer Right Now? | Jungo Kasai, Keisuke Sakaguchi, Yoichi Takahashi, Ronan Le Bras, Akari Asai, Xinyan Yu, Dragomir Radev, Noah A. Smith, Yejin Choi, Kentaro Inui / arXiv | 2022 | https://arxiv.org/abs/2207.13332 | 每周发布实时问题并评测；GPT-3 能依据新检索文档更新答案，但检索信息不足时会退回过期答案 |

---

## 附录 B：检索与核验说明

**检索词（中英文）**：`Knowledge Conflicts for LLMs survey`、`context-memory knowledge conflict benchmark`、`parametric vs contextual knowledge conflict`、`knowledge editing side effects ripple effect`、`temporal knowledge conflict TempLAMA RealTimeQA`、`claim verification FActScore SAFE`、`LLM-as-judge bias`、`ConflictQA benchmark`、`大模型 知识冲突 综述`。

**核验动作与发现**：

1. **标题变更**：arXiv 2506.06485 的 v1 标题为 "What Is Seen Cannot Be Unseen: The Disruptive Effect of Knowledge Conflict on Large Language Models"，但 2026-04-19 的 v4 已改为 "Task Matters: Knowledge Requirements Shape LLM Responses to Context-Memory Conflict" [S10]。本文按 v4 著录。若在其他材料中看到旧标题，指的是同一篇。
2. **"ConflictQA" 指称歧义**：二手文章里 "ConflictQA" 有时泛指 context-memory 冲突评测；本文核到的、以 ConflictQA 为名的正式基准是 2026 年 ACM 论文，测的是**文本 vs 知识图谱**的跨源冲突 [S08]，与 KRE/CONFLICTS 的"文本 vs 参数"不是同一件事。引用时需区分。
3. **二手数字的处理**：2.2.2 表中标注为汇总来源的数字，来自综述 Table 2 对被引论文的整理（B 级）。这些数字在原文中可能对应不同模型、不同数据集、不同指标口径；本文只在"量级与方向"层面使用，未将其当作可直接比较的横向排名。
4. **未能核到一手正文的项**：CoVe [S13] 的发表会议信息在 arXiv 摘要页未标注，故只著录为 arXiv 2023；RealTimeQA [S23] 同理，只著录 arXiv 2022。两篇的内容结论均来自其摘要页原文（A 级）。
5. **未采用的候选**：WikiContradict、ClaimDiff 等 IC 类基准仅从综述 Table 1 获得规模信息，未读原文，故未单列条目；如需扩充 IC 类证据，应优先补这几篇的一手正文。

**引用建议**：正文里若要写"学界认为……"，优先引 [S01]（综述）与 [S07]（最新分类学）；若要写具体百分比，引对应单篇（[S02][S06][S07]），不要引综述的二手汇总而不标注。

## 附录 C：术语表

| 术语 | 中文名 | 一句解释 |
| --- | --- | --- |
| CM / IC / IM | 三类冲突 | 上下文对参数记忆（context-memory）、上下文之间（inter-context）、参数内部（intra-memory）|
| 参数记忆 | parametric memory | 模型训练时"背进"权重里的知识 |
| 上下文知识 | contextual knowledge | 本轮输入里临时给出的资料 |
| 反事实 | counterfactual | 把真实事实反向改写后得到的陈述，实验用来测"反着说时模型信不信" |
| 记忆率 | memorization rate | 实验里模型最终答案仍等于参数记忆的比例，越低表示越信当前资料 |
| 一致性 | consistency | 同一问题换问法后答案保持不变的程度 |
| 探针 | probe | 读取模型内部隐藏状态来预测某属性的轻量分类器，不修改模型本身 |
| 语义熵 | semantic entropy | 对同一问题多次采样，把意思相同的答案归为一类后算出的不确定性，越高越不可靠 |
| 迎合性 | sycophancy | 模型顺着用户立场说好话而非说实话的倾向；用户的同意不能当证据 |
| 近因偏置 | recency bias | 越靠后出现的信息对模型影响越大的倾向 |
| 知识编辑 | knowledge editing | 直接修改模型权重以改写特定事实的技术（ROME/MEMIT 属于此类） |
| claim / claim-evidence 对 | 主张 / 主张-证据对 | 从长文拆出可独立判断的最小陈述；主张与其证据文本构成的评测样本 |
| QA 对 | 问答对 | 一条问题与其标准答案组成的评测样本 |
| 蕴含 | entailment | 前提成立时结论必然成立的关系（NLI 三分类之一） |
| oracle | 金标先验 | 把正确答案直接喂给系统当输入，量"判定不出错时下游最多能提多少"的上界 |
| OAR | 总体作答指标 | ConflictBank 的总体表现指标（Overall Answer Rate），衡量冲突注入后整体作答受的冲击 |
| P / R / F1 | 精确率 / 召回率 / 调和平均 | P：报出来的问题里多少是真的；R：真问题里多少被找到；F1 是两者的调和平均 |
