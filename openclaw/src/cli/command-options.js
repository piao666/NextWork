export function hasExplicitOptions(command, names) {
    return names.some((name) => command.getOptionValueSource(name) === "cli");
}
export function listExplicitOptionFlagsExcept(command, allowedNames) {
    const optionsByName = new Map();
    for (const option of command.options) {
        const name = option.attributeName();
        if (allowedNames.has(name) || command.getOptionValueSource(name) !== "cli") {
            continue;
        }
        const existing = optionsByName.get(name);
        const valueIsNegated = command.getOptionValue(name) === false;
        if (!existing || option.negate === valueIsNegated) {
            optionsByName.set(name, option);
        }
    }
    return [...optionsByName.values()]
        .map((option) => option.long ?? option.short ?? option.flags)
        .toSorted();
}
// Defensive guardrail: allow expected parent/grandparent inheritance without unbounded deep traversal.
const MAX_INHERIT_DEPTH = 2;
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- Commander option values are typed by the caller.
export function inheritOptionFromParent(command, name, requiredSource) {
    if (!command) {
        return undefined;
    }
    const childSource = command.getOptionValueSource(name);
    if (childSource && childSource !== "default") {
        return undefined;
    }
    let depth = 0;
    let ancestor = command.parent;
    while (ancestor && depth < MAX_INHERIT_DEPTH) {
        const source = ancestor.getOptionValueSource(name);
        if (source && source !== "default") {
            if (requiredSource && source !== requiredSource) {
                return undefined;
            }
            return ancestor.getOptionValue(name);
        }
        depth += 1;
        ancestor = ancestor.parent;
    }
    return undefined;
}
