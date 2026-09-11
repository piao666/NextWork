// Creates private fs-safe file stores.
import "./fs-safe-defaults.js";
import { fileStore, fileStoreSync, } from "@openclaw/fs-safe/store";
/** Create an async private file store rooted at `rootDir`. */
export function privateFileStore(rootDir) {
    return fileStore({ rootDir, private: true });
}
/** Create a sync private file store rooted at `rootDir`. */
export function privateFileStoreSync(rootDir) {
    return fileStoreSync({ rootDir, private: true });
}
