// Small channel config mutators used by guided and non-interactive channel add flows.
import { getChannelPlugin } from "../../channels/plugins/index.js";
import { resolveChannelSetupExecutionAdapter } from "../../channels/plugins/setup-contract.js";
import { normalizeAccountId } from "../../routing/session-key.js";
/** Apply a display name to a channel account when the plugin supports account naming. */
export function applyAccountName(params) {
    const accountId = normalizeAccountId(params.accountId);
    const plugin = params.plugin ?? getChannelPlugin(params.channel);
    const apply = plugin ? resolveChannelSetupExecutionAdapter(plugin)?.applyAccountName : undefined;
    return apply ? apply({ cfg: params.cfg, accountId, name: params.name }) : params.cfg;
}
