import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
const FILE_MUTATION_TOOL_NAMES = new Set(["write", "edit", "apply_patch"]);
export function resolveFileMutationToolName(toolName) {
    const normalized = normalizeLowercaseStringOrEmpty(toolName);
    return FILE_MUTATION_TOOL_NAMES.has(normalized)
        ? normalized
        : undefined;
}
