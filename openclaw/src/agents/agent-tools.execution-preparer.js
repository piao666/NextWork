const INTERNAL_EXECUTION_CONTROL = Symbol("openclawInternalExecutionControl");
function createControl() {
    let markReady;
    let decide;
    const ready = new Promise((resolve) => {
        markReady = resolve;
    });
    const decision = new Promise((resolve) => {
        decide = resolve;
    });
    return {
        [INTERNAL_EXECUTION_CONTROL]: true,
        ready,
        pause: (args) => {
            markReady(args);
            return decision;
        },
        launch: (start) => decide({ launch: true, start }),
        dispose: () => decide({ launch: false }),
    };
}
export function readInternalExecutionControl(value) {
    return value &&
        typeof value === "object" &&
        value[INTERNAL_EXECUTION_CONTROL] === true
        ? value
        : undefined;
}
export function createInternalExecutionPreparer(startExecution) {
    return async (params) => {
        const control = createControl();
        const execution = startExecution(params, control);
        const settled = await Promise.race([
            control.ready.then((args) => ({ kind: "ready", args })),
            execution.then((result) => ({ kind: "result", result }), (error) => ({ kind: "error", error })),
        ]);
        if (settled.kind !== "ready") {
            return {
                kind: "immediate",
                outcome: settled.kind === "result"
                    ? { kind: "result", result: settled.result, isError: false }
                    : { kind: "error", error: settled.error },
                dispose() { },
            };
        }
        let disposed = false;
        return {
            kind: "ready",
            args: settled.args,
            execute(start) {
                if (!disposed) {
                    control.launch(start);
                }
                return execution;
            },
            dispose() {
                if (!disposed) {
                    disposed = true;
                    control.dispose();
                    void execution.catch(() => undefined);
                }
            },
        };
    };
}
