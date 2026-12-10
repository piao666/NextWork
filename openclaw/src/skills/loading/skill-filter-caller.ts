/**
 * 2026-12-07（E0）：技能过滤日志用的调用方描述。
 *
 * 技能过滤的 debug 日志每个工作目录打一行，但只看日志分不出这一批是谁发起的：
 * 一次聊天元数据刷新、一轮对话开始、一次命令列表请求，最后都走到同几个加载入口。
 * 这里从调用栈里取出第一个位于技能加载器之外、引擎 `src/` 之内的调用方，
 * 写进那行日志，排查时可以直接按触发来源归类。
 *
 * 取栈并解析一次约 0.1 毫秒（本机实测 92 微秒）。一次工作目录冷加载约 1 秒、
 * 一次热过滤约 4 毫秒，而且只在本来就要打这行日志时才取，所以开销可以忽略。
 */
const CALLER_FRAME = /at (?:(\S+) )?\(?.*[\\/]src[\\/](.+?):\d+:\d+\)?/;

/** 技能加载器自身的帧，跳过后才是真正的调用方。 */
const LOADER_FILE_PREFIX = "skills/loading/workspace-skill-loader";

export function describeSkillFilterCaller(): string {
  try {
    const frames = (new Error().stack ?? "").split("\n").slice(2);
    for (const frame of frames) {
      const match = CALLER_FRAME.exec(frame);
      if (!match) {
        continue;
      }
      const file = match[2];
      if (file.startsWith(LOADER_FILE_PREFIX)) {
        continue;
      }
      return `${match[1] ?? "<anonymous>"} ${file}`;
    }
  } catch {
    // 诊断信息取不到就算了，不影响过滤结果。
  }
  return "unknown";
}
