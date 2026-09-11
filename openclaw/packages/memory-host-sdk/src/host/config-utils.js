// Memory Host SDK helper module supports config utils behavior.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeAgentId } from "@openclaw/normalization-core/agent-id";
import { normalizeLowercaseStringOrEmpty, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
export { normalizeAgentId };
/** Trim and deduplicate configured extra-memory roots without losing pattern identity. */
export function normalizeConfiguredMemoryExtraPaths(extraPaths) {
    const normalized = new Map();
    for (const entry of extraPaths ?? []) {
        const configuredPath = (typeof entry === "string" ? entry : entry.path).trim();
        const pattern = typeof entry === "string" ? "" : entry.pattern?.trim() || "";
        if (configuredPath) {
            normalized.set(`${configuredPath}\0${pattern}`, pattern ? { path: configuredPath, pattern } : configuredPath);
        }
    }
    return Array.from(normalized.values());
}
export function resolveRememberAcrossConversations(cfg, agentId) {
    const defaults = cfg.memory?.search;
    const overrides = resolveAgentConfig(cfg, agentId)?.memory?.search;
    const explicit = overrides?.rememberAcrossConversations ?? defaults?.rememberAcrossConversations;
    if (explicit !== undefined) {
        return explicit;
    }
    // Recall is per-agent/private-shaped, not per-sender. Any DM isolation signals a
    // multi-user install, where silently recalling across senders would leak context.
    return ((cfg.session?.dmScope === undefined || cfg.session.dmScope === "main") &&
        !cfg.bindings?.some((binding) => {
            if (!binding || typeof binding !== "object") {
                return false;
            }
            const session = binding.session;
            return (Boolean(session) &&
                typeof session === "object" &&
                session.dmScope !== undefined);
        }));
}
/** Root memory filename used in agent workspaces. */
export const MEMORY_HOST_ROOT_FILENAME = "MEMORY.md";
const DEFAULT_AGENT_ID = "main";
const LEGACY_STATE_DIRNAMES = [".clawdbot"];
const NEW_STATE_DIRNAME = ".openclaw";
/** Treat shell-placeholder home values as absent. */
function normalizeHomeValue(value) {
    const trimmed = normalizeOptionalString(value);
    if (!trimmed || trimmed === "undefined" || trimmed === "null") {
        return undefined;
    }
    return trimmed;
}
/** Resolve the underlying OS home before applying OpenClaw-specific overrides. */
function resolveRawOsHomeDir(env, homedir) {
    return (normalizeHomeValue(env.HOME) ??
        normalizeHomeValue(env.USERPROFILE) ??
        normalizeHomeValue(homedir()));
}
/** Resolve OPENCLAW_HOME or the OS home, falling back to cwd for hermetic tests. */
function resolveRequiredHomeDir(env = process.env, homedir = os.homedir) {
    const explicitHome = normalizeHomeValue(env.OPENCLAW_HOME);
    const rawHome = explicitHome
        ? explicitHome.replace(/^~(?=$|[\\/])/, () => resolveRawOsHomeDir(env, homedir) ?? "")
        : resolveRawOsHomeDir(env, homedir);
    return rawHome ? path.resolve(rawHome) : path.resolve(process.cwd());
}
/** Resolve standalone memory-host paths without importing core home-directory policy. */
function resolveMemoryHostUserPath(input, env = process.env, homedir = os.homedir) {
    const trimmed = input.trim();
    if (!trimmed) {
        return trimmed;
    }
    if (trimmed.startsWith("~")) {
        return path.resolve(trimmed.replace(/^~(?=$|[\\/])/, () => resolveRequiredHomeDir(env, homedir)));
    }
    return path.resolve(trimmed);
}
/** Return legacy state roots in priority order. */
function legacyStateDirs(homedir) {
    return LEGACY_STATE_DIRNAMES.map((dir) => path.join(homedir(), dir));
}
function isFastTestRuntimeEnv(env) {
    const isTestRuntime = env.VITEST === "true" ||
        env.VITEST === "1" ||
        env.VITEST_POOL_ID !== undefined ||
        env.VITEST_WORKER_ID !== undefined ||
        env.NODE_ENV === "test" ||
        (env !== process.env &&
            (process.env.VITEST === "true" ||
                process.env.VITEST === "1" ||
                process.env.VITEST_POOL_ID !== undefined ||
                process.env.VITEST_WORKER_ID !== undefined ||
                process.env.NODE_ENV === "test"));
    return isTestRuntime && env.OPENCLAW_TEST_FAST === "1";
}
/** Resolve the current state root while preserving shipped legacy installs when present. */
function resolveStateDir(env = process.env, homedir = os.homedir) {
    const override = env.OPENCLAW_STATE_DIR?.trim();
    if (override) {
        return resolveMemoryHostUserPath(override, env, homedir);
    }
    const effectiveHome = () => resolveRequiredHomeDir(env, homedir);
    const nextDir = path.join(effectiveHome(), NEW_STATE_DIRNAME);
    if (isFastTestRuntimeEnv(env) || fs.existsSync(nextDir)) {
        return nextDir;
    }
    // Remove after 2026-10-01: drop legacy state-dir precedence once an explicit migration creates .openclaw.
    const existingLegacy = legacyStateDirs(effectiveHome).find((dir) => {
        try {
            return fs.existsSync(dir);
        }
        catch {
            return false;
        }
    });
    return existingLegacy ?? nextDir;
}
/** Resolve the default agent workspace, partitioned by OPENCLAW_PROFILE when set. */
function resolveDefaultAgentWorkspaceDir(env = process.env) {
    const workspaceDir = env.OPENCLAW_WORKSPACE_DIR?.trim();
    if (workspaceDir) {
        return resolveMemoryHostUserPath(workspaceDir, env);
    }
    if (env.OPENCLAW_STATE_DIR?.trim()) {
        return path.join(resolveStateDir(env), "workspace");
    }
    const home = resolveRequiredHomeDir(env, os.homedir);
    const profile = env.OPENCLAW_PROFILE?.trim();
    if (profile && normalizeLowercaseStringOrEmpty(profile) !== "default") {
        return path.join(resolveStateDir(env), "workspace");
    }
    return path.join(home, ".openclaw", "workspace");
}
/** Return configured agent entries after dropping nullish placeholders. */
function listAgentEntries(cfg) {
    if (cfg.agents?.entries) {
        return Object.entries(cfg.agents.entries).map(([id, entry]) => Object.assign({ id }, entry));
    }
    return Array.isArray(cfg.agents?.list)
        ? cfg.agents.list.filter((entry) => Boolean(entry))
        : [];
}
/** Resolve the default agent id from explicit default marker or first agent entry. */
function resolveDefaultAgentId(cfg) {
    const agents = listAgentEntries(cfg);
    if (agents.length === 0) {
        return DEFAULT_AGENT_ID;
    }
    const chosen = (agents.find((agent) => agent.default) ?? agents[0])?.id;
    return normalizeAgentId(chosen || DEFAULT_AGENT_ID);
}
/** Find one agent config by canonical id. */
function resolveAgentConfig(cfg, agentId) {
    const id = normalizeAgentId(agentId);
    return listAgentEntries(cfg).find((entry) => normalizeAgentId(entry.id) === id);
}
/** Remove null bytes before paths are handed to filesystem APIs. */
function stripNullBytes(value) {
    return value.replaceAll("\0", "");
}
/** Resolve the workspace directory for an agent id and config defaults. */
export function resolveMemoryHostAgentWorkspaceDir(cfg, agentId, env = process.env) {
    const id = normalizeAgentId(agentId);
    const configured = resolveAgentConfig(cfg, id)?.workspace?.trim();
    if (configured) {
        return stripNullBytes(resolveMemoryHostUserPath(configured, env));
    }
    const fallback = cfg.agents?.defaults?.workspace?.trim();
    if (id === resolveDefaultAgentId(cfg)) {
        return stripNullBytes(fallback ? resolveMemoryHostUserPath(fallback, env) : resolveDefaultAgentWorkspaceDir(env));
    }
    if (fallback) {
        return stripNullBytes(path.join(resolveMemoryHostUserPath(fallback, env), id));
    }
    return stripNullBytes(path.join(resolveStateDir(env), `workspace-${id}`));
}
/** Resolve context limits for an agent with defaults fallback. */
export function resolveMemoryHostAgentContextLimits(cfg, agentId) {
    const defaults = cfg?.agents?.defaults?.contextLimits;
    if (!cfg || !agentId) {
        return defaults;
    }
    return resolveAgentConfig(cfg, agentId)?.contextLimits ?? defaults;
}
/** Resolve enabled memory search config plus deduplicated extra paths for an agent. */
export function resolveMemoryHostSearchPathConfig(cfg, agentId) {
    const defaults = cfg.memory?.search;
    const overrides = resolveAgentConfig(cfg, agentId)?.memory?.search;
    const enabled = overrides?.enabled ?? defaults?.enabled ?? true;
    if (!enabled) {
        return null;
    }
    const extraPaths = normalizeConfiguredMemoryExtraPaths([
        ...(defaults?.extraPaths ?? []),
        ...(overrides?.extraPaths ?? []),
    ]);
    return {
        enabled,
        rememberAcrossConversations: resolveRememberAcrossConversations(cfg, agentId),
        extraPaths,
    };
}
