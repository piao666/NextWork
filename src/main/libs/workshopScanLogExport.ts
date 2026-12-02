/**
 * 进化工坊「一键拷贝扫描日志」—— 把与技能自进化扫描有关的日志行筛出来，拼成一段
 * 可以直接粘贴到聊天窗口的纯文本。
 *
 * 【2026-11-30 用户原话】「这块调试费劲，我想这块能加一个一键拷贝的功能，拿到这块的
 * 扫描日志」。
 *
 * 动机（当天下午的排查）：Intel Mac 测试机上「技能过杆却扫不出提案」，定位过程里
 * 测试同事先后打了 5 次日志压缩包（每份 280~330KB）、跑了 6 条 sqlite 查询，才把
 * 「扫描有没有发 → 空转还是真跑 → 判定有没有落库」这条链补齐。其中真正用得上的
 * 只有每份日志里的几十行。这里把那几十行直接筛出来，省掉「打包 → 传文件 → 解压 →
 * 全文搜」这一串。
 *
 * ⚠️ **只读**：本模块只读文件，不写、不删任何东西。
 * ⚠️ **路径不在这里解析**：日志文件在哪由调用方给（复用 `getRecentMainLogEntries` /
 * `manager.getRecentGatewayLogEntries`），与「设置 → 关于 → 导出日志」同一套来源，
 * 不另写一套路径逻辑。
 */

import fs from 'fs';

/** 一个待筛的日志文件。与 `logExport.ts` 的 `LogArchiveEntry` 同形，可直接复用其清单。 */
export type WorkshopScanLogSource = {
  /** 给人看的名字（文件名即可） */
  archiveName: string;
  filePath: string;
};

export type WorkshopScanLogReport = {
  success: boolean;
  /** 拼好的纯文本；失败时为空串 */
  text: string;
  /** 各文件分别命中多少行（给界面提示用，也方便一眼看出哪份日志是空的） */
  hits: Array<{ archiveName: string; lines: number }>;
  /** 读不到的文件（不存在 / 无权限） */
  missing: string[];
  error?: string;
};

/**
 * 主进程日志里与扫描有关的标记。
 *
 * - `toggle-trace`：自主进化开关的提交链路（1130 加）。能回答「拨了开关到底有没有发扫描、
 *   发了为什么被跳过」—— 这正是当天 16:04 那次「关→开后没反应」查不出来的地方。
 * - `inspect-failed` / `inspect-threw` / `inspect-no-revision-hash`：提案详情读取失败
 *   （1130 加）。能回答「采纳为什么置灰」。
 */
const MAIN_LOG_PATTERNS: readonly RegExp[] = [
  /toggle-trace/,
  /inspect-failed/,
  /inspect-threw/,
  /inspect-no-revision-hash/,
  /\[skillWorkshop/,
  /skillWorkshop:/,
];

/**
 * 引擎网关日志里与扫描有关的标记。
 *
 * - `skills.proposals.historyScan` / `historyStatus`：扫描接口的调用、耗时、成败。
 *   耗时是关键判据 —— 100 多毫秒 = 空转（没审任何会话）；几十秒以上 = 真跑了。
 * - `skill-workshop-history-scan`：扫描审阅 run 的启动 / 结束 / 出错。
 * - `applied judge`：技能「是否真用了」的判定，写了多少条结论。
 * - `skills.workshop.autonomous`：开关与扫描周期的配置变更时刻。
 * - `Historical skill scan`：引擎侧扫描失败的英文原因。
 * - `[applied-judge]`：技能判定的逐轮留痕（1201 加）。判定是 fire-and-forget 的
 *   副作用，每个静默早退都靠它显影 —— `skip: run consumed no skill usage` /
 *   `no judge candidate … noReadAnchor` 等都是这一族。原先只认 `applied judge`
 *   （空格）这个旧写法，方括号新标记一条都拷不出来。
 * - `[skill-filter-empty]` / `[skill-root-empty]`：技能加载与过滤的留痕（1201 加）。
 *   「对话明明读了 SKILL.md 却不记账」时，它直接回答技能是在加载的哪一步没的：
 *   目录没扫到 / 被配置或依赖判定拦掉 / 吃了旧缓存。
 */
const GATEWAY_LOG_PATTERNS: readonly RegExp[] = [
  /skills\.proposals\.(historyScan|historyStatus)/,
  /skill-workshop-history-scan/,
  /applied judge/,
  /\[applied-judge\]/,
  /\[skill-filter-empty\]/,
  /\[skill-root-empty\]/,
  /skills\.workshop\.autonomous/,
  /Historical skill scan/i,
  /skill-history-scan/,
];

/** ANSI 转义序列（引擎日志带颜色码），拷出去之前要剥掉，否则贴到聊天里是乱码。 */
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;
/** Windows / 旧 Mac 的回车符 */
const CR_RE = /\r/g;

/**
 * 单份日志的最大读取量：每个文件只看末尾这么多字节。
 *
 * 取值依据：当天的网关日志全天约 1.9MB，而一次排查只关心最近一两次扫描。取 2MB
 * 能覆盖一整天；再大剪贴板文本就没法看了，也没人愿意读。
 */
const MAX_BYTES_PER_FILE = 2 * 1024 * 1024;

/** 命中行数的硬上限：防止某个标记（如 `skill filter` 那种每秒都打的）把输出撑爆。 */
const MAX_MATCHED_LINES = 400;

/** 单行最大长度：引擎日志单行可带完整会话 key 与路径，超过的截断，保留开头的时间与关键信息。 */
const MAX_LINE_LENGTH = 600;

function readTail(filePath: string, maxBytes: number): string | null {
  let fd: number | undefined;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    const size = stat.size;
    const readBytes = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(readBytes);
    fd = fs.openSync(filePath, 'r');
    // 从文件末尾往前读，跳过前面更旧的内容。
    fs.readSync(fd, buffer, 0, readBytes, size - readBytes);
    let text = buffer.toString('utf8');
    // 从中间截断时，第一行很可能被切成了半个多字节字符 —— 把第一个换行符之前的内容丢掉。
    if (size > readBytes) {
      const firstNewline = text.indexOf('\n');
      if (firstNewline >= 0) text = text.slice(firstNewline + 1);
    }
    return text;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // 关不上就算了，只读句柄会随进程回收
      }
    }
  }
}

