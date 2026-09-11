import { deleteMediaBuffer } from "../../media/store.js";
/** Gives generated-media batches all-or-nothing result semantics with best-effort rollback. */
export async function persistGeneratedMediaBatch(params) {
    let firstFailure;
    const savedMedia = [];
    const runSave = async (save, index) => {
        try {
            const result = await save();
            savedMedia[index] = result.savedMedia;
            return result.value;
        }
        catch (error) {
            firstFailure ??= { error };
            throw error;
        }
    };
    let values;
    if (params.mode === "concurrent") {
        const settled = await Promise.allSettled(params.saves.map((save, index) => runSave(save, index)));
        values = settled.flatMap((entry) => (entry.status === "fulfilled" ? [entry.value] : []));
    }
    else {
        values = [];
        for (const [index, save] of params.saves.entries()) {
            try {
                values.push(await runSave(save, index));
            }
            catch {
                break;
            }
        }
    }
    if (firstFailure) {
        // Concurrent batches must drain sibling writes before cleanup so a late
        // success cannot escape rollback after the caller observes failure.
        await Promise.allSettled(savedMedia.flatMap((saved) => saved ? [Promise.resolve().then(() => deleteMediaBuffer(saved.id, params.subdir))] : []));
        throw firstFailure.error;
    }
    return values;
}
