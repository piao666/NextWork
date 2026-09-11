/**
 * Runtime-config-backed provider auth that does not require plugin activation.
 */
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { getRuntimeConfigSnapshot, getRuntimeConfigSourceSnapshot, selectApplicableRuntimeConfig, } from "../config/runtime-snapshot.js";
import { findActiveDegradedSecretOwner, SecretSurfaceUnavailableError, } from "../secrets/runtime-degraded-state.js";
import { mintSecretSentinel } from "../secrets/sentinel.js";
import * as authConfig from "./model-auth-provider-config.js";
/** Reads a runtime-resolved credential for a SecretRef-backed provider entry. */
export function resolveManagedSecretRefRuntimeProviderAuth(params) {
    const runtimeConfig = getRuntimeConfigSnapshot();
    const runtimeSourceConfig = getRuntimeConfigSourceSnapshot();
    if (params.cfg && params.cfg !== runtimeConfig && !runtimeSourceConfig) {
        return undefined;
    }
    const applicableConfig = selectApplicableRuntimeConfig({
        inputConfig: params.cfg,
        runtimeConfig,
        runtimeSourceConfig,
    });
    const usesRuntimeProvider = applicableConfig === runtimeConfig ||
        authConfig.providerConfigMatchesRuntimeSnapshot({
            inputConfig: params.cfg,
            runtimeConfig,
            provider: params.provider,
        });
    const sourceConfig = usesRuntimeProvider ? (runtimeSourceConfig ?? undefined) : params.cfg;
    if (!authConfig.hasSecretRefProviderApiKey(sourceConfig, params.provider)) {
        return undefined;
    }
    if (!runtimeConfig || !usesRuntimeProvider) {
        return undefined;
    }
    const resolved = authConfig.resolveRuntimeProviderConfigApiKeyAuth({
        cfg: runtimeConfig,
        sourceConfig,
        provider: params.provider,
    });
    if (!resolved?.apiKey) {
        return undefined;
    }
    return {
        ...resolved,
        apiKey: params.secretSentinels
            ? mintSecretSentinel(resolved.apiKey, {
                label: `model-auth:${params.provider}`,
            })
            : resolved.apiKey,
    };
}
export function assertRuntimeProviderSecretOwnerAvailable(params) {
    const provider = normalizeProviderId(params.provider);
    const degraded = findActiveDegradedSecretOwner("provider", provider);
    if (!degraded) {
        return;
    }
    const runtimeConfig = getRuntimeConfigSnapshot();
    const runtimeSourceConfig = getRuntimeConfigSourceSnapshot();
    const usesRuntimeProvider = !params.cfg ||
        params.cfg === runtimeConfig ||
        params.cfg === runtimeSourceConfig ||
        authConfig.providerConfigMatchesRuntimeSnapshot({
            inputConfig: params.cfg,
            runtimeConfig,
            provider,
        });
    if (usesRuntimeProvider) {
        throw new SecretSurfaceUnavailableError(degraded);
    }
}
