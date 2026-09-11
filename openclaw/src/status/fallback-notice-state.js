// Fallback notice state helpers track fallback notices shown to users.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { areRuntimeModelRefsEquivalent } from "../agents/model-runtime-aliases.js";
export function resolveActiveFallbackState(params) {
    const selected = normalizeOptionalString(params.state?.fallbackNotice?.selectedModel);
    const active = normalizeOptionalString(params.state?.fallbackNotice?.activeModel);
    const reason = normalizeOptionalString(params.state?.fallbackNotice?.reason);
    const fallbackActive = !areRuntimeModelRefsEquivalent(params.selectedModelRef, params.activeModelRef, {
        config: params.config,
    }) &&
        selected === params.selectedModelRef &&
        active === params.activeModelRef;
    return {
        active: fallbackActive,
        reason: fallbackActive ? reason : undefined,
    };
}
