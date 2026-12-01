/**
 * 进化工坊「已审阅 N 个会话」统计的暂存（2026-12-01）。
 *
 * 用户原话：「这块进化工坊，每次打开审阅数量加载半天」「是不是能异步加载啊？为啥非要
 * 等引擎启动呢？」「退出的时候把上次的审阅梳理暂存，然后下次打开的时候，读取」。
 *
 * 【口径】**暂存值就是页面显示的值**。打开工坊只读暂存、不发请求核对；数字只在
 * 引擎 ready 与扫描完成这两个时机更新，都写进同一份暂存。调用点见 WorkshopView.tsx
 * 里 `workshopHistoryCache.subscribe` 上方那段注释。
 *
 * 【为什么单独成模块】这段是纯客户端状态机；留在 WorkshopView.tsx（3000 行、顶部
 * import 了 redux / 图片 / css，node 测试环境 import 不动）里没法单测。
 * 取数口与存储都通过参数注入。
 */
import type { SkillHistoryScanResult } from '../../../shared/skills/workshop';

export const WORKSHOP_HISTORY_CACHE_KEY = 'workshop-history-status-cache-v1';

export type HistoryStatsResponse = {
  success: boolean;
  data?: SkillHistoryScanResult;
  error?: string;
};

export type HistoryStatsStore = {
  get: () => SkillHistoryScanResult | null;
  set: (next: SkillHistoryScanResult) => void;
  /** 暂存被更新时回调；返回取消订阅函数。 */
  subscribe: (listener: HistoryListener) => () => void;
};

type HistoryListener = (next: SkillHistoryScanResult) => void;

/**
 * 「疑似另一套分片的空统计」（2026-11-07 修「切个 tab 回来已审阅数据没了」）。
 *
 * 引擎侧扫描状态的 key 是 `${agentId}:sha256(agentId + workspaceDir + storePath)`
 * （openclaw/src/skills/workshop/history-scan-state.ts），同一个 agent 换一套
 * workspace / store 就是另一份独立统计（真机库里同一个 agent 有 13 个分片，
 * 只有一条有非零数据）。引擎解析到别的分片时，拿回来的是
 * `hasScanned:false + reviewedSessions:0` 的全新空态。
 */
export const isEmptyHistoryShard = (value: SkillHistoryScanResult): boolean =>
  !value.hasScanned && value.reviewedSessions === 0;

/** 只认「带非负 reviewedSessions 的对象」：胶囊直接拿它当数字渲染，坏值宁可显示 `--`。 */
export const parseCachedHistoryStats = (
  raw: string | null | undefined,
): SkillHistoryScanResult | null => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as SkillHistoryScanResult | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return Number.isFinite(parsed.reviewedSessions) && parsed.reviewedSessions >= 0 ? parsed : null;
  } catch {
    return null;
  }
};

/**
 * 两份扫描统计在界面上有没有差别。逐字段比全部键：胶囊读 reviewedSessions，
 * 扫描角标读 hasScanned / hasMore，三态裁决读这两个 —— 任何一处变了都算变了。
 */
export const historyStatsEqual = (a: SkillHistoryScanResult, b: SkillHistoryScanResult): boolean => {
  const keys = new Set<keyof SkillHistoryScanResult>([
    ...(Object.keys(a) as (keyof SkillHistoryScanResult)[]),
    ...(Object.keys(b) as (keyof SkillHistoryScanResult)[]),
  ]);
  for (const key of keys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
};

/** 模块加载时若在浏览器/Electron 渲染层就有 localStorage；测试或 SSR 环境下为 undefined。 */
const resolveDefaultStorage = (): Pick<Storage, 'getItem' | 'setItem'> | undefined => {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : undefined;
  } catch {
    return undefined; // 隐私模式等禁用存储的情况，当作没有
  }
};

/**
 * 建暂存：内存 + localStorage 双写。写不进 localStorage 不影响主流程，内存仍有效。
 *
 * ⚠️ 【2026-12-01 踩坑】`storage` 省略时**必须**落到 `window.localStorage`。
 * 上一版这里默认是 `undefined`，而调用方（WorkshopView）恰好就是省略调用 ⇒ 暂存只在内存里，
 * 应用一重启就空，「已审阅」永远显示 `--`。单测没抓到是因为测试全都显式传了假 storage，
 * 没有一条走「省略参数」这条路 —— 所以下面专门补了默认 storage 的测试。
 */
