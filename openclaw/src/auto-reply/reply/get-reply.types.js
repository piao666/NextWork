export function shouldBridgeCliPreambleEvents(opts) {
    return opts?.commentaryProgressEnabled === true || opts?.progressPreambleEnabled === true;
}
