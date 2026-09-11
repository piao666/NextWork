/**
 * Anthropic Vertex stream facade.
 * Keeps Vertex-specific provider implementation in the bundled provider plugin
 * while core imports a small stable factory.
 */
import { loadBundledPluginPublicSurfaceModuleSync } from "../plugin-sdk/facade-runtime.js";
function loadAnthropicVertexStreamFacade() {
    return loadBundledPluginPublicSurfaceModuleSync({
        dirName: "anthropic-vertex",
        artifactBasename: "api.js",
    });
}
/** Creates an Anthropic Vertex stream function through the bundled provider facade. */
export function createAnthropicVertexStreamFnForModel(model, env = process.env) {
    return loadAnthropicVertexStreamFacade().createAnthropicVertexStreamFnForModel(model, env);
}