export const createHistoryStatsStore = (
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = resolveDefaultStorage(),
): HistoryStatsStore => {
  let cached = storage ? parseCachedHistoryStats(storage.getItem(WORKSHOP_HISTORY_CACHE_KEY)) : null;
  const listeners = new Set<(next: SkillHistoryScanResult) => void>();
  return {
    get: () => cached,
    set: (next) => {
      cached = next;
      if (storage) {
        try {
          storage.setItem(WORKSHOP_HISTORY_CACHE_KEY, JSON.stringify(next));
        } catch {
          // 写不进就算了，内存缓存仍有效
        }
      }
      // 逐个隔离：一个订阅者抛错不能连累后面的（否则页面上那个数字就不更新了）。
      for (const listener of [...listeners]) {
        try {
          listener(next);
        } catch (error) {
          console.warn('[workshop-history] subscriber threw:', error);
        }
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

/**
 * 把一份扫描统计写进暂存的**唯一入口**：先过「空分片不覆盖非空」那道闸，再写。
 * `historyStatus` 取回来的、`historyScan` 扫完返回的，都要从这里进 ——
 * 保证「暂存里的」与「界面上显示的」是同一份数据、走同一道保护。
 * 返回是否真的写进去了（被闸拦下时 false）。
 */
export const commitHistoryStats = (
  store: HistoryStatsStore,
  next: SkillHistoryScanResult,
): boolean => {
  const prev = store.get();
  if (isEmptyHistoryShard(next) && prev && !isEmptyHistoryShard(prev)) {
    console.warn(
      '[WorkshopView] history stats came back as an empty shard while previous stats exist (ignored):',
      { previous: prev.reviewedSessions },
    );
    return false;
  }
  store.set(next);
  return true;
};

/**
 * 建取数口：打一次 `historyStatus`（`fetchRemote` 注入）并 commit。
 *
 * in-flight 去重：App 的预热点（引擎 ready 边沿 / 扫描完成事件）与扫描失败后的补取
 * 可能同一窗口并发，共享同一个 Promise，只打引擎一次（与提案列表的
 * `fetchProposalsShared` 同一手法 —— 引擎侧并发请求会互相等锁）。
 * 失败 / 引擎没就绪 / 被空分片闸拦下 ⇒ 返回 null，暂存保持原值。
 */
export const createHistoryStatsFetcher = (deps: {
  store: HistoryStatsStore;
  fetchRemote: () => Promise<HistoryStatsResponse>;
  /**
   * 取数留痕（可选）。传了就每次取数报一条**单行**文本。
   *
   * 【为什么要有】2026-12-01 排查「已审阅一直是 `--`」耗了很久：这里的失败分支只有
   * `console.warn`，**不落主进程日志**；那次 dev 启动又没开调试端口 ⇒ 客户端侧零证据，
   * 只能靠引擎日志 + 磁盘上的 localStorage 反推。渲染层 `console.*` 一律不落盘，
   * 要留痕必须走 `window.electron.log.fromRenderer`。
   */
  trace?: (message: string) => void;
}): (() => Promise<SkillHistoryScanResult | null>) => {
  const { store, fetchRemote, trace } = deps;
  let inFlight: Promise<SkillHistoryScanResult | null> | null = null;
  return () => {
    if (!inFlight) {
      inFlight = (async () => {
        try {
          const response = await fetchRemote();
          if (!response?.success || !response.data) {
            console.warn('[WorkshopView] historyStatus failed (keeping previous):', response?.error);
            trace?.(
              `history-fetch-failed success=${String(response?.success)} hasData=${Boolean(response?.data)} keys=${response ? Object.keys(response).join(',') : '(null)'} error=${response?.error ?? '(none)'}`,
            );
            return null;
          }
          const committed = commitHistoryStats(store, response.data);
          trace?.(
            `history-fetch-ok committed=${committed} reviewedSessions=${response.data.reviewedSessions} hasScanned=${response.data.hasScanned} prev=${store.get()?.reviewedSessions ?? '(none)'}`,
          );
          return committed ? response.data : null;
        } catch (error) {
          console.warn('[WorkshopView] historyStatus threw (keeping previous):', error);
          trace?.(`history-fetch-threw error=${error instanceof Error ? error.message : String(error)}`);
          return null;
        } finally {
          inFlight = null;
        }
      })();
    }
    return inFlight;
  };
};
