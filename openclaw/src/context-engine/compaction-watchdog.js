// Compaction watchdog ownership must survive registry projection proxies and duplicate dist chunks.
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
const RUNTIME_COMPACTION_DELEGATES = Symbol.for("openclaw.runtimeCompactionDelegates");
const runtimeCompactionDelegates = resolveGlobalSingleton(RUNTIME_COMPACTION_DELEGATES, () => new WeakSet());
export function markRuntimeCompactionDelegate(compact) {
    runtimeCompactionDelegates.add(compact);
    return compact;
}
export function inheritRuntimeCompactionDelegate(source, wrapped) {
    return runtimeCompactionDelegates.has(source) ? markRuntimeCompactionDelegate(wrapped) : wrapped;
}
export function bindContextEngineCompaction(owner) {
    // Projection proxies can return a fresh method on each read. Bind and tag
    // the same captured method so watchdog ownership matches the invoked backend.
    const compact = owner.compact;
    return inheritRuntimeCompactionDelegate(compact, compact.bind(owner));
}
export function isRuntimeCompactionDelegate(compact) {
    return runtimeCompactionDelegates.has(compact);
}