/** 把一份日志文本按「行」筛一遍，返回命中的行（已剥色、截断）。 */
export function filterScanLogLines(
  text: string,
  patterns: readonly RegExp[],
): string[] {
  const out: string[] = [];
  for (const rawLine of text.split('\n')) {
    if (out.length >= MAX_MATCHED_LINES) break;
    if (!patterns.some((pattern) => pattern.test(rawLine))) continue;
    const line = rawLine.replace(ANSI_RE, '').replace(CR_RE, '').trimEnd();
    out.push(line.length > MAX_LINE_LENGTH ? `${line.slice(0, MAX_LINE_LENGTH)}…` : line);
  }
  return out;
}

function toLocalTimeHeader(): string {
  // 用本地时区、人能读的格式；末尾带 UTC 偏移，方便和引擎日志里的 +08:00 对得上。
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  const offsetMinutes = -now.getTimezoneOffset();
  const offsetSign = offsetMinutes >= 0 ? '+' : '-';
  const offsetHours = pad(Math.floor(Math.abs(offsetMinutes) / 60));
  const offsetMins = pad(Math.abs(offsetMinutes) % 60);
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}` +
    ` (UTC${offsetSign}${offsetHours}:${offsetMins})`
  );
}

/**
 * 生成扫描日志报告。任何单个文件的读取失败都不影响其它文件（记进 `missing`）。
 */
export function buildWorkshopScanLogReport(params: {
  mainLogSources: readonly WorkshopScanLogSource[];
  gatewayLogSources: readonly WorkshopScanLogSource[];
}): WorkshopScanLogReport {
  const hits: Array<{ archiveName: string; lines: number }> = [];
  const missing: string[] = [];
  const sections: string[] = [];

  const render = (
    title: string,
    sources: readonly WorkshopScanLogSource[],
    patterns: readonly RegExp[],
  ): void => {
    const lines: string[] = [];
    for (const source of sources) {
      const text = readTail(source.filePath, MAX_BYTES_PER_FILE);
      if (text === null) {
        missing.push(source.archiveName);
        continue;
      }
      const matched = filterScanLogLines(text, patterns);
      hits.push({ archiveName: source.archiveName, lines: matched.length });
      lines.push(...matched);
    }
    if (lines.length === 0) return;
    sections.push(`===== ${title}（${lines.length} 行）=====`, ...lines, '');
  };

  // 主进程日志在前：它回答「有没有发扫描」，是排查的第一步。
  render('主进程日志：开关 / 扫描触发 / 提案详情', params.mainLogSources, MAIN_LOG_PATTERNS);
  render('引擎日志：扫描运行 / 技能判定 / 配置变更', params.gatewayLogSources, GATEWAY_LOG_PATTERNS);

  const header = [
    '【进化工坊 · 扫描日志】',
    `导出时间：${toLocalTimeHeader()}`,
    `平台：${process.platform} ${process.arch}`,
    '',
  ];

  if (sections.length === 0) {
    return {
      success: true,
      text: [
        ...header,
        '（最近的主进程日志与引擎日志里，没有找到与扫描相关的记录。）',
        '',
        '可能的原因：',
        '· 还没有拨过自主进化开关，也没有到过定时扫描的时刻；',
        '· 相关日志已滚动到更早的文件里（这里只读每个日志文件的末尾 2MB）。',
        hits.length > 0 ? `· 已读取的日志文件：${hits.map((hit) => hit.archiveName).join('、')}` : '',
        missing.length > 0 ? `· 读不到的日志文件：${missing.join('、')}` : '',
      ]
        .filter((line) => line.length > 0)
        .join('\n'),
      hits,
      missing,
    };
  }

  const footer: string[] = [];
  if (missing.length > 0) {
    footer.push(`（读不到的日志文件：${missing.join('、')}）`);
  }

  return {
    success: true,
    text: [...header, ...sections, ...footer].join('\n').trimEnd() + '\n',
    hits,
    missing,
  };
}
