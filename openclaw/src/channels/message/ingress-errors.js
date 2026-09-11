export function createChannelIngressError(name, options) {
    const IngressError = class extends Error {
        constructor(first, second, third) {
            const reasoned = options?.withReason === true;
            const message = reasoned && typeof second === "string" ? second : first;
            const errorOptions = reasoned ? third : typeof second === "string" ? undefined : second;
            super(message, errorOptions);
            this.name = name;
            if (reasoned) {
                this.reason = first;
            }
        }
    };
    Object.defineProperty(IngressError, "name", { configurable: true, value: name });
    return IngressError;
}
