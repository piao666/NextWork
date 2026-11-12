import { ScheduledTaskDataStatus } from '../../scheduledTask/constants';
import { resolveTaskDisplayName } from '../../scheduledTask/displayName';
import { isScheduledTaskModelUnavailableError } from '../../scheduledTask/modelUnavailable';
import type {
  RunFilter,
  ScheduledTask,
  ScheduledTaskChannelOption,
  ScheduledTaskConversationOption,
  ScheduledTaskInput,
  ScheduledTaskModelAutoSwitchEvent,
  ScheduledTaskRunEvent,
  ScheduledTaskStatusEvent,
  TaskState,
} from '../../scheduledTask/types';
import { localizeScheduledTaskDeliveryError } from '../components/scheduledTasks/utils';
import { store } from '../store';
import {
  addOrUpdateRun,
  addTask,
  appendAllRuns,
  appendRuns,
  clearTaskRunning,
  markRunPending,
  markTaskRunning,
  removeTask,
  resetPendingRuns,
  setAllRuns,
  setAllRunsError,
  setAllRunsStatus,
  setError,
  setRuns,
  setRunsError,
  setRunsStatus,
  setRunsTotal,
  setTaskListError,
  setTaskListStatus,
  setTasks,
  updateTask,
  updateTaskState,
} from '../store/slices/scheduledTaskSlice';
import { authService } from './auth';
import { i18nService } from './i18n';

function showToast(message: string): void {
  window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
}

/**
 * 手动运行「已派发但等不到结局」时的兜底时限：解锁并回读引擎状态。
 * 真正在跑的任务由引擎状态（runningAtMs）继续锁着，所以这里只是不放任按钮
 * 永久卡死 —— 产物是「引擎重启把排队中的运行丢了、结局永远不回来」这类情况。
 */
const PENDING_RUN_WATCHDOG_MS = 180_000;

/**
 * 模型不可用的失败不算「跑完」：主进程会自己把任务模型换掉再跑一轮
 *（applyCronModelFallback，网络慢时一轮要几十秒），这期间锁不能放。
 * 换成了会走 onModelAutoSwitched 重新计时；换不成也没有后文，所以给个宽限期。
 */
const PENDING_RUN_MODEL_FALLBACK_GRACE_MS = 30_000;

/**
 * 定时任务列表首屏加载失败后的自动重试（2026-11-05，用户原话：「这块重试能改成
 * 自动重试么？」）。
 *
 * 现场是 `gateway request timeout for cron.list`：整页只剩一张「定时任务数据加载
 * 失败 / 重试」的卡片，用户得自己点那一下。而这条失败路径上**没有任何自动恢复
 * 通道** —— 主进程的轮询（CronJobService.pollOnce）只在成功那轮才 emitFullRefresh，
 * 首轮超时它自己 warn 一句就完了，渲染层永远等不到第二次机会。引擎冷启动或网络
 * 抖动本来几十秒就会好，却要人守着点重试。
 *
 * 三次递增补火，全失败才落 Error、把手动「重试」还回去。重试期间状态是 Retrying
 * 而不是 Loading —— cron.list 一次要等满 30 秒网关超时，让人盯着「正在加载」空转
 * 几分钟会以为卡死，得让他知道后台确实在补火。
 *
 * 只补首屏。已经有列表在屏幕上时的回读（点 ▶、onRefresh 重放）失败了照旧静默：
 * 补火照走，但补不回来也不把列表换成失败页 —— 那份列表本身还是对的。
 */
const TASK_LIST_AUTO_RETRY_DELAYS_MS = [3_000, 10_000, 30_000];

/** 一次 cron.list 回读的三种结局，详见 ScheduledTaskService.fetchTaskList。 */
type TaskListFetchOutcome =
  | { kind: 'ok' }
  | { kind: 'superseded' }
  | { kind: 'failed'; error: string };

/**
 * 补火留痕：现场是超时，等满 30s 的失败在界面上只表现为「还在转」，没有日志就
 * 无从判断到底补了几次、每次为什么失败。走 fromRenderer 是因为渲染层 console
 * 不进主日志（见 electron.log.fromRenderer 那条约定）。
 */
function logTaskListAutoRetry(level: 'info' | 'warn', message: string): void {
  console[level === 'warn' ? 'warn' : 'info'](`[ScheduledTask] ${message}`);
  try {
    window.electron?.log?.fromRenderer?.(level, 'ScheduledTask', message);
  } catch {
    // 诊断留痕是尽力而为。
  }
}

/**
 * 运行历史回读要不要退回加载态：只有筛选条件真的变了才退。
 *
 * 退加载态是有意义的 —— 筛选换了却还挂着上一组结果，用户会以为筛选没生效。
 * 但「同一条件下的回读」（点运行后的刷新、onRefresh 重放）必须静默：运行历史
 * 区在非 Ready 态会被整块换成「正在加载定时任务...」，点一次 ▶ 就把刚看完的
 * 历史清空重载一遍（0925 报障）。
 */
