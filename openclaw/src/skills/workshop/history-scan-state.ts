import { createHash } from "node:crypto";
import path from "node:path";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { resolveSessionStorePathCore } from "../../config/sessions/paths.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import {
  createCorePluginStateSyncKeyedStore,
  MAX_PLUGIN_STATE_ENTRIES_PER_PLUGIN,
} from "../../plugin-state/plugin-state-store.js";
import type { SkillWorkshopProposalReviewProgress } from "./types.js";

const HISTORY_SCAN_SCHEMA = "openclaw.skill-workshop.history-scan.v1";

export type SkillHistoryScanDirection = "older" | "newer";

export type SkillHistoryScanResult = {
  schema: typeof HISTORY_SCAN_SCHEMA;
  hasScanned: boolean;
  reviewedSessions: number;
  ideasFound: number;
  hasMore: boolean;
  lastScanReviewed: number;
  lastScanIdeas: number;
  lastScanAt?: string;
  oldestReviewedAt?: string;
  newestReviewedAt?: string;
};

export type SkillHistoryScanCursor = {
  instanceId: string;
  updatedAtMs: number;
};

export type StoredSkillHistoryScanSnapshot = SkillHistoryScanResult & {
  oldestCursor?: SkillHistoryScanCursor;
  newestCursor?: SkillHistoryScanCursor;
  /**
   * 写这份状态时生效的**准入门槛值**（`HISTORY_SCAN_MIN_MODEL_ITERATIONS`）。
   *
   * 2026-11-02 修复（游标越过缺陷 B 的补偿面）：门槛刷掉的会话照样推进游标、
   * 永不再回看。2026-10-31 门槛 10→5 时，被旧门槛刷掉的历史就全部死区化——
   * 扫描视野被锁死在「上次扫描前 1 小时」的贫矿里，永远 NOTHING_TO_LEARN
   * （denglingfeng 1102 现场：清游标手动重扫后才从 66 个会话里学出 9 条）。
   * 修法：状态记下门槛值，启动时对不上就丢弃游标按首扫全量重扫一次——
   * 门槛变更对老用户自动补偿。老状态没有这个字段 ⇒ undefined ≠ 当前值 ⇒
   * 同样触发一次补偿重扫，正好覆盖存量安装。
   */
  admissionGate?: number;
  /**
   * 本窗口的起点，且**窗口内候选还没扫完**。
   *
   * 2026-10-30 口径②：扫描范围是「上次扫描 → 本次扫描」，但单批最多 20 个会话。
   * 窗口起点若每批都前进，上一批没扫完的候选会掉到区间外，永久漏扫。所以窗口起点
   * 记在这里、扫完才清空（见 `history-scan.ts` 的 `toStoredState` 里的 `windowExhausted`）。
   * 清空后下次取 `lastScanAt` 作新起点。
   *
   * 因此「有值」本身就等于「本窗口没扫完」，不需要额外的布尔字段：
   * 扫完的批次根本不会写出这个字段。中断重放时同样要读
   * `pending.next.windowStartAt`（而不是顶层），见 `history-scan.ts` 的 `windowSource`。
   */
  windowStartAt?: string;
};

export type StoredSkillHistoryScanState = StoredSkillHistoryScanSnapshot & {
  pending?: {
    direction: SkillHistoryScanDirection;
    runId: string;
    next: StoredSkillHistoryScanSnapshot;
    progress: SkillWorkshopProposalReviewProgress;
    sessionCursors: SkillHistoryScanCursor[];
    completed?: { ideasFound: number };
  };
};

export type SkillHistoryScanScope = {
  agentId: string;
  config: OpenClawConfig;
  direction?: SkillHistoryScanDirection;
  env?: NodeJS.ProcessEnv;
  workspaceDir: string;
};

export function historyScanStore(env?: NodeJS.ProcessEnv) {
  return createCorePluginStateSyncKeyedStore<StoredSkillHistoryScanState>({
    ownerId: "core:skill-workshop",
    namespace: "history-scan",
    maxEntries: MAX_PLUGIN_STATE_ENTRIES_PER_PLUGIN,
    overflowPolicy: "reject-new",
    ...(env ? { env } : {}),
  });
}

export function historyScanStateKey(
  agentId: string,
  workspaceDir: string,
  storePath: string,
): string {
  const scope = createHash("sha256")
    .update(`${agentId}\0${path.resolve(workspaceDir)}\0${path.resolve(storePath)}`)
    .digest("hex");
  return `${agentId}:${scope}`;
}

export function emptyHistoryScanResult(): SkillHistoryScanResult {
  return {
    schema: HISTORY_SCAN_SCHEMA,
    hasScanned: false,
    reviewedSessions: 0,
    ideasFound: 0,
    hasMore: false,
    lastScanReviewed: 0,
    lastScanIdeas: 0,
  };
}

export function isStoredHistoryScanState(value: unknown): value is StoredSkillHistoryScanState {
  return isRecord(value) && value.schema === HISTORY_SCAN_SCHEMA;
}

function loadHistoryScanState(params: Omit<SkillHistoryScanScope, "direction">) {
  const storePath = resolveSessionStorePathCore(params.config.session?.store, {
    agentId: params.agentId,
    ...(params.env ? { env: params.env } : {}),
  });
  const value = historyScanStore(params.env).lookup(
    historyScanStateKey(params.agentId, params.workspaceDir, storePath),
  );
  return isStoredHistoryScanState(value) ? value : undefined;
}

export function getSkillHistoryScanStatus(
  params: Omit<SkillHistoryScanScope, "direction">,
): SkillHistoryScanResult {
  return toPublicHistoryScanResult(loadHistoryScanState(params) ?? emptyHistoryScanResult());
}

export function toPublicHistoryScanResult(
  state: StoredSkillHistoryScanState,
): SkillHistoryScanResult {
  const {
    oldestCursor: _oldestCursor,
    newestCursor: _newestCursor,
    pending: _pending,
    windowStartAt: _windowStartAt,
    admissionGate: _admissionGate,
    ...result
  } = state;
  return result;
}

export function withoutPendingHistoryScan(
  state: StoredSkillHistoryScanState,
): StoredSkillHistoryScanSnapshot {
  const { pending: _pending, ...snapshot } = state;
  return snapshot;
}

export function withHistoryScanIdeas(params: {
  next: StoredSkillHistoryScanSnapshot;
  previous: StoredSkillHistoryScanSnapshot;
  ideasFound: number;
}): StoredSkillHistoryScanSnapshot {
  return {
    ...params.next,
    ideasFound: params.previous.ideasFound + params.ideasFound,
    lastScanIdeas: params.ideasFound,
  };
}
