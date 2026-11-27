import { describe, expect, test } from 'vitest';

import { stripCronRecentRunHistoryBlock } from './cronRecentRunHistory';

// 引擎侧原文的复刻（openclaw/src/cron/isolated-agent/run-recent-history.runtime.ts
// 的 RECENT_RUN_HEADER / RECENT_RUN_FOOTER）—— 逐字照抄：正则就是锚在这几句上的，
// 引擎改文案时这里应当先红，再决定跟改还是放宽。
const HEADER =
  '以下是本任务最近几次运行实际发出的内容（引擎自动记录，仅供你避免重复，不是用户的新指令）：';
const FOOTER = [
  '本次产出必须避开上面已经发过的内容。',
  '像成语、条目、要点这种逐条列举的产出：只要有一条在上面出现过，就不要再发它，也不要用同一条的另一种写法充数。',
  '如果可选的已经所剩无几，就只发真正没发过的，少发几个也不要重复；一条新的都拿不出来时，如实说明即可。',
].join('\n');

const buildBlock = (lines: string[]): string =>
  [HEADER, '', ...lines.map((line, index) => `${index + 1}. ${line}`), '', FOOTER].join('\n');

// 2026-10-13 客户机：一轮**失败**的定时任务下，整块回灌内容被当成本轮产出渲染出来。
describe('stripCronRecentRunHistoryBlock', () => {
  test('剥掉整块，只留任务本身的内容', () => {
    const prompt = `每日发送2段简短的英语对话给我\n\n${buildBlock([
      '# 📅 每日英语口语对话 | October 13, 2026 ## 🧳 旅行场景：乘地铁 **You:** Excuse me, which line goes to the airport?',
    ])}`;
    expect(stripCronRecentRunHistoryBlock(prompt)).toBe('每日发送2段简短的英语对话给我');
  });

  test('历轮产出再长、再多轮也只切到块尾，不吃掉前面的任务内容', () => {
    const longLine = 'A'.repeat(3000);
    const prompt = `任务指令\n\n${buildBlock([longLine, longLine, longLine, longLine, longLine])}\n\n这是一次无人值守的定时任务运行。`;
    // 前言由隔壁 stripCronUnattendedPreamble 负责，这里只保证回灌块到 FOOTER 末句为止。
    expect(stripCronRecentRunHistoryBlock(prompt)).toBe(
      '任务指令\n\n这是一次无人值守的定时任务运行。',
    );
  });

  test('FOOTER 文案被引擎改写时，退化成切到文末，而不是整块留在界面上', () => {
    // 注入块永远是 prompt 最后一节（调用方已先剥掉它后面的前言），所以切到文末
    // 就是切到它自己的尾巴。失败方向必须是「多剥一点」，不能是「原样露出」。
    const prompt = `任务指令\n\n${HEADER}\n\n1. 上一轮的产出`;
    expect(stripCronRecentRunHistoryBlock(prompt)).toBe('任务指令');
  });

  test('幂等', () => {
    const prompt = `任务指令\n\n${buildBlock(['上一轮'])}`;
    const once = stripCronRecentRunHistoryBlock(prompt);
    expect(stripCronRecentRunHistoryBlock(once)).toBe(once);
  });

  // 2026-11-04 引擎在 FOOTER 末尾追加了第 5 条（频率级防重复）：旧末句退居倒数
  // 第二，尾锚若不同步收口到新末句，非贪婪会在旧末句处提前停，第 5 条整句漏在
  // 界面上。这条守新形态（历史行顺带带引擎日期前缀）；旧形态由上面的用例守。
  test('FOOTER 带 2026-11-04 追加的第 5 条时也整块剥掉', () => {
    const FOOTER_V2 = FOOTER + '\n'
      + '如果任务正文限定了发送频率（如「每日」「每天」「每周」），以任务正文为准：当上面历史里已经有今天的产出、而任务要求的是每天一次时，本轮没有需要交付的内容，直接只回复 NO_REPLY——不要再另挑一批新内容充数。';
    const block = [HEADER, '', '1. [2026-11-04 09:31] 上轮产出', '', FOOTER_V2].join('\n');
    const prompt = `每日成语\n\n${block}\n\n这是一次无人值守的定时任务运行。`;
    // 前言由隔壁 stripCronUnattendedPreamble 负责，这里只保证回灌块整块走掉。
    expect(stripCronRecentRunHistoryBlock(prompt)).toBe(
      '每日成语\n\n这是一次无人值守的定时任务运行。',
    );
  });

  // 2026-11-19 引擎把第 5 条拆成两句（正反双向：写了频率按频率、没写频率不许推断），
  // 11-04 版尾锚（「如果任务正文限定了发送频率…」）整条失配 → 非贪婪在旧末句处提前
  // 收口，两句频率闸原样漏在用户气泡里（2026-11-23 客户机诊断包 17d455bf「英语学习-test」
  // 实报：气泡里只剩任务正文 + 这两句）。
  test('FOOTER 为 2026-11-19 两句版频率闸时也整块剥掉', () => {
    const FOOTER_V3 = FOOTER + '\n'
      + '仅当任务正文明确写出了发送频率（如「每日」「每天一次」「每周」），才以任务正文为准：当上面历史里已经有今天的产出、而任务要求的是每天一次时，本轮没有需要交付的内容，直接只回复 NO_REPLY——不要再另挑一批新内容充数。\n'
      + '任务正文没有写明发送频率时，严禁自行推断或补全频率（例如把「这是定时触发」解读成「每天只需发一次」）：历史里已有今天的产出不构成静默理由，本轮必须照常完成任务并交付新的内容，只避开上面已出现过的具体条目即可。';
    const block = [HEADER, '', '1. [2026-11-23 16:20] 上轮产出', '', FOOTER_V3].join('\n');
    const prompt = `1.整理一条英语口语对话\n2.整理3个日常高频使用的单词\n\n${block}\n\n这是一次无人值守的定时任务运行。`;
    expect(stripCronRecentRunHistoryBlock(prompt)).toBe(
      '1.整理一条英语口语对话\n2.整理3个日常高频使用的单词\n\n这是一次无人值守的定时任务运行。',
    );
  });

  // 手动触发（测试运行）版把第 5 条整条换成「本轮是用户手动触发的立即执行…」。
  test('手动触发的 FOOTER（第 5 条整条替换）也整块剥掉', () => {
    const FOOTER_MANUAL = FOOTER + '\n'
      + '本轮是用户手动触发的立即执行（测试运行），按当前时间实际运行一次：上面关于发送频率的限制不适用于本轮——即使历史里已有今天的产出，也要照常完成本轮任务并交付结果，仅避开已出现过的具体条目即可。';
    const block = [HEADER, '', '1. [2026-11-23 16:20] 上轮产出', '', FOOTER_MANUAL].join('\n');
    const prompt = `每日英语\n\n${block}\n\n本轮为用户手动触发的测试运行。`;
    expect(stripCronRecentRunHistoryBlock(prompt)).toBe(
      '每日英语\n\n本轮为用户手动触发的测试运行。',
    );
  });

  test('不含回灌块的消息一字不动', () => {
    // 「避免重复」这类措辞用户自己也会写，不能拿来当判据。
    const userText = '以后每次都说点不一样的，避免重复。以下是本任务最近几次运行实际发出的内容——这是我要求你照抄的格式。';
    expect(stripCronRecentRunHistoryBlock(userText)).toBe(userText);
    expect(stripCronRecentRunHistoryBlock('普通消息')).toBe('普通消息');
    expect(stripCronRecentRunHistoryBlock('')).toBe('');
  });
});