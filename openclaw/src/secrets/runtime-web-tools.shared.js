import { expectDefined } from "@openclaw/normalization-core";
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { resolveSecretInputRef } from "../config/types.secrets.js";
import { createLazyRuntimeNamedExport } from "../shared/lazy-runtime.js";
import { setPathExistingStrict } from "./path-utils.js";
import { digestRuntimeWebOwnerContract } from "./runtime-owner-contract.js";
import { pushInactiveSurfaceWarning, pushWarning } from "./runtime-shared.js";
import { RuntimeWebProviderUnavailableError, } from "./runtime-web-tools-selection.types.js";
import { isRecord } from "./shared.js";
export { isRecord } from "./shared.js";
const loadResolveManifestContractOwnerPluginId = createLazyRuntimeNamedExport(() => import("./runtime-web-tools-manifest.runtime.js"), "resolveManifestContractOwnerPluginId");
function pushInactiveProviderCredentialWarnings(params) {
    for (const provider of params.selection.providers) {
        if (provider.id === params.skipProviderId) {
            continue;
        }
        const value = params.selection.readConfiguredCredential({
            provider,
            config: params.selection.sourceConfig,
            toolConfig: params.selection.toolConfig,
        });
        if (!params.selection.hasConfiguredSecretRef(value, params.selection.defaults)) {
            continue;
        }
        for (const path of params.selection.inactivePathsForProvider(provider)) {
            pushInactiveSurfaceWarning({
                context: params.selection.context,
                path,
                details: params.details,
            });
        }
    }
}
function normalizeKnownProvider(value, providers) {
    const normalized = normalizeOptionalLowercaseString(value);
    if (!normalized) {
        return undefined;
    }
    if (providers.some((provider) => provider.id === normalized)) {
        return normalized;
    }
    return undefined;
}
/**
 * Returns whether a configured value or sibling ref field contains a SecretRef.
 */
export function hasConfiguredSecretRef(value, defaults) {
    return Boolean(resolveSecretInputRef({
        value,
        defaults,
    }).ref);
}
function getProviderEnvVars(provider) {
    return "envVars" in provider && Array.isArray(provider.envVars) ? provider.envVars : [];
}
function setResolvedCredentialPath(params) {
    const pathSegments = params.path
        .split(".")
        .map((segment) => segment.trim())
        .filter((segment) => segment.length > 0);
    if (pathSegments.length === 0) {
        return;
    }
    try {
        setPathExistingStrict(params.resolvedConfig, pathSegments, params.value);
    }
    catch {
        // Env-only provider defaults may not have a config path to mirror.
    }
}
/**
 * Resolves available providers, configured provider validity, and whether the surface is active.
 */
export async function resolveRuntimeWebProviderSurface(params) {
    let configuredBundledPluginId = params.configuredBundledPluginIdHint;
    if (!configuredBundledPluginId && params.rawProvider) {
        const resolveManifestContractOwnerPluginId = await loadResolveManifestContractOwnerPluginId();
        configuredBundledPluginId = resolveManifestContractOwnerPluginId({
            contract: params.contract,
            value: params.rawProvider,
            origin: "bundled",
            config: params.sourceConfig,
            env: { ...process.env, ...params.context.env },
            manifestRecords: params.context.manifestRegistry?.plugins,
        });
    }
    let allProviders = params.sortProviders(await params.resolveProviders({
        configuredBundledPluginId,
    }));
    if (params.rawProvider &&
        params.configuredBundledPluginIdHint &&
        configuredBundledPluginId &&
        !allProviders.some((provider) => provider.id === params.rawProvider)) {
        configuredBundledPluginId = undefined;
    }
    if (params.rawProvider &&
        !configuredBundledPluginId &&
        !allProviders.some((provider) => provider.id === params.rawProvider)) {
        const resolveManifestContractOwnerPluginId = await loadResolveManifestContractOwnerPluginId();
        configuredBundledPluginId = resolveManifestContractOwnerPluginId({
            contract: params.contract,
            value: params.rawProvider,
            origin: "bundled",
            config: params.sourceConfig,
            env: { ...process.env, ...params.context.env },
            manifestRecords: params.context.manifestRegistry?.plugins,
        });
        allProviders = params.sortProviders(await params.resolveProviders({
            configuredBundledPluginId,
        }));
    }
    const hasConfiguredSurface = Boolean(params.toolConfig) ||
        allProviders.some((provider) => {
            if (params.ignoreKeylessProvidersForConfiguredSurface &&
                provider.requiresCredential === false) {
                return false;
            }
            return (params.readConfiguredCredential({
                provider,
                config: params.sourceConfig,
                toolConfig: params.toolConfig,
            }) !== undefined ||
                params.readConfiguredCredentialFallback?.({
                    provider,
                    config: params.sourceConfig,
                    toolConfig: params.toolConfig,
                })?.value !== undefined);
        });
    const providers = hasConfiguredSurface || !params.emptyProvidersWhenSurfaceMissing ? allProviders : [];
    const configuredProvider = normalizeKnownProvider(params.rawProvider, params.normalizeConfiguredProviderAgainstActiveProviders ? providers : allProviders);
    const invalidConfiguredProvider = params.normalizeConfiguredProviderAgainstActiveProviders === true &&
        Boolean(params.rawProvider) &&
        !configuredProvider;
    if (params.rawProvider && !configuredProvider) {
        const diagnostic = {
            code: params.invalidAutoDetectCode,
            message: invalidConfiguredProvider
                ? `${params.providerPath} is "${params.rawProvider}". No provider will be selected.`
                : `${params.providerPath} is "${params.rawProvider}". Falling back to auto-detect precedence.`,
            path: params.providerPath,
        };
        params.diagnostics.push(diagnostic);
        params.metadataDiagnostics.push(diagnostic);
        pushWarning(params.context, {
            code: params.invalidAutoDetectCode,
            path: params.providerPath,
            message: diagnostic.message,
        });
    }
    return {
        providers,
        configuredProvider,
        enabled: hasConfiguredSurface &&
            !invalidConfiguredProvider &&
            (!isRecord(params.toolConfig) || params.toolConfig.enabled !== false),
        hasConfiguredSurface,
    };
}
/**
 * Selects a configured or auto-detected provider and materializes its resolved credential.
 */
