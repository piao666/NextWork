import { refreshPreparedModelRuntimeSnapshots } from "../agents/prepared-model-runtime.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import type { PluginMetadataSnapshot } from "../plugins/plugin-metadata-snapshot.types.js";
import { normalizeAgentId } from "../routing/session-key.js";

/**
 * Reload paths that never feed prepared model runtime owner identity.
 *
 * Each prefix maps to `kind: "none"` or to hooks/heartbeat-only hot actions in
 * config-reload-plan.ts, and none of them participates in a prepared runtime
 * owner key (agent id, agent dir, workspace, runtime plugin selections) or its
 * catalog stamp. Treating them as ignorable keeps a config write that only
 * touches these paths from superseding every in-flight run lease: full
 * invalidation there is what turns the unrelated-running-turn failure
 * `prepared model runtime plugin generation was superseded` into the visible
 * "engine restarted, this turn was interrupted" error.
 */
const MODEL_RUNTIME_IRRELEVANT_PATH_PREFIXES: readonly string[] = [
  "meta",
  "skills",
  "session",
  "agents.defaults.sessionStore",
  "agents.defaults.heartbeat",
];

function isModelRuntimeIrrelevantReloadPath(path: string): boolean {
  return MODEL_RUNTIME_IRRELEVANT_PATH_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}.`),
  );
}

/** Returns affected agent ids when every meaningful reload path is agent-entry-local.
 *
 * An empty set means every changed path is model-runtime-irrelevant: callers
 * forward it as a scoped refresh that only advances retained owners' config
 * stamps, so no published generation (and therefore no in-flight turn lease)
 * is superseded.
 */
export function resolveReloadAgentIds(
  changedPaths: readonly string[],
): ReadonlySet<string> | undefined {
  if (changedPaths.length === 0) {
    return undefined;
  }
  const agentIds = new Set<string>();
  for (const path of changedPaths) {
    if (isModelRuntimeIrrelevantReloadPath(path)) {
      continue;
    }
    const match = /^agents\.entries\.([^.]+)(?:\.|$)/.exec(path);
    if (!match?.[1]) {
      return undefined;
    }
    agentIds.add(normalizeAgentId(match[1]));
  }
  return agentIds;
}

export function refreshModelRuntimeAfterHotReload(params: {
  config: OpenClawConfig;
  agentIds: ReadonlySet<string> | undefined;
  pluginMetadataSnapshot: PluginMetadataSnapshot | undefined;
  isPublicationCurrent?: () => boolean;
}): Promise<void> {
  return refreshPreparedModelRuntimeSnapshots(params.config, {
    catalogMode: "static",
    ...(params.isPublicationCurrent ? { isPublicationCurrent: params.isPublicationCurrent } : {}),
    allowGatewaySubagentBinding: true,
    ...(params.agentIds ? { agentIds: params.agentIds } : {}),
    ...(params.pluginMetadataSnapshot
      ? { pluginMetadataSnapshot: params.pluginMetadataSnapshot }
      : {}),
  });
}
