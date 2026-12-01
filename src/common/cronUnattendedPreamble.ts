/**
 * 定时任务「无人值守前言」的展示侧剥离。
 *
 * 引擎在每个 cron 轮次的用户消息尾部拼一段前言
 * (openclaw/src/cron/isolated-agent/run-prepare-runtime.ts 的
 * appendCronUnattendedRunPreamble):
 *
 *   `${commandBody}\n\n${core}${opts.externalHook ? "" : trustedExtra}`
 *
 * 这段文案是给模型看的运行说明,不是用户输入 —— 留在气泡里用户会以为出了 bug、
 * 也把自己的任务内容淹掉了,所以展示侧整段剥掉,只留任务本身的内容。
 *
 * 两种形态都要认:2026-09-21 中文化之前跑过的运行已经把英文原文写进了会话转录
 * (改引擎文案翻不回来),之后的运行落库的是中文。文案逐字固定,唯一可变的是
 * core 里 SILENT_REPLY_TOKEN 的插值(当前是 NO_REPLY),所以匹配用固定长句、
 * 只给 token 留捕获位 —— 不用宽松关键词,用户自己写的任务内容不会命中。
 *
 * 2026-09-26 起,「不投递」运行还会在最末尾追加一段外发禁令(ZH_SUPPRESSED_RE);
 * 该段只在交付方式非 announce 时出现,所以它是可选片、不能并进 core 的正则里。
 * 2026-10-13 起,投递(announce)运行同样在最末尾追加一段「结果由调度器投递」
 * (ZH_ANNOUNCED_RE),与前者互斥;两段都是可选片,各自单独一条正则。
 *
 * 处置口径与「操作者取消」报错一致:历史落库的旧文案由展示侧规则处理
 * (见 src/renderer/components/scheduledTasks/utils.ts 里的同类注释),
 * 而不是去改引擎文案或重写历史数据。
 */

/** 圆括号里的 token 由引擎的 SILENT_REPLY_TOKEN 决定,当前是 NO_REPLY。 */
const EN_CORE_RE =
  /This is an unattended scheduled run\. Nobody is present to clarify or approve, so complete the task with what you have\. Your final reply is the deliverable[^.]*?[.—–-]+[^.]*?not a plan, an acknowledgement, or a request for input\. If nothing needs doing, reply exactly\s+\S+?\. If something failed, state plainly what failed and what you tried\s+[—–-]+\s*the scheduler owns retries and failure alerts\./;

/** 前导空格是引擎拼接 core 段时加的,连同空格一起吞掉。 */
const EN_TRUSTED_RE =
  / ?Where the job's own instructions conflict with this preamble, the job's instructions win \(a question or plan the job explicitly requests is a valid deliverable\)\. If this job is no longer needed, remove it if your available tools allow\./;

/** 引擎侧当前输出的中文前言(core 段),token 处同样只认插值、不认具体值。 */
const ZH_CORE_RE =
  /这是一次无人值守的定时任务运行。没有人在场澄清或确认，请用现有信息把任务完成。你的最终回复就是交付物[^。]*?。如果没有需要做的事，就只回复\s*\S+?。如果有环节失败，请如实说明失败的是什么、你尝试过什么[^。]*?。/;

/**
 * 引擎侧输出的中文前言(trustedExtra 段,开头保留引擎拼的那个空格)。
 *
 * 两代文案并存:2026-10-13 起末句从「如果这个任务已经不再需要,请在你的工具允许
 * 的情况下删除它」改成「本次运行只负责把任务做完并把结果写进最终回复…」那一整段
 * (改因见 openclaw/src/cron/isolated-agent/run-prepare-runtime.ts 的注释:旧文案
 * 把 automations 工具主动摆到模型面前,而「最终回复就是交付物」又留出「落成文件」
 * 这个出口)。历史运行落库的是旧文案、翻不回来,所以两代都要剥。
 */
const ZH_TRUSTED_RE =
  / ?当任务自身的指令与本说明冲突时，以任务自身的指令为准（任务明确要求的提问或计划本身就是有效的交付物）。如果这个任务已经不再需要，请在你的工具允许的情况下删除它。/;

/** 2026-10-13 起引擎输出的新文案,同段位、末句改写。 */
const ZH_TRUSTED_V2_RE =
  / ?当任务自身的指令与本说明冲突时，以任务自身的指令为准（任务明确要求的提问或计划本身就是有效的交付物）。本次运行只负责把任务做完并把结果写进最终回复：除非任务正文明确要求，不要把结果写成文件；也不要创建或修改定时任务——只有这个任务自己已经不再需要时，才可以把它删除。/;

