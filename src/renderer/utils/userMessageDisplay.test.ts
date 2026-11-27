import { describe, expect, test } from 'vitest';

import { parseUserMessageForDisplay } from './userMessageDisplay';

// ─── Helpers ────────────────────────────────────────────────

const WIN_INBOUND = String.raw`C:\Users\zhangsan\AppData\Roaming\LobsterAI\openclaw\state\media\inbound`;
const MAC_INBOUND = '/Users/zhangsan/Library/Application Support/LobsterAI/openclaw/state/media/inbound';

const fileImg = (dir: string, name: string) => `${dir}${dir.includes('\\') ? '\\' : '/'}${name}`;

const toFileUrl = (p: string) => {
  const normalized = p.replace(/\\/g, '/');
  const urlPath = normalized.startsWith('/') ? normalized : `/${normalized}`;
  return `![](file://${encodeURI(urlPath)})`;
};

// ─── Passthrough ────────────────────────────────────────────

describe('passthrough (no transformation)', () => {
  test('empty string', () => {
    expect(parseUserMessageForDisplay('')).toBe('');
  });

  test('null/undefined returns as-is', () => {
    // @ts-expect-error test null input
    expect(parseUserMessageForDisplay(null)).toBe(null);
    // @ts-expect-error test undefined input
    expect(parseUserMessageForDisplay(undefined)).toBe(undefined);
  });

  test('plain text message unchanged', () => {
    expect(parseUserMessageForDisplay('你好，今天天气不错')).toBe('你好，今天天气不错');
  });

  test('message with markdown unchanged', () => {
    const md = '## Hello\n\n- item 1\n- item 2\n\n```js\nconsole.log("hi")\n```';
    expect(parseUserMessageForDisplay(md)).toBe(md);
  });

  test('file path NOT in inbound directory unchanged', () => {
    const msg = String.raw`C:\Users\zhangsan\Desktop\screenshot.jpg`;
    expect(parseUserMessageForDisplay(msg)).toBe(msg);
  });
});

// ─── LobsterAI goal mode ────────────────────────────────────

describe('LobsterAI goal mode command display', () => {
  test('strips /goal start prefix from displayed user text', () => {
    const input = '/goal start 帮我做一个烘焙工作室的展示网页';
    expect(parseUserMessageForDisplay(input)).toBe('帮我做一个烘焙工作室的展示网页');
  });

  test('strips /goal set and preserves following attachment lines', () => {
    const input = [
      '/goal set Ship the landing page',
      '',
      '文件: /Users/admin/Desktop/brief.md',
    ].join('\n');
    expect(parseUserMessageForDisplay(input)).toBe([
      'Ship the landing page',
      '',
      '文件: /Users/admin/Desktop/brief.md',
    ].join('\n'));
  });

  test('does not strip non-start goal commands', () => {
    expect(parseUserMessageForDisplay('/goal status')).toBe('/goal status');
  });
});

// ─── Pattern A: NIM/DingTalk ────────────────────────────────

