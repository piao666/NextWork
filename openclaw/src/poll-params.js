import { expectDefined } from "@openclaw/normalization-core";
// Parses poll command parameters into validated polling options.
import { readSnakeCaseParamRaw } from "./param-key.js";
const SHARED_POLL_CREATION_PARAM_DEFS = {
    pollQuestion: { kind: "string" },
    pollOption: { kind: "stringArray" },
    pollDurationHours: { kind: "positiveInteger" },
    pollMulti: { kind: "boolean" },
};
export const POLL_CREATION_PARAM_DEFS = SHARED_POLL_CREATION_PARAM_DEFS;
export const SHARED_POLL_CREATION_PARAM_NAMES = Object.keys(SHARED_POLL_CREATION_PARAM_DEFS);
function readPollParamRaw(params, key) {
    return readSnakeCaseParamRaw(params, key);
}
// Among the shared poll params, only the content-bearing fields (pollQuestion,
// pollOption) signal poll intent on their own. The modifier fields
// (pollDurationHours, pollMulti) and channel-specific metadata
// (pollDurationSeconds, pollPublic, pollAnonymous) are also exposed on the
// shared `message` tool schema, so schema-padded plain sends may echo them.
// Only content fields count here; action="poll" validates modifiers later.
const CONTENT_BEARING_SHARED_POLL_PARAM_NAMES = ["pollQuestion", "pollOption"];
function hasContentBearingPollCreationParam(params) {
    for (const key of CONTENT_BEARING_SHARED_POLL_PARAM_NAMES) {
        const def = expectDefined(POLL_CREATION_PARAM_DEFS[key], "poll creation param defs entry at key");
        const value = readPollParamRaw(params, key);
        if (def.kind === "string" && typeof value === "string" && value.trim().length > 0) {
            return true;
        }
        if (def.kind === "stringArray") {
            if (Array.isArray(value) &&
                value.some((entry) => typeof entry === "string" && entry.trim())) {
                return true;
            }
            if (typeof value === "string" && value.trim().length > 0) {
                return true;
            }
        }
    }
    return false;
}
export function hasPollCreationParams(params) {
    return hasContentBearingPollCreationParam(params);
}