function isSameRunFilter(a?: RunFilter, b?: RunFilter): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function hasTaskDataAnomaly(task: ScheduledTask): boolean {
  if (task.schedule.kind === 'every') {
    const ms = task.schedule.everyMs;
    if (!Number.isFinite(ms) || ms <= 0) return true;
  }
  if (task.schedule.kind === 'at') {
    const d = new Date(task.schedule.at);
    if (!Number.isFinite(d.getTime())) return true;
  }
  const ts = task.state;
  const nums = [ts.nextRunAtMs, ts.lastRunAtMs, ts.lastDurationMs, ts.runningAtMs];
  for (const v of nums) {
    if (v !== null && !Number.isFinite(v)) return true;
  }
  return false;
}

/**
 * 已经提示过的那批异常任务（id 名单）。同一批异常不重复提示：列表现在会有两次回读
 * ——引擎没就绪时的本地快照、就绪后的真数据——名单没变时不该弹第二个 toast。
 */
let lastAnomalySignature: string | null = null;

function checkTasksForAnomalies(tasks: ScheduledTask[]): void {
  const anomalous = tasks.filter(hasTaskDataAnomaly);
  if (anomalous.length === 0) return;
  const signature = anomalous.map(task => task.id).sort().join('\u0000');
  if (signature === lastAnomalySignature) return;
  lastAnomalySignature = signature;

  const name = anomalous[0].name;
  const msg = i18nService.t('scheduledTasksDataAnomalyWarning').replace('{name}', name);
  showToast(msg);
}

/**
 * 运行历史每次加载的条数（首页和续页同值）。
 *
 * 这个值的历史（20 → 200 → 50）：
 * - 20：每 10 分钟一跑的任务只覆盖最近 3 小时，用户以为「历史记录没了」。
 * - 200：一页拉满，历史大的库上首屏要凑 200 条可见行，而引擎侧 cron.runs
 *   每凑一页都是一次 task_runs 全表读（task-run-history.ts 无 SQL 分页），
 *   首屏被拖成多次串行全表读——2026-11-06 用户报障「第一次打开历史慢到焦虑」。
 * - 50：首屏轻（通常 1 页网关请求就够），更早的历史靠列表底部的滚动懒加载
 *   （IntersectionObserver）和「加载更多」按钮按需续页；详情页另有
 *   「已显示 N 条 / 共 M 条」提示总数，不会误以为「历史就这些」。
 *
 * 「定时任务 → 历史」（跨任务那个列表）共用同一个值，同样滚动懒加载。
 */
export const RUN_PAGE_SIZE = 50;

export class ScheduledTaskService {
  private cleanupFns: (() => void)[] = [];
  private initialized = false;
  private taskListRequestId = 0;
  /**
   * 补火链的代际号：每起一轮 +1，每取消一次 +1。旧链在检查点看到代际变了就退出，
   * 于是「新一轮接过旧一轮」永远是单链在跑，不会两链并行打网关。
   */
  private taskListRetryGeneration = 0;
  /** 补火等待用的定时器 + 它的取消口（destroy / 新链接手时都要放掉）。 */
  private taskListRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private taskListRetryWaitCancel: (() => void) | null = null;
  private disposed = false;
  private allRunsRequestId = 0;
  private runRequestIds = new Map<string, number>();
  // 记住每个任务最后一次"首页"请求的参数，用于网关就绪（onRefresh）后重放，
  // 以及手动运行后刷新时保住用户当前的筛选条件。
  private lastRunsRequests = new Map<string, { limit: number; filter?: RunFilter }>();
  private lastAllRunsRequest: { limit?: number; filter?: RunFilter } | null = null;
  /** 每个任务的兜底解锁计时器，见 schedulePendingRunWatchdog。 */
  private pendingRunTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /**
   * 派发一次运行并锁住按钮。锁与乐观的「运行中」一起置位，后者让列表/详情立刻
   * 显示运行中（引擎状态要等下一次轮询才回来）。
   */
  private lockRunButton(taskId: string): void {
    store.dispatch(markRunPending({ taskId, atMs: Date.now() }));
    store.dispatch(markTaskRunning(taskId));
    this.schedulePendingRunWatchdog(taskId, PENDING_RUN_WATCHDOG_MS);
  }

  private unlockRunButton(taskId: string): void {
    const timer = this.pendingRunTimers.get(taskId);
    if (timer) {
      clearTimeout(timer);
      this.pendingRunTimers.delete(taskId);
    }
    // 走 clearTaskRunning 而不是 clearRunPending：解锁意味着这一轮的结局已经落定
    // （或确实等不来了），本地那条乐观的 runningAtMs 必须一起收掉 —— 详情页的
    // 「已运行 {duration}」读的就是它，只解按钮不清计时，界面会继续显示运行中。
    store.dispatch(clearTaskRunning(taskId));
  }

