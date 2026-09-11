/** Builds plugin install record fields from resolved ClawHub package metadata. */
export function buildClawHubPluginInstallRecordFields(fields) {
    return {
        source: "clawhub",
        clawhubUrl: fields.clawhubUrl,
        clawhubPackage: fields.clawhubPackage,
        clawhubFamily: fields.clawhubFamily,
        ...(fields.clawhubChannel ? { clawhubChannel: fields.clawhubChannel } : {}),
        ...(fields.clawhubTrustDisposition
            ? { clawhubTrustDisposition: fields.clawhubTrustDisposition }
            : {}),
        ...(fields.clawhubTrustScanStatus
            ? { clawhubTrustScanStatus: fields.clawhubTrustScanStatus }
            : {}),
        ...(fields.clawhubTrustModerationState
            ? { clawhubTrustModerationState: fields.clawhubTrustModerationState }
            : {}),
        ...(fields.clawhubTrustReasons ? { clawhubTrustReasons: fields.clawhubTrustReasons } : {}),
        ...(fields.clawhubTrustPending !== undefined
            ? { clawhubTrustPending: fields.clawhubTrustPending }
            : {}),
        ...(fields.clawhubTrustStale !== undefined
            ? { clawhubTrustStale: fields.clawhubTrustStale }
            : {}),
        ...(fields.clawhubTrustCheckedAt
            ? { clawhubTrustCheckedAt: fields.clawhubTrustCheckedAt }
            : {}),
        ...(fields.clawhubTrustAcknowledgedAt
            ? { clawhubTrustAcknowledgedAt: fields.clawhubTrustAcknowledgedAt }
            : {}),
        ...(fields.version ? { version: fields.version } : {}),
        ...(fields.integrity ? { integrity: fields.integrity } : {}),
        ...(fields.resolvedAt ? { resolvedAt: fields.resolvedAt } : {}),
        ...(fields.installedAt ? { installedAt: fields.installedAt } : {}),
        ...(fields.artifactKind ? { artifactKind: fields.artifactKind } : {}),
        ...(fields.artifactFormat ? { artifactFormat: fields.artifactFormat } : {}),
        ...(fields.npmIntegrity ? { npmIntegrity: fields.npmIntegrity } : {}),
        ...(fields.npmShasum ? { npmShasum: fields.npmShasum } : {}),
        ...(fields.npmTarballName ? { npmTarballName: fields.npmTarballName } : {}),
        ...(fields.clawpackSha256 ? { clawpackSha256: fields.clawpackSha256 } : {}),
        ...(fields.clawpackSpecVersion !== undefined
            ? { clawpackSpecVersion: fields.clawpackSpecVersion }
            : {}),
        ...(fields.clawpackManifestSha256
            ? { clawpackManifestSha256: fields.clawpackManifestSha256 }
            : {}),
        ...(fields.clawpackSize !== undefined ? { clawpackSize: fields.clawpackSize } : {}),
    };
}
