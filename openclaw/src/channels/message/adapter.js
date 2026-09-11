const defaultManualReceiveAdapter = {
    defaultAckPolicy: "manual",
    supportedAckPolicies: ["manual"],
};
/** Defines a message adapter while defaulting receive acknowledgement to manual. */
export function defineChannelMessageAdapter(adapter) {
    return {
        ...adapter,
        receive: adapter.receive ?? defaultManualReceiveAdapter,
    };
}