  private schedulePendingRunWatchdog(taskId: string, delayMs: number): void {
    const existing = this.pendingRunTimers.get(taskId);
    if (existing) clearTimeout(existing);
    const scheduledFor = store.getState().scheduledTask.pendingRunAtMs[taskId];
    const timer = setTimeout(() => {
      this.pendingRunTimers.delete(taskId);
      // 期间又派发过一轮（模型兜底重跑）就归新的计时器管，别把新的锁放掉。
      if (store.getState().scheduledTask.pendingRunAtMs[taskId] !== scheduledFor) return;
      // 等不到结局就是引擎侧把这一轮丢了，本地那条乐观的运行态已经不可信：
      // 一起收掉再回读，别让计时器在没有主人的情况下继续跑。
      store.dispatch(clearTaskRunning(taskId));
      // 本地没等到结局说明引擎状态已经不可信（运行被丢掉了），回读一次对齐。
      void this.loadTasks();
    }, delayMs);
    this.pendingRunTimers.set(taskId, timer);
  }

  /**
   * 引擎把结局写回来了就解锁。判据是 `lastRunAtMs >= 派发时刻`：引擎只在
   * applyRunOutcome（跑完/失败/跳过）里写 lastRunAtMs，而上一轮的旧结局时间更早，
   * 所以这个比较能区分「我们这次派发的这一跑结束了」和「状态因为别的原因变了一下」
   * —— 后者若被当成结束，按钮会在运行还没开始时就被放开。
   */
  private settlePendingRun(taskId: string, state: TaskState): void {
    const pendingAtMs = store.getState().scheduledTask.pendingRunAtMs[taskId];
    if (pendingAtMs === undefined) return;
    if ((state.lastRunAtMs ?? 0) < pendingAtMs) return;
    if (state.lastStatus === 'error' && isScheduledTaskModelUnavailableError(state.lastError)) {
      // 模型报错但系统会换模型再跑（0925 用户要求：「模型报错，如果切换了 auto
      // 模式也能执行，就不要重置」）—— 不算结束，只把兜底时限缩短到宽限期。
      this.schedulePendingRunWatchdog(taskId, PENDING_RUN_MODEL_FALLBACK_GRACE_MS);
      return;
    }
    this.unlockRunButton(taskId);
  }

  /**
   * 用主进程回的权威任务列表，收掉本地已经站不住的派发锁。
   *
   * 只在就绪回读（ready:true）时调用 —— 引擎没起来时主进程回来的是上次成功的快照，
   * 那个快照本身就可能停在「运行中」那一刻，拿它做判据会把正在跑的任务误判成结束。
   *
   * 两条判据，任一成立就解锁：
   *   ① `lastRunAtMs >= 派发时刻`：那一轮已经收尾（引擎只在结局里写 lastRunAtMs，
   *      与 settlePendingRun 同一套判据，只是这里不依赖事件推送，回读也能收敛）。
   *   ② 主进程明确说它现在不在跑，且派发已经过了兜底时限：这一轮压根没跑起来
   *      （引擎排队中重启、上一个进程死掉），不可能再等来结局。
   *
   * 存在的意义就是给计时器一个不依赖 setTimeout 的停止点。原来只有 180s 的
   * PENDING_RUN_WATCHDOG_MS 兜底，而它是进程内定时器 —— app 重启即消失，锁就
   * 永久留下，界面一直显示「运行中」，耗时每秒往上加。
   */
  private reconcileLocalRunState(tasks: ScheduledTask[]): void {
    const pending = store.getState().scheduledTask.pendingRunAtMs;
    const ids = Object.keys(pending);
    if (ids.length === 0) return;

    const nowMs = Date.now();
    for (const id of ids) {
      const pendingAtMs = pending[id];
      const task = tasks.find(t => t.id === id);
      // 任务已经不在了，锁跟着走。
      if (!task) {
        console.debug('[ScheduledTask] clearing local run lock for a removed task:', id);
        store.dispatch(clearTaskRunning(id));
        continue;
      }
      if ((task.state.lastRunAtMs ?? 0) >= pendingAtMs) {
        store.dispatch(clearTaskRunning(id));
        continue;
      }
      const engineSaysIdle =
        !task.state.runningAtMs && task.state.lastStatus !== 'running';
      if (engineSaysIdle && nowMs - pendingAtMs > PENDING_RUN_WATCHDOG_MS) {
        console.debug('[ScheduledTask] clearing a stale local run lock:', JSON.stringify({
          taskId: id,
          pendingAtMs,
          lastRunAtMs: task.state.lastRunAtMs,
          lastStatus: task.state.lastStatus,
        }));
        store.dispatch(clearTaskRunning(id));
      }
    }
  }

