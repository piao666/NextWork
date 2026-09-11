// ClawHub-backed plugin search command; queries installable plugin families and merges scores.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { theme } from "../../packages/terminal-core/src/theme.js";
import { formatErrorMessage } from "../infra/errors.js";
import { searchInstallablePluginPackages } from "../plugins/catalog-search.js";
import { defaultRuntime, writeRuntimeJson } from "../runtime.js";
import { formatCliCommand } from "./command-format.js";
import { ExpectedCliError } from "./failure-output.js";
function formatPackageSearchLine(entry) {
    const pkg = entry.package;
    const flags = [
        pkg.family,
        pkg.channel,
        pkg.isOfficial && pkg.channel !== "official" ? "official" : undefined,
        pkg.latestVersion ? `v${pkg.latestVersion}` : undefined,
    ].filter(Boolean);
    const summary = pkg.summary ? theme.muted(` — ${pkg.summary}`) : "";
    return `${pkg.name}  ${theme.muted(flags.join(" | "))}${summary}\n  ${theme.muted(`Install: ${formatCliCommand(`openclaw plugins install clawhub:${pkg.name}`)}`)}`;
}
/** Search ClawHub for installable plugins and write JSON or terminal output. */
export async function runPluginsSearchCommand(queryParts, opts = {}, runtime = defaultRuntime) {
    const query = normalizeOptionalString(Array.isArray(queryParts) ? queryParts.join(" ") : queryParts);
    if (!query) {
        const message = "Usage: openclaw plugins search <query>";
        throw new ExpectedCliError({ message, humanOutput: message, machineOutput: message });
    }
    try {
        const results = await searchInstallablePluginPackages({ query, limit: opts.limit });
        if (opts.json) {
            writeRuntimeJson(runtime, { results });
            return;
        }
        if (results.length === 0) {
            runtime.log("No ClawHub plugins found.");
            return;
        }
        runtime.log(`${theme.heading("ClawHub plugins")} ${theme.muted(`(${results.length})`)}`);
        runtime.log(results.map(formatPackageSearchLine).join("\n"));
    }
    catch (error) {
        if (opts.json) {
            throw error;
        }
        runtime.error(formatErrorMessage(error));
        runtime.exit(1);
    }
}
