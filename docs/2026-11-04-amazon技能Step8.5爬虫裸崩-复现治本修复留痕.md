# 2026-11-04 修复留痕：amazon-product-analysis Step 8.5 爬虫裸崩（客户机 aa57ed48）

## 现象

客户机 pleec 会话 aa57ed48（亚马逊产品分析管线，macOS）：「后台并发爬 120 个 ASIN
五点描述约 40%」后引擎 exec `cool-haven` exit 1（存活 ~100s），`wb.save()` 永不执行，
**Step 2-8 全部 Excel 成果丢失**；随后 heartbeat 唤醒失败 + 模型 8 次同参数轮询触发
steering，界面零提示、会话 status=completed。

## 根因（本地复现实锤）

Chrome 进程中途死掉（客户机触发器无法从诊断包还原：OOM/崩溃/被杀皆可能）时，
[scrape_bullets.py] 三个结构性缺陷叠加：

1. `context.new_page()` 在 `_scrape_one` 的 try **之外** → 浏览器死后抛
   `TargetClosedError` 裸穿；
2. `asyncio.gather` 无 `return_exceptions=True` → 异常直接炸穿 `asyncio.run`；
3. `results` dict 只活在函数内、`wb.save()` 在 Step 9 之后 → 已爬结果全丢、
   上游 Excel 成果全丢（run_analysis.py 的调用点无 try）。

复现配方（Windows 本机）：跑 48 个现场 ASIN（从诊断包 messages.jsonl 的
`[n/120] ASIN` 进度行提取），12 秒后 PowerShell 杀命令行含 `headless` 的 chrome
进程 → 原版稳定复现「exit 1 + 16 个已爬结果全丢」，stdout 形态与现场逐点吻合
（停在 `[48/120] ...` 进行中、无 ✗ 无 ✓）。

## 修复（技能 v1.2.0 → v1.2.1）

`scripts/scrape_bullets.py`：

- `new_page()` 移进 try（专门错误分支，记 `new_page:` 前缀 error）；
- `gather(..., return_exceptions=True)`，裸异常按批内索引回填该 ASIN 的 error 项；
- `browser.close()` 移入 finally（原版在 for 外，异常路径不执行）；
- **增量落盘** `checkpoint_path`：每批完成 dump `_bullets_checkpoint.json`；
- 浏览器失联判定（error 项含 new_page/`browser has been closed`）→ 停止后续批次；
- 浏览器启动失败优雅返回空结果。

`run_analysis.py`（Step 8.5 调用点）：

- scrape 调用包 try/except，异常时从 checkpoint 读回部分结果降级继续
  Step 9 → **`wb.save()` 无论如何必达**（治「成果全丢」）。

## 验证

| 场景 | 修复前 | 修复后 |
|---|---|---|
| 杀 Chrome（爬到 1/3） | exit 1，16 结果全丢 | exit 0，16/48 保留 + checkpoint 落盘 |
| 正常全量 48 ASIN | 48/48 | 48/48（30s，无回归） |
| 端到端管线（10 ASIN 最小输入） | — | Step 2→9 全通，[save] 落盘 |
| scrape 彻底炸（mock） | exit 1，Excel 全丢 | 断点读回 2/10 降级继续，照常 save |

注：端到端尾部 KeyError（`xl/cellimages.xml`）是最小自造模板缺 WPS 图片件所致，
发生在 wb.save 之后，与修复无关；真实卖家精灵模板含该文件。

## 落点

- 本机 prod profile 已装：`C:\Users\cy599\AppData\Roaming\NextWork\SKILLs\
  amazon-product-analysis\`（v1.2.1，技能发现是纯目录扫描，客户端技能页刷新即见）。
- 发布包：`D:\tmp\repro_driver\amazon-product-analysis-1.2.1-fixed.zip`（95289 字节）。
- **客户机 pleec 未覆盖**：需经市场/安装渠道分发 v1.2.1（市场后台路径未定）。

## 本轮没有覆盖

- 客户机 Chrome 死掉的具体触发器（OOM/崩溃/被杀）无法从诊断包还原——修复策略
  是「死了不炸、保住已爬、继续走完」，与触发器无关。
- 客户端侧缺口（heartbeat 唤醒失败无重试无错误条、后台 exec 失败
  `notify_policy:"silent"` 不上屏）**未修**——提案已在诊断报告中，等用户点头。
- 技能市场发布流程（把 v1.2.1 推给所有装机用户）未走。
