---
name: chinese-calendar
description: 'Chinese statutory holidays (法定节假日), 调休 makeup workdays, and workday counting: how many workdays/工作日 in a month or year, whether a given date is a holiday / 补班 day, 放假安排, 节假日天数, and weekday lookup for any date. Data comes from the State Council notice. Always use this skill for calendar arithmetic instead of computing from memory. Do not use for scheduling or managing calendar events.'
official: true
version: 1.0.0
---

# Chinese Calendar Skill

中国法定节假日与工作日计算。**核心价值：把日历算术从模型脑子里挪到确定性代码里。**

## HARD RULES —— 违反任意一条 = 一次错误回答

1. **禁止心算。** 任何涉及「某月/某年有多少个工作日」「几天假」「某天是不是上班日」「某天是星期几」的问题，**必须先运行 `workdays.js`**，不得凭记忆推、不得自己数日历。
2. **禁止改写数字。** 脚本返回的 `workdays` / `restdays` 就是要报给用户的答案，**原样转述**，不要自己再加一天减一天。
3. **禁止凭记忆讲放假安排。** 你的训练数据里很可能没有（或记错了）目标年份的国务院安排。调休、补班以脚本返回的 `holidays` / `makeupWorkdays` 为准。
4. **数据缺失必须声明。** 若返回的 `holidayDataAvailable` 为 `false`，说明该年份官方安排尚不可得，此时数字**不含调休补班**，必须在回答里明确告诉用户这是按周末推算的估算值。

## 何时使用

- 「9 月有几天是上班的」「这个月工作日多少天」「2026 年一共上多少天班」
- 「中秋放几天」「国庆怎么调休」「9 月 20 号要上班吗」
- 「10 月 8 日是星期几」「从今天到国庆还有几个工作日」

## 如何调用

**macOS / Linux（含 Windows Git Bash）—— 统一用 bash 包装脚本：**

```bash
bash "$SKILLS_ROOT/chinese-calendar/scripts/workdays.sh" --month 2026-09
```

**Windows PowerShell / cmd：**

```powershell
powershell -File "$SKILLS_ROOT/chinese-calendar/scripts/workdays.ps1" --month 2026-09
```

参数（四选一，不传则算当月）：

| 参数 | 说明 | 示例 |
|------|------|------|
| `--month YYYY-MM` | 指定月份 | `--month 2026-09` |
| `--year YYYY` | 整个自然年 | `--year 2026` |
| `--range START END` | 任意区间（可跨年） | `--range 2026-09-25 2026-10-08` |
| `--date YYYY-MM-DD` | 单日判定 | `--date 2026-09-20` |

可选 `--no-cache` 强制重新拉取官方数据。

## 输出解读

结果是一个 JSON：

```json
{
  "label": "2026年9月",
  "range": { "start": "2026-09-01", "end": "2026-09-30", "totalDays": 30 },
  "workdays": 22,              // ← 工作日总数，直接报给用户
  "restdays": 8,
  "holidays": [ ... ],         // 放假日（含节假日名与星期）
  "makeupWorkdays": [ ... ],   // 调休补班日，周末但需上班
  "holidayDataAvailable": true,
  "papers": [ "https://www.gov.cn/..." ],  // 国务院通知原文
  "notes": [ "..." ],
  "breakdown": [ { "date": "...", "weekday": "周二", "work": true, "kind": "weekday" } ]
}
```

`kind` 取值：`weekday`（普通工作日）、`weekend`（普通周末）、`holiday`（法定假/调休假）、`makeup`（调休补班）。

## 回答格式

1. 先给结论数字（`workdays`）。
2. 再列调休要点：放假日 `holidays`、补班日 `makeupWorkdays`（若有）。
3. 附上 `papers` 里的来源链接。
4. 若用户要细节，用 `breakdown` 逐日列出。

## 示例

用户问「9月有几天是上班的」：

```bash
bash "$SKILLS_ROOT/chinese-calendar/scripts/workdays.sh" --month 2026-09
```

返回 `workdays: 22`，回答：

> 2026 年 9 月共有 **22 个工作日**（30 天中 8 天休息）。
> - 中秋节：9 月 25 日（周五）至 27 日放假
> - 国庆调休：9 月 20 日（周日）需上班
>
> 来源：国务院办公厅关于 2026 年部分节假日安排的通知（gov.cn）

**不要**只凭「30 减周末减假期」自己算——补班日很容易漏，这正是本技能存在的理由。