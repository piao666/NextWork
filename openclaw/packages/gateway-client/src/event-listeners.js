/** Subscription identity prevents old frames and disposers from reviving callbacks. */
export class GatewayEventListeners {
    listeners = new Map();
    add(listener) {
        const subscription = this.listeners.get(listener) ?? {};
        this.listeners.set(listener, subscription);
        return () => {
            if (this.listeners.get(listener) === subscription) {
                this.listeners.delete(listener);
            }
        };
    }
    snapshot() {
        return [...this.listeners];
    }
    isCurrent(listener, subscription) {
        return this.listeners.get(listener) === subscription;
    }
}
