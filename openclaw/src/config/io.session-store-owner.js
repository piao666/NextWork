import { isDeepStrictEqual } from "node:util";
import { isRecord } from "../utils.js";
import { getConfigValueAtPath, unsetConfigValueAtPath } from "./config-paths.js";
import { isSameFixedSessionStoreConfig } from "./sessions/session-store-config.js";
const SESSION_STORE_OWNER_PATH = ["agents", "defaults", "sessionStore", "agentId"];
const SESSION_STORE_CONFIG_PATH = SESSION_STORE_OWNER_PATH.slice(0, -1);
export function prepareSessionStoreOwnershipForWrite(params) {
    const sameFixedSessionStore = isSameFixedSessionStoreConfig(params.currentStore, params.targetConfig.session?.store, params.env);
    const previousOwner = params.currentConfig.agents?.defaults?.sessionStore?.agentId;
    const explicitSessionStore = getConfigValueAtPath((params.explicitSetValueSource ?? params.targetConfig), SESSION_STORE_CONFIG_PATH);
    const suppliesDestinationOwner = Boolean(isRecord(explicitSessionStore) &&
        typeof explicitSessionStore.agentId === "string" &&
        params.explicitSetPaths?.some((entry) => isDeepStrictEqual(entry, SESSION_STORE_CONFIG_PATH) ||
            isDeepStrictEqual(entry, SESSION_STORE_OWNER_PATH)));
    // A compatibility owner belongs to one physical fixed store. Copied runtime config must not
    // carry it to another store; only an owner-specific authored path establishes the new owner.
    if (sameFixedSessionStore || !previousOwner || suppliesDestinationOwner) {
        return { config: params.targetConfig, sameFixedSessionStore };
    }
    const agents = structuredClone(params.targetConfig.agents ?? {});
    unsetConfigValueAtPath(agents, SESSION_STORE_OWNER_PATH.slice(1));
    return { config: { ...params.targetConfig, agents }, sameFixedSessionStore };
}
