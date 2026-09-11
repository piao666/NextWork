/**
 * Public SDK helper for deriving normalized approval approver ids.
 */
import { uniqueStrings } from "../../packages/normalization-core/src/string-normalization.js";
function dedupeDefined(values) {
    return uniqueStrings(values.filter((value) => Boolean(value)));
}
/** Resolves explicit approvers first, then allow-from/default fallbacks with dedupe. */
export function resolveApprovalApprovers(params) {
    const explicit = dedupeDefined((params.explicit ?? []).map((entry) => params.normalizeApprover(entry)));
    if (explicit.length > 0) {
        return explicit;
    }
    const inferred = dedupeDefined([
        ...(params.allowFrom ?? []).map((entry) => params.normalizeApprover(entry)),
        ...(params.extraAllowFrom ?? []).map((entry) => params.normalizeApprover(entry)),
        ...(params.defaultTo?.trim()
            ? [
                (params.normalizeDefaultTo ?? ((value) => params.normalizeApprover(value)))(params.defaultTo.trim()),
            ]
            : []),
    ]);
    return inferred;
}
