import type { OpenClawConfig } from "../config/types.openclaw.js";
import {
  advancePreparedModelRuntimeOwnerConfig,
  listConfiguredOwnerInputs,
  normalizePreparedModelRuntimeInput,
  ownerKey,
} from "./prepared-model-runtime.owner.js";
import type {
  PreparedModelRuntimeInput,
  PreparedModelRuntimeOwner,
  PreparedModelRuntimeRefreshOptions,
} from "./prepared-model-runtime.types.js";

/** Whether a refresh scope must replace this owner rather than retain it. */
export function isPreparedModelRuntimeOwnerInRefreshScope(
  owner: PreparedModelRuntimeOwner,
  agentIds: ReadonlySet<string> | undefined,
): boolean {
  if (!agentIds) {
    return true;
  }
  // Standalone and read-only owners keep independent config identities, so only configured and
  // leased run owners participate in agent-scoped retention.
  if (owner.input.readOnly || (owner.provenance !== "configured" && owner.provenance !== "run")) {
    return true;
  }
  return !owner.input.agentId || agentIds.has(owner.input.agentId);
}

/** Builds configured inputs while preserving the startup-selected default workspace. */
export function listConfiguredRefreshInputs(
  config: OpenClawConfig,
  options: PreparedModelRuntimeRefreshOptions,
  owners: Map<string, PreparedModelRuntimeOwner>,
): PreparedModelRuntimeInput[] {
  const preservedWorkspaceByAgentDir = new Map<string, Map<string, string>>();
  for (const owner of owners.values()) {
    const { agentDir, agentId, preserveWorkspaceDirOnRefresh, workspaceDir } = owner.input;
    if (
      owner.provenance !== "configured" ||
      !agentId ||
      !preserveWorkspaceDirOnRefresh ||
      !workspaceDir
    ) {
      continue;
    }
    let workspacesByDir = preservedWorkspaceByAgentDir.get(agentId);
    if (!workspacesByDir) {
      workspacesByDir = new Map();
      preservedWorkspaceByAgentDir.set(agentId, workspacesByDir);
    }
    if (!workspacesByDir.has(agentDir)) {
      workspacesByDir.set(agentDir, workspaceDir);
    }
  }
  const inputs: PreparedModelRuntimeInput[] = [];
  for (const rawInput of listConfiguredOwnerInputs(
    config,
    options.defaultWorkspaceDir,
    options.allowGatewaySubagentBinding,
  )) {
    const input = normalizePreparedModelRuntimeInput(rawInput);
    const preservedWorkspaceDir = input.agentId
      ? preservedWorkspaceByAgentDir.get(input.agentId)?.get(input.agentDir)
      : undefined;
    inputs.push(
      preservedWorkspaceDir
        ? {
            ...input,
            workspaceDir: preservedWorkspaceDir,
            preserveWorkspaceDirOnRefresh: true,
          }
        : input,
    );
  }
  return inputs;
}

/** Invalidates scoped owners and optionally advances retained owners to a new config stamp. */
export function updateOwnersForScopedRefresh(
  owners: Map<string, PreparedModelRuntimeOwner>,
  agentIds: ReadonlySet<string> | undefined,
  staleError: Error,
  options: {
    retainedConfig?: OpenClawConfig;
    retireStandalone?: boolean;
    clearPending?: boolean;
    resetPluginGeneration?: boolean;
  } = {},
): void {
  for (const [key, owner] of owners) {
    if (!isPreparedModelRuntimeOwnerInRefreshScope(owner, agentIds)) {
      if (options.retainedConfig) {
        advancePreparedModelRuntimeOwnerConfig(owner, options.retainedConfig);
      }
      continue;
    }
    if (options.retireStandalone && owner.provenance === "standalone") {
      owner.generation += 1;
      owners.delete(key);
      continue;
    }
    owner.generation += 1;
    owner.needsRefresh = true;
    owner.refreshError = staleError;
    if (options.clearPending) {
      owner.pending = undefined;
    }
    if (options.resetPluginGeneration) {
      owner.pluginGeneration = undefined;
    }
  }
}

/** Keeps a requested scope only when every retained owner has identical prepared dependencies.
 *
 * An owner invalidated by an earlier (now superseded) publication — `needsRefresh`
 * still set — is adopted into the returned scope instead of degrading it to a full
 * refresh: every refresh request bumps `refreshRequestEpoch`, so the earlier
 * publication's queued rebuild is skipped and this latest publication is the only
 * one left able to rebuild it. Degrading to a full refresh here would supersede
 * every published generation — killing unrelated in-flight turns — exactly to
 * rebuild owners a scoped rebuild would have covered.
 */
export function resolveSafeRefreshAgentIds(
  config: OpenClawConfig,
  options: PreparedModelRuntimeRefreshOptions,
  owners: Map<string, PreparedModelRuntimeOwner>,
): ReadonlySet<string> | undefined {
  const requested = options.agentIds;
  if (!requested) {
    return undefined;
  }
  const resolved = new Set(requested);
  const inputs = new Map(
    listConfiguredRefreshInputs(config, options, owners).flatMap((input) =>
      input.agentId ? [[input.agentId, input] as const] : [],
    ),
  );
  for (const owner of owners.values()) {
    if (
      owner.provenance !== "configured" ||
      !owner.input.agentId ||
      requested.has(owner.input.agentId)
    ) {
      continue;
    }
    if (owner.needsRefresh) {
      // The invalidated owner's rebuild was orphaned by a superseded publication;
      // this publication adopts it (a missing input retires the owner instead).
      resolved.add(owner.input.agentId);
      continue;
    }
    const input = inputs.get(owner.input.agentId);
    if (
      !input ||
      !owner.snapshot ||
      owner.catalogMode !== (options.catalogMode ?? "live") ||
      (options.pluginMetadataSnapshot &&
        owner.snapshot.metadataSnapshot !== options.pluginMetadataSnapshot) ||
      ownerKey({ ...owner.input, config: input.config }) !== ownerKey(input)
    ) {
      return undefined;
    }
  }
  return resolved;
}