describe('Pattern A: NIM/DingTalk', () => {
  test('[图片] with URL and [附件信息] → strip metadata, preserve URL as text', () => {
    const imgPath = fileImg(WIN_INBOUND, 'abc123.jpg');
    const input = [
      '[图片] https://nos.netease.com/xxx.jpg',
      '',
      '[附件信息]',
      `- 类型: image, 路径: ${imgPath}, MIME: image/jpeg, 尺寸: 1920x1080`,
    ].join('\n');

    const result = parseUserMessageForDisplay(input);
    expect(result).toBe('https://nos.netease.com/xxx.jpg');
    expect(result).not.toContain('[图片]');
    expect(result).not.toContain('[附件信息]');
  });

  test('[图片] without URL → strip placeholder', () => {
    const input = [
      '[图片]',
      '',
      '[附件信息]',
      `- 类型: image, 路径: ${fileImg(WIN_INBOUND, 'abc123.jpg')}, MIME: image/jpeg`,
    ].join('\n');

    const result = parseUserMessageForDisplay(input);
    expect(result).toBe('');
  });

  test('user text + [图片] → preserve user text and URL', () => {
    const input = [
      '看看这张图',
      '[图片] https://nos.netease.com/xxx.jpg',
      '',
      '[附件信息]',
      `- 类型: image, 路径: ${fileImg(WIN_INBOUND, 'abc123.jpg')}, MIME: image/jpeg`,
    ].join('\n');

    const result = parseUserMessageForDisplay(input);
    expect(result).toContain('看看这张图');
    expect(result).toContain('https://nos.netease.com/xxx.jpg');
    expect(result).not.toContain('[图片]');
  });

  test('[语音消息] placeholder stripped', () => {
    const input = [
      '[语音消息]',
      '',
      '[附件信息]',
      `- 类型: audio, 路径: ${WIN_INBOUND}\\voice.mp3, MIME: audio/mp3`,
    ].join('\n');

    const result = parseUserMessageForDisplay(input);
    expect(result).not.toContain('[语音消息]');
    expect(result).not.toContain('[附件信息]');
  });

  test('[文件] with URL → preserve URL', () => {
    const input = '[文件] https://nos.netease.com/file.pdf';
    const result = parseUserMessageForDisplay(input);
    expect(result).toBe('https://nos.netease.com/file.pdf');
  });

  test('[文件] without URL → strip', () => {
    const input = '[文件]';
    const result = parseUserMessageForDisplay(input);
    expect(result).toBe('');
  });

  test('multiple images in [附件信息] → strip block', () => {
    const input = [
      '[图片]',
      '',
      '[附件信息]',
      `- 类型: image, 路径: ${fileImg(WIN_INBOUND, 'img1.jpg')}, MIME: image/jpeg`,
      `- 类型: image, 路径: ${fileImg(WIN_INBOUND, 'img2.png')}, MIME: image/png`,
    ].join('\n');

    const result = parseUserMessageForDisplay(input);
    expect(result).not.toContain('[附件信息]');
    expect(result).not.toContain('[图片]');
  });
});

// ─── Pattern B: OpenClaw gateway ────────────────────────────

describe('Pattern B: 企微 (WeCom)', () => {
  test('full format with pipe → strip all, render image', () => {
    const imgPath = fileImg(WIN_INBOUND, 'b02db622.jpg');
    const input = [
      `[media attached: ${imgPath} (image/jpeg) | ${imgPath}]`,
      'To send an image back, prefer the message tool (media/path/filePath). If you must inline, use MEDIA:https://example.com/image.jpg (spaces ok, quote if needed) or a safe relative path like MEDIA:./image.jpg. Avoid absolute paths (MEDIA:/...) and ~ paths - they are blocked for security. Keep caption in the text body.',
      '',
      'media:image',
    ].join('\n');

    const result = parseUserMessageForDisplay(input);
    expect(result).toBe(toFileUrl(imgPath));
    expect(result).not.toContain('[media attached');
    expect(result).not.toContain('To send an image back');
    expect(result).not.toContain('media:image');
  });
});

describe('Pattern B: 微信 (WeChat)', () => {
  test('format without pipe → strip all, render image', () => {
    const imgPath = fileImg(WIN_INBOUND, '154ba6cf.jpg');
    const input = [
      `[media attached: ${imgPath} (image/*)]`,
      'To send an image back, prefer the message tool (media/path/filePath). If you must inline, use MEDIA:https://example.com/image.jpg (spaces ok, quote if needed) or a safe relative path like MEDIA:./image.jpg. Avoid absolute paths (MEDIA:/...) and ~ paths - they are blocked for security. Keep caption in the text body.',
    ].join('\n');

    const result = parseUserMessageForDisplay(input);
    expect(result).toBe(toFileUrl(imgPath));
  });

  test('OpenClaw 6.1 metadata media path → render image without rewriting text', () => {
    const imgPath = fileImg(WIN_INBOUND, '913d415a.jpg');
    const input = [
      '[Image]',
      'Description:',
      'The image shows a cartoon frog-like creature.',
    ].join('\n');

    const result = parseUserMessageForDisplay(input, {
      localMediaAttachments: [{ localPath: imgPath, mimeType: 'image/jpeg' }],
    });

    expect(result).toBe(`${input}\n\n${toFileUrl(imgPath)}`);
  });

  test('metadata media path dedupes legacy [media attached:] path', () => {
    const imgPath = fileImg(WIN_INBOUND, '913d415a.jpg');
    const input = [
      `[media attached: ${imgPath} (image/jpeg)]`,
      'To send an image back, prefer the message tool (media/path/filePath).',
    ].join('\n');

    const result = parseUserMessageForDisplay(input, {
      localMediaAttachments: [{ localPath: imgPath, mimeType: 'image/jpeg' }],
    });

    expect(result).toBe(toFileUrl(imgPath));
  });

  test('metadata-only image message renders image', () => {
    const imgPath = fileImg(WIN_INBOUND, 'metadata-only.jpg');

    const result = parseUserMessageForDisplay('', {
      localMediaAttachments: [{ localPath: imgPath, mimeType: 'image/jpeg' }],
    });

    expect(result).toBe(toFileUrl(imgPath));
  });
});