  private refreshAfterRun(taskId: string): void {
    void this.loadTasks();
    const last = this.lastRunsRequests.get(taskId);
    void this.loadRuns(taskId, last?.limit ?? RUN_PAGE_SIZE, 0, last?.filter);
    if (this.lastAllRunsRequest) {
      void this.loadAllRuns(this.lastAllRunsRequest.limit, 0, this.lastAllRunsRequest.filter);
    }
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    // 上个进程留下的派发锁在新进程里不可能还成立：那一轮要么已经跑完，要么随进程
    // 一起没了；而当初兜底的 setTimeout 是进程内的，重启即失效。不在这里丢掉，
    // pendingRunAtMs 就成了一份没有主人的计时器 —— 任务卡片会一直显示「运行中」，
    // 耗时还随着时间往上滚（2026-09-27 报障：「我本地停止…还显示执行 26 分钟」）。
    store.dispatch(resetPendingRuns());

    this.disposed = false;
    this.setupListeners();
    await this.loadTasks();
  }

  destroy(): void {
    this.cleanupFns.forEach(fn => fn());
    this.cleanupFns = [];
    this.pendingRunTimers.forEach(timer => clearTimeout(timer));
    this.pendingRunTimers.clear();
    // 补火是「失败之后还要再发三次 IPC」的长任务，不像别的定时器只影响本进程内的
    // 计时。不留取消口的话，页面切走 / 服务重建之后它仍然会接着打网关。
    this.disposed = true;
    this.cancelTaskListAutoRetry();
    this.initialized = false;
  }

  private setupListeners(): void {
    const api = window.electron?.scheduledTasks;
    if (!api) return;

    const cleanupStatus = api.onStatusUpdate((event: ScheduledTaskStatusEvent) => {
      store.dispatch(
        updateTaskState({
          taskId: event.taskId,
          taskState: event.state,
        }),
      );
      // 结局回来了就把运行按钮放回可点（手动运行那条锁，见 runManually）。
      this.settlePendingRun(event.taskId, event.state);
    });
    this.cleanupFns.push(cleanupStatus);

    const cleanupRun = api.onRunUpdate((event: ScheduledTaskRunEvent) => {
      store.dispatch(addOrUpdateRun(event.run));
    });
    this.cleanupFns.push(cleanupRun);

    // Listen for full refresh events (e.g., after first poll or migration)
    const cleanupRefresh = api.onRefresh(() => {
      void this.loadTasks();
      // 网关就绪后把已经打开过的任务详情一起补上：引擎冷启动或休眠恢复期间
      // 运行历史停在「引擎启动中」，以前只能靠用户切走再回来才恢复。
      this.lastRunsRequests.forEach((request, taskId) => {
        void this.loadRuns(taskId, request.limit, 0, request.filter);
      });
      if (this.lastAllRunsRequest) {
        void this.loadAllRuns(this.lastAllRunsRequest.limit, 0, this.lastAllRunsRequest.filter);
      }
    });
    this.cleanupFns.push(cleanupRefresh);

    // 自动兜底换模型走的是另一条回路：引擎按点触发的那一轮跑失败，主进程直接把
    // 任务里的模型换掉再重跑，渲染层拿不到任何返回值 —— 只看得到任务详情里的模型
    // 莫名其妙变了。这里补上那句话（文案与手动运行共用：原模型不可用 → 已切到 X）。
    const cleanupModelSwitch = api.onModelAutoSwitched(
      (event: ScheduledTaskModelAutoSwitchEvent) => {
        showToast(
          i18nService.t('scheduledTasksRunAutoSwitchedModel').replace('{model}', event.toModel),
        );
        // 换完模型紧接着就重跑一轮（见 main.ts 的 handleCronModelUnavailableFailure），
        // 所以要重新锁 + 重新计时：不重锁的话刚放开的那一下按钮又能点了。
        this.lockRunButton(event.jobId);
      },
    );
    this.cleanupFns.push(cleanupModelSwitch);
  }

