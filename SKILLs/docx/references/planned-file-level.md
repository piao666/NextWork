# DOCX 文件级 planned 路径与经允许降级（修订留痕 / 结构编辑 / 批注）

> **何时必读（仅按需）**：只有入口判定属于文件级 planned 路径时——用户明确要求本次改动留修订痕（可接受/可拒绝），或明确需要批注、页眉页脚、显式 XML 等 `word_edit` 未提供的能力（或经允许的文件级降级）——才读本文件。普通已有 docx 的编辑默认 `word_read` → `word_edit` live，不先解包、不默认读本文件。
> **路径**：`$SKILLS_ROOT/docx/references/planned-file-level.md`。脚本、office-base 工具与文件路径均以 `$SKILLS_ROOT/...` 定位。
> **规则边界**：本文件只服务 planned 文件级新产物或经允许降级；主动 planned 不是 `_fallback`/【兜底交付】，不得覆盖原件，也不得绕过只读/保护阻断。当前构建 `word_edit` 的 `tracked` 模式与 `word_resolve_revisions` 都不可用、零写入；`track_replace.py` 等脚本不是普通编辑或 live 的默认步骤，也不能用来规避 pending 修订保护。环境、COM 与渲染替代细节另见 `$SKILLS_ROOT/docx/references/environment-compat.md`；需要五硬闸完整命令时另见 `$SKILLS_ROOT/docx/references/hard-gates.md`。

### 用户明确要修订留痕时：planned 文件级新文件，用 `track_replace.py`

**本条只用于用户明确要求修订留痕（改动可接受/可拒绝），或明确需要相应修订/XML 结构的 planned 文件级路线。** 普通改文字走 `$SKILLS_ROOT/docx/SKILL.md`「Editing existing documents」的 `word_read` → `word_edit` live，不默认加修订痕，也不先调用本构建不可用的 `tracked` 模式；需要留痕时直接从源文档产出带 `w:ins`/`w:del` 的新文件。新产物用正常业务文件名、默认不覆盖原件（`in.docx` 是源件，`out.docx` 是新产物路径）；它是主动规划的 planned 交付，不是 `_fallback`，不标【兜底交付】，也不是系统降级兜底。

多轮修订留痕输出仍受轮次快照纪律约束：每个交付写盘轮前按 `$SKILLS_ROOT/office-base/SKILL.md` 的「轮次快照与历史保全（xlsx / docx / pptx）」留档并逐轮回报实际路径（DOCX 本地要点见 `$SKILLS_ROOT/docx/SKILL.md`「轮次快照与历史保全（多轮修改同一交付物）」）。

文件级留痕替换**禁止**无痕地只改 `<w:t>` 或写脚本做纯字符串替换 —— 那样 `w:ins`/`w:del` 全为 0，改动了却无留痕，用户无法审阅，不能作为留痕产物。

```bash
PY="$PYTHON"   # 客户端注入的权威解释器；未注入时用 "%APPDATA%/*/runtimes/python-win/python.exe"

# 一条命令完成：解包 → 合并碎片 run → 包裹 w:del/w:ins → 重新打包
"$PY" "$SKILLS_ROOT/docx/scripts/track_replace.py" in.docx out.docx \
  --old "测试" --new "探测" --author "张三" --all

# 校验每处改动都已留痕（--author 必须与上面一致，且需 --original）
"$PY" "$SKILLS_ROOT/office-base/validate.py" out.docx --original in.docx --author "张三"
```

- 默认只改第一处，`--all` 改全部；`--new ""` 是纯删除；`--dry-run` 先看命中数。
- 成功输出 `{"ok":true,"replaced":N,...}`；**未命中返回退出码 1**，不要当成功。
- 新 run 继承原 `<w:rPr>`，字体字号不变。
- 实测（2026-11-27，真实任务「把测试改为探测」）：replaced 3，
  `w:ins`=3 / `w:del`=3 / `w:delText`=3，author 正确，
  `validate.py --author` → `Paragraphs: 68 → 68 (0)` + `All validations PASSED!` 退出码 0。

### 仅限 planned 文件级的其它结构编辑与安全打包（批注、页眉页脚、修订留痕、显式 XML 等）

普通编辑（含 `word_edit` 支持的改文字、插删段落、设置字符/段落格式、插入表格等）走入口 `$SKILLS_ROOT/docx/SKILL.md`「Editing existing documents」的 `word_read` → `word_edit` live，不再解包。只有用户明确要批注、页眉页脚等内置 `word_edit` 未提供的能力，或显式要求改动 XML 结构，或 live 确实做不到且允许降级时，才走下面的文件级路线：从稳定原件输出新文件、用正常业务名、默认不覆盖原件，并说明采用文件级方式的原因。主动规划的 planned 新文件不是 `_fallback`，不标【兜底交付】；只有本可 live 却因非保护性限制无法完成且允许重试后仍失败等降级情形，才按兜底通道命名和报告，不混同 planned，也不得绕过只读/保护阻断。

本节批注、页眉页脚、显式 XML 等文件级输出同样受轮次快照纪律约束：多轮仍须每个交付写盘轮前按 `$SKILLS_ROOT/office-base/SKILL.md` 的「轮次快照与历史保全（xlsx / docx / pptx）」留档并逐轮回报实际路径（DOCX 本地要点见 `$SKILLS_ROOT/docx/SKILL.md`「轮次快照与历史保全（多轮修改同一交付物）」）。

