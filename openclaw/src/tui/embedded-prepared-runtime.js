// Owns prepared-model-runtime publication readiness for a long-lived embedded TUI host.
import { refreshPreparedModelRuntimeSnapshots } from "../agents/prepared-model-runtime.js";
export class EmbeddedPreparedModelRuntimeHost {
    ready = Promise.resolve();
    publish(config) {
        // The runtime layer synchronously stales the prior generation and coalesces queued requests.
        // Invoke it immediately so overlapping config writes retain those latest-wins semantics.
        this.ready = refreshPreparedModelRuntimeSnapshots(config, { catalogMode: "static" });
    }
    async waitUntilReady() {
        for (;;) {
            const ready = this.ready;
            await ready;
            if (ready === this.ready) {
                return;
            }
        }
    }
}
