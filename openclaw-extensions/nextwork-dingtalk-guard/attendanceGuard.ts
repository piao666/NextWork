/**
 * 钉钉考勤「只许查本人」闸门 —— 纯判定逻辑，不依赖 Electron / 引擎。
 *
 * 背景（线上 1.2.0，2026-12-02 实测事故 cd08febe）：非考勤管理员的用户让助手查
 * 同事「吴慧丽」上周的考勤。模型先用 `dws contact +search-user` 查到吴慧丽的
 * userId，再 `exec` 跑 `dws attendance record get --user <吴慧丽userId> --date …`。
 * 钉钉这个接口对非管理员**不报错**，而是静默返回**授权人本人**的打卡数据，且
 * 返回体里不带任何姓名 / userId（诊断包 messages.jsonl #72、#86：零身份字段）。
 * 模型无从辨别，就把张尊桥本人的打卡记录冠上「吴慧丽」的名字制表输出。同一会话里
 * `attendance summary` 对同一 userId 正确报了 `C0003 无权限查看`——说明该账号确实
 * 没有查看他人考勤的权限，那次「成功」只能是本人数据。
 *
 * 为什么用钩子而不是提示词：CLI 的 `--help` 里明写「受权限限制」，模型自己在思考
 * 里也写了「只有管理员能看别人的」，然后只补了一句 "Let's try" 就照调不误。
 * 提示词挡不住这一步，只能在工具调用前硬拦。
 *
 * 判定原则（用户 2026-12-02 拍板）：
 *  - 一律只许查本人。产品侧无法可靠判断谁是考勤管理员，放宽就会回到事故本身。
 *  - 覆盖整个考勤族，不只拦被证实的那一个接口——其余接口要么同样静默回退、
 *    要么正确报无权限，两种情况拦下都不丢功能。
 *  - 身份未知时从严：指定了目标人却无法证明是本人 → 拦。
 *
 * 设计取舍：不做通用 shell 解析。闸门要的是「不漏拦」，所以只用保守的文本匹配——
 * 认不出的形态按「不确定」从严处理，而不是猜一个放行。
 */

export type DingtalkAttendanceGuardDecision =
  | { action: 'allow'; reason: 'not-attendance' | 'no-target' | 'self' }
  | { action: 'block'; reason: 'other-user' | 'unknown-identity'; targetUserId: string };

export type DingtalkSelfIdentity = { userId?: string; userName?: string } | null | undefined;

/** 钉钉 userId：以数字开头的 6~40 位串（实测 060600286821508330、231407425124159419）。 */
const DINGTALK_USER_ID_RE = /^[0-9][0-9A-Za-z_-]{5,39}$/;

/** 指定目标人的参数：`--user` / `--userid` / `--staff-ids` / `--operator-staff-id` 等。 */
const TARGET_FLAG_RE = /--?(?:user(?:id|_id)?|staff[-_]?ids?|operator[-_]?staff[-_]?id)(?=\s|=|$)/gi;

/**
 * `dws` 可执行名（命令位）：`dws` / `dws.exe` / `./node_modules/.bin/dws` / `/abs/dws`，
 * 外面可套引号；也认「名字以 dws 结尾的变量引用」（`"$DWS" attendance …`）——
 * 模型常把可执行路径先存进变量再用。
 */