  async loadTasks(): Promise<void> {
    // 已经有可用数据时，回读走静默刷新，不退回 Loading：TaskList 在 Loading 态会把
    // 整片列表换成一组骨架卡，而点一次 ▶ 之后 refreshAfterRun 正好要回读一次 ——
    // 用户在界面上看到的就是「我重跑一下，定时任务列表被重新加载了一遍」（0925
    // 报障）。没有可用数据（首次进入 / 上次加载失败 / 引擎还没起来）时才进 Loading，
    // 那才是真的没有东西可显示。Retrying 也不降级：它本来就是同一次失败的后半程，
    // 文案从「正在自动重试」退回「正在加载」只会让人以为进度丢了。
    const currentStatus = store.getState().scheduledTask.taskListStatus;
    const hadData = currentStatus === ScheduledTaskDataStatus.Ready;
    if (!hadData && currentStatus !== ScheduledTaskDataStatus.Retrying) {
      store.dispatch(setTaskListStatus(ScheduledTaskDataStatus.Loading));
    }

    const outcome = await this.fetchTaskList();
    if (outcome.kind === 'superseded') return; // 有更新的一次请求在跑，交给它收尾。
    if (outcome.kind === 'ok') {
      this.cancelTaskListAutoRetry();
      return;
    }

    if (hadData) {
      // 静默刷新失败：屏幕上那份列表还是好的，别把它换成错误页。后台补火就行，
      // 补不回来也不落 Error（见 runTaskListAutoRetry 的 silent）—— 把用户正看着的
      // 列表换成失败页，正是 0925「数据凭空消失」那类观感；主进程轮询成功后还会再
      // emitFullRefresh 重来一次，不靠这条路兜底。
      logTaskListAutoRetry(
        'warn',
        `task list refresh failed, retrying in background: ${outcome.error}`,
      );
    } else {
      store.dispatch(setTaskListStatus(ScheduledTaskDataStatus.Retrying));
    }
    this.startTaskListAutoRetry(outcome.error, hadData);
  }

