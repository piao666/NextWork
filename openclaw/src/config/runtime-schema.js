import { collectChannelSchemaMetadataCore, collectPluginSchemaMetadataCore, } from "./channel-config-metadata.js";
import { getRuntimeConfig, readConfigFileSnapshot } from "./config.js";
import { resolveConfigWidePluginManifestRegistry } from "./io.plugin-metadata.js";
import { buildConfigSchemaCore } from "./schema.js";
// Runtime schemas include currently loaded plugin/channel metadata for accurate UI fields.
function loadManifestRegistry(config, env) {
    return resolveConfigWidePluginManifestRegistry({
        config,
        env: env ?? process.env,
    });
}
/** Builds one config schema from an exact manifest registry. */
export function buildRuntimeConfigSchemaFromRegistry(registry) {
    return buildConfigSchemaCore({
        plugins: collectPluginSchemaMetadataCore(registry),
        channels: collectChannelSchemaMetadataCore(registry),
    });
}
/** Builds the config schema from the active runtime config and plugin metadata. */
export function loadGatewayRuntimeConfigSchema() {
    const config = getRuntimeConfig();
    const registry = loadManifestRegistry(config);
    return buildRuntimeConfigSchemaFromRegistry(registry);
}
export async function readBestEffortRuntimeConfigSchema() {
    const snapshot = await readConfigFileSnapshot({ observe: false });
    const config = snapshot.valid
        ? snapshot.config
        : { agents: { list: [{ id: "main" }] }, plugins: { enabled: true } };
    const registry = loadManifestRegistry(config);
    return buildConfigSchemaCore({
        plugins: snapshot.valid ? collectPluginSchemaMetadataCore(registry) : [],
        channels: collectChannelSchemaMetadataCore(registry),
    });
}
