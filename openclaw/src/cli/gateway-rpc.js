import { createLazyImportLoader } from "../shared/lazy-promise.js";
import { inheritOptionFromParent } from "./command-options.js";
import { resolveGatewayLocalPortOverride } from "./gateway-port-option.js";
const gatewayRpcRuntimeLoader = createLazyImportLoader(() => import("./gateway-rpc.runtime.js"));
async function loadGatewayRpcRuntime() {
    // Keep gateway transport/runtime imports out of help and shell completion startup.
    return gatewayRpcRuntimeLoader.load();
}
export function addGatewayClientOptions(cmd, defaults) {
    return cmd
        .option("--url <url>", "Gateway WebSocket URL (defaults to gateway.remote.url when configured)")
        .option("--port <port>", "Local Gateway port")
        .option("--token <token>", "Gateway token (if required)")
        .option("--password <password>", "Gateway password (if required)")
        .option("--timeout <ms>", "Timeout in ms", String(defaults?.timeoutMs ?? 30000))
        .option("--expect-final", "Wait for final response (agent)", false);
}
export function resolveGatewayRpcOptions(opts, command) {
    return {
        ...opts,
        token: opts.token ?? inheritOptionFromParent(command, "token"),
        password: opts.password ?? inheritOptionFromParent(command, "password"),
    };
}
export function resolveGatewayRpcOptionsWithLocalPort(opts, command) {
    // Leaf defaults must not hide an explicit port supplied before the subcommand.
    const port = command?.getOptionValueSource("port") === "default" ? undefined : opts.port;
    const rpcOpts = {
        ...resolveGatewayRpcOptions(opts, command),
        port: port ?? inheritOptionFromParent(command, "port"),
    };
    return {
        ...rpcOpts,
        localPortOverride: resolveGatewayLocalPortOverride(rpcOpts),
    };
}
export async function callGatewayFromCli(method, opts, params, extra) {
    return await callGatewayFromCliWithTransport(method, opts, params, extra);
}
/** Resolve whether CLI Gateway options select the implicit local Gateway. */
export async function isImplicitLocalGatewayTargetFromCli(opts) {
    const runtime = await loadGatewayRpcRuntime();
    return await runtime.isImplicitLocalGatewayTargetFromCliRuntime(opts);
}
/** Local fallback is safe only for unavailable or explicitly supported older local Gateways. */
export async function canFallbackToImplicitLocalGateway(params) {
    const gateway = await import("../gateway/call.js");
    const { isGatewayRpcUnavailableError } = await import("../gateway/transport-error.js");
    const { config, error, legacyMethod, legacyAgentId } = params;
    const isLegacyError = legacyMethod !== undefined &&
        gateway.isGatewayClientRequestError(error) &&
        error.gatewayCode === "INVALID_REQUEST" &&
        (error.message === `unknown method: ${legacyMethod}` ||
            (legacyAgentId === true &&
                (error.message === `invalid ${legacyMethod} params: unexpected property agentId` ||
                    error.message ===
                        `invalid ${legacyMethod} params: at root: unexpected property 'agentId'`)));
    return ((gateway.isGatewayCredentialsRequiredError(error) ||
        isGatewayRpcUnavailableError(error) ||
        isLegacyError) &&
        (await gateway.isImplicitLocalGatewayTarget({ config })));
}
/** Internal CLI facade for callers that need transport or auth policy overrides. */
export async function callGatewayFromCliWithTransport(method, opts, params, extra) {
    const runtime = await loadGatewayRpcRuntime();
    return await runtime.callGatewayFromCliRuntime(method, opts, params, extra);
}
