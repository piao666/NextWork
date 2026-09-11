import os from "node:os";
export const defaultLoggerHostnameResolver = () => os.hostname();
export const loggerHostnameState = {
    cached: null,
    resolver: defaultLoggerHostnameResolver,
};
