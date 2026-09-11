/**
 * Guarded fetch wrappers for web tools.
 *
 * Applies SSRF policy, timeout normalization, and trusted/self-hosted endpoint modes.
 */
import { finiteSecondsToTimerSafeMilliseconds } from "@openclaw/normalization-core/number-coercion";
import { fetchWithSsrFGuard, withStrictGuardedFetchMode, withTrustedEnvProxyGuardedFetchMode, } from "../../infra/net/fetch-guard.js";
import { ssrfPolicyFromHttpBaseUrlFakeIpHostnameAllowlist, } from "../../infra/net/ssrf.js";
import { readPositiveIntegerParam } from "./common.js";
const WEB_TOOLS_SELF_HOSTED_NETWORK_SSRF_POLICY = {
    dangerouslyAllowPrivateNetwork: true,
    allowRfc2544BenchmarkRange: true,
    allowIpv6UniqueLocalRange: true,
};
function resolveTimeoutMs(params) {
    const timeoutMs = readPositiveIntegerParam(params, "timeoutMs");
    if (timeoutMs !== undefined) {
        return timeoutMs;
    }
    const timeoutSeconds = readPositiveIntegerParam(params, "timeoutSeconds");
    if (timeoutSeconds !== undefined) {
        return finiteSecondsToTimerSafeMilliseconds(timeoutSeconds, { floorSeconds: true });
    }
    return undefined;
}
/** Runs a guarded fetch with strict or trusted-env-proxy web tool policy. */
export async function fetchWithWebToolsNetworkGuard(params) {
    const { timeoutSeconds, useEnvProxy, ...rest } = params;
    const resolved = {
        ...rest,
        timeoutMs: resolveTimeoutMs({ timeoutMs: rest.timeoutMs, timeoutSeconds }),
    };
    return fetchWithSsrFGuard(useEnvProxy
        ? withTrustedEnvProxyGuardedFetchMode(resolved)
        : withStrictGuardedFetchMode(resolved));
}
async function withWebToolsNetworkGuard(params, run) {
    const { response, finalUrl, release } = await fetchWithWebToolsNetworkGuard(params);
    try {
        return await run({ response, finalUrl });
    }
    finally {
        await release();
    }
}
/** Runs a fetch for trusted endpoints, allowing env proxy with pinned-host policy. */
export async function withTrustedWebToolsEndpoint(params, run) {
    const trustedPolicy = ssrfPolicyFromHttpBaseUrlFakeIpHostnameAllowlist(params.url) ?? {};
    return await withWebToolsNetworkGuard({
        ...params,
        policy: trustedPolicy,
        useEnvProxy: true,
    }, run);
}
/** Runs a fetch for configured self-hosted endpoints with private-network access allowed. */
export async function withSelfHostedWebToolsEndpoint(params, run) {
    return await withWebToolsNetworkGuard({
        ...params,
        policy: WEB_TOOLS_SELF_HOSTED_NETWORK_SSRF_POLICY,
        useEnvProxy: true,
    }, run);
}
/** Runs a fetch under strict SSRF protection without env proxy trust. */
export async function withStrictWebToolsEndpoint(params, run) {
    return await withWebToolsNetworkGuard(params, run);
}