describe('Pattern B: 飞书 (Feishu) — full content', () => {
  test('full format with System: line and bare path → strip all, render image', () => {
    const imgPath = fileImg(WIN_INBOUND, '0f209ea9.jpg');
    const input = [
      `[media attached: ${imgPath} (image/jpeg) | ${imgPath}]`,
      'To send an image back, prefer the message tool (media/path/filePath). If you must inline, use MEDIA:https://example.com/image.jpg (spaces ok, quote if needed) or a safe relative path like MEDIA:./image.jpg. Avoid absolute paths (MEDIA:/...) and ~ paths - they are blocked for security. Keep caption in the text body.',
      'System: [2026-04-27 15:54:25 GMT+8] Feishu[bot-1] DM | ou_zhangsan [msg:om_x100, image, 1 attachment(s)]',
      '',
      imgPath,
    ].join('\n');

    const result = parseUserMessageForDisplay(input);
    expect(result).toBe(toFileUrl(imgPath));
    expect(result).not.toContain('System:');
    expect(result).not.toContain('[media attached');
  });
});

describe('Pattern B: 飞书 — after server-side stripFeishuSystemHeader', () => {
  test('bare inbound path only (post-strip) → render image', () => {
    const imgPath = fileImg(WIN_INBOUND, '58c6a4bb.jpg');
    // After stripFeishuSystemHeader, only the bare path remains
    const result = parseUserMessageForDisplay(imgPath);
    expect(result).toBe(toFileUrl(imgPath));
  });

  test('bare inbound path with \\r\\n → render image', () => {
    const imgPath = fileImg(WIN_INBOUND, '58c6a4bb.jpg');
    const result = parseUserMessageForDisplay(`${imgPath}\r\n`);
    expect(result).toBe(toFileUrl(imgPath));
  });
});

// ─── System: timestamp lines ────────────────────────────────

describe('System: timestamp lines', () => {
  test('NIM system header stripped from text message', () => {
    const input = [
      'System: [2026-04-28 11:53:11 GMT+8] From user889589',
      '',
      '123',
    ].join('\n');

    const result = parseUserMessageForDisplay(input);
    expect(result).toBe('123');
  });

  test('multiple system lines stripped', () => {
    const input = [
      'System: [2026-04-28 11:53:11 GMT+8] From user889589',
      'System: [2026-04-28 11:53:12 GMT+8] NIM[abc123] DM',
      '',
      'hello',
    ].join('\n');

    const result = parseUserMessageForDisplay(input);
    expect(result).toBe('hello');
  });

  test('does NOT strip user text that looks vaguely like System:', () => {
    const msg = 'System: this is not a timestamp line';
    expect(parseUserMessageForDisplay(msg)).toBe(msg);
  });

  test('does NOT strip System: without valid timestamp', () => {
    const msg = 'System: [invalid] something';
    expect(parseUserMessageForDisplay(msg)).toBe(msg);
  });
});

// ─── OpenClaw cron prompt metadata ─────────────────────────

