// Adapts declarative and imperative channel setup wizards to the command-facing interface.
import { buildChannelSetupWizardAdapterFromSetupWizard } from "../../channels/plugins/setup-wizard.js";
const setupWizardAdapters = new WeakMap();
function isChannelSetupWizardAdapter(setupWizard) {
    return Boolean(setupWizard &&
        typeof setupWizard === "object" &&
        "getStatus" in setupWizard &&
        typeof setupWizard.getStatus === "function" &&
        "configure" in setupWizard &&
        typeof setupWizard.configure === "function");
}
function isDeclarativeChannelSetupWizard(setupWizard) {
    return Boolean(setupWizard &&
        typeof setupWizard === "object" &&
        "status" in setupWizard &&
        "credentials" in setupWizard);
}
/** Resolve the setup wizard adapter exposed by one channel plugin, caching declarative adapters. */
export function resolveChannelSetupWizardAdapterForPlugin(plugin) {
    if (!plugin) {
        return undefined;
    }
    const { setupWizard } = plugin;
    if (isChannelSetupWizardAdapter(setupWizard)) {
        return setupWizard;
    }
    if (isDeclarativeChannelSetupWizard(setupWizard)) {
        const cached = setupWizardAdapters.get(plugin);
        if (cached) {
            return cached;
        }
        const adapter = buildChannelSetupWizardAdapterFromSetupWizard({
            plugin,
            wizard: setupWizard,
        });
        setupWizardAdapters.set(plugin, adapter);
        return adapter;
    }
    return undefined;
}
