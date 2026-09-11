import { compareBuild, parse } from "semver";
export function compareValidSemver(left, right) {
    const parsedLeft = parse(left);
    const parsedRight = parse(right);
    return parsedLeft && parsedRight ? parsedLeft.compare(parsedRight) : null;
}
export function isOpenClawCorrectionSemver(version) {
    return version.prerelease.length === 1 && typeof version.prerelease[0] === "number";
}
function toOpenClawComparableVersion(version) {
    if (isOpenClawCorrectionSemver(version)) {
        return `${version.major}.${version.minor}.${version.patch}+${version.prerelease[0]}`;
    }
    // SemVer.version excludes build metadata, which remains precedence-neutral.
    return version.version;
}
/** Compares prereleases, stable releases, then OpenClaw numeric corrections. */
export function compareOpenClawSemver(left, right) {
    return compareBuild(toOpenClawComparableVersion(left), toOpenClawComparableVersion(right));
}
/** Converts legacy OpenClaw `1.2.3.beta.N` tags into valid SemVer prereleases. */
export function normalizeLegacyDotBetaVersion(version) {
    const trimmed = version.trim();
    const dotBetaMatch = /^([vV]?[0-9]+\.[0-9]+\.[0-9]+)\.beta(?:\.([0-9A-Za-z.-]+))?$/.exec(trimmed);
    if (!dotBetaMatch) {
        return trimmed;
    }
    const base = dotBetaMatch[1];
    const suffix = dotBetaMatch[2];
    return suffix ? `${base}-beta.${suffix}` : `${base}-beta`;
}