describe('OpenClaw cron prompt metadata', () => {
  test('strips [cron:] prefix and Current time / Reference UTC block', () => {
    const input = [
      '[cron:b052d807-b973-4b09-ad95-1c99d18f9f11 中午吃饭] 提醒中午吃饭',
      'Current time: Wednesday, August 26th, 2026 - 11:22 (Asia/Shanghai)',
      'Reference UTC: 2026-08-26 03:22 UTC',
    ].join('\n');

    expect(parseUserMessageForDisplay(input)).toBe('提醒中午吃饭');
  });

  test('strips time-context block when no [cron:] prefix is present', () => {
    const input = [
      '提醒中午吃饭',
      'Current time: 2026-09-04 15:30 (+08:00)',
      'Reference UTC: 2026-09-04 07:30 UTC',
    ].join('\n');

    expect(parseUserMessageForDisplay(input)).toBe('提醒中午吃饭');
  });

  test('does NOT strip user text that merely mentions "Current time"', () => {
    const msg = '请问当前时间 Current time 是几点';
    expect(parseUserMessageForDisplay(msg)).toBe(msg);
  });

  // 2026-11-17 客户机（诊断包 53da2b8b「喝水/休息提醒」）：唤醒条气泡整段露
  // 出「Recent conversation:」+ 5 条 Assistant 摘录（约 1.5k 字），任务正文只有
  // 70 字。sessionTarget:"current" 的摘录块 2026-11-07 只在 scheduledTasks 运行
  // 视图链（stripCronMetadataPrefix）剥了，这条气泡链漏接 —— 本链 fixture 逐字
  // 复刻现场那轮（含长摘录被压平成单行、块与正文间空行分隔的真实形态）。
  test('strips the Recent conversation excerpt block in the wake-up bubble', () => {
    const input = [
      '[cron:4f42fb28-e19d-4cb7-af59-55b413676c46 喝水/休息提醒] Recent conversation:',
      '- Assistant: 五点了，一天的活儿差不多该收个尾——起身活动活动筋骨，接杯温水喝干净，再让眼睛看看窗外的远处，别带着一身僵劲儿下班。',
      '- Assistant: 五点多啦，起身伸个懒腰、接杯温水润润嗓子，再把目光放到窗外远处放松一下，今天收工也能轻松些。',
      '- Assistant: 五点半了，今天这个点该给自己松口气——起身走两步，接杯温水喝完，再让眼睛望望窗外的远处，收工前先缓一缓。',
      '',
      '现在是定时健康提醒时间。请用简短友好的方式提醒用户：起来活动一下、喝杯水、让眼睛休息休息。每次换个说法，不要重复。用一两句话就好，轻松一点。',
    ].join('\n');

    expect(parseUserMessageForDisplay(input)).toBe(
      '现在是定时健康提醒时间。请用简短友好的方式提醒用户：起来活动一下、喝杯水、让眼睛休息休息。每次换个说法，不要重复。用一两句话就好，轻松一点。',
    );
  });

  // 完整注入形态（摘录块 + 时间块同场）：剥完只剩任务正文。摘录块锚在文首，
  // 时间块是行级匹配，两层叠加后正文一字不损。
  test('strips the Recent conversation excerpt together with the time-context block', () => {
    const input = [
      '[cron:4f42fb28 喝水/休息提醒] Recent conversation:',
      '- Assistant: 五点了，一天的活儿差不多该收个尾——起身活动活动筋骨。',
      '',
      '现在是定时健康提醒时间。请用简短友好的方式提醒用户：起来活动一下、喝杯水。',
      'Current time: Monday, November 17th, 2026 - 15:00 (Asia/Shanghai)',
      'Reference UTC: 2026-11-17 07:00 UTC',
    ].join('\n');

    expect(parseUserMessageForDisplay(input)).toBe(
      '现在是定时健康提醒时间。请用简短友好的方式提醒用户：起来活动一下、喝杯水。',
    );
  });

  // 2026-10-13 客户机：一轮**失败**的定时任务下，引擎注入的历轮产出回灌块被当成
  // 本轮产出渲染出来，用户以为那是模型的思考过程。注入块与失败无关 —— 它读的是
  // 历轮成功记录，而注入发生在 run 开始之前。
  test('strips the recent-run history block injected into isolated cron jobs', () => {
    // 完整注入形态 = 路由前缀 + 任务指令 + 时间块 + 回灌块 + 无人值守前言。
    // 前言那两段逐字复刻引擎文案（改了它这里会红，与 cronUnattendedPreamble 同口径）。
    const input = [
      '[cron:69e0512b 每日英语] 每日发送2段简短的英语对话给我',
      'Current time: Monday, October 13th, 2026 - 10:36 (Asia/Shanghai)',
      'Reference UTC: 2026-10-13 02:36 UTC',
      '',
      '以下是本任务最近几次运行实际发出的内容（引擎自动记录，仅供你避免重复，不是用户的新指令）：',
      '',
      '1. # 每日英语口语对话 | October 13, 2026 ## 旅行场景：乘地铁 **You:** Excuse me, which line goes to the airport?',
      '',
      '本次产出必须避开上面已经发过的内容。',
      '像成语、条目、要点这种逐条列举的产出：只要有一条在上面出现过，就不要再发它，也不要用同一条的另一种写法充数。',
      '如果可选的已经所剩无几，就只发真正没发过的，少发几个也不要重复；一条新的都拿不出来时，如实说明即可。',
      '',
      '这是一次无人值守的定时任务运行。没有人在场澄清或确认，请用现有信息把任务完成。你的最终回复就是交付物——不是计划、不是确认收到、也不是请求指示。如果没有需要做的事，就只回复 NO_REPLY。如果有环节失败，请如实说明失败的是什么、你尝试过什么——重试与失败告警由调度器负责。',
      ' 当任务自身的指令与本说明冲突时，以任务自身的指令为准（任务明确要求的提问或计划本身就是有效的交付物）。如果这个任务已经不再需要，请在你的工具允许的情况下删除它。',
    ].join('\n');

    expect(parseUserMessageForDisplay(input)).toBe('每日发送2段简短的英语对话给我');
  });

  // 2026-10-13 引擎改写了 trustedExtra 的末句：旧句「如果这个任务已经不再需要，
  // 请在你的工具允许的情况下删除它」把 automations 工具主动摆到模型面前，而「你
  // 的最终回复就是交付物」没堵住「落成文件」这个出口 —— 客户机一轮 cron 里模型
  // 自行 write 出 每日英语对话_2026-10-13.md 并 automations create 了一个 job。
  // 已落库的历史运行翻不回来，所以展示侧两代文案都要剥，这条守的是新一代那一半。
  test('strips the rewritten trustedExtra introduced on 2026-10-13', () => {
    const input = [
      '[cron:69e0512b 每日英语] 每日发送2段简短的英语对话给我',
      'Current time: Monday, October 13th, 2026 - 10:36 (Asia/Shanghai)',
      'Reference UTC: 2026-10-13 02:36 UTC',
      '',
      '这是一次无人值守的定时任务运行。没有人在场澄清或确认，请用现有信息把任务完成。你的最终回复就是交付物——不是计划、不是确认收到、也不是请求指示。如果没有需要做的事，就只回复 NO_REPLY。如果有环节失败，请如实说明失败的是什么、你尝试过什么——重试与失败告警由调度器负责。',
      ' 当任务自身的指令与本说明冲突时，以任务自身的指令为准（任务明确要求的提问或计划本身就是有效的交付物）。本次运行只负责把任务做完并把结果写进最终回复：除非任务正文明确要求，不要把结果写成文件；也不要创建或修改定时任务——只有这个任务自己已经不再需要时，才可以把它删除。',
    ].join('\n');

    expect(parseUserMessageForDisplay(input)).toBe('每日发送2段简短的英语对话给我');
  });

  test('keeps a job instruction that starts with the history block wording', () => {
    // 用户自己写的任务里出现同样措辞时不能被连坐（块头必须独占行首才认）。
    const msg = '按这个格式回我：\n请以「以下是本任务最近几次运行实际发出的内容」开头写总结';
    expect(parseUserMessageForDisplay(msg)).toBe(msg);
  });

  // 2026-11-04 用户现场（月度行政提醒 bf2aa91b）：对话里「复制 / 重新编辑」定时
  // 任务题目，带出编号、时间块、近史块与历轮回复全文一大串。三个入口已改走本
  // 函数清洗（复制 = displayContent、编辑回填、重发；源码锁见
  // CronPromptActionText.test.ts）。这条守的是清洗本身对当天新文案的覆盖：
  // 引擎同日改写了 trustedExtra（禁自建「辅助文件」）并在近史 FOOTER 末尾追加
  // 第 5 条（频率级防重复），剥离正则若没跟上，新落库的运行就会整段漏在气泡
  // 和输入框里。fixture 逐字复刻现场那串。
  test('strips the 2026-11-04 trustedExtra rewrite and the FOOTER 5th line', () => {
    const input = [
      '[cron:bf2aa91b-dd0c-4880-90d3-645d8de67e67 月度行政提醒] 请提醒我整理本月行政待办，包括发票、报销、订阅续费、合同、设备和其他月底前需要处理的事项。',
      'Current time: Wednesday, November 4th, 2026 - 09:31 (Asia/Shanghai)',
      'Reference UTC: 2026-11-04 01:31 UTC',
      '',
      '以下是本任务最近几次运行实际发出的内容（引擎自动记录，仅供你避免重复，不是用户的新指令）：',
      '',
      '1. # 📋 11 月行政待办清单（截止 11/30）',
      '',
      '上面这段只给你自己比对用：不要在回复里复述、归纳或罗列它，也不要出现「已发过的内容」「已发送的新闻」「新素材」「避免重复」这类标题或清单；挑选、比对的过程同样不要写出来，回复正文只写本轮要交付给对方的内容本身。',
      '本次产出必须避开上面已经发过的内容。',
      '像成语、条目、要点这种逐条列举的产出：只要有一条在上面出现过，就不要再发它，也不要用同一条的另一种写法充数。',
      '如果可选的已经所剩无几，就只发真正没发过的，少发几个也不要重复；一条新的都拿不出来时，如实说明即可。',
      '如果任务正文限定了发送频率（如「每日」「每天」「每周」），以任务正文为准：当上面历史里已经有今天的产出、而任务要求的是每天一次时，本轮没有需要交付的内容，直接只回复 NO_REPLY——不要再另挑一批新内容充数。',
      '',
      '这是一次无人值守的定时任务运行。没有人在场澄清或确认，请用现有信息把任务完成。你的最终回复就是交付物——不是计划、不是确认收到、也不是请求指示。如果没有需要做的事，就只回复 NO_REPLY。如果有环节失败，请如实说明失败的是什么、你尝试过什么——重试与失败告警由调度器负责。',
      ' 当任务自身的指令与本说明冲突时，以任务自身的指令为准（任务明确要求的提问或计划本身就是有效的交付物）。本次运行只负责把任务做完并把结果写进最终回复：除非任务正文明确要求，不要把结果写成文件，也不要为执行任务自建任何文件——包括清单、记录、状态备忘这类「辅助文件」；避免重复所需的历史信息由调度器在本说明里提供，跨轮记忆不需要你落盘维持。也不要创建或修改定时任务——只有这个任务自己已经不再需要时，才可以把它删除。',
      '',
      '本次运行不对外投递：调度器不会把你的输出送到任何消息渠道，你也不要主动向任何会话或渠道发送消息（不要调用 message、conversations、sessions_send 这类外发工具）。把结果写进最终回复即可。',
    ].join('\n');

    expect(parseUserMessageForDisplay(input)).toBe(
      '请提醒我整理本月行政待办，包括发票、报销、订阅续费、合同、设备和其他月底前需要处理的事项。',
    );
  });

  // 2026-10-13：此前只有「不投递」有约束，投递（announce）模式下前言对「谁负责
  // 发」只字未提，模型便自己调 message 工具再发一遍，并在最终回复里带上「消息已
  // 成功发送／收件人／消息内容／发送状态／AI标识」回执 —— 客户机钉钉私聊里收到的
  // 正文后面就挂着这段。引擎为此新增 announced 段，展示侧同样要剥干净。
  test('strips the announce-mode delivery notice introduced on 2026-10-13', () => {
    const input = [
      '[cron:69e0512b 每日英语] 每日发送2段简短的英语对话给我',
      'Current time: Monday, October 13th, 2026 - 18:45 (Asia/Shanghai)',
      'Reference UTC: 2026-10-13 10:45 UTC',
      '',
      '这是一次无人值守的定时任务运行。没有人在场澄清或确认，请用现有信息把任务完成。你的最终回复就是交付物——不是计划、不是确认收到、也不是请求指示。如果没有需要做的事，就只回复 NO_REPLY。如果有环节失败，请如实说明失败的是什么、你尝试过什么——重试与失败告警由调度器负责。',
      ' 当任务自身的指令与本说明冲突时，以任务自身的指令为准（任务明确要求的提问或计划本身就是有效的交付物）。本次运行只负责把任务做完并把结果写进最终回复：除非任务正文明确要求，不要把结果写成文件；也不要创建或修改定时任务——只有这个任务自己已经不再需要时，才可以把它删除。',
      '',
      '本次运行的结果由调度器投递：你收尾之后，调度器会把你的最终回复原样送到任务配置的消息渠道，所以你不需要自己调用任何外发工具（不要调用 message、conversations、sessions_send，也不要用钉钉发送类工具）。最终回复的正文就是要送给对方的内容本身——不要附加任何发送回执或状态说明：「消息已成功发送」「已推送」「收件人」「消息内容」「发送状态」「发送者」「AI标识」这类字段一律不写。',
    ].join('\n');

    expect(parseUserMessageForDisplay(input)).toBe('每日发送2段简短的英语对话给我');
  });
});

