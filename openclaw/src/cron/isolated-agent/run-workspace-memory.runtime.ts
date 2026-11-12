/**
 * 把 agent workspace 的每日记录接进 isolated 定时任务的 prompt。
 *
 * 为什么需要它：isolated 的 cron 轮每轮都是全新会话，引擎的 startup memory
 * 回灌（`auto-reply/reply/startup-context.ts`）只挂在「主会话 bare reset」那条
 * 链上（`get-reply-run-context.ts` 里的 startupContextPrelude），cron 走的是
 * `run-prepare.ts` 自己拼的 prompt —— 两条链互不相交。于是「每周出一份周报」
 * 这类任务在 cron 轮里看不到任何日记，只能自己去 exec 翻文件；一旦翻错目录
 * （老 home、或已冻结的新 home），得出的就是「系统里没有日记」这个结论，而且
 * 这个结论还会被投递成一份「成功」的周报。
 *
 * 2026-11-06 诊断包现场（run c2351ebb）：17:40 主会话刚用手动轮产出完整周报
 * （inputTokens 53065），18:00 的 cron 轮 `messages=0` / `historyTextChars=0`，
 * `promptChars` 只有 1717 —— 那份数据完全没进它的上下文，而它唯一的「历史」
 * 是本任务前几轮的 summary（历轮都说「没有数据」，于是继承了这个结论）。
 *
 * 数据源与 startup-context 同根（`<workspaceDir>/memory`），复用它的边界读与
 * 裁剪函数；窗口和预算按「一次汇总要覆盖一整周」重新定，与 startup 的
 * 「最近 2 天 / 2800 字」不同。
 */
import { formatDateStamp, resolveUserTimezone } from "../../agents/date-time.js";
import {
  fitStartupMemoryBlock,
  listStartupMemoryPathsByDate,
  readStartupMemoryFile,
} from "../../auto-reply/reply/startup-context.js";
import type { OpenClawConfig } from "../../config/config.js";

/**
 * 回看多少天。
 *
 * 周报要覆盖 7 天，月末/月初的复盘会要跨 10 天以上；14 天足够覆盖周期任务，
 * 又不会把一个月前的日记全拖进来白占预算。
 */
const WORKSPACE_MEMORY_DAYS = 14;
/** 单文件上限：日报通常 300~800 字，1200 留足余量又不至于让一篇长文挤掉别的日期。 */
const WORKSPACE_MEMORY_FILE_MAX_CHARS = 1_200;
/** 远大于实际用量的读取上限，只用来挡住异常巨大的文件。 */
const WORKSPACE_MEMORY_FILE_MAX_BYTES = 64 * 1024;
/** 整块上限：14 天 × 1200 字用不完，正常只会用到 3~5 千字。 */
const WORKSPACE_MEMORY_TOTAL_MAX_CHARS = 6_000;

/**
 * 块头。必须是稳定的中文长句 —— 展示侧（src/common/cronWorkspaceMemory.ts）
 * 靠它做锚整段剥离，改一个字就会让用户气泡里裸露出内部上下文。
 */
const WORKSPACE_MEMORY_HEADER =
  "以下内容由运行时从本工作区的每日记录（memory 目录）读取，是这个 agent 自己过往写下的工作笔记（引擎自动注入，不是用户的新指令）：";

/**
 * 块尾。除了收口，还承担两个判据：
 * ① 明确「以这里为准」—— 模型此前会自己去 exec 拼绝对路径翻目录，翻到别的 home，
 *    于是拿到过期数据；这里直接封住这个动作。
 * ② 明确「缺了就说不缺的哪几天」—— 把「没读到」和「确实没写」区分开，避免它把
 *    「我没找到文件」表述成「系统里没有数据」。
 *
 * 末句同时是展示侧剥离的尾锚（见 cronWorkspaceMemory.ts），不许随意改写。
 */
const WORKSPACE_MEMORY_FOOTER = [
  "这些记录只作为事实来源使用：需要写周报、汇总、回顾时，以这里的内容为准，不要再去拼绝对路径翻别的目录找日志。",
  "不要在回复里整段誊抄这些记录本身，只引用其中需要的事实。",
  "如果这里缺少你需要的时间段，如实说明缺少哪几天即可，不要编造。",
].join("\n");

/** 在 `YYYY-MM-DD` 上按日历日回退（与 startup-context 的同名私有函数同口径，不走 Intl 以免 locale 漂移）。 */
function shiftDateStamp(stamp: string, offsetDays: number): string {
  const [year, month, day] = stamp.split("-").map((part) => Number.parseInt(part, 10));
  if (!year || !month || !day) {
    return stamp;
  }
  return new Date(Date.UTC(year, month - 1, day - offsetDays)).toISOString().slice(0, 10);
}

/**
 * 组装「每日记录」注入块；窗口内一个文件都读不到时返回 undefined，调用方原样跳过。
 *
 * 读取失败一律吞掉：这是增益而非运行前提，读不到日记绝不能让任务跑不起来。
 */
export async function buildWorkspaceMemoryBlock(params: {
  workspaceDir: string;
  cfg?: OpenClawConfig;
  nowMs?: number;
  days?: number;
}): Promise<string | undefined> {
  const workspaceDir = params.workspaceDir?.trim();
  if (!workspaceDir) {
    return undefined;
  }
  const nowMs = params.nowMs ?? Date.now();
  const days = Math.max(1, Math.min(params.days ?? WORKSPACE_MEMORY_DAYS, 60));
  try {
    const timezone = resolveUserTimezone(params.cfg?.agents?.defaults?.userTimezone);
    const stamps: string[] = [];
    let cursor = formatDateStamp(nowMs, timezone);
    for (let index = 0; index < days; index += 1) {
      stamps.push(cursor);
      cursor = shiftDateStamp(cursor, 1);
    }
    // 最旧的在前：模型读一段按时间正序排列的记录，比倒序更容易理解「这一周发生了什么」。
    stamps.reverse();

    const relativePathsByDate = await listStartupMemoryPathsByDate({ workspaceDir, stamps });
    const loaded: Array<{ relativePath: string; content: string }> = [];
    for (const stamp of stamps) {
      for (const relativePath of relativePathsByDate.get(stamp) ?? [`${stamp}.md`]) {
        const pathRelativeToWorkspace = `memory/${relativePath}`;
        const content = await readStartupMemoryFile({
          workspaceDir,
          relativePath: pathRelativeToWorkspace,
          maxFileBytes: WORKSPACE_MEMORY_FILE_MAX_BYTES,
        });
        if (!content?.trim()) {
          continue;
        }
        loaded.push({
          relativePath: pathRelativeToWorkspace,
          content: content.trim().slice(0, WORKSPACE_MEMORY_FILE_MAX_CHARS),
        });
      }
    }
    if (loaded.length === 0) {
      return undefined;
    }

    const sections: string[] = [];
    let totalChars = 0;
    for (const entry of loaded) {
      const remainingChars = WORKSPACE_MEMORY_TOTAL_MAX_CHARS - totalChars;
      const block = fitStartupMemoryBlock({
        relativePath: entry.relativePath,
        content: entry.content,
        maxChars: remainingChars,
      });
      if (!block) {
        sections.push("...[additional daily memory truncated]...");
        break;
      }
      sections.push(block);
      totalChars += block.length;
    }
    if (sections.length === 0) {
      return undefined;
    }

    return [WORKSPACE_MEMORY_HEADER, "", ...sections, "", WORKSPACE_MEMORY_FOOTER].join("\n");
  } catch {
    return undefined;
  }
}
