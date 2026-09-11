export class SecretStoreValidationError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
        this.name = "SecretStoreValidationError";
    }
}
export const SECRET_STORE_VALUE_MAX_BYTES = 64 * 1024;
export const SECRET_STORE_ALLOWED_HOSTS_MAX = 128;
