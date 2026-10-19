import { createSlice, PayloadAction } from '@reduxjs/toolkit';

import {
  ScheduledTaskDataStatus,
  type ScheduledTaskDataStatus as ScheduledTaskDataStatusValue,
} from '../../../scheduledTask/constants';
import type {
  ScheduledTask,
  ScheduledTaskRun,
  ScheduledTaskRunWithName,
  ScheduledTaskViewMode,
  TaskState,
} from '../../../scheduledTask/types';

interface ScheduledTaskState {
  tasks: ScheduledTask[];
  selectedTaskId: string | null;
  viewMode: ScheduledTaskViewMode;
  runs: Record<string, ScheduledTaskRun[]>;
  runsHasMore: Record<string, boolean>;
  // 该任务在引擎侧的历史总条数。详情页首屏只拉一页（见 RUN_PAGE_SIZE），
  // 没有它用户不知道下面还压着多少条 —— 这是「历史记录看不到」报障的一半原因：
  // 列表看起来到底了，其实一百多条都排在列表末尾那个不起眼的按钮后面。
  runsTotal: Record<string, number>;
  // 运行历史的三态，缺席（undefined）表示"还没发起过请求"，按旧行为渲染空态。
  // 没有它时，网关未就绪/请求失败与"真的没有运行记录"在界面上长得一模一样。
  runsStatus: Record<string, ScheduledTaskDataStatusValue>;
  runsError: Record<string, string | null>;
  allRuns: ScheduledTaskRunWithName[];
  allRunsHasMore: boolean;
  // 「已经派发出去、还没等到结局」的手动运行：taskId -> 派发时刻。它不是引擎状态
  // 而是本地锁 —— 点了立即运行到引擎真正跑起来之间有一段空窗（cron.run 只是排队），
  // 这期间引擎状态里 runningAtMs 还是空的，任何一次任务列表回读都会把乐观的「运行中」
  // 抹掉，按钮就重新变成可点，用户网络一卡就玩命点、任务被连着排好几次（0925 报障）。
  // 解锁条件见 scheduledTaskService.settlePendingRun。
  pendingRunAtMs: Record<string, number>;
  taskListStatus: ScheduledTaskDataStatusValue;
  allRunsStatus: ScheduledTaskDataStatusValue;
  taskListError: string | null;
  allRunsError: string | null;
  error: string | null;
}

const initialState: ScheduledTaskState = {
  tasks: [],
  selectedTaskId: null,
  viewMode: 'list',
  runs: {},
  runsHasMore: {},
  runsTotal: {},
  runsStatus: {},
  runsError: {},
  allRuns: [],
  allRunsHasMore: false,
  pendingRunAtMs: {},
  taskListStatus: ScheduledTaskDataStatus.Starting,
  allRunsStatus: ScheduledTaskDataStatus.Starting,
  taskListError: null,
  allRunsError: null,
  error: null,
};

