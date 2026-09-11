export const PROVIDER_CONTEXT_HANDOFF = Symbol("providerContextHandoff");
/** Resolves provider-only context without widening the canonical call contract. */
export async function resolveProviderContext(context, options) {
    return options?.[PROVIDER_CONTEXT_HANDOFF]?.() ?? context;
}
