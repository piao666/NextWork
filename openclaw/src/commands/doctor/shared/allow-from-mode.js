import { getDoctorChannelCapabilities } from "../channel-capabilities.js";
/** Return the allowFrom interpretation mode advertised by a channel's doctor metadata. */
export function resolveAllowFromMode(channelName) {
    return getDoctorChannelCapabilities(channelName).dmAllowFromMode;
}
