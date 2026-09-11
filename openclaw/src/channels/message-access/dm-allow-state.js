/** Merges configured and persisted allowFrom entries for channel security audit. */
import { normalizeStringEntries } from "@openclaw/normalization-core/string-normalization";
import { readChannelIngressStoreAllowFromForDmPolicy } from "./store-allow-from.js";
export async function resolveDmAllowAuditState(params) {
    const configAllowFrom = normalizeStringEntries(Array.isArray(params.allowFrom) ? params.allowFrom : undefined);
    const hasWildcard = configAllowFrom.includes("*");
    const storeAllowFrom = await readChannelIngressStoreAllowFromForDmPolicy({
        provider: params.provider,
        accountId: params.accountId,
        dmPolicy: params.dmPolicy,
        readStore: params.readStore,
    });
    const normalizeEntry = params.normalizeEntry ?? ((value) => value);
    const normalizedCfg = normalizeStringEntries(configAllowFrom.filter((value) => value !== "*").map((value) => normalizeEntry(value)));
    const normalizedStore = normalizeStringEntries(storeAllowFrom.map((value) => normalizeEntry(value)));
    const admittedPrincipals = Array.from(new Set([...normalizedCfg, ...normalizedStore]));
    return {
        hasWildcard,
        admittedPrincipals,
    };
}
