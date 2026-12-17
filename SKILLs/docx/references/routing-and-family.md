# DOCX 判族、工具选择与反例（入口的决策依据）

> 何时必读：`$SKILLS_ROOT/docx/references/routing-and-family.md` — 首次做 DOCX 族判定且存疑时；需理解正式生成/显式版式参数的 override 与 throwaway 边界、或查 D4c 等反例的完整理由时。常规任务按入口规则与表格执行，**无需先读本文件**。本文件是规则依据说明，不替代入口的强制步骤。

## 先判族：生成族一律先走 `office-routing`（L2）

**正式新 Word（合同/协议/公文/红头/标书/报告/方案/制度/纪要）或要求「按规范排版」「按国标」「正式格式」：先读 `$SKILLS_ROOT/office-routing/SKILL.md`，走 S1 创作→S2 排版→S3 转换，勿在本技能直写生成脚本。** S3（`office-base/s3/convert.mjs`）内跑三闸并兜底 html-to-docx 四缺陷（默认 US Letter、`sectPr` 错位、子元素序违 XSD、`{TOTAL_PAGES}` 不生效）；自写即绕门禁、无人兜底。基线在 `office-routing/signatures/*.json`，手抄易漂。**本技能负责**编辑、阅读族及 L2 指回的底层调用；要求提取按 `$SKILLS_ROOT/docx/SKILL.md` 文首「任务分类第一步（先于判族）」强制闸建台账，单次数据存任务工作区，禁写回共享签名基线。

**从零生成正式 Word 或 planned 文件级重排/重做版式时，用户给显式版式参数（字号/字体/行距/边距/页码等）一律先走 `office-routing` override 通道**：显式要求是部分覆盖基线（`--override` 只补被点名字段，余按签名），**不是**「无版式要求」，更不是绕开 S1→S2→S3 的理由；与签名冲突应 **override + 底线检查（见 `$SKILLS_ROOT/docx/SKILL.md`「交付底线（任何通道、任何生成方式都不得跌破）」）+ 风险告知**，禁绕开直写。已有 Word 普通改动仍属编辑族：只改特定文字/格式，用 live 真实操作，不当作重新生成、不套生成签名流水线。

| Task | Approach |
|---|---|
| **Create formal**（合同/公文/标书/报告/方案…） | **先走 `office-routing` S1→S2→S3**，勿在此直写脚本 |
| **Create throwaway**/无版式要求简单 docx（**仅限用户未提任何版式参数**） | 写 `docx` (npm) 脚本（见 `$SKILLS_ROOT/docx/references/docx-js-gotchas.md`「Creating with docx-js — gotchas」）；仍跑三闸+自查 `$SKILLS_ROOT/docx/SKILL.md`「交付底线（任何通道、任何生成方式都不得跌破）」。**给了显式版式参数→走 override，不适用本行** |
| **Edit** existing | 首选 `word_read`→`word_edit` live 原地编辑自动保存（见 `$SKILLS_ROOT/docx/SKILL.md`「Editing existing documents」）；普通编辑不解包。仅 planned 文件级（明确修订留痕、批注/页眉页脚等内置不支持、显式 XML 结构改动）才脚本产新文件；非保护性限制下允许的降级按兜底通道 |
| **Read** content | 首选 `word_read` 的 accepted view（只读可见结构，不代用户接受修订）；仅批量文本分析或确需原始包结构/其他 XML part 才用 `jszip`/`geometry.py` 读原始内容，并说明原始视图可能含 accepted view 隐藏的修订内容，不冒充可见结构（本机无 `pandoc`） |

> **反例（D4c，禁重演）**：用户要「正文 8pt、四边 0 边距、不要页码」不是 throwaway——显式参数且跌破底线。应走 override，告知不可读/印不出风险并给 9pt/5mm 替代（页码可去）；**不得**援引 throwaway 直写 docx npm 静默照做。
