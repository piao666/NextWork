export const MAX_RECONCILED_SKILLS = 200;
export const MAX_RECONCILED_SKILL_BYTES = 240000;
export const AUTONOMOUS_SKILL_MAX_CHARS = 10000;
export function autonomousSkillSizeError(name, currentChars, resultChars) {
    if (resultChars <= AUTONOMOUS_SKILL_MAX_CHARS ||
        (currentChars > AUTONOMOUS_SKILL_MAX_CHARS && resultChars < currentChars)) {
        return undefined;
    }
    return `skill "${name}" would be ${resultChars} characters; autonomous limit is 10,000. Prune stale steps; move reference and examples into a bundled file.`;
}
