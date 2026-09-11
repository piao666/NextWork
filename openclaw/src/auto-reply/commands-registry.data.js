/** Built-in and channel-derived command registry data for auto-reply commands. */
import { listLoadedChannelPlugins } from "../channels/plugins/registry-loaded.js";
import { getActivePluginChannelRegistryVersionFromState } from "../plugins/runtime-channel-state.js";
import { assertCommandRegistry, buildBuiltinChatCommands, defineChatCommand, } from "./commands-registry.shared.js";
import { listThinkingLevels } from "./thinking.js";
function supportsNativeCommands(plugin) {
    return plugin.capabilities?.nativeCommands === true;
}
function defineDockCommand(plugin) {
    return defineChatCommand({
        key: `dock:${plugin.id}`,
        nativeName: `dock_${plugin.id}`,
        description: `Switch to ${plugin.id} for replies.`,
        textAliases: [`/dock-${plugin.id}`, `/dock_${plugin.id}`],
        category: "docks",
    });
}
let cachedCommands = null;
let cachedRegistryVersion = -1;
function buildChatCommands() {
    const commands = [
        ...buildBuiltinChatCommands({ listThinkingLevels }),
        ...listLoadedChannelPlugins()
            .filter(supportsNativeCommands)
            .map((plugin) => defineDockCommand(plugin)),
    ];
    assertCommandRegistry(commands);
    return commands;
}
/** Returns the current command registry, including dynamic dock commands for native surfaces. */
export function getChatCommands() {
    const registryVersion = getActivePluginChannelRegistryVersionFromState();
    if (cachedCommands && registryVersion === cachedRegistryVersion) {
        return cachedCommands;
    }
    const commands = buildChatCommands();
    cachedCommands = commands;
    cachedRegistryVersion = registryVersion;
    return commands;
}
