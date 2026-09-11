import { normalizeControlUiBasePath } from "./control-ui-shared.js";
/** Root files emitted by the Control UI build and served under any configured mount. */
export const CONTROL_UI_ROOT_PUBLIC_ASSETS = [
    "apple-touch-icon.png",
    "favicon-32.png",
    "favicon.ico",
    "favicon.svg",
    "manifest.webmanifest",
    "sw.js",
];
export function isControlUiRootPublicAsset(value) {
    return CONTROL_UI_ROOT_PUBLIC_ASSETS.some((asset) => asset === value);
}
export function buildControlUiRootAssetPath(basePath, asset) {
    return `${normalizeControlUiBasePath(basePath)}/${asset}`;
}
