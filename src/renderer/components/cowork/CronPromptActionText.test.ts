import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

import { parseUserMessageForDisplay } from '../../utils/userMessageDisplay';

/**
 * [回归锁] 2026-11-04 用户报：对话记录里「复制 / 重新编辑」定时任务题目，
 * 剪贴板和输入框带出 `[cron:<id> <name>]` 编号、Current time 时间块、近史
 * 注入块（历轮回复全文）和无人值守前言一大串，预期只带出题目本身。
 *
 * 根因：气泡渲染走 parseUserMessageForDisplay（剥掉全部机器包装），但三个
 * 动作入口 —— 复制按钮、重新编辑回填、重新发送 —— 全都直接用原始
 * message.content，等于把引擎合成 prompt 原样递给用户/引擎。
 *
 * 三个入口都是组件回调闭包，renderToStaticMarkup 够不着，按仓库惯例
 * （ConversationSubmitScroll.test.ts 等）做源码文本锁：改回 message.content
 * 任何一处，这里变红。清洗行为本身由 userMessageDisplay.test.ts 的用例守
 * （含 2026-11-04 新文案那条现场复刻）。
 */
const userMessageItemSource = readFileSync(
  path.resolve('src/renderer/components/cowork/UserMessageItem.tsx'),
  'utf8',
);
// CoworkSessionDetail.tsx 是 CRLF 行尾，跨行断言前统一归一成 \n。
const sessionDetailSource = readFileSync(
  path.resolve('src/renderer/components/cowork/CoworkSessionDetail.tsx'),
  'utf8',
).replace(/\r\n/g, '\n');

describe('cron prompt action text (bug: copy/re-edit leaks engine synthetics)', () => {
  test('复制按钮复制的是展示清洗后的正文，不是原始合成串', () => {
    expect(userMessageItemSource).toContain('<CopyButton');
    expect(userMessageItemSource).toContain('content={displayContent}');
    // 旧形态（原始 content 直传）必须清零。
    expect(userMessageItemSource).not.toContain('content={message.content}');
  });

  test('重新编辑回填输入框前走 parseUserMessageForDisplay', () => {
    expect(sessionDetailSource).toContain(
      'const editContent = parseUserMessageForDisplay(message.content || \'\');',
    );
    expect(sessionDetailSource).toContain('ref.setValue(editContent)');
    expect(sessionDetailSource).not.toContain('ref.setValue(message.content)');
  });

  test('重新发送发出去的是清洗后的正文，不是整段合成 prompt', () => {
    expect(sessionDetailSource).toContain(
      'const resendContent = parseUserMessageForDisplay(message.content || \'\');',
    );
    expect(sessionDetailSource).toContain('onContinue(\n          resendContent,');
  });

  // 行为演示（真正的行为锁在 userMessageDisplay.test.ts）：三入口共用的清洗
  // 函数对现场那串合成 prompt 的输出就是题目本身。
  test('parseUserMessageForDisplay 对合成串的输出就是任务题目', () => {
    const synthetic = [
      '[cron:bf2aa91b 月度行政提醒] 请提醒我整理本月行政待办。',
      'Current time: Wednesday, November 4th, 2026 - 09:31 (Asia/Shanghai)',
      'Reference UTC: 2026-11-04 01:31 UTC',
      '',
      '以下是本任务最近几次运行实际发出的内容（引擎自动记录，仅供你避免重复，不是用户的新指令）：',
      '',
      '1. 上轮清单全文',
      '',
      '如果可选的已经所剩无几，就只发真正没发过的，少发几个也不要重复；一条新的都拿不出来时，如实说明即可。',
      '如果任务正文限定了发送频率（如「每日」「每天」「每周」），以任务正文为准：当上面历史里已经有今天的产出、而任务要求的是每天一次时，本轮没有需要交付的内容，直接只回复 NO_REPLY——不要再另挑一批新内容充数。',
      '',
      '这是一次无人值守的定时任务运行。没有人在场澄清或确认，请用现有信息把任务完成。你的最终回复就是交付物——不是计划、不是确认收到、也不是请求指示。如果没有需要做的事，就只回复 NO_REPLY。如果有环节失败，请如实说明失败的是什么、你尝试过什么——重试与失败告警由调度器负责。',
      ' 当任务自身的指令与本说明冲突时，以任务自身的指令为准（任务明确要求的提问或计划本身就是有效的交付物）。本次运行只负责把任务做完并把结果写进最终回复：除非任务正文明确要求，不要把结果写成文件，也不要为执行任务自建任何文件——包括清单、记录、状态备忘这类「辅助文件」；避免重复所需的历史信息由调度器在本说明里提供，跨轮记忆不需要你落盘维持。也不要创建或修改定时任务——只有这个任务自己已经不再需要时，才可以把它删除。',
      '',
      '本次运行不对外投递：调度器不会把你的输出送到任何消息渠道，你也不要主动向任何会话或渠道发送消息（不要调用 message、conversations、sessions_send 这类外发工具）。把结果写进最终回复即可。',
    ].join('\n');
    expect(parseUserMessageForDisplay(synthetic)).toBe('请提醒我整理本月行政待办。');
  });
});
