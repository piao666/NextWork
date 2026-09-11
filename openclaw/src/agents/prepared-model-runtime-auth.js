/** Private auth facts owned by an immutable prepared model generation. */
const authStoreBySnapshot = new WeakMap();
const materializationsBySnapshot = new WeakMap();
const authLoaderBySnapshot = new WeakMap();
const authByFullCatalog = new WeakMap();
// Secret-bearing state stays lifecycle-owned without becoming part of the public snapshot shape.
export function setPreparedModelRuntimeAuthStore(snapshot, authStore) {
    authStoreBySnapshot.set(snapshot, authStore);
}
export function getPreparedModelRuntimeAuthStore(snapshot) {
    return authStoreBySnapshot.get(snapshot);
}
export function setPreparedModelFullCatalogAuth(snapshot, auth) {
    authByFullCatalog.set(snapshot, auth);
}
export function getPreparedModelFullCatalogAuth(snapshot) {
    return authByFullCatalog.get(snapshot);
}
export function setPreparedModelRuntimeAuthLoader(snapshot, loader) {
    authLoaderBySnapshot.set(snapshot, loader);
}
export async function loadPreparedModelRuntimeAuth(snapshot, scope) {
    const loader = authLoaderBySnapshot.get(snapshot);
    if (loader) {
        return await loader(scope);
    }
    const authStore = authStoreBySnapshot.get(snapshot);
    return authStore ? { authStore, authModes: snapshot.authModes ?? {} } : undefined;
}
export function setPreparedModelRuntimeAuthMaterializations(snapshot, materializations) {
    materializationsBySnapshot.set(snapshot, materializations);
}
export function getPreparedModelRuntimeAuthMaterializations(snapshot) {
    return materializationsBySnapshot.get(snapshot) ?? [];
}
export function copyPreparedModelRuntimeAuthBindings(source, target) {
    const authStore = authStoreBySnapshot.get(source);
    const authLoader = authLoaderBySnapshot.get(source);
    const materializations = materializationsBySnapshot.get(source);
    if (authStore) {
        authStoreBySnapshot.set(target, authStore);
    }
    if (authLoader) {
        authLoaderBySnapshot.set(target, authLoader);
    }
    if (materializations) {
        materializationsBySnapshot.set(target, materializations);
    }
}