  /**
   * 发一次 cron.list 回读并落 store。
   *
   * `superseded` 是必须单独拎出来的一档：它既不是成功也不是失败，而是「另一次请求
   * 已经把这次顶掉了，那个请求会自己收尾」。把它当成功会误取消正在跑的补火链，
   * 当失败会让两条链同时打网关。
   */
  private async fetchTaskList(): Promise<TaskListFetchOutcome> {
    const api = window.electron?.scheduledTasks;
    if (!api) return { kind: 'ok' };

    const requestId = this.taskListRequestId + 1;
    this.taskListRequestId = requestId;
    try {
      const result = await api.list();
      if (this.taskListRequestId !== requestId) return { kind: 'superseded' };
      if (result.ready === false) {
        // 引擎还没起来（冷启动 20~30s）。主进程会顺手把上次读到的列表快照带回来
        // （见 ScheduledTaskSnapshotStore）：有快照就直接显示，不要把用户已经见过的
        // 列表换成「定时任务服务正在启动...」——那是"数据凭空消失"的观感，也是这份
        // 快照存在的全部理由。确实没有任何数据时才进 Starting。
        //
        // 两条都不算失败：主进程网关起来后会 emitFullRefresh，渲染层会自己重来一次，
        // 在这里补火只是白打三轮网关。
        if (result.tasks && result.tasks.length > 0) {
          checkTasksForAnomalies(result.tasks);
          store.dispatch(setTasks(result.tasks));
          return { kind: 'ok' };
        }
        store.dispatch(setTaskListStatus(ScheduledTaskDataStatus.Starting));
        return { kind: 'ok' };
      }
      if (result.success && result.tasks) {
        checkTasksForAnomalies(result.tasks);
        // 先收本地锁再落权威列表：就绪回读是「引擎真的说话了」，本地乐观态到这一
        // 刻已经没有存在理由，收不掉就会出现「任务早停了、界面还在滚已运行时间」。
        this.reconcileLocalRunState(result.tasks);
        store.dispatch(setTasks(result.tasks));
        return { kind: 'ok' };
      }
      return { kind: 'failed', error: result.error || 'Failed to load scheduled tasks' };
    } catch (err: unknown) {
      if (this.taskListRequestId !== requestId) return { kind: 'superseded' };
      return { kind: 'failed', error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * 起一轮后台补火。
   *
   * 用「代际」而不是布尔锁：补火期间又踩到一次失败（点 ▶ 后的回读、onRefresh 重放）
   * 应该**接过**这一轮，否则旧链走到一半把次数用完、新的一次失败就没人管了。
   * 旧链在下一个检查点看到代际变了就自行退出，不会两链并行打网关。
   */
  private startTaskListAutoRetry(firstError: string, silent: boolean): void {
    if (this.disposed) return;
    this.taskListRetryGeneration += 1;
    const generation = this.taskListRetryGeneration;
    void this.runTaskListAutoRetry(firstError, generation, silent);
  }

  private isTaskListRetryCurrent(generation: number): boolean {
    return !this.disposed && this.taskListRetryGeneration === generation;
  }

  /**
   * @param silent 静默刷新（屏幕上已有列表）起的那一轮：三轮都补不回来也不落 Error，
   *   只留日志。把用户正看着的列表换成失败页，比「刷新慢一点」糟得多。
   */
  private async runTaskListAutoRetry(
    firstError: string,
    generation: number,
    silent: boolean,
  ): Promise<void> {
    let lastError = firstError;
    for (let attempt = 0; attempt < TASK_LIST_AUTO_RETRY_DELAYS_MS.length; attempt += 1) {
      await this.waitForTaskListRetry(TASK_LIST_AUTO_RETRY_DELAYS_MS[attempt]);
      if (!this.isTaskListRetryCurrent(generation)) return;

      const outcome = await this.fetchTaskList();
      if (!this.isTaskListRetryCurrent(generation)) return;
      if (outcome.kind === 'ok') {
        logTaskListAutoRetry('info', `task list recovered on auto retry #${attempt + 1}`);
        return;
      }
      if (outcome.kind === 'superseded') return;
      lastError = outcome.error;
      logTaskListAutoRetry(
        'warn',
        `task list auto retry #${attempt + 1}/${TASK_LIST_AUTO_RETRY_DELAYS_MS.length} failed: ${outcome.error}`,
      );
    }
    if (!this.isTaskListRetryCurrent(generation)) return;
    logTaskListAutoRetry(
      'warn',
      `task list still failing after ${TASK_LIST_AUTO_RETRY_DELAYS_MS.length} auto retries${
        silent ? ' (silent refresh; keeping the list on screen)' : ''
      }`,
    );
    if (silent) return;
    // 首屏三轮都没回来才把手动「重试」还给用户 —— 那才是真的需要人介入。
    store.dispatch(setTaskListError(lastError));
    store.dispatch(setError(lastError));
  }

  private waitForTaskListRetry(delayMs: number): Promise<void> {
    // 同一时刻只有一条链在等（新链接手时旧链正卡在 wait 里），所以只需要一个取消口：
    // 建新等待之前先把旧的放掉，旧链醒来会立刻发现代际不匹配并退出。
    this.cancelTaskListRetryWait();
    return new Promise<void>(resolve => {
      this.taskListRetryWaitCancel = () => {
        this.taskListRetryWaitCancel = null;
        this.taskListRetryTimer = null;
        resolve();
      };
      this.taskListRetryTimer = setTimeout(() => {
        this.taskListRetryWaitCancel?.();
      }, delayMs);
    });
  }

  private cancelTaskListRetryWait(): void {
    const cancel = this.taskListRetryWaitCancel;
    this.taskListRetryWaitCancel = null;
    if (this.taskListRetryTimer) {
      clearTimeout(this.taskListRetryTimer);
      this.taskListRetryTimer = null;
    }
    cancel?.();
  }

  private cancelTaskListAutoRetry(): void {
    this.taskListRetryGeneration += 1;
    this.cancelTaskListRetryWait();
  }

  async createTask(input: ScheduledTaskInput): Promise<string | null> {
    const api = window.electron?.scheduledTasks;
    if (!api) return null;

    try {
      const result = await api.create(input);
      if (result.success && result.task) {
        if (hasTaskDataAnomaly(result.task)) {
          // 提示是给人看的：displayName 优先，`name` 常是英文 slug
          // （见 src/scheduledTask/displayName.ts）。
          const msg = i18nService
            .t('scheduledTasksDataAnomalyWarning')
            .replace('{name}', resolveTaskDisplayName(result.task));
          showToast(msg);
        }
        store.dispatch(addTask(result.task));
        return result.task.id;
      } else {
        throw new Error(result.error || 'Failed to create task');
      }
    } catch (err: unknown) {
      store.dispatch(setError(err instanceof Error ? err.message : String(err)));
      throw err;
    }
  }

  async updateTaskById(id: string, input: Partial<ScheduledTaskInput>): Promise<void> {
    const api = window.electron?.scheduledTasks;
    if (!api) return;

    try {
      const result = await api.update(id, input);
      if (result.success && result.task) {
        store.dispatch(updateTask(result.task));
      } else if (!result.success) {
        const errorMsg = result.error || 'Failed to update task';
        store.dispatch(setError(errorMsg));
        throw new Error(errorMsg);
      }
    } catch (err: unknown) {
      store.dispatch(setError(err instanceof Error ? err.message : String(err)));
      throw err;
    }
  }

  async deleteTask(id: string): Promise<void> {
    const api = window.electron?.scheduledTasks;
    if (!api) return;

    try {
      const result = await api.delete(id);
      if (!result?.success) {
        throw new Error(result?.error || 'Failed to delete task');
      }
      store.dispatch(removeTask(id));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      showToast(`${i18nService.t('scheduledTasksDeleteFailed')}: ${message}`);
      store.dispatch(setError(message));
      throw err;
    }
  }

  async toggleTask(id: string, enabled: boolean): Promise<string | null> {
    const api = window.electron?.scheduledTasks;
    if (!api) return null;

    const previous = store.getState().scheduledTask.tasks.find(t => t.id === id);
    // Optimistic: flip the switch immediately so it reacts to the tap, then
    // reconcile with the authoritative task (or roll back) once the call lands.
    if (previous) {
      store.dispatch(updateTask({ ...previous, enabled }));
    }
    try {
      const result = await api.toggle(id, enabled);
      if (!result.success) {
        throw new Error(result.error || 'Failed to toggle task');
      }
      if (result.task) {
        store.dispatch(updateTask(result.task));
      }
      return result.warning ?? null;
    } catch (err: unknown) {
      if (previous) {
        store.dispatch(updateTask(previous));
      }
      const message = err instanceof Error ? err.message : String(err);
      showToast(`${i18nService.t('scheduledTasksToggleFailed')}: ${message}`);
      store.dispatch(setError(message));
      throw err;
    }
  }

  async runManually(id: string): Promise<void> {
    const api = window.electron?.scheduledTasks;
    if (!api) return;
    // 已经派发、还在等结局的任务，按钮是锁的；这里再兜一道，防住旁路（列表菜单、
    // 键盘、还没重渲染的旧帧）在锁生效前又发一次 —— 重复派发会让引擎连着排好几次
    // 运行，用户看到的就是「这个任务一直在发」。
    if (store.getState().scheduledTask.pendingRunAtMs[id] !== undefined) return;

    const task = store.getState().scheduledTask.tasks.find(t => t.id === id);
    // 锁必须落在第一个 await 之前：下面的模型目录刷新是网络请求，网络一卡就是好几
    // 秒，而旧代码把乐观的「运行中」放在它后面 —— 那几秒里按钮一直是活的，用户就在
    // 这个窗口里玩命点（0925 报障）。解锁条件见 settlePendingRun。
    this.lockRunButton(id);
    try {
      // 刷新服务端模型目录：管理端禁用模型后，store 里的目录可能还是 focus/WS
      // 触发前的旧快照；main 侧的兜底决议吃的是同一份目录缓存。
      await authService.refreshServerModels();
      // 模型不可用不再拦在这里（2026-09-24 用户要求：“哪怕模型报错也要给我走其他
      // 的模型进行兜底”）：main 侧 runManually 会先把不可用的任务模型换成能用的
      // 再跑（见 main.ts 的 applyCronModelFallback），换成功了回传 switchedTo，
      // 下面提示用户模型被换过。
      const result = await api.runManually(id);
      if (!result?.success) {
        throw new Error(result?.error || 'Failed to run task');
      }
      const name = task?.name?.trim();
      if (result.switchedTo) {
        // 模型被系统换过：说清楚换成了什么。这比"已开始运行"更该被看见 ——
        // 任务详情里的模型已经跟着变了，不说一句用户会以为模型被谁改了。
        showToast(
          i18nService.t('scheduledTasksRunAutoSwitchedModel').replace('{model}', result.switchedTo),
        );
      } else {
        showToast(
          name
            ? i18nService.t('scheduledTasksRunStartedToast').replace('{name}', name)
            : i18nService.t('scheduledTasksRunStartedToastGeneric'),
        );
      }
      this.refreshAfterRun(id);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      // 只把「投递渠道不可用」那三条引擎原文翻成中文（2026-11-03 线上：微信关掉
      // 后每次都弹 `delivery.channel is not configured: NextWork-weixin`）。其余
      // 报错原样保留 —— 网关/模型的英文原文有诊断价值，不该被通用兜底吞掉。
      const localized = localizeScheduledTaskDeliveryError(message);
      showToast(`${i18nService.t('scheduledTasksRunFailed')}: ${localized ?? message}`);
      store.dispatch(setError(message));
      // 硬失败：这一跑根本没派出去（网关/模型拒绝），锁要立刻放掉让按钮回到可点。
      // 成功那条路不解锁 —— 派发成功不等于跑完，等 settlePendingRun 拿到结局。
      this.unlockRunButton(id);
      void this.loadTasks();
      throw err;
    }
  }

  async stopTask(id: string): Promise<void> {
    const api = window.electron?.scheduledTasks;
    if (!api) return;

    try {
      await api.stop(id);
    } catch (err: unknown) {
      store.dispatch(setError(err instanceof Error ? err.message : String(err)));
      throw err;
    }
  }

  async loadRuns(
    taskId: string,
    limit = RUN_PAGE_SIZE,
    offset?: number,
    filter?: RunFilter,
  ): Promise<void> {
    const api = window.electron?.scheduledTasks;
    if (!api) return;

    const isInitialRequest = !offset || offset <= 0;
    if (isInitialRequest) {
      const previous = this.lastRunsRequests.get(taskId);
      this.lastRunsRequests.set(taskId, { limit, filter });
      // 已经拿到过数据、筛选条件也没变，就走静默刷新（见 isSameRunFilter）。
      const loaded = store.getState().scheduledTask.runsStatus[taskId];
      if (loaded !== ScheduledTaskDataStatus.Ready || !isSameRunFilter(previous?.filter, filter)) {
        store.dispatch(setRunsStatus({ taskId, status: ScheduledTaskDataStatus.Loading }));
      }
    }
    const requestId = (this.runRequestIds.get(taskId) ?? 0) + 1;
    this.runRequestIds.set(taskId, requestId);
    try {
      const result = await api.listRuns(taskId, limit, offset, filter);
      if (this.runRequestIds.get(taskId) !== requestId) return;
      // 网关还没就绪（引擎冷启动/休眠恢复期）不是「没有运行记录」：
      // 标成 Starting，onRefresh 到达后会自动重放这次请求。
      if (result.ready === false) {
        if (isInitialRequest) {
          store.dispatch(setRunsStatus({ taskId, status: ScheduledTaskDataStatus.Starting }));
        }
        return;
      }
      if (result.success && result.runs) {
        const hasMore = result.runs.length >= limit;
        if (offset && offset > 0) {
          store.dispatch(appendRuns({ taskId, runs: result.runs, hasMore }));
        } else {
          store.dispatch(setRuns({ taskId, runs: result.runs, hasMore }));
        }
      } else if (isInitialRequest) {
        store.dispatch(
          setRunsError({ taskId, error: result.error || 'Failed to load run history' }),
        );
      }
    } catch (err: unknown) {
      if (this.runRequestIds.get(taskId) !== requestId) return;
      const message = err instanceof Error ? err.message : String(err);
      if (isInitialRequest) {
        store.dispatch(setRunsError({ taskId, error: message }));
      }
      store.dispatch(setError(message));
    }
  }

  /**
   * 拉一次该任务的历史总条数，供详情页显示「已显示 N 条 / 共 M 条」。计数是列表的
   * 装饰，失败就静默跳过 —— 不能因为它把整个历史列表打成错误态。
   */
  async loadRunCount(taskId: string): Promise<void> {
    const api = window.electron?.scheduledTasks;
    if (!api?.countRuns) return;
    try {
      const result = await api.countRuns(taskId);
      if (result.success && typeof result.count === 'number') {
        store.dispatch(setRunsTotal({ taskId, total: result.count }));
      }
    } catch {
      // 尽力而为。
    }
  }

  async loadAllRuns(limit?: number, offset?: number, filter?: RunFilter): Promise<void> {
    const api = window.electron?.scheduledTasks;
    if (!api) return;

    const isInitialRequest = !offset || offset <= 0;
    if (isInitialRequest) {
      const previous = this.lastAllRunsRequest;
      this.lastAllRunsRequest = { limit, filter };
      // 与 loadRuns 同理：重跑后的回读不再把整块「全部运行历史」退回加载态。
      const loaded = store.getState().scheduledTask.allRunsStatus;
      if (loaded !== ScheduledTaskDataStatus.Ready || !isSameRunFilter(previous?.filter, filter)) {
        store.dispatch(setAllRunsStatus(ScheduledTaskDataStatus.Loading));
      }
    }
    const requestId = this.allRunsRequestId + 1;
    this.allRunsRequestId = requestId;
    try {
      const result = await api.listAllRuns(limit, offset, filter);
      if (this.allRunsRequestId !== requestId) return;
      if (result.ready === false) {
        store.dispatch(setAllRunsStatus(ScheduledTaskDataStatus.Starting));
        return;
      }
      if (result.success && result.runs) {
        const hasMore = (result.runs as unknown[]).length >= (limit ?? 50);
        if (offset && offset > 0) {
          store.dispatch(appendAllRuns({ runs: result.runs, hasMore }));
        } else {
          store.dispatch(setAllRuns({ runs: result.runs, hasMore }));
        }
      } else if (isInitialRequest) {
        store.dispatch(setAllRunsError(result.error || 'Failed to load scheduled task history'));
      }
    } catch (err: unknown) {
      if (this.allRunsRequestId !== requestId) return;
      const message = err instanceof Error ? err.message : String(err);
      if (isInitialRequest) {
        store.dispatch(setAllRunsError(message));
      }
      store.dispatch(setError(message));
    }
  }

  async listChannels(): Promise<ScheduledTaskChannelOption[]> {
    const api = window.electron?.scheduledTasks;
    if (!api?.listChannels) return [];

    try {
      const result = await api.listChannels();
      return result.success && result.channels ? result.channels : [];
    } catch (err: unknown) {
      store.dispatch(setError(err instanceof Error ? err.message : String(err)));
      return [];
    }
  }

  async listChannelConversations(
    channel: string,
    accountId?: string,
    filterAccountId?: string,
  ): Promise<ScheduledTaskConversationOption[]> {
    const api = window.electron?.scheduledTasks;
    if (!api?.listChannelConversations) return [];

    try {
      const result = await api.listChannelConversations(channel, accountId, filterAccountId);
      return result.success && result.conversations ? result.conversations : [];
    } catch {
      return [];
    }
  }
}

export const scheduledTaskService = new ScheduledTaskService();
