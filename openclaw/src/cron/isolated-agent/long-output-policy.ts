/** 判定定时任务是否属于「长产物」——是则在前言里要求模型分段输出。 */

/** 触发分段的行数门槛：任务正文声明的行数达到它就算长产物。 */
export const CRON_LONG_OUTPUT_ROW_THRESHOLD = 60;

/** 触发分段的字数门槛：任务正文声明的字数达到它就算长产物。 */
export const CRON_LONG_OUTPUT_CHAR_THRESHOLD = 3000;

/** 每段的建议行数上限（表格类）。 */
export const CRON_LONG_OUTPUT_SEGMENT_ROWS = 50;

export type CronLongOutputPlan = {
  /** 任务正文里声明过的行数（未声明为 undefined）。 */
  declaredRows?: number;
  /** 任务正文里声明过的字数（未声明为 undefined）。 */
  declaredChars?: number;
};

/**
 * 从任务正文里读出用户声明的产出规模。只认紧邻量词的阿拉伯数字：
 *   「200 行」「200行」「150 条」「5000 字」「三千字不认（中文数字不解析）」
 * 只取**最大**的那个数——「分 4 次输出，每次 50 行」里 4 不是规模，200 才是。
 */
function readDeclaredScale(commandBody: string): CronLongOutputPlan {
  const rowUnits = "行|条|家|个|位|种|款|项|所|座|部|本|件";
  const charUnits = "字|字符";
  const rowRe = new RegExp(`(\\d{1,7})\\s*(?:${rowUnits})`, "g");
  const charRe = new RegExp(`(\\d{1,7})\\s*(?:${charUnits})`, "g");
  const pickMax = (re: RegExp): number | undefined => {
    let max: number | undefined;
    for (const match of commandBody.matchAll(re)) {
      const value = Number(match[1]);
      if (Number.isFinite(value) && (max === undefined || value > max)) {
        max = value;
      }
    }
    return max;
  };
  return {
    declaredRows: pickMax(rowRe),
    declaredChars: pickMax(charRe),
  };
}

const isLongOutputByRows = (rows: number | undefined): boolean =>
  rows !== undefined && rows >= CRON_LONG_OUTPUT_ROW_THRESHOLD;

const isLongOutputByChars = (chars: number | undefined): boolean =>
  chars !== undefined && chars >= CRON_LONG_OUTPUT_CHAR_THRESHOLD;

/** 任务正文声明的规模达到门槛即为长产物。 */
export function isCronLongOutputCommand(commandBody: string): boolean {
  const scale = readDeclaredScale(commandBody);
  return isLongOutputByRows(scale.declaredRows) || isLongOutputByChars(scale.declaredChars);
}

/**
 * 长产物的分段规则（拼进无人值守前言）。
 *
 * 为什么需要它（2026-12-01 客户机 TWT 现场，job 1e05224a）：任务正文只写「输出一个
 * 行数很多、内容很长的 Markdown 表格」，模型（qwen3.6-plus）写到第 50 行、8003 字就
 * 正常收尾——最后一行表格行完整闭合、stopReason=stop、无报错。钉钉卡片收到的和
 * 模型写的一字不差，投递链路没有截断；问题是「很长」由模型自由裁量，同一任务
 * 历次输出在 7681~13627 字之间浮动，用户预期是「别只有几十行」。
 *
 * 只对**正文声明了规模**的任务生效：声明行数 ≥ 60 或字数 ≥ 3000 才追加这段。
 * 「行数很多」这类没给数的任务不触发，行为与改造前逐字一致——程序判不出它
 * 该有多少行，与其猜不如不拦。
 */
export function buildCronLongOutputDirective(): string {
  const seg = CRON_LONG_OUTPUT_SEGMENT_ROWS;
  return (
    `\n\n本次任务的产物较长，请分段输出：每段不超过 ${seg} 行（表格每段带表头、是一张独立完整的表格），` +
    "段与段之间空一行，每段开头用一行加粗标题注明这是第几段、共几段、覆盖的序号范围，" +
    "例如「**第 2/4 段（第 51-100 行）**」。各段序号连续衔接、不重复、不遗漏，" +
    "全部段落输出完之后才算完成——不要输出了一部分就结束，也不要为了缩短篇幅而减少条目。"
  );
}
