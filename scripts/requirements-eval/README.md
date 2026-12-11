# 要求台账内部验收集（可重复运行）

P1 内部试运行验收的可重复管线（2026-12-11 建立，用户决定：三数值为内部目标，非正式业务阈值）。
证据与结论见 `docs/1210-P1进展报告.md` §15。

## 组成

| 文件 | 作用 |
|---|---|
| `build.py` / `build2.py` | 生成 20 份合成语料（招标/合同/投稿/扫描/超页/损坏/legacy/结构边界/冲突/补遗链等）到 `$P1_CORPUS_DIR`（默认 /tmp/p1-corpus） |
| `corpus-run.cjs` | 经 CDP 向 dev 应用发自然提取请求（`DOCS_FILE` 配文档集，`REPORT_OUT` 配报告路径，`P1_DB` 配 sqlite） |
| `evaluate-corpus-v3.py` | 评估器 v3：文档+来源文档级作用域、数值交集匹配、**独立重抽原文核对来源**（不读系统 sourceVerified）、分组召回、uncertain 双报 |
| `annotations-independent.json` / `-2.json` | 两轮独立盲标（62 条；盲标纪律见下） |
| `e-spec.json` | 扩充批文档集与提示附加语 |

## 复跑步骤

```bash
export PATH="$HOME/.local/bin:$PATH"          # 需 Python≥3.10（lxml/pymupdf）与 Node≥24
python3 build.py && python3 build2.py         # 生成语料
# dev 应用需运行：ELECTRON_REMOTE_DEBUGGING_PORT=9222 npm run electron:dev
DOCS_FILE=e-spec.json REPORT_OUT=/tmp/p1-corpus/e-report.json node corpus-run.cjs
python3 evaluate-corpus-v3.py annotations-independent.json annotations-independent-2.json <corpus-report.json>
```

## 独立盲标纪律（复标时必须遵守）

- 标注者只读语料文档本身；禁读 `.office-requirements`、既有标注、评估/构建脚本、domain 包与 P1 报告。
- 引文逐字（数字原形态）；一段多义务拆分；页眉/页脚/嵌套表格/文本框内要求单独标。
- mandatory 机械口径：须/应/必须/不得/将导致无效→true；宜/可/建议→false；无标记→uncertain。
- 扫描页/损坏/缺失附件如实标 unannotatable，不 OCR、不编造。
- 建议由**全新上下文子代理或人工**执行，避免与系统输出同源污染。

## 内部目标（非正式阈值）

召回≥95%（关键强制漏提逐项复核）、来源定位≥98%（独立核对）、强制性一致≥90%（uncertain 数量占比双报）。

## 已知缺陷披露

- build 模板向所有 docx 注入页眉/页脚要求 → "空文档/无要求叙述"正文 0 条但页眉页脚各 1 条（第二轮盲标独立发现）；该缺陷转化为页眉页脚覆盖测试。
- 超页场景模型曾绕过台账工具手工抽取（关键漏提 1 条根因）→ P2 工具层硬约束需求。
- 语料为合成仿真，量小；不构成对外准确率承诺。