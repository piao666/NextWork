/** Deep-clones an auth profile store and rejects non-JSON values. */
export function cloneAuthProfileStore(store) {
    return JSON.parse(JSON.stringify(store, (_key, value) => {
        if (typeof value === "bigint" || typeof value === "function" || typeof value === "symbol") {
            throw new TypeError(`AuthProfileStore contains non-JSON value: ${typeof value}`);
        }
        return value;
    }));
}
