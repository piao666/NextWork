import { mergeProcessEnv } from "./process-env.js";
export const POST_CORE_UPDATE_ENV = "OPENCLAW_UPDATE_POST_CORE";
export const POST_CORE_UPDATE_REQUESTED_CHANNEL_ENV = "OPENCLAW_UPDATE_POST_CORE_REQUESTED_CHANNEL";
export const POST_CORE_UPDATE_SOURCE_CONFIG_PATH_ENV = "OPENCLAW_UPDATE_POST_CORE_SOURCE_CONFIG_PATH";
export function buildPostCoreHandoffEnv(params) {
    return mergeProcessEnv([
        params.baseEnv,
        {
            OPENCLAW_COMPATIBILITY_HOST_VERSION: params.compatHostVersion || undefined,
            [POST_CORE_UPDATE_REQUESTED_CHANNEL_ENV]: params.requestedChannel || undefined,
            [POST_CORE_UPDATE_SOURCE_CONFIG_PATH_ENV]: params.sourceConfigPath || undefined,
        },
    ]);
}
