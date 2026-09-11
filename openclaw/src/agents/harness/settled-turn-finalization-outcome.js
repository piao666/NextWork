/** A normally stopped finalizer exhausted its visible answer without failing or using tools. */
export class EmptySettledTurnFinalizationError extends Error {
    result;
    constructor(result) {
        super("Settled-turn finalization completed without a visible answer");
        this.result = result;
        this.name = "EmptySettledTurnFinalizationError";
    }
}
