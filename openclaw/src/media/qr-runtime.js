import { createLazyImportLoader } from "../shared/lazy-promise.js";
const qrCodeRuntimeLoader = createLazyImportLoader(() => import("qrcode").then((mod) => mod.default ?? mod));
/** Loads the qrcode package lazily so QR support does not affect media startup paths. */
export async function loadQrCodeRuntime() {
    return await qrCodeRuntimeLoader.load();
}
