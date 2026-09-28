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
 */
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
  "本次产出必须避开上面已经发过的内容。",
  "像成语、条目、要点这种逐条列举的产出：只要有一条在上面出现过，就不要再发它，也不要用同一条的另一种写法充数。",
  "如果可选的已经所剩无几，就只发真正没发过的，少发几个也不要重复；一条新的都拿不出来时，如实说明即可。",
].join("\n");

/**
 * 该任务最近几轮的成功输出，读到就返回一段可直接追加进 prompt 的文本；没有历史
 *（首次运行、或全部失败）时返回 undefined，调用方原样跳过。
 *
 * 失败一律吞掉：这是增益而非运行前提，读不到历史绝不能让任务跑不起来。
 */
export function buildRecentRunHistoryBlock(jobId: string): string | undefined {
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
      lines.push(
        text.length > RECENT_RUN_SUMMARY_MAX_CHARS
          ? `${truncateUtf16Safe(text, RECENT_RUN_SUMMARY_MAX_CHARS).trimEnd()}…`
          : text,
      );
    }
    if (lines.length === 0) {
      return undefined;
    }
    return [
      RECENT_RUN_HEADER,
      "",
      ...lines.map((line, index) => `${index + 1}. ${line}`),
      "",
      RECENT_RUN_FOOTER,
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
 */
function listRecentRuns(jobId: string): CronRunLogEntry[] {
  return listTaskRegistryRecordsByRuntimeSourceIdFromSqlite({ runtime: "cron", sourceId: jobId })
    .map((task) => cronTaskRecordToRunLogEntry(task))
    .filter((entry): entry is CronRunLogEntry => entry !== null)
    .filter((entry) => entry.status === "ok" && Boolean(entry.summary?.trim()))
    .toSorted((left, right) => right.ts - left.ts)
    .slice(0, RECENT_RUN_LIMIT);
}
