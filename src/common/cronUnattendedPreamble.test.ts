import { describe, expect, test } from 'vitest';

import { stripCronUnattendedPreamble } from './cronUnattendedPreamble';

// 引擎侧原文的复刻（openclaw/src/cron/isolated-agent/run-prepare-runtime.ts）——
// 逐字照抄：正则锚在这些句上，引擎改文案时这里应当先红，再决定跟改还是放宽。
const ZH_CORE =
  '这是一次无人值守的定时任务运行。没有人在场澄清或确认，请用现有信息把任务完成。你的最终回复就是交付物——不是计划、不是确认收到、也不是请求补充信息。如果没有需要做的事，就只回复 NO_REPLY。如果有环节失败，请如实说明失败的是什么、你尝试过什么——重试与告警由调度器负责。';
const ZH_TRUSTED_V3 =
  ' 当任务自身的指令与本说明冲突时，以任务自身的指令为准（任务明确要求的提问或计划本身就是有效的交付物）。本次运行只负责把任务做完并把结果写进最终回复：除非任务正文明确要求，不要把结果写成文件，也不要为执行任务自建任何文件——包括清单、记录、状态备忘这类「辅助文件」；避免重复所需的历史信息由调度器在本说明里提供，跨轮记忆不需要你落盘维持。也不要创建或修改定时任务——只有这个任务自己已经不再需要时，才可以把它删除。';
const ZH_USER_INVOKED =
  '本轮为用户手动触发的测试运行：必须按当前时间实际执行任务并给出结果，不要回复 NO_REPLY。';
const ZH_FOOTER_MANUAL =
  '本轮是用户手动触发的立即执行（测试运行），按当前时间实际运行一次：上面关于发送频率的限制不适用于本轮——即使历史里已有今天的产出，也要照常完成本轮任务并交付结果，仅避开已出现过的具体条目即可。';

// 2026-11-20 用户拍板「可以让 AI 知道，但是用户知道没意义」：手动触发的测试运行句
// 留在 prompt 里，展示侧剥离。现场：歌曲分享 job 58a9a9df 手动试跑，user 气泡里
// 这句裸露在任务正文后面。
describe('stripCronUnattendedPreamble 手动触发（测试运行）句', () => {
  test('手动轮前言整段剥掉：core + trusted + userInvoked 句', () => {
    const prompt = `每次分享一首流行歌曲给我，分享完成后带上当前的时间，精确到秒，并给我一个完成的标识\n\n${ZH_CORE}${ZH_TRUSTED_V3}${ZH_USER_INVOKED}`;
    expect(stripCronUnattendedPreamble(prompt))
      .toBe('每次分享一首流行歌曲给我，分享完成后带上当前的时间，精确到秒，并给我一个完成的标识');
  });

  test('userInvoked 句单独出现也剥（隔离最小形态）', () => {
    const prompt = `任务正文\n\n${ZH_USER_INVOKED}`;
    expect(stripCronUnattendedPreamble(prompt)).toBe('任务正文');
  });

  test('近史 FOOTER 手动版（RECENT_RUN_FOOTER_MANUAL）也剥', () => {
    const prompt = `任务正文\n\n${ZH_FOOTER_MANUAL}`;
    expect(stripCronUnattendedPreamble(prompt)).toBe('任务正文');
  });

  test('幂等', () => {
    const prompt = `任务正文\n\n${ZH_CORE}${ZH_TRUSTED_V3}${ZH_USER_INVOKED}`;
    const once = stripCronUnattendedPreamble(prompt);
    expect(stripCronUnattendedPreamble(once)).toBe(once);
  });

  test('用户自己写的类似内容一字不动（NO_REPLY 是插值位，换成别的 token 照剥）', () => {
    // 引擎句尾 token 由 SILENT_REPLY_TOKEN 决定，正则只认插值——顺手守这一位。
    const engineVariant = ZH_USER_INVOKED.replace('NO_REPLY', 'SILENT');
    expect(stripCronUnattendedPreamble(`任务\n\n${engineVariant}`)).toBe('任务');
    // 用户自己讨论「手动触发的测试」不算引擎句，不剥。
    const userText = '我希望每次手动触发的测试运行都给我日志。不要回复敷衍。';
    expect(stripCronUnattendedPreamble(userText)).toBe(userText);
  });
});
