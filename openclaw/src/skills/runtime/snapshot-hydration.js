// resolvedSkills is runtime-only: session persistence keeps the lightweight
// catalog/prompt, while consumers that need concrete SKILL.md paths hydrate it
// from a fresh workspace scan.
export function hydrateResolvedSkills(snapshot, rebuild) {
    if (snapshot.resolvedSkills !== undefined) {
        return snapshot;
    }
    return { ...snapshot, resolvedSkills: rebuild().resolvedSkills };
}
