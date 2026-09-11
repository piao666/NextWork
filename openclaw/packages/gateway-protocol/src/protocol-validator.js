import { Compile } from "typebox/compile";
/* @__NO_SIDE_EFFECTS__ */
export function lazyCompile(schema, precheck) {
    let compiled;
    let errors = null;
    const getCompiled = () => {
        compiled ??= Compile(schema);
        return compiled;
    };
    const validate = ((data) => {
        const precheckError = precheck?.(data);
        if (precheckError) {
            errors = [precheckError];
            return false;
        }
        const current = getCompiled();
        const valid = current.Check(data);
        errors = valid ? null : [...current.Errors(data)];
        return valid;
    });
    Object.defineProperties(validate, {
        errors: {
            configurable: true,
            enumerable: true,
            get: () => errors,
            set: (nextErrors) => {
                // Preserve Ajv-compatible mutability for callers/tests that clear errors.
                errors = nextErrors ?? null;
            },
        },
        schema: {
            configurable: true,
            enumerable: true,
            get: () => schema,
        },
    });
    return validate;
}
