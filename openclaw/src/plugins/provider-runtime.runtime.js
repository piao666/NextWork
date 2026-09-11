/** Runtime-side provider discovery and provider registration resolution helpers. */
import { createLazyImportLoader } from "../shared/lazy-promise.js";
const providerRuntimeLoader = createLazyImportLoader(() => import("./provider-runtime.js"));
async function loadProviderRuntime() {
    // Keep the heavy provider runtime behind an actual async boundary so callers
    // can import this wrapper eagerly without collapsing the lazy chunk.
    return await providerRuntimeLoader.load();
}
/** Lazily augments the model catalog with provider plugin metadata. */
export async function augmentModelCatalogWithProviderPlugins(...args) {
    const runtime = await loadProviderRuntime();
    return runtime.augmentModelCatalogWithProviderPlugins(...args);
}
/** Lazily builds doctor hint text for provider auth problems. */
export async function buildProviderAuthDoctorHintWithPlugin(...args) {
    const runtime = await loadProviderRuntime();
    return runtime.buildProviderAuthDoctorHintWithPlugin(...args);
}
/** Lazily formats API-key auth profile display text with provider plugin rules. */
export async function formatProviderAuthProfileApiKeyWithPlugin(...args) {
    const runtime = await loadProviderRuntime();
    return runtime.formatProviderAuthProfileApiKeyWithPlugin(...args);
}
/** Lazily runs the callback-based OAuth login owned by a provider plugin. */
export async function loginProviderOAuthWithPlugin(...args) {
    const runtime = await loadProviderRuntime();
    return runtime.loginProviderOAuthWithPlugin(...args);
}
/** Lazily resolves or refreshes a session OAuth credential through its provider plugin. */
export async function resolveProviderOAuthCredentialWithPlugin(...args) {
    const runtime = await loadProviderRuntime();
    return runtime.resolveProviderOAuthCredentialWithPlugin(...args);
}
/** Lazily prepares provider runtime auth for model execution. */
export async function prepareProviderRuntimeAuth(...args) {
    const runtime = await loadProviderRuntime();
    return runtime.prepareProviderRuntimeAuth(...args);
}
/** Lazily refreshes OAuth credentials through provider plugin runtime hooks. */
export async function refreshProviderOAuthCredentialWithPlugin(...args) {
    const runtime = await loadProviderRuntime();
    return runtime.refreshProviderOAuthCredentialWithPlugin(...args);
}