```bash
# 解包（不要用 unzip：外部 docx 不可信，symlink 会被还原）
"$PY" -c "import sys,zipfile; sys.path.insert(0,r'$SKILLS_ROOT/office-base'); \
from helpers import safe_extract; \
safe_extract(zipfile.ZipFile(sys.argv[1]), __import__('pathlib').Path('unpacked'))" in.docx

"$PY" "$SKILLS_ROOT/docx/scripts/merge_runs.py" unpacked/   # 合并碎片 run，让文本可搜
# 手改 unpacked/word/document.xml —— 不要 pretty-print，Word 对空白敏感

# 打包：本机无 zip 命令，用 office-base 的 rezip
"$PY" -c "import sys; sys.path.insert(0,r'$SKILLS_ROOT/office-base'); \
from helpers import rezip; from pathlib import Path; rezip(Path('unpacked'), Path('out.docx'))"

"$PY" "$SKILLS_ROOT/office-base/validate.py" out.docx --original in.docx
```

以下 XML 级说明（`merge_runs.py`、手工留痕结构、`validate.py --original --author`）只服务上述文件级 planned 路径（或经允许的文件级降级），不是普通编辑或 live 的默认步骤；当前构建不提供 `word_edit` 的 `tracked` 模式。

`.doc` 旧格式本机转不了（无 LibreOffice），如实告知用户请另存为 `.docx`，不要探测 `soffice`。

Word splits text across many `<w:r>` runs (revision ids, spell-check markers), so a phrase you can see in the document often doesn't exist as a contiguous string in the XML. `merge_runs.py` merges adjacent identically-formatted runs in `word/document.xml` without changing content or rendering; it also accepts a `.docx` directly (`"$PYTHON" "$SKILLS_ROOT/docx/scripts/merge_runs.py" doc.docx -o merged.docx`).

**Tracked changes:** when redlining, validate with `--author "<the name you redlined under>"` (needs `--original`) — it reports any text you changed without a `<w:ins>`/`<w:del>` around it, which is easy to do by accident and invisible in the accepted view. Wrap runs in `<w:ins>`/`<w:del>` with `w:id`, `w:author`, `w:date` attributes. Inside `<w:del>`, the text element is `<w:delText>`, not `<w:t>`. A deleted paragraph mark (`<w:pPr><w:rPr><w:del w:id=".." w:author=".." w:date=".."/></w:rPr></w:pPr>`) means "merge this paragraph into the next" — so deleting a paragraph outright is that plus a `<w:del>` around every run. The `<w:del/>` must come before the rPr's other children; their order is schema-enforced.

<!-- nextclaw-mod: 2026-11-27：accept_changes.py 依赖 office.soffice（LibreOffice），本机不可用。
     下面关于 pandoc / accept_changes 的行为差异保留作换环境参考，本机两条路都是死的。 -->
To produce a clean copy with all tracked changes accepted: **本机做不到** ——
`scripts/accept_changes.py` 依赖 LibreOffice，`pandoc` 也没有。
请用户在 Word/WPS 里「接受所有修订」，**不要探测 soffice / pandoc，也不要自己写脚本剥修订标记**
（手剥极易留下空段落，且会丢掉用户审阅的机会）。

Accepting a deleted paragraph mark should join that paragraph to the one below it, so a paragraph whose runs are *all* deleted vanishes. Word does this; `accept_changes.py` and `pandoc --track-changes=accept` don't always. Both fail the same way — they strip the deleted text but leave the emptied paragraph behind, which reads as a stray empty bullet when it was auto-numbered:

- `pandoc --track-changes=accept` never joins the paragraphs.
- `accept_changes.py` (LibreOffice) joins them correctly, except when the deleted paragraph is followed by an empty spacer paragraph.

An empty bullet in either view is an artifact of that view, not a defect in the document. Check paragraph deletions in the XML.

### 批注（Comments）

**批注属于 planned 文件级能力（`word_edit` 不提供批注操作）；不要为普通文字/格式编辑使用本流程。** 仅当用户明确要添加批注等内置不支持的结构改动时才用。Comments require six cross-linked files. Use the helper — directory mode when you'll also be editing `document.xml` (saves an unzip/rezip cycle), `.docx`-direct mode otherwise. 所有调用均须显式传 `--author` 归属批注作者：

```bash
# Against an already-unpacked directory (preferred when also placing markers)
"$PYTHON" "$SKILLS_ROOT/docx/scripts/comment.py" unpacked/ "Fees & expenses cap is too low" --author "张三"
"$PYTHON" "$SKILLS_ROOT/docx/scripts/comment.py" unpacked/ "Agreed" --author "张三" --parent 0

# Against a .docx directly
"$PYTHON" "$SKILLS_ROOT/docx/scripts/comment.py" contract.docx "This cap is too low" --author "张三" -o annotated.docx
```

The script writes `comments.xml`, `commentsExtended.xml`, `commentsIds.xml`, `commentsExtensible.xml`, the relationships, and the content-type overrides. Comment IDs are auto-assigned. It then prints the `<w:commentRangeStart>`/`<w:commentRangeEnd>`/`<w:commentReference>` snippet to add to `word/document.xml` so the comment anchors to specific text — until you place those markers, the comment exists but is not visible.


### 标准库 XML 良构校验（minidom）

以下是替代路径中安全的纯标准库 XML 良构校验：逐个 XML entry 解析并打印 `OK`，不得用裸标签或有命名空间的错误做法。

```bash
"$PYTHON" -c "import sys,zipfile,xml.dom.minidom as m;z=zipfile.ZipFile(sys.argv[1]);[m.parse(z.open(n)) for n in z.namelist() if n.endswith('.xml')];print('OK')" output.docx
```

打印 `OK` 才说明每个 XML part 都良构；失败就是交付物不合格，改生成器重出，不得报告成品。不得出现无命名空间裸标签或以 `jszip` 逐 entry 误判整体良构。
