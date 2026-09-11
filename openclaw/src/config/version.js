// Normalizes config version metadata and compatibility comparisons.
import { parse as parseSemver } from "semver";
import { compareOpenClawSemver, isOpenClawCorrectionSemver, normalizeLegacyDotBetaVersion, } from "../infra/semver.js";
/** Parses stable, prerelease, and legacy dot-beta OpenClaw versions. */
function parseOpenClawVersion(raw) {
    if (!raw) {
        return null;
    }
    const normalized = normalizeLegacyDotBetaVersion(raw.trim());
    return parseSemver(normalized);
}
export function normalizeOpenClawVersionBase(raw) {
    const parsed = parseOpenClawVersion(raw);
    if (!parsed) {
        return null;
    }
    return `${parsed.major}.${parsed.minor}.${parsed.patch}`;
}
export function compareOpenClawVersions(a, b) {
    const parsedA = parseOpenClawVersion(a);
    const parsedB = parseOpenClawVersion(b);
    if (!parsedA || !parsedB) {
        return null;
    }
    return compareOpenClawSemver(parsedA, parsedB);
}
export function shouldWarnOnTouchedVersion(current, touched) {
    const parsedCurrent = parseOpenClawVersion(current);
    const parsedTouched = parseOpenClawVersion(touched);
    if (parsedCurrent && parsedTouched && parsedCurrent.compareMain(parsedTouched) === 0) {
        if (parsedTouched.prerelease.length === 0 || isOpenClawCorrectionSemver(parsedTouched)) {
            return false;
        }
    }
    return parsedCurrent !== null && parsedTouched !== null
        ? compareOpenClawSemver(parsedCurrent, parsedTouched) < 0
        : false;
}
