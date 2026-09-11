import { isTruthyEnvValue } from "../infra/env.js";
/**
 * Keeps the recoverable source config separate from the SecretRef assignment
 * surface that is safe to resolve during crash-loop recovery.
 */
export function resolveGatewayStartupSecretProjection(params) {
    const sourceConfig = resolveGatewayStartupSourceConfig(params.config, params.env ?? process.env);
    if (params.reason !== "startup" ||
        params.channelAutostartSuppression == null ||
        !sourceConfig.channels) {
        return { sourceConfig };
    }
    return {
        sourceConfig,
        assignmentConfig: {
            ...sourceConfig,
            channels: undefined,
        },
    };
}
export function resolveGatewayStartupSourceConfig(config, env) {
    const skipChannels = isTruthyEnvValue(env.OPENCLAW_SKIP_CHANNELS) || isTruthyEnvValue(env.OPENCLAW_SKIP_PROVIDERS);
    if (!skipChannels || !config.channels) {
        return config;
    }
    return {
        ...config,
        channels: undefined,
    };
}
