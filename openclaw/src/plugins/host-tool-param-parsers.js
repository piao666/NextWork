// Parses host tool parameters supplied by plugin tool contracts.
import { extractResolvedApplyPatchTargetPaths, } from "../agents/apply-patch-paths.js";
/**
 * Derive host-owned metadata for a tool call. Returns an empty object when no
 * parser is registered for the tool, which lets callers spread the result
 * unconditionally without a nullability check.
 */
export async function deriveToolParams(toolName, params, options) {
    if (toolName !== "apply_patch") {
        return {};
    }
    const paths = await extractResolvedApplyPatchTargetPaths(params, options);
    return paths.length > 0 ? { derivedPaths: Object.freeze([...paths]) } : {};
}
