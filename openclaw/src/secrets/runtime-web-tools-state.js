let activeRuntimeWebToolsMetadata = null;
/**
 * Clears active web-tool metadata when the secrets runtime snapshot is reset.
 */
export function clearActiveRuntimeWebToolsMetadata() {
    activeRuntimeWebToolsMetadata = null;
}
/**
 * Stores web-tool metadata with clone isolation from caller-owned objects.
 */
export function setActiveRuntimeWebToolsMetadata(metadata) {
    activeRuntimeWebToolsMetadata = structuredClone(metadata);
}
/**
 * Returns active web-tool metadata without exposing mutable runtime state.
 */
export function getActiveRuntimeWebToolsMetadataFromState() {
    if (!activeRuntimeWebToolsMetadata) {
        return null;
    }
    return structuredClone(activeRuntimeWebToolsMetadata);
}