export async function resolveRuntimeWebProviderSelection(params) {
    if (params.configuredProvider) {
        params.metadata.providerConfigured = params.configuredProvider;
        params.metadata.providerSource = "configured";
    }
    const unavailableProviders = [];
    const resolveProviderContractDigest = (providerId) => digestRuntimeWebOwnerContract({ ...params, providerId });
    let selectedProvider;
    let selectedPath;
    let selectedResolution;
    if (params.enabled) {
        const candidates = params.configuredProvider
            ? params.providers.filter((provider) => provider.id === params.configuredProvider)
            : params.providers;
        const unresolvedWithoutFallback = [];
        let keylessFallbackProvider;
        for (const provider of candidates) {
            const contractDigest = resolveProviderContractDigest(provider.id);
            const isKeyless = provider.requiresCredential === false;
            if (isKeyless) {
                if (!params.configuredProvider && !params.allowKeylessAutoSelect) {
                    continue;
                }
                if (params.deferKeylessFallback && !params.configuredProvider) {
                    keylessFallbackProvider ||= provider;
                    continue;
                }
            }
            const path = params.inactivePathsForProvider(provider)[0] ?? "";
            const value = params.readConfiguredCredential({
                provider,
                config: params.sourceConfig,
                toolConfig: params.toolConfig,
            });
            const resolution = await params.resolveSecretInput({
                providerId: provider.id,
                value,
                path,
                envVars: getProviderEnvVars(provider),
                contractDigest,
            });
            let selectedCandidatePath = path;
            let selectedCandidateResolution = resolution;
            if (!resolution.value && !resolution.secretRefConfigured) {
                const fallback = params.readConfiguredCredentialFallback?.({
                    provider,
                    config: params.sourceConfig,
                    toolConfig: params.toolConfig,
                });
                if (fallback?.value !== undefined) {
                    selectedCandidatePath = fallback.path;
                    selectedCandidateResolution = await params.resolveSecretInput({
                        providerId: provider.id,
                        value: fallback.value,
                        path: fallback.path,
                        envVars: getProviderEnvVars(provider),
                        contractDigest,
                    });
                }
            }
            else if (resolution.source === "env" && !resolution.secretRefConfigured) {
                const fallback = params.readConfiguredCredentialFallback?.({
                    provider,
                    config: params.sourceConfig,
                    toolConfig: params.toolConfig,
                });
                if (fallback?.value !== undefined &&
                    params.hasConfiguredSecretRef(fallback.value, params.defaults)) {
                    const fallbackResolution = await params.resolveSecretInput({
                        providerId: provider.id,
                        value: fallback.value,
                        path: fallback.path,
                        envVars: getProviderEnvVars(provider),
                        contractDigest,
                    });
                    if (fallbackResolution.source === "secretRef" && fallbackResolution.value) {
                        // Preserve transcript/config bytes for env-selected providers while materializing refs.
                        setResolvedCredentialPath({
                            resolvedConfig: params.resolvedConfig,
                            path: fallback.path,
                            value: fallbackResolution.value,
                        });
                    }
                }
            }
            if (selectedCandidateResolution.secretRefConfigured &&
                !selectedCandidateResolution.value &&
                selectedCandidateResolution.unresolvedRefReason) {
                unresolvedWithoutFallback.push({
                    provider: provider.id,
                    path: selectedCandidatePath,
                    ref: selectedCandidateResolution.secretRef,
                    refKey: selectedCandidateResolution.secretRefKey,
                    reason: selectedCandidateResolution.unresolvedRefReason,
                    contractDigest,
                    restoreResolvedValue: (resolvedValue) => params.setResolvedCredential({
                        resolvedConfig: params.resolvedConfig,
                        provider,
                        value: resolvedValue,
                    }),
                });
            }
            if (isKeyless &&
                selectedCandidateResolution.secretRefConfigured &&
                !selectedCandidateResolution.value) {
                continue;
            }
            if (isKeyless && !params.configuredProvider && !selectedCandidateResolution.value) {
                continue;
            }
            if (params.configuredProvider) {
                selectedProvider = provider.id;
                selectedPath = selectedCandidatePath;
                selectedResolution = selectedCandidateResolution;
                if (selectedCandidateResolution.value) {
                    setResolvedCredentialPath({
                        resolvedConfig: params.resolvedConfig,
                        path: selectedCandidatePath,
                        value: selectedCandidateResolution.value,
                    });
                    params.setResolvedCredential({
                        resolvedConfig: params.resolvedConfig,
                        provider,
                        value: selectedCandidateResolution.value,
                    });
                }
                break;
            }
            if (isKeyless) {
                selectedProvider = provider.id;
                selectedPath = selectedCandidatePath;
                selectedResolution = selectedCandidateResolution;
                if (selectedCandidateResolution.value) {
                    setResolvedCredentialPath({
                        resolvedConfig: params.resolvedConfig,
                        path: selectedCandidatePath,
                        value: selectedCandidateResolution.value,
                    });
                    params.setResolvedCredential({
                        resolvedConfig: params.resolvedConfig,
                        provider,
                        value: selectedCandidateResolution.value,
                    });
                }
                break;
            }
            if (selectedCandidateResolution.value) {
                selectedProvider = provider.id;
                selectedPath = selectedCandidatePath;
                selectedResolution = selectedCandidateResolution;
                setResolvedCredentialPath({
                    resolvedConfig: params.resolvedConfig,
                    path: selectedCandidatePath,
                    value: selectedCandidateResolution.value,
                });
                params.setResolvedCredential({
                    resolvedConfig: params.resolvedConfig,
                    provider,
                    value: selectedCandidateResolution.value,
                });
                break;
            }
        }
        if (!selectedProvider && keylessFallbackProvider && params.allowKeylessAutoSelect) {
            selectedProvider = keylessFallbackProvider.id;
            selectedResolution = {
                source: "missing",
                secretRefConfigured: false,
            };
        }
        const recordUnresolvedNoFallback = (unresolved) => {
            const diagnostic = {
                code: params.noFallbackCode,
                message: unresolved.reason,
                path: unresolved.path,
            };
            params.diagnostics.push(diagnostic);
            params.metadata.diagnostics.push(diagnostic);
            pushWarning(params.context, {
                code: params.noFallbackCode,
                path: unresolved.path,
                message: unresolved.reason,
            });
        };
        const failUnresolvedNoFallback = (unresolved, related = [unresolved]) => {
            recordUnresolvedNoFallback(unresolved);
            const relatedUnavailableProviders = related.flatMap((entry) => entry.ref && entry.refKey
                ? [
                    {
                        providerId: entry.provider,
                        path: entry.path,
                        ref: entry.ref,
                        refKey: entry.refKey,
                        reason: entry.reason,
                        contractDigest: entry.contractDigest,
                        restoreResolvedValue: entry.restoreResolvedValue,
                    },
                ]
                : []);
            if (relatedUnavailableProviders.length > 0) {
                const error = new RuntimeWebProviderUnavailableError(params.noFallbackCode, unresolved.reason, relatedUnavailableProviders);
                params.onUnavailableProviders?.(error);
                throw error;
            }
            throw new Error(`[${params.noFallbackCode}] ${unresolved.reason}`);
        };
        if (params.configuredProvider) {
            const unresolved = unresolvedWithoutFallback[0];
            if (unresolved) {
                const refKey = unresolved.refKey;
                const ref = unresolved.ref;
                if (refKey && ref) {
                    const unavailable = {
                        providerId: params.configuredProvider,
                        path: unresolved.path,
                        ref,
                        refKey,
                        reason: unresolved.reason,
                        contractDigest: unresolved.contractDigest,
                        restoreResolvedValue: unresolved.restoreResolvedValue,
                    };
                    if (params.allowUnavailableProviders) {
                        unavailableProviders.push(unavailable);
                    }
                    else {
                        failUnresolvedNoFallback(unresolved);
                    }
                }
                else {
                    failUnresolvedNoFallback(unresolved);
                }
            }
        }
        else {
            if (!selectedProvider && unresolvedWithoutFallback.length > 0) {
                const firstUnresolved = expectDefined(unresolvedWithoutFallback[0], "unresolved without fallback entry at 0");
                if (!params.allowUnavailableProviders) {
                    failUnresolvedNoFallback(firstUnresolved, unresolvedWithoutFallback);
                }
                const unavailable = unresolvedWithoutFallback.flatMap((entry) => entry.ref && entry.refKey
                    ? [
                        {
                            providerId: entry.provider,
                            path: entry.path,
                            ref: entry.ref,
                            refKey: entry.refKey,
                            reason: entry.reason,
                            contractDigest: entry.contractDigest,
                            restoreResolvedValue: entry.restoreResolvedValue,
                        },
                    ]
                    : []);
                if (unavailable.length !== unresolvedWithoutFallback.length) {
                    failUnresolvedNoFallback(firstUnresolved, unresolvedWithoutFallback);
                }
                unavailableProviders.push(...unavailable);
            }
            if (selectedProvider) {
                const selectedProviderEntry = params.providers.find((entry) => entry.id === selectedProvider);
                const selectedDetails = selectedProviderEntry?.requiresCredential === false
                    ? `${params.scopePath} auto-detected keyless provider "${selectedProvider}".`
                    : `${params.scopePath} auto-detected provider "${selectedProvider}" from available credentials.`;
                const diagnostic = {
                    code: params.autoDetectSelectedCode,
                    message: selectedDetails,
                    path: `${params.scopePath}.provider`,
                };
                params.diagnostics.push(diagnostic);
                params.metadata.diagnostics.push(diagnostic);
            }
        }
        if (selectedProvider && unavailableProviders.length === 0) {
            params.metadata.selectedProvider = selectedProvider;
            params.metadata.selectedProviderKeySource = selectedResolution?.source;
            if (!params.configuredProvider) {
                params.metadata.providerSource = "auto-detect";
            }
            const provider = params.providers.find((entry) => entry.id === selectedProvider);
            if (provider && params.mergeRuntimeMetadata) {
                await params.mergeRuntimeMetadata({
                    provider,
                    metadata: params.metadata,
                    toolConfig: params.toolConfig,
                    selectedResolution,
                });
            }
        }
    }
    if (params.enabled && !params.configuredProvider && params.metadata.selectedProvider) {
        pushInactiveProviderCredentialWarnings({
            selection: params,
            skipProviderId: params.metadata.selectedProvider,
            details: `${params.scopePath} auto-detected provider is "${params.metadata.selectedProvider}".`,
        });
    }
    else if (params.toolConfig && !params.enabled) {
        pushInactiveProviderCredentialWarnings({
            selection: params,
            details: `${params.scopePath} is disabled.`,
        });
    }
    if (params.enabled && params.toolConfig && params.configuredProvider) {
        pushInactiveProviderCredentialWarnings({
            selection: params,
            skipProviderId: params.configuredProvider,
            details: `${params.scopePath}.provider is "${params.configuredProvider}".`,
        });
    }
    const selectedSecretOwner = selectedProvider &&
        selectedPath &&
        selectedResolution?.secretRef &&
        selectedResolution.secretRefKey
        ? {
            providerId: selectedProvider,
            path: selectedPath,
            ref: selectedResolution.secretRef,
            refKey: selectedResolution.secretRefKey,
            contractDigest: resolveProviderContractDigest(selectedProvider),
            ...(selectedResolution.value ? { resolvedValue: selectedResolution.value } : {}),
        }
        : undefined;
    return {
        secretOwners: selectedSecretOwner ? [selectedSecretOwner] : unavailableProviders,
        unavailableProviders,
    };
}
