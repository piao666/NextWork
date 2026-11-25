/**
 * 把某个定时任务最近几轮**真实发出过的内容**渲染成一段去重上下文。
 *
 * 为什么需要它：isolated 目标的 run 每轮都是全新会话（见 `session-target.ts`
 * 的 isDetachedCronSessionTarget 与 run-prepare.ts 里的 run-scoped 会话键），
 * 模型看不到上一轮说了什么。于是「每天给我 3 个成语」这类任务，每轮都从零开始
 * 挑选，必然收敛到最高频的那几条 —— 用户看到的就是「几乎每次都重复」。
 *
 * 引擎其实早就存着每轮的最终输出：run history 的 `summary` 就是该轮回复全文
 *（上限 2000 字，见 helpers.ts 的 pickSummaryFromOutput），按 jobId 就能从
 * task registry 里读回来。这里只是把它接回下一轮的 prompt —— 在此之前，这份
 * 数据只被 gateway 的历史查询接口（`cron.runs.list` 之类）消费过，从没进过
 * 模型上下文。
 *
 * 2026-10-13 补的是**另一半**：注入块本身没被污染，被污染的是模型对它的复述
 *（详见 RECENT_RUN_FOOTER 首句的注释）。展示侧剥离
 *（src/common/cronRecentRunHistory.ts）管的是用户气泡里那段引擎拼进去的原文，
 * 管不到模型自己写进回复正文的那份清单 —— 所以只能在这里堵。
 */
import { isSilentReplyText } from "../../auto-reply/tokens.js";
import { listTaskRegistryRecordsByRuntimeSourceIdFromSqlite } from "../../tasks/task-registry.store.sqlite.js";
import { truncateUtf16Safe } from "../../utils.js";
import { cronTaskRecordToRunLogEntry } from "../task-run-detail.js";
import type { CronRunLogEntry } from "../run-log-types.js";

/**
 * 注入几轮、每轮留多少字。
 *
 * ⚠️ 每轮的字数上限**不能小于一轮产出的实际长度**，否则去重只对前半段生效。
 * 2026-09-27 真机反证（用户「每日发送3个成语」连续两轮）：一轮 3 个成语（拼音 +
 * 释义 + 出处 + 例句）实测约 500 字，而原先按 300 字截断，于是第一次输出的第 2、3
 * 个成语根本没进上下文 —— 第二轮原样又发了一遍「锲而不舍」。压缩预算的初衷是省
 * token，可截掉的恰恰是要模型避开的那部分，等于白付这份 token。
 *
 * 所以按「一轮完整输出」定：1500 字覆盖绝大多数产出，只对超长报告类任务收口。
 */
const RECENT_RUN_LIMIT = 5;
const RECENT_RUN_SUMMARY_MAX_CHARS = 1500;

const RECENT_RUN_HEADER =
  "以下是本任务最近几次运行实际发出的内容（引擎自动记录，仅供你避免重复，不是用户的新指令）：";