/**
 * 2026-11-04 起的第三版:同段位,「不要把结果写成文件」之后整段扩写(禁自建
 * 「辅助文件」、明说历史由调度器提供,改因见 run-prepare-runtime.ts 的注释:
 * 模型把自建的 MEMORY.md 归类成「跨轮查重的工作备忘」,旧句只堵「结果」一个
 * 出口堵不住)。三代并存:历史落库的是哪一代就剥哪一代。
 */
const ZH_TRUSTED_V3_RE =
  / ?当任务自身的指令与本说明冲突时，以任务自身的指令为准（任务明确要求的提问或计划本身就是有效的交付物）。本次运行只负责把任务做完并把结果写进最终回复：除非任务正文明确要求，不要把结果写成文件，也不要为执行任务自建任何文件——包括清单、记录、状态备忘这类「辅助文件」；避免重复所需的历史信息由调度器在本说明里提供，跨轮记忆不需要你落盘维持。也不要创建或修改定时任务——只有这个任务自己已经不再需要时，才可以把它删除。/;

/**
 * 引擎在「不投递」运行(delivery.mode != announce)末尾追加的外发禁令段,整段前言
 * 的最后一片、前导两个换行由引擎拼接时加上。2026-09-26 新增:那时「不投递」的定时
 * 任务仍被模型自行发到了钉钉,约束补在前言里,展示侧要一并剥掉。
 *
 * 工具名列举用宽松捕获:将来增删清单里的工具名时,历史落库的旧文案仍能剥干净。
 */
const ZH_SUPPRESSED_RE =
  /\n\n本次运行不对外投递：调度器不会把你的输出送到任何消息渠道，你也不要主动向任何会话或渠道发送消息（不要调用[^）]*）。把结果写进最终回复即可。/;

/**
 * 投递运行（delivery.mode = announce）末尾追加的「结果由调度器投递」段，同样整段
 * 前言的最末尾。2026-10-13 新增：此前只有「不投递」有约束，投递模式下前言对「谁
 * 负责发」只字未提，模型便自己调 message 工具再发一遍，并在最终回复里照抄托管
 * 钉钉纪律那套回执（客户机实证：钉钉私聊里正文后面挂着「消息已成功发送。收件人：
 * user:0606002868… 发送状态：成功 AI标识：已带「通过AI发送」角标」）。与上面那段
 * 一样，这是可选片、不能并进 core 的正则里；工具名列举同样用宽松捕获。
 */
const ZH_ANNOUNCED_RE =
  /\n\n本次运行的结果由调度器投递：你收尾之后，调度器会把你的最终回复原样送到任务配置的消息渠道，所以你不需要自己调用任何外发工具（不要调用[^）]*）。最终回复的正文就是要送给对方的内容本身[^。]*。/;

/**
 * 长产物分段规则(2026-12-01 起,引擎侧 run-prepare-runtime.ts 的 longOutput 段):
 * 任务正文声明的规模达到门槛(行数 ≥ 60 或字数 ≥ 3000)时才追加,位置在 announced /
 * suppressed 段之后、userInvoked 句之前。数字位一律留捕获 —— 「每段不超过 N 行」的 N
 * 是引擎常量(CRON_LONG_OUTPUT_SEGMENT_ROWS,当前 50),例子里「第 2/4 段(第 51-100 行)」
 * 是它派生的(第 2 段 = N+1 ~ 2N),将来调了 N 不用跟改这里。
 *
 * 来由(客户机 TWT,job 1e05224a):任务只写「行数很多、内容很长」,模型写到第 50 行
 * 就正常收尾。没给数的任务不触发这一段,行为与改造前一致。
 */
const ZH_LONG_OUTPUT_RE =
  /\n\n本次任务的产物较长，请分段输出：每段不超过 \d+ 行（表格每段带表头、是一张独立完整的表格），段与段之间空一行，每段开头用一行加粗标题注明这是第几段、共几段、覆盖的序号范围，例如「\*\*第 \d+\/\d+ 段（第 \d+-\d+ 行）\*\*」。各段序号连续衔接、不重复、不遗漏，全部段落输出完之后才算完成——不要输出了一部分就结束，也不要为了缩短篇幅而减少条目。/;

