/**
 * Resolves workspace bootstrap routing for one agent run. Shared by the
 * embedded attempt runner and CLI-backend runs so both runtimes gate the
 * first reply on a pending BOOTSTRAP.md the same way.
 */
import { isAcpSessionKey, isSubagentSessionKey } from "../routing/session-key.js";
import { resolveBootstrapMode } from "./bootstrap-mode.js";
import { DEFAULT_BOOTSTRAP_FILENAME } from "./workspace.js";
/**
 * Returns whether a session should receive primary bootstrap context. Subagents
 * and ACP worker sessions inherit/run their own context path instead of getting
 * the top-level bootstrap payload again.
 */
export function isPrimaryBootstrapRun(sessionKey) {
    return !isSubagentSessionKey(sessionKey) && !isAcpSessionKey(sessionKey);
}
function resolveBootstrapRouting(params) {
    const bootstrapMode = resolveBootstrapMode({
        bootstrapPending: params.workspaceBootstrapPending,
        runKind: params.bootstrapContextRunKind ?? "default",
        isInteractiveUserFacing: params.trigger === "user" || params.trigger === "manual",
        isPrimaryRun: params.isPrimaryRun,
        isCanonicalWorkspace: (params.isCanonicalWorkspace ?? true) &&
            params.effectiveWorkspace === params.resolvedWorkspace,
        hasBootstrapFileAccess: params.hasBootstrapFileAccess,
    });
    return {
        bootstrapMode,
        includeBootstrapInSystemContext: bootstrapMode === "full",
        includeBootstrapInRuntimeContext: false,
    };
}
/**
 * Resolves workspace bootstrap routing after checking pending state and
 * loaded bootstrap files. Content can prove bootstrap is pending; callers
 * decide whether that content also proves the run can complete file changes.
 */
export async function resolveWorkspaceBootstrapRouting(params) {
    const workspaceBootstrapPending = await params.isWorkspaceBootstrapPending(params.resolvedWorkspace);
    const hasBootstrapContent = params.bootstrapFiles?.some((file) => file.name === DEFAULT_BOOTSTRAP_FILENAME &&
        !file.missing &&
        typeof file.content === "string" &&
        file.content.trim().length > 0) ?? false;
    return resolveBootstrapRouting({
        ...params,
        workspaceBootstrapPending: workspaceBootstrapPending || hasBootstrapContent,
        hasBootstrapFileAccess: params.hasBootstrapFileAccess ||
            (params.bootstrapFilesProvideAccess !== false && hasBootstrapContent),
    });
}
