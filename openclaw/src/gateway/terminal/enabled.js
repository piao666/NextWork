export function isTerminalConfigEnabled(config) {
    return config?.gateway?.terminal?.enabled !== false;
}
