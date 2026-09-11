/** Resolves configured channel conversation bindings into ACP session binding specs. */
import { resolveConfiguredBindingRecord, resolveConfiguredBindingRecordBySessionKey, } from "../channels/plugins/configured-binding-registry.js";
import { resolveConfiguredAcpBindingSpecFromRecord, toResolvedConfiguredAcpBinding, } from "./persistent-bindings.types.js";
/** Resolves a configured ACP binding for a concrete channel conversation. */
export function resolveConfiguredAcpBindingRecord(params) {
    const resolved = resolveConfiguredBindingRecord(params);
    return resolved ? toResolvedConfiguredAcpBinding(resolved.record) : null;
}
/** Resolves the configured ACP binding spec that owns a generated session key. */
export function resolveConfiguredAcpBindingSpecBySessionKey(params) {
    const resolved = resolveConfiguredBindingRecordBySessionKey(params);
    return resolved ? resolveConfiguredAcpBindingSpecFromRecord(resolved.record) : null;
}