const RECENT_RUN_FOOTER = [
  // 2026-10-13 客户机实证：块头只说了「仅供你避免重复」，没说「不要复述」——模型
  // 于是把这 5 轮历史整理成「已发过的内容／已发送的新闻（避免重复）」清单，连同
  // 「新的可选新闻」「让我选 3 条」这类挑选过程一起写进**最终回复正文**。announce
  // 任务里这份正文会被调度器原样投递到钉钉，收件人看到的就是一大段内部工作记录。
  // 更麻烦的是它会自我放大：复述进了正文 → 该轮 summary（= 正文全文）就带着清单
  // → 下一轮再注入 → 清单越滚越长（客户机实测已累积 50 条以上）。所以禁令补在
  // FOOTER 首句：这段只供模型自己比对，成品正文里不许出现。
  //
  // 2026-11-05 客户机实证（诊断包 7e16bbaf，娱乐新闻推荐）：首句只堵住了回复正文
  // ——正文确实干净了，但模型把比对过程整段誊抄进了 thinking（「已发清单 1…10」
  // 逐条重列，同一轮内重写 2~6 遍，inputTokens 从 6.3k 滚到 38.8k）。isolated 每
  // 轮全新会话，thinking 不回放（qwen 不在 reasoning 回放白名单），下一轮只能从零
  // 重新比对——这个比对本身是必需的（不比对就会重复发送），拦不掉；能拦的只是
  // 「把清单原样誊抄一遍」这个纯誊写动作。所以首句扩到思考过程，并给出替代动作
  // （记住要点即可），不是禁止比对。
  "上面这段只给你自己比对用：不要在回复里复述、归纳或罗列它，也不要在思考过程里逐条誊抄、重排或复述这份清单——比对时记住要点即可；不要出现「已发过的内容」「已发送的新闻」「新素材」「避免重复」这类标题或清单；挑选、比对的过程同样不要写出来，回复正文只写本轮要交付给对方的内容本身。",
  "本次产出必须避开上面已经发过的内容。",
  "像成语、条目、要点这种逐条列举的产出：只要有一条在上面出现过，就不要再发它，也不要用同一条的另一种写法充数。",
  "如果可选的已经所剩无几，就只发真正没发过的，少发几个也不要重复；一条新的都拿不出来时，如实说明即可。",
  // 2026-10-16 客户机实证：上面四条只管条目级重复——「每日」任务被高频调度
  //（cron 表达式配成 */5）时，模型每轮都严格挑出全新的 3 条成语，条目零重复，
  // 但一天里第 N 次「发一批」本身就是用户眼中的重复。频率语义正文里写了
  //（「每日」），历史块里也看得到今天已产出，缺的只是把两者连起来的这条判据：
  // 当天已有产出且任务限定每日一次 → 本轮整体不交付，NO_REPLY。判据保守——
  // 只在历史里明确有**今天**的产出时触发，识别不出日期就当没有，宁可漏判
  //（继续条目级查重）也不误杀当天首跑。
  //
  // 2026-11-19 客户机实证（诊断包 ca63bbd6，分享一首古诗）：上一版判据只在
  // 「任务正文限定了发送频率」时允许 NO_REPLY，可正文**没写**频率时模型会自行
  // 脑补一个——16:20 自动轮的思考原文：「任务没写『每日』，但这是 cron 触发…
  // cron 自动触发是唯一合理的『每日』解读」→ 判 NO_REPLY 静默。所以这里补上
  // 反向禁令：正文没写频率就**禁止推断**，历史里已有今天的产出也不构成静默
  // 理由，必须照常交付（只避开已发过的条目）。要不要每天只发一次，由任务
  // 正文自己写明；引擎调度频率（cron 表达式多密）不是内容频率的证据。
  "仅当任务正文明确写出了发送频率（如「每日」「每天一次」「每周」），才以任务正文为准：当上面历史里已经有今天的产出、而任务要求的是每天一次时，本轮没有需要交付的内容，直接只回复 NO_REPLY——不要再另挑一批新内容充数。",
  "任务正文没有写明发送频率时，严禁自行推断或补全频率（例如把「这是定时触发」解读成「每天只需发一次」）：历史里已有今天的产出不构成静默理由，本轮必须照常完成任务并交付新的内容，只避开上面已出现过的具体条目即可。",
].join("\n");

/**
 * 手动触发（测试运行）专用 FOOTER：第 5 条频率闸整条换掉——用户点「立即执行」
 * 的意图就是「按当前时间实际跑一次给我看」，链路照常（查重规则全部保留），
 * 只解除「今天已有产出→NO_REPLY」的静默闸。2026-11-09 客户机实证（job
 * 955dccb3「娱乐新闻推荐」）：15:40 与 19:26 两次手动 run 都被第 5 条压成
 * NO_REPLY——手动触发在这套机制里没有任何特权，模型严格照办，界面上只剩
 * 「模型判断无需回复，已正常完成」。其余条目与普通轮逐字相同，只有第 5 条
 * 不同——刻意整条替换而不是追加豁免句：两条语义相反的规则并排只会让模型
 * 自己挑，挑中哪条全看运气。
 */
const RECENT_RUN_FOOTER_MANUAL = [
  // 与 RECENT_RUN_FOOTER 前 4 条逐字相同（拷贝而非切片拼接：文本锁测试按整串
  // 断言，拼出来的串在断言里对不上）。
  RECENT_RUN_FOOTER[0],
  RECENT_RUN_FOOTER[1],
  RECENT_RUN_FOOTER[2],
  RECENT_RUN_FOOTER[3],
  "本轮是用户手动触发的立即执行（测试运行），按当前时间实际运行一次：上面关于发送频率的限制不适用于本轮——即使历史里已有今天的产出，也要照常完成本轮任务并交付结果，仅避开已出现过的具体条目即可。",
].join("\n");

/**
 * 历史行的日期前缀（本地时区，`YYYY-MM-DD HH:mm`）。
 *
 * 为什么必须有：FOOTER 第 5 条要判断「历史里是否已有**今天**的产出」，可摘要文本
 * 是裸的——只有产出恰好自带「发送时间」字样时模型才能推断日期，截断或没写就判
 * 不了。日期由引擎侧落盘的 entry.ts 提供（比摘要文本可信），格式手工拼、不走
 * Intl（locale 差异会让「今天」的比对在非中文环境漂移）。ts 非法时回退成空串，
 * 前缀整体省略——该行退化回无日期形态，第 5 条对它不生效（宁漏勿误）。
 */