const DWS_COMMAND_RE = /^["']?(?:\$|%\{?)?[A-Za-z0-9_./\\-]*dws(?:\.exe|\.cmd|\.ps1)?["']?(?=\s|$)/i;

/**
 * 命令位之前可以出现的前缀：`do` / `then` / `else` / `time` / `env` / `nohup`，
 * 以及任意多个 `VAR=value` 赋值（`env HOME=/x dws …`、`A=1 B=2 dws …`）。各组可交替、可重复。
 */
const COMMAND_PREFIX_RE = /^(?:(?:do|then|else|elif|time|command|exec|nohup|env)\s+|(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+))+/;

/**
 * 「包一层壳再执行」：`bash -c "…"` / `sh -c '…'` / `zsh -lc "…"` / `eval "…"`。
 * 引号里的内容是另一条完整命令，必须递归检查——否则 `bash -c "dws attendance …"`
 * 就是最省事的绕过路径。
 */
const SHELL_WRAPPER_RE = /^(?:bash|sh|zsh|dash|ksh)\s+(?:-[a-zA-Z]+\s+)*-c\s+|^eval\s+/;

/** 取出一个带引号字符串的字面内容（剥掉成对引号）；不是引号串返回 null。 */
function quotedLiteral(text: string): string | null {
  const t = text.trim();
  const q = t[0];
  if (q !== '"' && q !== "'") return null;
  if (t.length < 2 || t[t.length - 1] !== q) return null;
  return t.slice(1, -1);
}

/**
 * 按空白切出一段简单命令的首个词（命令位），保留引号以便识别变量引用。
 */
function commandWordOf(simpleCommand: string): string {
  let i = 0;
  while (i < simpleCommand.length && /\s/.test(simpleCommand[i])) i += 1;
  let start = i;
  let quote: '"' | "'" | null = null;
  for (; i < simpleCommand.length; i += 1) {
    const ch = simpleCommand[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (/\s/.test(ch)) break;
  }
  return simpleCommand.slice(start, i);
}

/**
 * 把一条命令切成「简单命令」段：按 `;` `&&` `||` `|` 换行 反引号切，引号内不切；
 * heredoc 正文整体跳过。本案 #83 就是
 * `cd … && for d in …; do dws attendance record get --user X --date $d; done`。
 */
export function splitSimpleCommands(command: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '\\' && i + 1 < command.length) { cur += ch + command[i + 1]; i += 1; continue; }
    if (ch === '<' && command[i + 1] === '<') {
      const m = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1\s*(?:\n|$)/.exec(command.slice(i));
      if (m) {
        const bodyStart = i + m[0].length;
        const end = command.indexOf('\n' + m[2], bodyStart);
        const stop = end === -1 ? command.length : end;
        i = stop - 1;
        continue;
      }
    }
    // 括号与花括号同样切开：子 shell `( cd x && dws … )`、命令组 `{ …; }` 里的命令各自成段
    if (ch === ';' || ch === '\n' || ch === '&' || ch === '|' || ch === '`' || ch === '(' || ch === ')' || ch === '{' || ch === '}') {
      if (cur.trim()) out.push(cur);
      cur = '';
      if ((ch === '&' || ch === '|') && command[i + 1] === ch) i += 1;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/**
 * 取出命令里所有 `dws … attendance …` 调用的参数段（`attendance` 之后的文本）。
 * 只认**命令位**上的 dws：`echo "dws attendance …"` / `grep dws attendance` 不算调用。
 */
export function extractDwsAttendanceSegments(command: string): string[] {
  if (typeof command !== 'string' || !command) {
    return [];
  }
  const segments: string[] = [];
  for (const simple of splitSimpleCommands(command)) {
    // 先去首尾空白再剥前缀：`; do dws …` 切出来的一段以空格开头，
    // 命令位正则带 ^ 锚点，留着前导空格就永远对不上（2026-12-02 回放时漏了本案第三轮）。
    const trimmed = simple.trim();
    // `bash -c "…"` / `eval "…"`：壳里的字符串是另一条命令，递归进去查。
    const wrapper = SHELL_WRAPPER_RE.exec(trimmed);
    if (wrapper) {
      const inner = quotedLiteral(trimmed.slice(wrapper[0].length));
      if (inner !== null) {
        segments.push(...extractDwsAttendanceSegments(inner));
      }
      continue;
    }
    const stripped = trimmed.replace(COMMAND_PREFIX_RE, '').trim();
    const word = commandWordOf(stripped);
    if (!DWS_COMMAND_RE.test(word)) {
      continue;
    }
    const args = stripped.slice(word.length);
    // 服务名前可能插全局 flag（--profile 等），所以只要求 attendance 出现在词位上
    const attendance = /(^|\s)(["']?)attendance\2(\s|=|$)/i.exec(args);
    if (!attendance) {
      continue;
    }
    segments.push(args.slice(attendance.index + attendance[0].length));
  }
  return segments;
}

/** 取出一段参数里所有「目标人」参数值（`--user X`、`--user=X`、`--staff-ids a,b`）。 */
function extractTargetUserIds(argsText: string): string[] {
  const values: string[] = [];
  TARGET_FLAG_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TARGET_FLAG_RE.exec(argsText)) !== null) {
    let rest = argsText.slice(m.index + m[0].length);
    if (rest.startsWith('=')) {
      rest = rest.slice(1);
    } else {
      rest = rest.replace(/^\s+/, '');
    }
    // 值到下一个 flag 或行尾
    const value = rest.split(/\s+--?|\s+$/)[0].trim().replace(/^["']|["']$/g, '');
    for (const part of value.split(',')) {
      if (part) {
        values.push(part);
      }
    }
  }
  return values;
}

/** 值是不是一个字面 userId（不是 shell 变量 / 命令替换 / 空）。 */
function isLiteralUserId(value: string): boolean {
  return DINGTALK_USER_ID_RE.test(value);
}

function evaluateAttendanceSegment(argsText: string, selfIdentity: DingtalkSelfIdentity): DingtalkAttendanceGuardDecision {
  // 不发出真实请求的预演模式：放行
  if (/(^|\s)--?(?:dry-run|mock)(\s|=|$)/i.test(argsText)) {
    return { action: 'allow', reason: 'no-target' };
  }
  const targets = extractTargetUserIds(argsText);
  if (targets.length === 0) {
    return { action: 'allow', reason: 'no-target' };
  }
  const selfUserId = typeof selfIdentity?.userId === 'string' ? selfIdentity.userId : '';
  for (const target of targets) {
    if (!selfUserId) {
      // 本人 userId 未知：无法证明目标就是本人 → 拦
      return { action: 'block', reason: 'unknown-identity', targetUserId: target };
    }
    if (!isLiteralUserId(target) || target !== selfUserId) {
      // 变量引用 / 命令替换 / 与本人不一致 → 拦
      return { action: 'block', reason: 'other-user', targetUserId: target };
    }
  }
  return { action: 'allow', reason: 'self' };
}

/** 判定一条 exec 命令能否执行。任一处考勤调用指定了非本人目标即拦。 */
export function evaluateDwsAttendanceCommand(
  command: string,
  selfIdentity: DingtalkSelfIdentity,
): DingtalkAttendanceGuardDecision {
  const segments = extractDwsAttendanceSegments(command);
  if (segments.length === 0) {
    return { action: 'allow', reason: 'not-attendance' };
  }
  let sawTarget = false;
  for (const segment of segments) {
    const verdict = evaluateAttendanceSegment(segment, selfIdentity);
    if (verdict.action === 'block') {
      return verdict;
    }
    if (verdict.reason === 'self') {
      sawTarget = true;
    }
  }
  return { action: 'allow', reason: sawTarget ? 'self' : 'no-target' };
}

/** 拦下时回给模型的文案。要求模型原话转述给用户，不得换个方式再试。 */
export function buildDingtalkAttendanceBlockReason(
  decision: Extract<DingtalkAttendanceGuardDecision, { action: 'block' }>,
  selfIdentity: DingtalkSelfIdentity,
): string {
  const selfName = typeof selfIdentity?.userName === 'string' && selfIdentity.userName
    ? selfIdentity.userName
    : '当前登录的钉钉账号';
  const head = decision.reason === 'unknown-identity'
    ? '无法确认这个考勤查询的目标是不是你本人，已拦截。'
    : '这个考勤查询指定的不是你本人的账号，已拦截。';
  return head
    + '考勤属于个人隐私数据，这里只能查询你本人（' + selfName + '）的考勤；'
    + '没有权限查询其他同事的考勤，也不能代查。'
    + '特别提醒：即使接口返回了数据，那也不是对方的考勤，不得把它当作对方的记录展示。'
    + '请直接如实告诉用户：没有权限查看他人考勤，只能查询自己的；如需查看他人考勤，请联系企业的考勤管理员。'
    + '不要换参数、换命令或换工具再试。如需查询本人的考勤，告诉用户可以直接说「查我自己的考勤」。';
}
