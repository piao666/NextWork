// Gateway RPC handlers for voice wake routing configuration.
import { loadVoiceWakeRoutingConfig } from "../../infra/voicewake-routing.js";
/** Gateway request handlers for reading voice wake routing. */
export const voicewakeRoutingHandlers = {
    "voicewake.routing.get": async ({ respond }) => {
        respond(true, { config: await loadVoiceWakeRoutingConfig() });
    },
};
