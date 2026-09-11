import { isDeepStrictEqual } from "node:util";
import { asDateTimestampMs } from "@openclaw/normalization-core/number-coercion";
import { isSafeToAdoptMainStoreOAuthIdentity } from "./oauth-shared.js";
export function shouldUseMainOwnerForLocalOAuthCredential(params) {
    if (params.local.type !== "oauth" || params.main?.type !== "oauth") {
        return false;
    }
    if (!isSafeToAdoptMainStoreOAuthIdentity(params.local, params.main)) {
        return false;
    }
    if (isDeepStrictEqual(params.local, params.main)) {
        return true;
    }
    const mainExpires = asDateTimestampMs(params.main.expires);
    if (mainExpires === undefined) {
        return false;
    }
    const localExpires = asDateTimestampMs(params.local.expires);
    return localExpires === undefined || mainExpires >= localExpires;
}
export function isInheritedMainOAuthCredentialFromStores(params) {
    if (params.persistedStores.isMainStore || params.credential.type !== "oauth") {
        return false;
    }
    if (params.persistedStores.localStore?.profiles[params.profileId]) {
        return false;
    }
    const mainCredential = params.persistedStores.mainStore?.profiles[params.profileId];
    return (mainCredential?.type === "oauth" &&
        (isDeepStrictEqual(mainCredential, params.credential) ||
            shouldUseMainOwnerForLocalOAuthCredential({
                local: params.credential,
                main: mainCredential,
            })));
}