// ─── Mac compatibility ──────────────────────────────────────

describe('Mac compatibility', () => {
  test('Mac inbound path → render image', () => {
    const imgPath = fileImg(MAC_INBOUND, 'abc123.jpg');
    const result = parseUserMessageForDisplay(imgPath);
    expect(result).toBe(toFileUrl(imgPath));
  });

  test('Mac path in [media attached:] → render image', () => {
    const imgPath = fileImg(MAC_INBOUND, 'abc123.jpg');
    const input = [
      `[media attached: ${imgPath} (image/jpeg) | ${imgPath}]`,
      'To send an image back, prefer the message tool (media/path/filePath). If you must inline, use MEDIA:https://example.com/image.jpg.',
    ].join('\n');

    const result = parseUserMessageForDisplay(input);
    expect(result).toBe(toFileUrl(imgPath));
  });
});

// ─── False positive safety ──────────────────────────────────

describe('false positive safety', () => {
  test('user discussing a file path (not inbound) is NOT stripped', () => {
    const msg = String.raw`文件在 C:\Users\test\Documents\photo.jpg`;
    expect(parseUserMessageForDisplay(msg)).toBe(msg);
  });

  test('user typing "media:video" in a sentence is NOT stripped', () => {
    const msg = '格式是 media:video 这样的';
    expect(parseUserMessageForDisplay(msg)).toBe(msg);
  });

  test('user mentioning "To send an image back" without [media attached:] is NOT stripped', () => {
    const msg = 'To send an image back, prefer the message tool — 这是说明文档的内容';
    expect(parseUserMessageForDisplay(msg)).toBe(msg);
  });

  test('user typing [图片] in a sentence is NOT stripped (not on its own line)', () => {
    const msg = '他发了一个[图片]标记在消息里';
    // [图片] is not on its own line, NIM_PLACEHOLDER_RE requires ^...$
    expect(parseUserMessageForDisplay(msg)).toBe(msg);
  });
});

