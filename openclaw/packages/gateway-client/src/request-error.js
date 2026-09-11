import { formatConnectErrorMessage } from "@openclaw/gateway-protocol/connect-error-details";
import { GatewayProtocolRequestError } from "./protocol-request.js";
export class GatewayClientRequestError extends GatewayProtocolRequestError {
    constructor(error) {
        super({
            ...error,
            message: formatConnectErrorMessage({ message: error.message, details: error.details }),
        });
        this.name = "GatewayClientRequestError";
    }
}