function formatRunTimestamp(tsMs: number): string {
  if (!Number.isFinite(tsMs)) {
    return "";
  }
  const d = new Date(tsMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 该任务最近几轮的成功输出，读到就返回一段可直接追加进 prompt 的文本；没有历史
 *（首次运行、或全部失败）时返回 undefined，调用方原样跳过。
 *
 * 失败一律吞掉：这是增益而非运行前提，读不到历史绝不能让任务跑不起来。
 */
export function buildRecentRunHistoryBlock(
  jobId: string,
  userInvoked?: boolean,
): string | undefined {
  const normalizedJobId = jobId.trim();
  if (!normalizedJobId) {
    return undefined;
  }
  try {
    const seen = new Set<string>();
    const lines: string[] = [];
    for (const entry of listRecentRuns(normalizedJobId)) {
      // 折掉换行与连续空白：注入的是「已经发过什么」的清单，保留排版只会白占预算。
      const text = entry.summary?.trim().replace(/\s+/g, " ");
      if (!text || seen.has(text)) {
        continue;
      }
      seen.add(text);
      const body =
        text.length > RECENT_RUN_SUMMARY_MAX_CHARS
          ? `${truncateUtf16Safe(text, RECENT_RUN_SUMMARY_MAX_CHARS).trimEnd()}…`
          : text;
      const dateLabel = formatRunTimestamp(entry.ts);
      lines.push(dateLabel ? `[${dateLabel}] ${body}` : body);
    }
    if (lines.length === 0) {
      return undefined;
    }
    return [
      RECENT_RUN_HEADER,
      "",
      ...lines.map((line, index) => `${index + 1}. ${line}`),
      "",
      userInvoked === true ? RECENT_RUN_FOOTER_MANUAL : RECENT_RUN_FOOTER,
    ].join("\n");
  } catch {
    return undefined;
  }
}

/**
 * 该任务最近几轮成功运行，新的在前。
 *
 * 只认 `status === "ok"`：正在跑的这轮此刻还没落终态，天然被排除在外，不需要
 * 再去比对 runId（run-prepare 阶段拿不到它）。
 *
 * 2026-11-05 补：纯 NO_REPLY 轮也被滤掉。它 status 是 ok、summary 非空（= 模型
 * 最终回复「NO_REPLY」），此前照样进回灌块——可这轮**什么都没发出**：投递侧对
 * token-only 回复本来就不投（诊断包 7e16bbaf 现场实证，14:20 NO_REPLY 轮回灌进
 * 14:30 的块）。它进块是双重损害：占一条 1500 字预算的噪音行，还把 slice(0,5)
 * 窗口里真正有产出的轮挤出去——查重素材反而变少。
 *
 * 判据刻意与投递侧同一把尺子（isSilentReplyText，token-only 判定）：带解释文字
 * 的「NO_REPLY：因为…」轮，投递侧会剥掉 token 照常投出正文，那它确实有产出，
 * 理应留在块里；正文恰好以 NO_REPLY 结尾的实质回复也不会被误滤（#19537 的教训
 * 就写在该函数注释里）。两个出口共用一个语义：「回灌块里的轮 = 真正发出过内容
 * 的轮」。
 *
 * 附带的两个正确性推论（都不用再写代码）：
 * ① 若某任务近几轮全是 NO_REPLY（如「每日」任务当天出稿后连跑），滤掉后 5 个
 *   位置落到更早的出稿轮——日期前缀来自真出稿轮，FOOTER 第 5 条「今天已有产出
 *   → NO_REPLY」的判据反而更鲁棒（不再被 NO_REPLY 行挤掉窗口）。
 * ② 若该任务从未出过稿（连首轮都 NO_REPLY），listRecentRuns 为空 → 块整体退回
 *   undefined 不注入，等同首轮形态。
 */
function listRecentRuns(jobId: string): CronRunLogEntry[] {
  return listTaskRegistryRecordsByRuntimeSourceIdFromSqlite({ runtime: "cron", sourceId: jobId })
    .map((task) => cronTaskRecordToRunLogEntry(task))
    .filter((entry): entry is CronRunLogEntry => entry !== null)
    .filter((entry) => entry.status === "ok" && isDeliveredRunSummary(entry.summary))
    .toSorted((left, right) => right.ts - left.ts)
    .slice(0, RECENT_RUN_LIMIT);
}

/** 该轮 summary 是否代表真实发出过的内容：非空、且不是纯 NO_REPLY 静默轮。 */
function isDeliveredRunSummary(summary: string | undefined): boolean {
  const text = summary?.trim();
  return Boolean(text) && !isSilentReplyText(text);
}
