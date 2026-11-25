/**
 * 2026-11-17 技能自进化 S1（算法 C1）：根会话归因。
 *
 * `skill_usage_sessions.root_session_id` 要让「这个技能是被哪条主线上的一次真实应用
 * 触发的」可追溯。会话本身只带**一跳** `spawnedBy`（父会话 key），所以需沿链上溯。
 *
 * 算法 C1 口径：递归到根，**最多 5 跳**（结构上只有 1-2 跳：主→子→孙；5 跳是安全
 * 冗余）。拿不到 lineage 时返回 `undefined` —— **不阻塞判定**，落库列留 NULL。
 *
 * 为什么必须设上限：`spawnedBy` 是历史会话里的自由文本，脏数据可能成环
 * （A spawn B、B spawn A）。无上限的递归会直接把判定 run 挂死，而这是观测性
 * 副作用，绝不能拖住一个已经完成的 run。
 */
import { resolveSessionStorePathCore } from "../../config/sessions/paths.js";
import { loadSessionEntryReadOnly } from "../../config/sessions/session-accessor.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";

const MAX_ROOT_SESSION_HOPS = 5;
const log = createSubsystemLogger("skills/workshop");

export type ResolveRootSessionIdParams = {
  config: OpenClawConfig;
  agentId: string;
  sessionKey: string;
  env?: NodeJS.ProcessEnv;
};

/**
 * 沿 `spawnedBy` 上溯到根会话 key；没有 lineage 时返回**入参本身**（它自己就是根）。
 *
 * 返回值语义：
 * - 有父链 ⇒ 最顶层的那个会话 key（根）；
 * - 无父链 ⇒ 入参 `sessionKey` 原样返回（主会话自己就是根）；
 * - 读库失败 ⇒ `undefined`（调用方落 NULL，不阻塞）。
 */
export function resolveRootSessionId(params: ResolveRootSessionIdParams): string | undefined {
  const start = params.sessionKey.trim();
  if (!start) {
    return undefined;
  }
  const storePath = resolveSessionStorePathCore(params.config.session?.store, {
    agentId: params.agentId,
    ...(params.env ? { env: params.env } : {}),
  });
  const visited = new Set<string>([start]);
  let current = start;
  try {
    for (let hop = 0; hop < MAX_ROOT_SESSION_HOPS; hop += 1) {
      const parent = readSpawnedBy({ ...params, sessionKey: current }, storePath);
      if (!parent || visited.has(parent)) {
        // 没父链，或脏数据成环 —— 当前就是能拿到的最顶层。
        return current;
      }
      visited.add(parent);
      current = parent;
    }
    log.debug(`root session lineage hit ${MAX_ROOT_SESSION_HOPS}-hop cap for ${start}`);
    return current;
  } catch (error) {
    log.warn(`cannot resolve root session for ${start}: ${String(error)}`);
    return undefined;
  }
}

function readSpawnedBy(params: ResolveRootSessionIdParams, storePath: string): string | undefined {
  const entry = loadSessionEntryReadOnly({
    agentId: params.agentId,
    sessionKey: params.sessionKey,
    storePath,
    ...(params.env ? { env: params.env } : {}),
  });
  const spawnedBy = entry?.spawnedBy;
  const trimmed = typeof spawnedBy === "string" ? spawnedBy.trim() : "";
  return trimmed || undefined;
}