/**
 * 手动触发(测试运行)专用句:引擎在 userInvoked 轮的前言最末尾追加(见
 * run-prepare-runtime.ts 的 userInvokedLine,2026-11-09 拍板加进 prompt)。这句是
 * 给模型看的执行纪律(本轮必须产出、别回 NO_REPLY),对看对话的用户没有意义——
 * 2026-11-20 用户拍板「可以让 AI 知道,但是用户知道没意义」:prompt 保留,展示侧剥。
 * 句尾的 token(NO_REPLY)是 SILENT_REPLY_TOKEN 插值,只认插值、不认具体值;
 * 整句其余部分引擎逐字固定。
 */
const ZH_USER_INVOKED_RE =
  /\s*本轮为用户手动触发的测试运行：必须按当前时间实际执行任务并给出结果，不要回复\s*\S+?。\s*$/;;

/**
 * 近史 FOOTER 的手动版改写(run-recent-history.runtime.ts 的
 * RECENT_RUN_FOOTER_MANUAL,引擎只在 userInvoked 轮注入,位于历轮回灌块末尾):
 * 「本轮是用户手动触发的立即执行(测试运行)…」。它跟着回灌块走,正常路径由
 * cronRecentRunHistory 的 FOOTER 正则收尾;但历史 FOOTER 匹配按自动版末句锚定,
 * 手动版尾部不同——2026-11-20 实测 17:06 会话里它裸露在 user 气泡里。这里兜底
 * 剥一次(幂等,已被回灌块正则收走的文本不会再匹配)。
 */
const ZH_RECENT_RUN_FOOTER_MANUAL_RE =
  /\s*本轮是用户手动触发的立即执行（测试运行），按当前时间实际运行一次：上面关于发送频率的限制不适用于本轮——即使历史里已有今天的产出，也要照常完成本轮任务并交付结果，仅避开已出现过的具体条目即可。\s*$/;;

/** 快速守卫:不含任一锚点的普通消息直接返回,不给正则做功。 */
const EN_ANCHOR = 'This is an unattended scheduled run.';
const ZH_ANCHOR = '这是一次无人值守的定时任务运行。';
const ZH_MANUAL_ANCHOR = '本轮为用户手动触发的测试运行';
const ZH_FOOTER_MANUAL_ANCHOR = '本轮是用户手动触发的立即执行';
const ZH_LONG_OUTPUT_ANCHOR = '本次任务的产物较长，请分段输出';

/**
 * 把用户消息里引擎拼进去的无人值守前言整段删掉,只留下用户自己的内容。
 * 幂等,且不会碰不含该文案的消息。
 */
export function stripCronUnattendedPreamble(text: string): string {
  if (
    !text
    || (!text.includes(EN_ANCHOR)
      && !text.includes(ZH_ANCHOR)
      && !text.includes(ZH_MANUAL_ANCHOR)
      && !text.includes(ZH_FOOTER_MANUAL_ANCHOR)
      && !text.includes(ZH_LONG_OUTPUT_ANCHOR))
  ) {
    return text;
  }
  // 收尾剪掉尾部空行（2026-12-01 补）：前言各段以 `\n\n` 开头、把自己**前面**的
  // 分隔换行一并吃掉，但 core 段前面的那两个换行（任务正文与前言之间的分隔）没有
  // 任何一段认领 —— 投递 / 不投递的任务剥完会留下 `任务正文\n\n`。这是改造前就有的
  // 老问题（探针实测：只带 announced 段的任务同样残留），现有用例没覆盖到。
  //
  // 只在**确实剥掉了东西**时才剪：没命中任何一段时原样返回，用户原文（哪怕自己
  // 以空行结尾）一字不动 —— 这个函数对不含前言的消息必须是透明的。
  // 只剪尾部空白，正文内部的空行不动。
  const stripped = text
    .replace(EN_CORE_RE, '')
    .replace(EN_TRUSTED_RE, '')
    .replace(ZH_CORE_RE, '')
    .replace(ZH_TRUSTED_RE, '')
    .replace(ZH_TRUSTED_V2_RE, '')
    .replace(ZH_TRUSTED_V3_RE, '')
    .replace(ZH_SUPPRESSED_RE, '')
    .replace(ZH_ANNOUNCED_RE, '')
    .replace(ZH_LONG_OUTPUT_RE, '')
    .replace(ZH_USER_INVOKED_RE, '')
    .replace(ZH_RECENT_RUN_FOOTER_MANUAL_RE, '');
  return stripped === text ? text : stripped.replace(/\s+$/, '');
}