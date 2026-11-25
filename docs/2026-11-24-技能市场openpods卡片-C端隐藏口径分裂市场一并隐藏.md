# 技能市场 openpods 卡片「点安装弹已装但已安装列表没有」——C 端隐藏口径分裂，市场一并隐藏

- 日期：2026-11-24
- 现场：用户机 macOS / NextWorkTest 渠道（取证包 `diag-20261124-1418.tar.gz`）
- 涉及：`src/renderer/services/skill.ts`、`src/renderer/services/skill.test.ts`

## 一、症状

技能市场 `openpods-personal-api`（有道OpenPods v1.2.5）卡片显示「安装」，点下去弹「该技能已安装，无需重复安装」，但「已安装」tab 里找不到这条技能。

## 二、判据

| # | 判据 | 结果 |
| --- | --- | --- |
| 1 | 用户机磁盘 `~/Library/Application Support/NextWorkTest/SKILLs/youdaoopenpods` | 存在，v1.2.5，2026-10-28 装入 |
| 2 | `openclaw.json` 的 `skills.defaults.youdaoopenpods.enabled` | `true` |
| 3 | gateway 日志 `Applying skill filter` 清单 | 含 `youdaoopenpods`（引擎已加载） |
| 4 | 渲染层 `isHiddenCSkill('youdaoopenpods', 'YoudaoOpenPods')` | `true`（`youdao` 关键词命中 → 已安装列表隐藏） |
| 5 | 渲染层 `isHiddenCSkill('openpods-personal-api', 'openpods')` | `false`（市场条目两头躲过过滤 → 卡片照常显示） |

主进程安装判重与已安装列表同源（都走 `listSkills()`），两边说的都是实话。用户机 11-23 的诊断会话（c993630b）也独立确认：技能完整可用，只是没进自动生成的技能索引。

## 三、根因

**C 端隐藏规则的两侧口径分裂**：

- 已安装列表按**落地身份**过滤：包内 frontmatter `name: YoudaoOpenPods` → 落地 key `youdaoopenpods`，命中 `youdao` 关键词，被隐藏。
- 市场列表按**市场条目身份**过滤：市场 id `openpods-personal-api`、英文名 `openpods`，不含 youdao/有道字样（「有道」只出现在描述里，而 `isHiddenCSkill` 不看描述），躲过过滤。

于是出现「市场看得见、已安装看不见」的分裂展示：点安装 → 主进程判重命中 already-installed → toast「已安装」→ 用户去已安装列表找 → 被 C 端隐藏规则藏掉 → 困惑。

## 四、修法（用户拍板：市场也藏掉，不显示就行）

`src/renderer/services/skill.ts`：

1. `HIDDEN_C_SKILL_IDS` 增加 `'openpods-personal-api'`（市场 id 直接命中）。
2. `HIDDEN_C_SKILL_NAME_KEYWORDS` 增加 `'openpods'`（市场条目英文名兜底，覆盖缺 nameZh / 其他来源的场景）。

`isHiddenCSkill` 的全部调用面共用这一个常量，改一处六个场景生效：已安装列表（`SkillsManager.tsx:297`）、已安装徽标计数（`:324`）、市场列表（`:385`）、数字员工技能选择器（`AgentSkillSelector.tsx:48`）、技能弹层（`SkillsPopover.tsx:75`）、工坊（`WorkshopView.tsx:692`）、marketplace 聚合（`skill.ts:807`）、redux 过滤（`skillSlice.ts:39/61`）。

**不动主进程**：安装判重与磁盘状态本来正确，`youdaoopenpods` 落地条目继续被 `youdao` 关键词隐藏（既有口径不变），本轮只把市场侧对齐。

## 五、回归用例

`skill.test.ts` 新增 `isHiddenCSkill` describe：

- 「有道 OpenPods 市场条目与落地技能都隐藏」：市场 id 命中、`openpods` 名字关键词命中、落地 `youdaoopenpods` 命中。
- 「无辜技能不误伤」：`docx` / `web-search` / `notepads-pro` / `openai-whisper` 等不含字样的技能不受影响（`openai-whisper` 用例专门卡 `openpods` 子串不误伤 `openai`）。

## 六、验证

| 项 | 结果 |
| --- | --- |
| `npx vitest run src/renderer/services/skill.test.ts` | 43 passed |
| `npx vitest run src/renderer/components/skills/ src/renderer/services/skill.test.ts` | 55 passed + 1 failed |
| 失败用例 `bundledSkillNames.test.ts`（`visualization-guide` 缺中文名映射） | **基线红**，干净工作区同样失败，与本次无关 |
| `npx tsc --noEmit` | EXIT=0 |

## 七、未覆盖

1. 未在用户机真机验证——需新包下发后确认市场列表不再出现该卡片。
2. 已安装列表里 `youdaoopenpods` 仍按既有 `youdao` 关键词口径隐藏（拍板方向是「都不显示」）。
3. 服务端市场下发数据未动；若服务端将来把 openpods 条目改名/换 id，关键词 `openpods` 仍兜底。
