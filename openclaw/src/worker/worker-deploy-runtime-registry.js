const runtime = {};
export function setWorkerDeployRuntime(next) {
    runtime.highlightJs = next.highlightJs;
    runtime.json5 = next.json5;
    runtime.resolveSecureTempRoot = next.resolveSecureTempRoot;
}
export function getWorkerDeployHighlightJs() {
    return runtime.highlightJs;
}
export function getWorkerDeployJson5() {
    return runtime.json5;
}
export function getWorkerDeploySecureTempRoot() {
    return runtime.resolveSecureTempRoot;
}
