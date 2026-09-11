// Gateway-owned Control UI root lifecycle and background asset preparation.
import fs from "node:fs";
import path from "node:path";
import { ensureControlUiAssetsBuilt, isPackageProvenControlUiRootSync, isControlUiStartupAssetsReady, resolveControlUiRootOverrideSync, resolveControlUiRootSync, } from "../infra/control-ui-assets.js";
import { createControlUiAssetRetention } from "./control-ui-asset-retention.js";
function resolveAutoRoot() {
    return resolveControlUiRootSync({
        moduleUrl: import.meta.url,
        argv1: process.argv[1],
        cwd: process.cwd(),
    });
}
function createResolvedRootState(root, configured = false) {
    const bundled = !configured &&
        isPackageProvenControlUiRootSync(root, {
            moduleUrl: import.meta.url,
            argv1: process.argv[1],
            cwd: process.cwd(),
        });
    return bundled
        ? {
            kind: "bundled",
            path: root,
            realPath: fs.realpathSync(root),
            retainedAssets: createControlUiAssetRetention(root),
        }
        : {
            kind: "resolved",
            path: root,
            realPath: fs.realpathSync(root),
        };
}
function prepareResolvedRootState(params) {
    try {
        return createResolvedRootState(params.root, params.configured);
    }
    catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        const message = `Control UI assets are unavailable at ${params.root}: ${detail}`;
        params.log.warn(`gateway: ${message}`);
        return params.configured
            ? { kind: "invalid", path: path.resolve(params.root) }
            : { kind: "failed" };
    }
}
/** Prepare the stable root reference shared by every HTTP listener. */
export function createGatewayControlUiRootLifecycle(params) {
    let state;
    if (params.controlUiRootOverride) {
        const resolvedOverride = resolveControlUiRootOverrideSync(params.controlUiRootOverride);
        const resolvedOverridePath = path.resolve(params.controlUiRootOverride);
        if (!resolvedOverride) {
            params.log.warn(`gateway: controlUi.root not found at ${resolvedOverridePath}`);
            state = { kind: "invalid", path: resolvedOverridePath };
        }
        else {
            state = prepareResolvedRootState({
                root: resolvedOverride,
                configured: true,
                log: params.log,
            });
        }
    }
    else if (params.controlUiEnabled) {
        const resolvedRoot = resolveAutoRoot();
        state =
            resolvedRoot && isControlUiStartupAssetsReady(resolvedRoot)
                ? prepareResolvedRootState({ root: resolvedRoot, log: params.log })
                : { kind: "preparing" };
    }
    let buildPromise;
    let retentionPromise;
    const prepareRetention = (isStopped, signal) => {
        if (state?.kind !== "bundled" || !state.retainedAssets) {
            return Promise.resolve();
        }
        retentionPromise ??= state.retainedAssets
            .prepare({ isCancelled: isStopped, signal })
            .catch((error) => {
            if (isStopped() || signal.aborted) {
                return;
            }
            const detail = error instanceof Error ? error.message : String(error);
            params.log.warn(`gateway: Control UI asset retention failed: ${detail}`);
        });
        return retentionPromise;
    };
    const start = (isStopped, signal) => {
        if (isStopped() || signal.aborted) {
            return Promise.resolve();
        }
        if (state?.kind !== "preparing") {
            return prepareRetention(isStopped, signal);
        }
        const preparingState = state;
        buildPromise ??= (async () => {
            try {
                const result = await ensureControlUiAssetsBuilt(params.gatewayRuntime, { signal });
                if (isStopped() || signal.aborted) {
                    return;
                }
                if (!result.ok) {
                    const message = result.message ?? "Control UI assets could not be built.";
                    Object.assign(preparingState, { kind: "failed" });
                    params.log.warn(`gateway: ${message}`);
                    return;
                }
                const resolvedRoot = resolveAutoRoot();
                if (!resolvedRoot || !isControlUiStartupAssetsReady(resolvedRoot)) {
                    const message = resolvedRoot
                        ? `Control UI assets at ${resolvedRoot} remain incomplete. Run \`openclaw doctor --fix\` or reinstall OpenClaw.`
                        : "Control UI build completed, but its assets are still unavailable. Run `pnpm ui:build`.";
                    Object.assign(preparingState, { kind: "failed" });
                    params.log.warn(`gateway: ${message}`);
                    return;
                }
                // Listeners retain this object from before bind; replacing it would strand
                // their routes in the preparing state after a successful background build.
                Object.assign(preparingState, createResolvedRootState(resolvedRoot));
                await prepareRetention(isStopped, signal);
            }
            catch (error) {
                if (isStopped() || signal.aborted) {
                    return;
                }
                const detail = error instanceof Error ? error.message : String(error);
                const message = `Control UI assets build failed: ${detail}`;
                Object.assign(preparingState, { kind: "failed" });
                params.log.warn(`gateway: ${message}`);
            }
        })();
        return buildPromise;
    };
    return {
        state,
        start,
        stop: async () => {
            await Promise.all([buildPromise, retentionPromise]);
        },
    };
}
