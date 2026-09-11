const DEFAULT_VISIBILITY = {
    showOk: false, // Silent by default
    showAlerts: true, // Show content messages
    useIndicator: true, // Emit indicator events
};
/** Resolves heartbeat visibility for a channel, applying account > channel > defaults precedence. */
export function resolveHeartbeatVisibility(params) {
    const { cfg, channel, accountId } = params;
    // Webchat has no channel/account config branch, so only shared channel defaults apply.
    if (channel === "webchat") {
        const channelDefaults = cfg.channels?.defaults?.heartbeatVisibility;
        return {
            showOk: channelDefaults?.showOk ?? DEFAULT_VISIBILITY.showOk,
            showAlerts: channelDefaults?.showAlerts ?? DEFAULT_VISIBILITY.showAlerts,
            useIndicator: channelDefaults?.useIndicator ?? DEFAULT_VISIBILITY.useIndicator,
        };
    }
    // Layer 1: Global channel defaults
    const channelDefaults = cfg.channels?.defaults?.heartbeatVisibility;
    // Layer 2: Per-channel config (at channel root level)
    const channelCfg = cfg.channels?.[channel];
    const perChannel = channelCfg?.heartbeatVisibility;
    // Layer 3: Per-account config (most specific)
    const accountCfg = accountId ? channelCfg?.accounts?.[accountId] : undefined;
    const perAccount = accountCfg?.heartbeatVisibility;
    return {
        showOk: perAccount?.showOk ??
            perChannel?.showOk ??
            channelDefaults?.showOk ??
            DEFAULT_VISIBILITY.showOk,
        showAlerts: perAccount?.showAlerts ??
            perChannel?.showAlerts ??
            channelDefaults?.showAlerts ??
            DEFAULT_VISIBILITY.showAlerts,
        useIndicator: perAccount?.useIndicator ??
            perChannel?.useIndicator ??
            channelDefaults?.useIndicator ??
            DEFAULT_VISIBILITY.useIndicator,
    };
}