// ─── \\r\\n handling ─────────────────────────────────────────

describe('\\r\\n handling', () => {
  test('企微 format with \\r\\n line endings', () => {
    const imgPath = fileImg(WIN_INBOUND, 'b02db622.jpg');
    const input = [
      `[media attached: ${imgPath} (image/jpeg) | ${imgPath}]`,
      'To send an image back, prefer the message tool (media/path/filePath). If you must inline, use MEDIA:https://example.com/image.jpg.',
      '',
      'media:image',
    ].join('\r\n');

    const result = parseUserMessageForDisplay(input);
    expect(result).toBe(toFileUrl(imgPath));
  });

  test('NIM format with \\r\\n line endings', () => {
    const input = [
      '[图片] https://nos.netease.com/xxx.jpg',
      '',
      '[附件信息]',
      `- 类型: image, 路径: ${fileImg(WIN_INBOUND, 'abc123.jpg')}, MIME: image/jpeg`,
    ].join('\r\n');

    const result = parseUserMessageForDisplay(input);
    expect(result).toBe('https://nos.netease.com/xxx.jpg');
  });
});

// ─── Non-image media ────────────────────────────────────────

describe('non-image media', () => {
  test('[media attached:] with application/pdf → strip markers but no image rendered', () => {
    const pdfPath = fileImg(WIN_INBOUND, 'doc.pdf');
    const input = [
      `[media attached: ${pdfPath} (application/pdf) | ${pdfPath}]`,
      'To send an image back, prefer the message tool (media/path/filePath). If you must inline, use MEDIA:https://example.com/image.jpg.',
    ].join('\n');

    const result = parseUserMessageForDisplay(input);
    expect(result).not.toContain('[media attached');
    // PDF should not be rendered as an image
    expect(result).not.toContain('![](');
  });
});
