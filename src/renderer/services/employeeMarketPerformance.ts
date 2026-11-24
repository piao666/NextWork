export const MarketStage = {
  Mounted: 'mounted',
  CachedReady: 'cached-ready',
  SkeletonReady: 'skeleton-ready',
  ListRequested: 'list-requested',
  ListReady: 'list-ready',
  Painted: 'painted',
  Failed: 'failed',
  Cancelled: 'cancelled',
  Timeout: 'timeout',
} as const;

type Stage = typeof MarketStage[keyof typeof MarketStage];
let active: {
  startedAt: number;
  clickedAt: string;
  fromNavigation: boolean;
  stages: Array<{ stage: Stage; elapsedMs: number }>;
  longTasks: number[];
  observer?: PerformanceObserver;
  timer?: ReturnType<typeof setTimeout>;
} | undefined;

export function beginEmployeeMarketTiming(fromNavigation = true): void {
  active?.observer?.disconnect();
  clearTimeout(active?.timer);
  const measurement: NonNullable<typeof active> = {
    startedAt: performance.now(), clickedAt: new Date().toISOString(), fromNavigation, stages: [], longTasks: [],
  };
  active = measurement;
  if (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
    measurement.observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) measurement.longTasks.push(entry.duration);
    });
    measurement.observer.observe({ entryTypes: ['longtask'] });
  }
  measurement.timer = setTimeout(() => finishEmployeeMarketTiming(MarketStage.Timeout), 45_000);
}

export function markEmployeeMarketTiming(stage: Stage): void {
  if (stage === MarketStage.Mounted && !active) beginEmployeeMarketTiming(false);
  if (!active || active.stages.some(entry => entry.stage === stage)) return;
  active.stages.push({ stage, elapsedMs: Math.round(performance.now() - active.startedAt) });
}

export function finishEmployeeMarketTiming(stage: Stage): void {
  if (!active) return;
  markEmployeeMarketTiming(stage);
  for (const entry of active.observer?.takeRecords() ?? []) active.longTasks.push(entry.duration);
  active.observer?.disconnect();
  clearTimeout(active.timer);
  const report = {
    clickedAt: active.clickedAt,
    fromNavigation: active.fromNavigation,
    stages: active.stages,
    rendererLongTasks: active.longTasks.length,
    rendererBlockedMs: Math.round(active.longTasks.reduce((total, duration) => total + duration, 0)),
    rendererLongestTaskMs: Math.round(Math.max(0, ...active.longTasks)),
  };
  active = undefined;
  console.debug('[EmployeeMarketPerf]', report);
  try {
    window.electron?.log?.fromRenderer?.('info', 'EmployeeMarketPerf', JSON.stringify(report));
  } catch (error) {
    console.warn('[EmployeeMarketPerf] Failed to persist measurement', error);
  }
}
