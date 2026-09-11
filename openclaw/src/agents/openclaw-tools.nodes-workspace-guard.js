/**
 * Workspace guard adapter for the nodes tool.
 *
 * Applies the shared output-path guard only when filesystem policy requires workspace-only writes.
 */
import { wrapToolWorkspaceRootGuardWithOptions } from "./agent-tools.read.js";
/** Wraps the nodes tool with a workspace-only output-path guard when policy requires it. */
export function applyNodesToolWorkspaceGuard(nodesToolBase, options) {
    if (options.fsPolicy?.workspaceOnly !== true) {
        return nodesToolBase;
    }
    return wrapToolWorkspaceRootGuardWithOptions(nodesToolBase, options.sandboxRoot ?? options.fsPolicy.root ?? options.workspaceDir, {
        containerWorkdir: options.sandboxContainerWorkdir,
        normalizeGuardedPathParams: true,
        pathParamKeys: ["outPath"],
    });
}
