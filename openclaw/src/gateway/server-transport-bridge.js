/** Late-bound transport facts consumed by the socket-free Gateway kernel. */
export function createGatewayTransportBridge() {
    let current;
    return {
        attach: (transport) => {
            current = transport;
        },
        current: () => current,
        getPortalService: () => current?.portalService,
        getTailscaleIngressEndpoint: () => current?.getTailscaleIngressEndpoint(),
        getMcpAppSandboxPort: () => current?.getMcpAppSandboxPort(),
        ensureSandboxHostPort: async () => {
            if (!current) {
                throw new Error("Gateway listener must start before the sandbox host");
            }
            return await current.ensureSandboxHostPort();
        },
    };
}
