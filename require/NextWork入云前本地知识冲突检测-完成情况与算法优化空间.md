# NextWork 入云前本地知识冲突检测 — 完成情况

> 基线：`require/NextWork入云前本地知识冲突检测-开发方案.md`
> 分支：`nextwork/feat/local-knowledge-audit`（基线 `bb2ee000d`，19 个 knowledgeAudit 提交，最新 `6d9820edc`）
> 规模：30 个文件，约 +8500 行；knowledgeAudit 8 个测试文件 120 用例全绿（全量套件另有 8 个既有失败，与本功能无关）

## 一、总体

一天版 MVP 主链路完整落地，安全边界全部成立：本地接管上传入口（Renderer 无法直连天问）→ 哈希去重 → 11 格式解析 → 规则事实提取 → 批次内+历史缓存比较 → 规则+模型双层裁决 → 冲突决策/勾选 → 主进程闸门 → uploadFileToKb → SQLite 落库+重启恢复。与方案 §23 逐项一致。

交互定型（多次迭代后）：
- 冲突卡片只做**决策**（保留某侧→设勾选、忽略→取消勾选），不上传；上传统一在清单（行级/批次级）
- 删除=从上传集合排除（任务+关系），事实缓存按 §18 保留并降级（`file_missing` 标注，参与比较但视为无证据→冲突降 uncertain）；彻底清缓存仅"本地知识缓存"入口
- 面板展示全部活跃批次（新批次不顶掉旧的）

## 二、验收对照（方案 §21）

功能 12 条：11 ✅ + 1 ⚠️（#8 双边证据后端强制保存并参与 §8.3 判定，但卡片为简洁起见不展示证据原文——PM 拍板）。
安全 6 条：5 ✅ + 1 ⚠️（#3 jobs/relations 读取仅按 ownerScope 过滤，同账号跨租户可见）。
网络边界（§20.3）：结构成立（检测链路无天问调用点），未做抓包级验证。

## 三、未完成与偏差（MVP 内）

| # | 项 | 章节 | 性质 |
| --- | --- | --- | --- |
| 1 | 模型**提取**未落地：extractionMode 恒为 rules（模型只裁关系不提事实） | §8.1 | 主要缺口 |
| 2 | `supports` 关系从不产出（规则与模型 schema 均无路径） | §10.1 | 小 |
| 3 | parseCoverage 二值（全格式 1，扫描 PDF 0）；超 300 页静默截断不降覆盖率 | §7.1 | 中 |
| 4 | 决策动作只暴露 supersedes_old/keep_both；different_scope、override_warning 无 UI 入口 | §11.2 | 小（PM 简化拍板） |
| 5 | `buildParagraphWindows` 死代码：窗口参数实现有测试，生产链路未用 | §5.2 | 清理项 |
| 6 | supersedes 方向按位置（左=新），未用 mtimeMs/版本号校验 | §10.2 | 中 |
| 7 | Agent 链路旧版 Office 扩展名会提交后必然失败（安全成立，体验为失败列表） | §16.2 | 小 |
| 8 | `partially_uploaded` 从不设置；8 个错误码未用；无批次级 Cancel | §12.1 | 预留项 |
| 9 | §20.2 集成测试与 §20.3 网络验证未自动化（`.test-docs/` 语料已备，见下） | §20 | 本轮补（见四） |
| 10 | `TianwenUploadPrompt.tsx` 死代码 | — | 清理项 |

## 四、集成测试（本轮新增）

`src/main/libs/knowledgeAudit/knowledgeAuditE2e.test.ts`：固化 `.test-docs/` 9 组语料的端到端断言（解析→提取→比较→裁决→决策→上传闸门），LLM 路径注入 mock 客户端断言触发条件与降级；真实 LLM 调用需要运行中的 token 代理（CI 无 key），标记跳过。`extractionMode` 落库值与方案偏差（恒 rules）在测试中显式声明。

## 五、算法优化空间（不改变安全边界）

按杠杆排序：
1. **谓词/主体/范围别名归一化**（"超时时间"vs"timeout"、"生产环境"vs"线上"）：claim-key 精确匹配是当前召回瓶颈，纯规则低成本。
2. **表格结构化提取**：XLSX/DOCX 表格行列已在 LocalDocumentTable，未生成 claim。
3. **Hybrid 提取**：低 claims/低 coverage 文档走段落窗口+模型 SPO 提取（复用 modelClient 契约与降级）。
4. **置信度校准**：固定点值→证据强度因子+claim 置信度传播（关系分 ≤ min(两侧)）+模型分保守融合。
5. **匹配升级**：主体归一化、Jaccard→TF-IDF、同 key 多 claim 全配对（当前每 claim 只配对侧首条）。
6. **裁决升级**：区间值/容差/约数、范围同义词、时间区间推理、mtime 方向校验。
7. **死代码清理**：TianwenUploadPrompt、buildParagraphWindows（接入或删）。

## 六、结论

MVP 达成（§19 九阶段全部有产出，120 用例锁定）；缺口集中在算法深度而非链路。建议顺序：① 集成测试固化（本轮已做）→ ② 别名归一化+表格提取 → ③ Hybrid 提取 → ④ 置信度校准 → ⑤ 死代码清理。
