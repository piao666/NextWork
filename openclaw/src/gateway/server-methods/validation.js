// Validation helpers adapt gateway-protocol validators to standard method
// INVALID_REQUEST responses.
import { ErrorCodes, errorShape, formatValidationErrors, } from "../../../packages/gateway-protocol/src/index.js";
/** Validate params and return the standard method error without emitting a response. */
export function validateGatewayMethodParams(params, validate, method) {
    if (validate(params)) {
        return undefined;
    }
    return errorShape(ErrorCodes.INVALID_REQUEST, `invalid ${method} params: ${formatValidationErrors(validate.errors)}`);
}
/** Validate params and emit the standard INVALID_REQUEST response on failure. */
export function assertValidParams(params, validate, method, respond) {
    const error = validateGatewayMethodParams(params, validate, method);
    if (!error) {
        return true;
    }
    respond(false, undefined, error);
    return false;
}
/** Bind a core method to its schema before exposing it through the open plugin registry. */
export function defineValidatedGatewayMethod(method, validate, handler) {
    return (options) => {
        if (!assertValidParams(options.params, validate, method, options.respond)) {
            return;
        }
        return handler({ ...options, params: options.params });
    };
}
