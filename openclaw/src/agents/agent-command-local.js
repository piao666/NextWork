import { getRuntimeConfig } from "../config/io.js";
import { withLocalGatewayRequestScope } from "../gateway/local-request-context.js";
import { captureAgentRunLifecycleGeneration, withAgentRunLifecycleGeneration, } from "../infra/agent-events.js";
import { runWithAgentCommandRecoveryOwner } from "./agent-command-recovery-owner.js";
import { prepareAgentCommandExecution, } from "./command/prepare.js";
import { resolveAgentCommandDeps } from "./command/runtime-loaders.js";
import { createCronCreatorAuthorityCapability, runWithCronCreatorAuthorityCapability, } from "./cron-creator-authority-context.js";
import { withAgentPluginRegistry } from "./runtime-plugins.js";
import { measureAgentStartup } from "./startup-timing.js";
/** Runs a local command under one request, recovery, and plugin-registry generation. */
export async function runLocalAgentCommand(params) {
    const resolvedDeps = await measureAgentStartup("command-dependencies", () => resolveAgentCommandDeps(params.deps));
    const lifecycleGeneration = params.opts.lifecycleGeneration ?? captureAgentRunLifecycleGeneration(params.opts.runId ?? "");
    return await withAgentRunLifecycleGeneration(lifecycleGeneration, () => withLocalGatewayRequestScope({ deps: resolvedDeps, getRuntimeConfig }, async () => await runWithAgentCommandRecoveryOwner({
        lifecycleGeneration,
        mode: "reject_uncoordinated",
        opts: {
            ...params.opts,
            lifecycleGeneration,
            senderIsOwner: params.opts.senderIsOwner ?? true,
            allowModelOverride: params.opts.allowModelOverride ?? true,
        },
        prepare: async (preparedOpts) => await measureAgentStartup("command-prepare", () => prepareAgentCommandExecution(preparedOpts, params.runtime)),
        run: async (prepared) => {
            const capability = params.operatorAuthority && prepared.opts.senderIsOwner === true
                ? createCronCreatorAuthorityCapability(prepared.runId, { kind: "local" })
                : undefined;
            const admittedPrepared = capability
                ? {
                    ...prepared,
                    opts: { ...prepared.opts, cronCreatorAuthorityCapability: capability },
                }
                : prepared;
            const run = () => withAgentPluginRegistry({
                config: admittedPrepared.cfg,
                workspaceDir: admittedPrepared.workspaceDir,
                run: () => params.run(admittedPrepared, resolvedDeps),
            });
            return capability
                ? await runWithCronCreatorAuthorityCapability(capability, run, admittedPrepared.opts.abortSignal)
                : await run();
        },
    })));
}
