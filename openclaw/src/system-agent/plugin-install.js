import { applyPersistentOperation, createNoExitRuntime, } from "./operations-execution-helpers.js";
import { validateSystemAgentPluginInstallSpec } from "./plugin-install-spec.js";
export async function executePluginInstall(operation, runtime, opts) {
    // Reject an untrusted plugin source before proposing or installing it, not
    // only on the approved apply — a formatted "plan" must never surface an
    // arbitrary npm/url/file spec that bypassed the ClawHub trust boundary.
    const validationError = validateSystemAgentPluginInstallSpec(operation.spec);
    if (validationError) {
        throw new Error(validationError);
    }
    const result = await applyPersistentOperation({
        auditOperation: "plugin.install",
        operation,
        runtime,
        opts,
        run: async (ctx) => {
            await ctx.commit(async () => {
                const { runPluginInstallCommand } = await import("../cli/plugins-install-command.js");
                await runPluginInstallCommand({
                    raw: operation.spec,
                    opts: {},
                    runtime: createNoExitRuntime(ctx.runtime),
                    allowInstallPolicyWarningPrompt: false,
                });
            });
            return { summary: `Installed plugin ${operation.spec}`, details: { spec: operation.spec } };
        },
    });
    if (result.applied) {
        runtime.log("Restart the Gateway to apply installed plugin changes.");
    }
    return result;
}
