import type { OpenClawConfig } from "../config/types.openclaw.js";
import { isTruthyEnvValue } from "../infra/env.js";
import type { ChannelAutostartSuppression } from "./server-channels.js";

type GatewaySecretsActivationReason = "startup" | "reload" | "restart-check";

/**
 * Resolves the startup config projection.
 *
 * Crash-loop suppression is a channel *autostart* control only: the channel
 * manager owns it via `setAutostartSuppression`, and recovery re-runs autostart
 * from the same manager. It must never be expressed by removing `channels` from
 * the config surface, because that projected config becomes the process-wide
 * runtime snapshot. Stripping `channels` there does not merely skip secret
 * resolution: every downstream consumer (cron delivery, health monitor, channel
 * status) then observes a config with no channels at all and silently fails
 * with `clientId is required` for the whole suppression window.
 *
 * Secret-resolution safety during recovery is already covered by
 * `allowUnavailableSecretOwners`, which degrades unresolvable owners instead of
 * failing startup. So this projection stays the identity here, matching the
 * `reload` / `restart-check` reasons.
 */
export function resolveGatewayStartupSecretProjection(params: {
  config: OpenClawConfig;
  reason: GatewaySecretsActivationReason;
  channelAutostartSuppression?: ChannelAutostartSuppression | null;
  env?: NodeJS.ProcessEnv;
}): { sourceConfig: OpenClawConfig; assignmentConfig?: OpenClawConfig } {
  const sourceConfig = resolveGatewayStartupSourceConfig(params.config, params.env ?? process.env);
  return { sourceConfig };
}

export function resolveGatewayStartupSourceConfig(
  config: OpenClawConfig,
  env: NodeJS.ProcessEnv,
): OpenClawConfig {
  const skipChannels =
    isTruthyEnvValue(env.OPENCLAW_SKIP_CHANNELS) || isTruthyEnvValue(env.OPENCLAW_SKIP_PROVIDERS);
  if (!skipChannels || !config.channels) {
    return config;
  }
  return {
    ...config,
    channels: undefined,
  };
}
