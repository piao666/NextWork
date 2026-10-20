/**
 * 「派发子智能体时自动掀开右侧『子智能体』面板」的判据状态。
 * 消费方是 CoworkSessionDetail 里那个自动掀面板的 effect。
 *
 * 每个会话只存一个数：notBefore —— 「这个时刻之前的子智能体 run 都不必再自动弹」。
 * 写入时机只有两个：
 *   1. 首次见到该会话时写下当前时刻（老会话的历史 run 一律早于它，不弹）；
 *   2. 用户亲手关掉面板时改写为当前时刻（他刚表达了不想看，此刻之前的 run 就别再跳出来）。
 * 之后新派发的 run 因为晚于 notBefore，照旧会掀开面板。
 *
 * 判据用「存在 createdAt > notBefore 的 run」而不是「id 不在已弹集合里」，两条原因：
 *   1. 调用方 effect 首帧拿到的 subagents 常常还是空数组（fetch 结果还没回来），只比 id
 *      的话，历史会话的第一份数据会被整批当成新派发的；
 *   2. 更要命的是「已弹过」这个记忆本身会出事，见下。
 *
 * 为什么必须落 localStorage，而不是组件 useRef / 模块级变量 / redux（2026-10-19 实测定案）：
 * renderer 里所有「全局共享」都是内存态，生命周期等于这次 JS 上下文，页面一重载就回到初值。
 * 而 dev 下改代码就会触发 Vite full-reload —— 实测 2026-10-19 当天 did-start-loading 出现
 * 几十次，19:09:25 与 19:27:30 两次正好夹着 19:17:19 的三次派发。判据一归零，本会话已派发
 * 的 run 就全部早于新基线，反而被当成历史 run 而不弹，正好和期望相反。要跨重载存活只能落盘。
 * 项目里同类问题已有先例，见 sessionHandoffPreference.ts 的注释。
 *
 * 为什么存 notBefore 而不是「已弹过的 run id」—— 这是 2026-10-19 当天推翻的第一版：
 * 那版把「弹过」记成永久事实，于是 —— 19:17 弹过并记下三个 run → 19:27:30 重载把面板状态
 * 复位成关闭，而「已弹过」的记忆还在 → 用户回到界面看到的是关着的面板，且系统认为早就弹给
 * 他看过了，永远不再弹。面板开关是易失的 UI 状态，跟「已弹过」这种持久事实绑在一起必然脱节。
 * 改成 notBefore 后：重载后面板默认关，只要还有 run 晚于 notBefore 就会重新掀开；只有用户
 * 亲手关闭才会把 notBefore 推到当下，那才是真正表达「我不想看」。
 *
 * 不做条数裁剪：一个会话一条 entry（sessionId + 一个时间戳），量级约 60 字节，上千会话也
 * 远够不着 localStorage 的容量上限。
 *
 * 2026-10-20 补判据第三版 —— 除了「晚于 notBefore」，还得「属于本会话」。前两版都默认传进来
 * 的 subagents 就是本会话的，而调用方在切换会话的那一帧并非如此：subagents 还是上一个会话的
 * 数组（清空是 setState，要到下一轮 render 才生效）。旧会话的 run 于是被当成「本会话新派发的」
 * 把面板掀开，数据一换成空数组就成了空窗口。归属读 SubagentSessionSummary.parentSessionId
 * （调用方 fetch 时按 targetSessionId 赋的值）。
 */
const STORAGE_KEY = 'cowork.subagentAutoOpen.notBeforeBySession';

/**
 * 读全表。结构损坏一律当空表：宁可让用户多看一次面板，也不能因为一条脏数据把整张表
 * 吞掉（更不该把脏数据写回去）。
 */
function readTable(): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, number> = {};
    for (const [sessionId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (sessionId && typeof value === 'number' && Number.isFinite(value) && value > 0) {
        result[sessionId] = value;
      }
    }
    return result;
  } catch {
    return {};
  }
}

function writeTable(table: Record<string, number>): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(table));
  } catch {
    // localStorage 不可用（隐私模式等）：本次仍能自动弹，只是重载后会多弹或少弹一次。
  }
}

/**
 * 本会话此刻是否该自动掀开面板：只要存在一个 createdAt 晚于 notBefore 的**本会话**子智能体
 * run 就该弹。首次见到该会话时在这里写下 notBefore —— 此刻已存在的 run 都是历史 run，一律不弹。
 *
 * 「本会话」不是修饰语，是判据的一部分，理由见下面 some 里的归属检查。
 *
 * 有副作用（可能写基线），所以只能在 effect 里调，不能在 render 里调。
 */
export function shouldAutoOpenSubagentPanel(
  sessionId: string | undefined,
  subagents: ReadonlyArray<{ id: string; createdAt: number; parentSessionId?: string }>,
): boolean {
  const sid = (sessionId ?? '').trim();
  if (!sid) return false;

  const table = readTable();
  let resolved = table[sid];
  if (resolved === undefined) {
    resolved = Date.now();
    table[sid] = resolved;
    writeTable(table);
  }
  // 提到 const 上，回调里才用得上收窄后的类型。
  const notBefore = resolved;

  // 归属必须一起判：调用方在切换会话的那一帧，subagents 还是上一个会话的数组。少了这一条，
  // 旧会话的 run 会被当成「本会话新派发的」把面板掀开，等数据换成空数组就成了空窗口 —— 而那个
  // effect 只负责掀、不负责关，掀开了就不会自己收回去。
  // 2026-10-20 实测复现：从有子 agent 的会话切回「[定时] 科技早报」，面板被自动掀开、里面
  // 「暂无子任务」，而后端 listSubagentSessions 对该会话返回 0 条 run（基线未被改写）。
  return subagents.some((subagent) => (
    !!subagent
    && subagent.parentSessionId === sid
    && typeof subagent.id === 'string'
    && Number.isFinite(subagent.createdAt)
    && subagent.createdAt > notBefore
  ));
}

/**
 * 用户亲手关掉子智能体面板。把 notBefore 推到当下，表达「这之前的 run 我不想看」。
 * 之后新派发的 run 仍然会照常掀开面板。
 */
export function markSubagentPanelDismissed(sessionId: string | undefined): void {
  const sid = (sessionId ?? '').trim();
  if (!sid) return;
  const table = readTable();
  table[sid] = Date.now();
  writeTable(table);
}