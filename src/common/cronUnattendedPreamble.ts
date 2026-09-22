/**
 * 定时任务「无人值守前言」的展示侧本地化。
 *
 * 引擎在每个 cron 轮次的用户消息尾部拼一段前言
 * (openclaw/src/cron/isolated-agent/run-prepare-runtime.ts 的
 * appendCronUnattendedRunPreamble)。这段文案 2026-09-21 已中文化
 * (配套补丁 scripts/patches/v2026.8.1/openclaw-cron-unattended-preamble-zh.patch),
 * 但**改文案之前跑过的那些运行**已经把英文原文写进了会话转录，改引擎
 * 文案翻不回来 —— 用户在定时任务的历史会话里看到的仍是英文。
 *
 * 处置方式与「操作者取消」报错一致:历史落库的英文由展示侧规则翻回中文
 * (见 src/renderer/components/scheduledTasks/utils.ts 里的同类注释),
 * 而不是去改引擎文案或重写历史数据。
 *
 * 匹配用固定长句,不是宽松关键词:前言是引擎拼的模板,用户自己写的任务
 * 内容不会命中。中文文案必须与引擎侧当前输出逐字一致,否则同一个任务在
 * 新老运行之间会出现两种说法。
 */

/** 圆括号里的 token 由引擎的 SILENT_REPLY_TOKEN 决定,当前是 NO_REPLY。 */
const EN_CORE_RE =
  /This is an unattended scheduled run\. Nobody is present to clarify or approve, so complete the task with what you have\. Your final reply is the deliverable[^.]*?[.—–-]+[^.]*?not a plan, an acknowledgement, or a request for input\. If nothing needs doing, reply exactly\s+(\S+?)\. If something failed, state plainly what failed and what you tried\s+[—–-]+\s*the scheduler owns retries and failure alerts\./;

/** 前导空格是引擎拼接 core 段时加的,连同空格一起吞掉,换成中文文案自带的那个。 */
const EN_TRUSTED_RE =
  / ?Where the job's own instructions conflict with this preamble, the job's instructions win \(a question or plan the job explicitly requests is a valid deliverable\)\. If this job is no longer needed, remove it if your available tools allow\./;

/**
 * 引擎侧当前输出的中文前言(core 段)。`{token}` 占位符在替换时填回英文原文
 * 里捕获到的 SILENT_REPLY_TOKEN,这样即便引擎换了 token 也不会翻译错。
 */
const ZH_CORE =
  '这是一次无人值守的定时任务运行。没有人在场澄清或确认，请用现有信息把任务完成。' +
  '你的最终回复就是交付物——不是计划、不是确认收到、也不是请求指示。' +
  '如果没有需要做的事，就只回复 {token}。' +
  '如果有环节失败，请如实说明失败的是什么、你尝试过什么——重试与失败告警由调度器负责。';

/** 引擎侧当前输出的中文前言(trustedExtra 段,开头保留引擎拼的那个空格)。 */
const ZH_TRUSTED =
  ' 当任务自身的指令与本说明冲突时，以任务自身的指令为准' +
  '（任务明确要求的提问或计划本身就是有效的交付物）。' +
  '如果这个任务已经不再需要，请在你的工具允许的情况下删除它。';

/**
 * 把文本里历史落库的英文前言重写成当前的中文文案。
 * 幂等:中文文案不含英文模板句,再跑一次不会有变化。
 */
export function localizeCronUnattendedPreamble(text: string): string {
  if (!text || !text.includes('This is an unattended scheduled run.')) return text;
  return text
    .replace(EN_CORE_RE, (_match, token: string) => ZH_CORE.replace('{token}', token))
    .replace(EN_TRUSTED_RE, ZH_TRUSTED);
}