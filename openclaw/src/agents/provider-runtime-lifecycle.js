// Provider owners record lifecycle facts here so short-lived CLI teardown can
// avoid loading heavyweight provider modules when they never created resources.
let managedProviderLocalServicesActive = false;
let providerTransportDispatcherPoolActive = false;
export function setManagedProviderLocalServicesActive(active) {
    managedProviderLocalServicesActive = active;
}
export function hasManagedProviderLocalServices() {
    return managedProviderLocalServicesActive;
}
export function setProviderTransportDispatcherPoolActive(active) {
    providerTransportDispatcherPoolActive = active;
}
export function hasProviderTransportDispatcherPool() {
    return providerTransportDispatcherPoolActive;
}
