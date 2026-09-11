import { createConfigScopedPromiseLoader } from "../plugins/plugin-cache-primitives.js";
import { resolvePluginWebContentExtractors } from "../plugins/web-content-extractors.runtime.js";
// Runtime loader for plugin-provided readable-content extractors. The loader is
// config-scoped so plugin registry results can be reused within a config view.
const webContentExtractorLoader = createConfigScopedPromiseLoader((config) => resolvePluginWebContentExtractors(config ? { config } : undefined));
/** Runs configured content extractors until one returns readable text. */
export async function extractReadableContent(params) {
    let extractors;
    try {
        extractors = await webContentExtractorLoader.load(params.config);
    }
    catch {
        return null;
    }
    for (const extractor of extractors) {
        let result;
        try {
            result = await extractor.extract({
                html: params.html,
                url: params.url,
                extractMode: params.extractMode,
            });
        }
        catch {
            // Extraction is best-effort across plugins; one broken extractor should
            // not prevent later extractors from handling the page.
            continue;
        }
        if (result?.text) {
            return {
                ...result,
                extractor: extractor.id,
            };
        }
    }
    return null;
}
