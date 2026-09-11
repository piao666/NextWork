// Applies semantic validators for safe-bin command arguments.
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
const ALWAYS_DENY_SAFE_BIN_SEMANTICS = () => false;
const UNSAFE_SAFE_BIN_WARNINGS = {
    awk: "awk-family interpreters can execute commands, access ENVIRON, and write files, so prefer explicit allowlist entries or approval-gated runs instead of safeBins.",
    jq: "jq can read environment data and load jq code from modules or startup files, so prefer explicit allowlist entries or approval-gated runs instead of safeBins.",
    sed: "sed scripts can execute commands and write files, so prefer explicit allowlist entries or approval-gated runs instead of safeBins.",
};
const SAFE_BIN_SEMANTIC_RULES = {
    jq: {
        validate: ALWAYS_DENY_SAFE_BIN_SEMANTICS,
        configWarning: UNSAFE_SAFE_BIN_WARNINGS.jq,
    },
    awk: {
        validate: ALWAYS_DENY_SAFE_BIN_SEMANTICS,
        configWarning: UNSAFE_SAFE_BIN_WARNINGS.awk,
    },
    gawk: {
        validate: ALWAYS_DENY_SAFE_BIN_SEMANTICS,
        configWarning: UNSAFE_SAFE_BIN_WARNINGS.awk,
    },
    mawk: {
        validate: ALWAYS_DENY_SAFE_BIN_SEMANTICS,
        configWarning: UNSAFE_SAFE_BIN_WARNINGS.awk,
    },
    nawk: {
        validate: ALWAYS_DENY_SAFE_BIN_SEMANTICS,
        configWarning: UNSAFE_SAFE_BIN_WARNINGS.awk,
    },
    sed: {
        validate: ALWAYS_DENY_SAFE_BIN_SEMANTICS,
        configWarning: UNSAFE_SAFE_BIN_WARNINGS.sed,
    },
    gsed: {
        validate: ALWAYS_DENY_SAFE_BIN_SEMANTICS,
        configWarning: UNSAFE_SAFE_BIN_WARNINGS.sed,
    },
};
/** Normalizes a configured safe-bin entry to its executable basename without Windows suffixes. */
export function normalizeSafeBinName(raw) {
    const trimmed = normalizeLowercaseStringOrEmpty(raw);
    if (!trimmed) {
        return "";
    }
    const tail = trimmed.split(/[\\/]/).at(-1);
    const normalized = tail ?? trimmed;
    return normalized.replace(/\.(?:exe|cmd|bat|com)$/i, "");
}
function getSafeBinSemanticRule(binName) {
    const normalized = typeof binName === "string" ? normalizeSafeBinName(binName) : "";
    return normalized ? SAFE_BIN_SEMANTIC_RULES[normalized] : undefined;
}
/** Applies command-specific semantic gates for executables that are risky as broad safeBins. */
export function validateSafeBinSemantics(params) {
    return getSafeBinSemanticRule(params.binName)?.validate?.(params) ?? true;
}
/** Lists configured safeBins that need operator warnings because their semantics are broad. */
export function listRiskyConfiguredSafeBins(entries) {
    const hits = new Map();
    for (const entry of entries) {
        const normalized = normalizeSafeBinName(entry);
        if (!normalized || hits.has(normalized)) {
            continue;
        }
        const warning = getSafeBinSemanticRule(normalized)?.configWarning;
        if (!warning) {
            continue;
        }
        hits.set(normalized, warning);
    }
    return Array.from(hits.entries())
        .map(([bin, warning]) => ({ bin, warning }))
        .toSorted((a, b) => a.bin.localeCompare(b.bin));
}
