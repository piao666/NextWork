// Media Generation Core module implements model ref behavior.
import { parseProviderModelRef, } from "@openclaw/model-catalog-core/model-catalog-refs";
/** Parses strict generation model refs and rejects missing provider or model segments. */
export function parseGenerationModelRef(raw) {
    return raw === undefined ? null : parseProviderModelRef(raw);
}
