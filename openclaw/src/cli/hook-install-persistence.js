// CLI persistence for hook-pack installs.
import { replaceConfigFile } from "../config/config.js";
import { recordHookInstall } from "../hooks/installs.js";
import { defaultRuntime } from "../runtime.js";
import { enableInternalHookEntries, logHookPackRestartHint } from "./plugins-command-helpers.js";
export async function persistHookPackInstall(params) {
    const runtime = params.runtime ?? defaultRuntime;
    let next = enableInternalHookEntries(params.snapshot.config, params.hooks);
    next = recordHookInstall(next, {
        hookId: params.hookPackId,
        hooks: params.hooks,
        ...params.install,
    });
    await replaceConfigFile({
        nextConfig: next,
        baseHash: params.snapshot.baseHash,
        writeOptions: params.snapshot.writeOptions,
    });
    runtime.log(params.successMessage ?? `Installed hook pack: ${params.hookPackId}`);
    logHookPackRestartHint(runtime);
    return next;
}