const scheduledTaskSlice = createSlice({
  name: 'scheduledTask',
  initialState,
  reducers: {
    setTaskListStatus(state, action: PayloadAction<ScheduledTaskDataStatusValue>) {
      state.taskListStatus = action.payload;
      if (action.payload !== ScheduledTaskDataStatus.Error) {
        state.taskListError = null;
      }
    },
    setAllRunsStatus(state, action: PayloadAction<ScheduledTaskDataStatusValue>) {
      state.allRunsStatus = action.payload;
      if (action.payload !== ScheduledTaskDataStatus.Error) {
        state.allRunsError = null;
      }
    },
    setTaskListError(state, action: PayloadAction<string>) {
      state.taskListStatus = ScheduledTaskDataStatus.Error;
      state.taskListError = action.payload;
    },
    setAllRunsError(state, action: PayloadAction<string>) {
      state.allRunsStatus = ScheduledTaskDataStatus.Error;
      state.allRunsError = action.payload;
    },
    setRunsStatus(
      state,
      action: PayloadAction<{ taskId: string; status: ScheduledTaskDataStatusValue }>,
    ) {
      const { taskId, status } = action.payload;
      state.runsStatus[taskId] = status;
      if (status !== ScheduledTaskDataStatus.Error) {
        state.runsError[taskId] = null;
      }
    },
    setRunsError(state, action: PayloadAction<{ taskId: string; error: string }>) {
      const { taskId, error } = action.payload;
      state.runsStatus[taskId] = ScheduledTaskDataStatus.Error;
      state.runsError[taskId] = error;
    },
    setError(state, action: PayloadAction<string | null>) {
      state.error = action.payload;
    },
    setTasks(state, action: PayloadAction<ScheduledTask[]>) {
      state.tasks = action.payload;
      state.taskListStatus = ScheduledTaskDataStatus.Ready;
      state.taskListError = null;
    },
    addTask(state, action: PayloadAction<ScheduledTask>) {
      state.tasks.unshift(action.payload);
    },
    updateTask(state, action: PayloadAction<ScheduledTask>) {
      const index = state.tasks.findIndex(t => t.id === action.payload.id);
      if (index !== -1) {
        state.tasks[index] = action.payload;
      }
    },
    removeTask(state, action: PayloadAction<string>) {
      state.tasks = state.tasks.filter(t => t.id !== action.payload);
      if (state.selectedTaskId === action.payload) {
        state.selectedTaskId = null;
        state.viewMode = 'list';
      }
      delete state.runs[action.payload];
      delete state.runsHasMore[action.payload];
      delete state.runsTotal[action.payload];
      delete state.runsStatus[action.payload];
      delete state.runsError[action.payload];
      delete state.pendingRunAtMs[action.payload];
      state.allRuns = state.allRuns.filter(r => r.taskId !== action.payload);
    },
    updateTaskState(state, action: PayloadAction<{ taskId: string; taskState: TaskState }>) {
      const task = state.tasks.find(t => t.id === action.payload.taskId);
      if (task) {
        task.state = action.payload.taskState;
      }
    },
    // Optimistic UI: reflect a manual run immediately; the next gateway status
    // poll overwrites this with the real state.
    markTaskRunning(state, action: PayloadAction<string>) {
      const task = state.tasks.find(t => t.id === action.payload);
      if (!task) return;
      // 每次派发都刷新起点，不做「已有值就保留」的判断。
      //
      // 旧写法是 `if (!task.state.runningAtMs)`，本意是别让同一轮被重复计时，
      // 实际后果是**重跑接着上一轮算**：详情页那句「已运行 {duration}」是拿
      // `now - runningAtMs` 现算的，起点停在上一轮就不动了，用户点一次重跑会
      // 看到耗时从上一个起点继续往上滚。2026-09-27 报障原话：「我重跑结果上个
      // 任务没停止，还显示执行 26 分钟」—— 26m30s 正是该实例启动到下一次重启的
      // 间隔，起点压根不是这一轮。
      //
      // markTaskRunning 只在派发点调用（runManually / onModelAutoSwitched），
      // 每次调用都对应一次「新的一轮」，所以刷新起点永远是对的。
      task.state.runningAtMs = Date.now();
      // 派发出手这一瞬间，上一轮的失败结论就作废了。详情页的红色 lastError 块、
      // 顶部的「模型不可用」黄色 banner 判的都是 lastError —— 不在这里清，它们会
      // 一直挂在界面上，直到引擎把新 state 写回来（轮询 3s/15s，撞上引擎冷启动
      // 更久）。用户的原话就是「我点了重跑，这个异常应该立马清空」，所以清在
      // 派发点，而不是等结局。
      //
      // 只清 lastError，不动 lastStatus / lastRunAtMs：那两项是「上一次运行」的
      // 如实记录（失败就是失败，发生时点也没变），这一跑真跑完了会被
      // updateTaskState 连同 lastError 一起覆盖。若这一跑又失败，红块会带着新的
      // 错误回来。
      task.state.lastError = null;
    },
    /** 手动运行已派发（或模型兜底又派发了一轮）：锁住运行按钮，见 pendingRunAtMs。 */
    markRunPending(state, action: PayloadAction<{ taskId: string; atMs: number }>) {
      state.pendingRunAtMs[action.payload.taskId] = action.payload.atMs;
    },
    clearRunPending(state, action: PayloadAction<string>) {
      delete state.pendingRunAtMs[action.payload];
    },
    /**
     * 主进程给了权威结局之后，把本地乐观的运行态一起收掉。
     *
     * pendingRunAtMs 以前只有一个进程内 setTimeout（PENDING_RUN_WATCHDOG_MS = 180s）
     * 兜底，跑不到或 app 重启就永久残留 —— 计时器读的是它，用户看到的就是「任务早就
     * 停了，界面还在滚已运行时间」。这里补一个不依赖定时器的权威清理点：判定见
     * scheduledTaskService.reconcileLocalRunState，触发点是每一次网关就绪的完整回读。
     */
    clearTaskRunning(state, action: PayloadAction<string>) {
      const task = state.tasks.find(t => t.id === action.payload);
      if (task) {
        task.state.runningAtMs = null;
      }
      delete state.pendingRunAtMs[action.payload];
    },
    /**
     * 丢掉所有本地派发锁。只在上个进程的残留不可能还成立时调用（app 启动时）：
     * 新进程里的 pendingRunAtMs 只可能来自上一份渲染层 store，而它对应的那一轮
     * 要么早就跑完、要么随进程一起没了，继续留着只会让任务卡片一直显示「运行中」。
     */
    resetPendingRuns(state) {
      state.pendingRunAtMs = {};
    },
    selectTask(state, action: PayloadAction<string | null>) {
      state.selectedTaskId = action.payload;
      state.viewMode = action.payload ? 'detail' : 'list';
    },
    setViewMode(state, action: PayloadAction<ScheduledTaskViewMode>) {
      state.viewMode = action.payload;
    },
    setRuns(
      state,
      action: PayloadAction<{ taskId: string; runs: ScheduledTaskRun[]; hasMore: boolean }>,
    ) {
      state.runs[action.payload.taskId] = action.payload.runs;
      state.runsHasMore[action.payload.taskId] = action.payload.hasMore;
      state.runsStatus[action.payload.taskId] = ScheduledTaskDataStatus.Ready;
      state.runsError[action.payload.taskId] = null;
    },
    appendRuns(
      state,
      action: PayloadAction<{ taskId: string; runs: ScheduledTaskRun[]; hasMore: boolean }>,
    ) {
      const { taskId, runs, hasMore } = action.payload;
      if (!state.runs[taskId]) {
        state.runs[taskId] = runs;
      } else {
        const existingIds = new Set(state.runs[taskId].map(r => r.id));
        const newRuns = runs.filter(r => !existingIds.has(r.id));
        state.runs[taskId] = [...state.runs[taskId], ...newRuns];
      }
      state.runsHasMore[taskId] = hasMore;
    },
    setRunsTotal(state, action: PayloadAction<{ taskId: string; total: number }>) {
      state.runsTotal[action.payload.taskId] = action.payload.total;
    },
    addOrUpdateRun(state, action: PayloadAction<ScheduledTaskRun>) {
      const { taskId } = action.payload;
      if (!state.runs[taskId]) {
        state.runs[taskId] = [];
      }
      const existingIndex = state.runs[taskId].findIndex(r => r.id === action.payload.id);
      if (existingIndex !== -1) {
        state.runs[taskId][existingIndex] = action.payload;
      } else {
        state.runs[taskId].unshift(action.payload);
      }
    },
    setAllRuns(
      state,
      action: PayloadAction<{ runs: ScheduledTaskRunWithName[]; hasMore: boolean }>,
    ) {
      state.allRuns = action.payload.runs;
      state.allRunsHasMore = action.payload.hasMore;
      state.allRunsStatus = ScheduledTaskDataStatus.Ready;
      state.allRunsError = null;
    },
    appendAllRuns(
      state,
      action: PayloadAction<{ runs: ScheduledTaskRunWithName[]; hasMore: boolean }>,
    ) {
      state.allRuns = [...state.allRuns, ...action.payload.runs];
      state.allRunsHasMore = action.payload.hasMore;
    },
  },
});

export const {
  setTaskListStatus,
  setAllRunsStatus,
  setTaskListError,
  setAllRunsError,
  setRunsStatus,
  setRunsError,
  setError,
  setTasks,
  addTask,
  updateTask,
  removeTask,
  updateTaskState,
  markTaskRunning,
  markRunPending,
  clearRunPending,
  clearTaskRunning,
  resetPendingRuns,
  selectTask,
  setViewMode,
  setRuns,
  appendRuns,
  setRunsTotal,
  addOrUpdateRun,
  setAllRuns,
  appendAllRuns,
} = scheduledTaskSlice.actions;

export default scheduledTaskSlice.reducer;
