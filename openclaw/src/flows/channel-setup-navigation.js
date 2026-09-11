import { ensureChannelSetupPluginInstalled } from "../commands/channel-setup/plugin-install.js";
import { runWizardWithPromptNavigationScope } from "../wizard/navigation-prompter.js";
export async function runScopedChannelStep(params) {
    return await runWizardWithPromptNavigationScope(params.prompter, async (scopedPrompter) => params.runner(scopedPrompter, {
        ...params.options,
        beforePersistentEffect: async () => {
            params.onPersistentEffect?.();
            scopedPrompter.disableBackNavigation?.();
            await params.options?.beforePersistentEffect?.();
        },
    }));
}
export async function ensureChannelSetupPluginInstalledWithNavigation(params) {
    let persistentEffectStarted = false;
    const outcome = await runScopedChannelStep({
        prompter: params.prompter,
        options: params.options,
        runner: async (scopedPrompter, scopedOptions) => await ensureChannelSetupPluginInstalled({
            ...params.install,
            prompter: scopedPrompter,
            beforePersistentEffect: scopedOptions.beforePersistentEffect,
        }),
        onPersistentEffect: () => {
            persistentEffectStarted = true;
        },
    });
    return { ...outcome, persistentEffectStarted };
}
