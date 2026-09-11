function buildDescriptorIndex(descriptors) {
    return new Map(descriptors.map((descriptor) => [descriptor.name, descriptor]));
}
/** Resolve named command-group specs into descriptor-backed entries. */
function resolveCommandGroupEntries(descriptors, specs) {
    const descriptorsByName = buildDescriptorIndex(descriptors);
    return specs.map((spec) => ({
        placeholders: spec.commandNames.map((name) => {
            const descriptor = descriptorsByName.get(name);
            if (!descriptor) {
                throw new Error(`Unknown command descriptor: ${name}`);
            }
            return descriptor;
        }),
        register: spec.register,
    }));
}
/** Build lazy command-group entries with a mapped program registrar. */
export function buildCommandGroupEntries(descriptors, specs, mapRegister) {
    return resolveCommandGroupEntries(descriptors, specs).map((entry) => ({
        placeholders: entry.placeholders,
        register: mapRegister(entry.register),
    }));
}
/** Define a lazy group that imports its module at registration time. */
export function defineImportedCommandGroupSpec(commandNames, loadModule, register) {
    return {
        commandNames,
        register: async (args) => {
            const module = await loadModule();
            await register(module, args);
        },
    };
}
/** Map program-level imported command definitions to lazy specs with export validation. */
export function defineImportedProgramCommandGroupSpecs(definitions) {
    return definitions.map((definition) => ({
        commandNames: definition.commandNames,
        register: async (program) => {
            const module = await definition.loadModule();
            const register = module[definition.exportName];
            if (typeof register !== "function") {
                throw new Error(`Missing program command registrar: ${definition.exportName}`);
            }
            await register(program);
        },
    }));
}
