/** Creates open/close handlers that restore focus when no overlay is active. */
export function createOverlayHandlers(host, fallbackFocus) {
    const openOverlay = (component) => {
        return host.showOverlay(component);
    };
    const closeOverlay = (handle) => {
        if (handle) {
            handle.hide();
            if (!host.hasOverlay()) {
                host.setFocus(fallbackFocus);
            }
            return;
        }
        if (host.hasOverlay()) {
            host.hideOverlay();
            return;
        }
        host.setFocus(fallbackFocus);
    };
    return { openOverlay, closeOverlay };
}
