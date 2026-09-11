// Shared warning text builders for channels that rely on implicit default
// accounts. Keep paths centralized so doctor/setup messages stay consistent.
function formatChannelDefaultAccountPath(channelKey) {
    return `channels.${channelKey}.defaultAccount`;
}
export function formatChannelAccountsDefaultPath(channelKey) {
    return `channels.${channelKey}.accounts.default`;
}
export function formatSetExplicitDefaultInstruction(channelKey) {
    return `Set ${formatChannelDefaultAccountPath(channelKey)} or add ${formatChannelAccountsDefaultPath(channelKey)}`;
}
// Variant used when a channel already has configured accounts and should point
// the operator at one of them instead of suggesting a generic default.
export function formatSetExplicitDefaultToConfiguredInstruction(params) {
    return `Set ${formatChannelDefaultAccountPath(params.channelKey)} to one of these accounts, or add ${formatChannelAccountsDefaultPath(params.channelKey)}`;
}
