import { createLazyImportLoader } from "../shared/lazy-promise.js";
import { describeProcessTool } from "./bash-tools.descriptions.js";
import { processSchema } from "./bash-tools.schemas.js";
import { PROCESS_TOOL_DISPLAY_SUMMARY } from "./tool-description-presets.js";
const bashToolsModuleLoader = createLazyImportLoader(() => import("./bash-tools.js"));
/** Build process lazily so tool discovery does not load the shell runtime. */
export function createLazyProcessTool(defaults) {
    let loadedTool;
    const loadTool = async () => {
        if (!loadedTool) {
            const { createProcessTool } = await bashToolsModuleLoader.load();
            loadedTool = createProcessTool(defaults);
        }
        return loadedTool;
    };
    return {
        name: "process",
        label: "process",
        displaySummary: PROCESS_TOOL_DISPLAY_SUMMARY,
        description: describeProcessTool({ hasCronTool: defaults?.hasCronTool === true }),
        parameters: processSchema,
        execute: async (toolCallId, params, signal, onUpdate) => (await loadTool()).execute(toolCallId, params, signal, onUpdate),
    };
}
