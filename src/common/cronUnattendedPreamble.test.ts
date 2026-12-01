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
// 投递（announce）段的引擎原文（run-prepare-runtime.ts 的 announced 段）。长产物
// 分段规则紧跟在它后面，所以这一组用例要用到。
const ZH_ANNOUNCED =
  '\n\n本次运行的结果由调度器投递：你收尾之后，调度器会把你的最终回复原样送到任务配置的消息渠道，所以你不需要自己调用任何外发工具（不要调用 message、conversations、sessions_send，也不要用钉钉发送类工具）。最终回复的正文就是要送给对方的内容本身——不要附加任何发送回执或状态说明：「消息已成功发送」「已推送」「收件人」「消息内容」「发送状态」「发送者」「AI标识」这类字段一律不写。';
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

// 2026-12-01 长产物分段规则（引擎 longOutput 段）：任务正文声明的规模达到门槛
// （行数 ≥ 60 或字数 ≥ 3000）才追加，位置在 announced / suppressed 段之后、
// userInvoked 句之前。现场（客户机 TWT，job 1e05224a）：任务只写「行数很多、内容
// 很长」，模型写到第 50 行就正常收尾；没给数的任务不触发这一段。
//
// ⚠️ 下面这段原文是引擎函数 buildCronLongOutputDirective 的**手抄复刻**
// （openclaw/src/cron/isolated-agent/long-output-policy.ts）。引擎测试环境里引不了
// 客户端文件、客户端也引不了引擎源码（依赖 @openclaw/* 工作区包，2026-12-01 探针
// 实测），所以两边各抄一份。改引擎文案时两处同改：这里 + 引擎的
// run-prepare-runtime.long-output.test.ts 里的「客户端剥离正则」一致性用例。
const ZH_LONG_OUTPUT =
  '\n\n本次任务的产物较长，请分段输出：每段不超过 50 行（表格每段带表头、是一张独立完整的表格），段与段之间空一行，每段开头用一行加粗标题注明这是第几段、共几段、覆盖的序号范围，例如「**第 2/4 段（第 51-100 行）**」。各段序号连续衔接、不重复、不遗漏，全部段落输出完之后才算完成——不要输出了一部分就结束，也不要为了缩短篇幅而减少条目。';

describe('stripCronUnattendedPreamble 长产物分段规则', () => {
  // ZH_LONG_OUTPUT 自带开头的两个换行（引擎拼接时加的），模板里不要再手写 \n\n，
  // 否则会叠成四个换行、剥完留下空行。
  test('投递 + 长产物：core + trusted + announced + 分段规则 整段剥掉', () => {
    const prompt = `输出一个 200 行的 Markdown 表格，内容合规即可\n\n${ZH_CORE}${ZH_TRUSTED_V3}${ZH_ANNOUNCED}${ZH_LONG_OUTPUT}`;
    expect(stripCronUnattendedPreamble(prompt))
      .toBe('输出一个 200 行的 Markdown 表格，内容合规即可');
  });

  test('分段规则单独出现也剥（快速守卫认它的锚点）', () => {
    expect(stripCronUnattendedPreamble(`任务正文${ZH_LONG_OUTPUT}`)).toBe('任务正文');
  });

  test('长产物 + 手动触发：分段规则与 userInvoked 句都剥，只剩任务正文', () => {
    const prompt = `输出一个 200 行的 Markdown 表格\n\n${ZH_CORE}${ZH_TRUSTED_V3}${ZH_ANNOUNCED}${ZH_LONG_OUTPUT}${ZH_USER_INVOKED}`;
    expect(stripCronUnattendedPreamble(prompt)).toBe('输出一个 200 行的 Markdown 表格');
  });

  test('每段行数是引擎常量，换成别的数照样剥（正则只给数字留捕获位）', () => {
    const engineVariant = ZH_LONG_OUTPUT.replace('每段不超过 50 行', '每段不超过 30 行').replace('第 51-100 行', '第 31-60 行');
    expect(stripCronUnattendedPreamble(`任务${engineVariant}`)).toBe('任务');
  });

  test('幂等', () => {
    const prompt = `任务正文\n\n${ZH_CORE}${ZH_TRUSTED_V3}${ZH_ANNOUNCED}${ZH_LONG_OUTPUT}`;
    const once = stripCronUnattendedPreamble(prompt);
    expect(stripCronUnattendedPreamble(once)).toBe(once);
  });

  test('用户自己写的「分段输出」一字不动', () => {
    const userText = '请把这份清单分段输出，每段不超过 50 行，方便我打印。';
    expect(stripCronUnattendedPreamble(userText)).toBe(userText);
  });

  test('不含任何锚点的普通消息不匹配（快速守卫没被这段带偏）', () => {
    const plain = '今天天气不错，帮我把周报整理一下。';
    expect(stripCronUnattendedPreamble(plain)).toBe(plain);
  });

  // 老问题（改造前就有，2026-12-01 探针实测）：只带投递段、不带分段规则的任务，
  // 剥完留下 `任务正文\n\n` —— core 段前面的分隔换行没有任何一段认领。顺手修掉。
  test('只带投递段（不带分段规则）也不残留尾部空行', () => {
    const prompt = `每日发送2段简短的英语对话给我\n\n${ZH_CORE}${ZH_TRUSTED_V3}${ZH_ANNOUNCED}`;
    expect(stripCronUnattendedPreamble(prompt)).toBe('每日发送2段简短的英语对话给我');
  });

  test('透明性：含锚点但一段都没剥掉时，用户原文（含尾部空行）一字不动', () => {
    // 收尾剪空白只在「确实剥掉了东西」时才做 —— 否则会悄悄改掉用户自己留的空行。
    const userText = '我的任务正文。\n\n';
    // 需要过快速守卫才会走到剥离开头：这里借用锚点词但不成句，任何一段正则都不命中。
    const notPreamble = `提到「本轮是用户手动触发的立即执行」只是引用，不是真的前言。\n\n`;
    expect(stripCronUnattendedPreamble(notPreamble)).toBe(notPreamble);
    // 不含锚点的普通消息同样不剪（走快速守卫直接返回）。
    expect(stripCronUnattendedPreamble(userText)).toBe(userText);
  });
});
