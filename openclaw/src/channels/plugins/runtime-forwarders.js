/**
 * Runtime adapter forwarders.
 *
 * Creates directory and outbound adapters whose methods delegate to lazily resolved runtimes.
 */
import { PlatformMessageNotDispatchedError } from "../../infra/outbound/deliver-types.js";
async function resolveForwardedMethod(params) {
    try {
        const runtime = await params.getRuntime();
        const method = params.resolve(runtime);
        if (method) {
            return method;
        }
        // Fail at call time instead of registration time so optional runtime methods
        // can stay absent until the caller actually invokes that capability.
        throw new Error(params.unavailableMessage ?? "Runtime method is unavailable");
    }
    catch (error) {
        if (!params.notDispatched || error instanceof PlatformMessageNotDispatchedError) {
            throw error;
        }
        const message = params.unavailableMessage ??
            (error instanceof Error && error.message.trim()
                ? error.message
                : "Runtime method is unavailable");
        throw new PlatformMessageNotDispatchedError(message, { cause: error });
    }
}
/**
 * Creates a directory adapter whose methods forward to a lazily resolved runtime.
 */
export function createRuntimeDirectoryLiveAdapter(params) {
    const adapter = {};
    if (params.self) {
        adapter.self = async (ctx) => await (await resolveForwardedMethod({
            getRuntime: params.getRuntime,
            resolve: params.self,
        }))(ctx);
    }
    if (params.listPeersLive) {
        adapter.listPeersLive = async (ctx) => await (await resolveForwardedMethod({
            getRuntime: params.getRuntime,
            resolve: params.listPeersLive,
        }))(ctx);
    }
    if (params.listGroupsLive) {
        adapter.listGroupsLive = async (ctx) => await (await resolveForwardedMethod({
            getRuntime: params.getRuntime,
            resolve: params.listGroupsLive,
        }))(ctx);
    }
    if (params.listGroupMembers) {
        adapter.listGroupMembers = async (ctx) => await (await resolveForwardedMethod({
            getRuntime: params.getRuntime,
            resolve: params.listGroupMembers,
        }))(ctx);
    }
    return adapter;
}
/**
 * Creates outbound delegates whose methods forward to a lazily resolved runtime.
 */
export function createRuntimeOutboundDelegates(params) {
    return {
        renderPresentation: params.renderPresentation
            ? async (ctx) => await (await resolveForwardedMethod({
                getRuntime: params.getRuntime,
                resolve: params.renderPresentation.resolve,
                unavailableMessage: params.renderPresentation.unavailableMessage,
            }))(ctx)
            : undefined,
        sendPayload: params.sendPayload
            ? async (ctx) => await (await resolveForwardedMethod({
                getRuntime: params.getRuntime,
                notDispatched: true,
                resolve: params.sendPayload.resolve,
                unavailableMessage: params.sendPayload.unavailableMessage,
            }))(ctx)
            : undefined,
        sendText: params.sendText
            ? async (ctx) => await (await resolveForwardedMethod({
                getRuntime: params.getRuntime,
                notDispatched: true,
                resolve: params.sendText.resolve,
                unavailableMessage: params.sendText.unavailableMessage,
            }))(ctx)
            : undefined,
        sendMedia: params.sendMedia
            ? async (ctx) => await (await resolveForwardedMethod({
                getRuntime: params.getRuntime,
                notDispatched: true,
                resolve: params.sendMedia.resolve,
                unavailableMessage: params.sendMedia.unavailableMessage,
            }))(ctx)
            : undefined,
        sendPoll: params.sendPoll
            ? async (ctx) => await (await resolveForwardedMethod({
                getRuntime: params.getRuntime,
                notDispatched: true,
                resolve: params.sendPoll.resolve,
                unavailableMessage: params.sendPoll.unavailableMessage,
            }))(ctx)
            : undefined,
    };
}
