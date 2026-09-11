import { expectDefined } from "@openclaw/normalization-core";
/**
 * Shared queue overflow, debounce, and collection helpers.
 *
 * Queue owners use these helpers to cap pending work, summarize dropped items,
 * debounce drains, and force individual collection when cross-channel ordering matters.
 */
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { isFastTestRuntimeEnv } from "../infra/env.js";
/** Build a summary prompt preview without mutating the source queue state. */
export function previewQueueSummaryPrompt(params) {
    if (params.state.droppedCount <= 0) {
        return undefined;
    }
    const title = params.title ??
        `[Queue overflow] Dropped ${params.state.droppedCount} ${params.noun}${params.state.droppedCount === 1 ? "" : "s"} due to cap.`;
    const lines = [title];
    if (params.state.summaryLines.length > 0) {
        lines.push("Summary:");
        for (const line of params.state.summaryLines) {
            lines.push(`- ${line}`);
        }
    }
    return lines.join("\n");
}
/** Apply runtime queue settings while preserving previous values for omitted fields. */
export function applyQueueRuntimeSettings(params) {
    params.target.mode = params.settings.mode;
    params.target.debounceMs =
        typeof params.settings.debounceMs === "number"
            ? Math.max(0, params.settings.debounceMs)
            : params.target.debounceMs;
    params.target.cap =
        typeof params.settings.cap === "number" && params.settings.cap > 0
            ? Math.floor(params.settings.cap)
            : params.target.cap;
    params.target.dropPolicy = params.settings.dropPolicy ?? params.target.dropPolicy;
}
/** Normalize whitespace and elide one dropped item for queue summaries. */
function buildQueueSummaryLine(text, limit = 160) {
    const cleaned = text.replace(/\s+/g, " ").trim();
    return cleaned.length <= limit
        ? cleaned
        : `${truncateUtf16Safe(cleaned, Math.max(0, limit - 1)).trimEnd()}…`;
}
/** Run optional duplicate detection before an item enters a queue. */
export function shouldSkipQueueItem(params) {
    if (!params.dedupe) {
        return false;
    }
    return params.dedupe(params.item, params.items);
}
/** Count identities that are still pending in the queue, excluding active deliveries. */
export function countPendingQueueItems(items, inFlight) {
    if (!inFlight || inFlight.size === 0) {
        return items.length;
    }
    return items.reduce((count, item) => count + (inFlight.has(item) ? 0 : 1), 0);
}
/** Apply overflow policy before enqueueing another item. */
export function applyQueueDropPolicy(params) {
    const cap = params.queue.cap;
    const pendingCount = countPendingQueueItems(params.queue.items, params.inFlight);
    if (cap <= 0 || pendingCount < cap) {
        return true;
    }
    if (params.queue.dropPolicy === "new") {
        return false;
    }
    const dropCount = pendingCount - cap + 1;
    // Collect victim indices first. In-flight identities stay until delivery
    // succeeds; protected priority runs (e.g. stranded-reply retries) also stay.
    // Only mutate the queue when enough victims exist so a partial drop cannot
    // admit overflow when the queue is full of in-flight/protected work.
    const victimIndices = [];
    for (const [index, item] of params.queue.items.entries()) {
        if (params.inFlight?.has(item) || params.isProtected?.(item) === true) {
            continue;
        }
        victimIndices.push(index);
        if (victimIndices.length === dropCount) {
            break;
        }
    }
    if (victimIndices.length < dropCount) {
        return false;
    }
    const dropped = [];
    for (let i = victimIndices.length - 1; i >= 0; i -= 1) {
        dropped.unshift(...params.queue.items.splice(expectDefined(victimIndices[i], "victim indices entry at i"), 1));
    }
    params.onDrop?.(dropped);
    if (params.queue.dropPolicy === "summarize") {
        for (const item of dropped) {
            params.queue.droppedCount += 1;
            params.queue.summaryLines.push(buildQueueSummaryLine(params.summarize(item)));
        }
        // Summary memory is bounded independently from the item cap to avoid prompt blowups.
        const limit = Math.max(0, params.summaryLimit ?? cap);
        const elidedLines = [];
        while (params.queue.summaryLines.length > limit) {
            const line = params.queue.summaryLines.shift();
            if (line !== undefined) {
                elidedLines.push(line);
            }
        }
        if (elidedLines.length > 0) {
            params.onSummaryElide?.(elidedLines);
        }
    }
    return true;
}
/** Wait until the queue has been quiet for its debounce window. */
export function waitForQueueDebounce(queue, abortSignal) {
    if (isFastTestRuntimeEnv()) {
        // Tests use this escape hatch so debounce logic does not slow deterministic queue specs.
        return Promise.resolve();
    }
    const debounceMs = Math.max(0, queue.debounceMs);
    if (debounceMs <= 0) {
        return Promise.resolve();
    }
    if (abortSignal?.aborted) {
        return Promise.resolve();
    }
    return new Promise((resolve) => {
        let settled = false;
        let timer;
        const finish = () => {
            if (settled) {
                return;
            }
            settled = true;
            if (timer !== undefined) {
                clearTimeout(timer);
            }
            abortSignal?.removeEventListener("abort", finish);
            resolve();
        };
        const check = () => {
            if (abortSignal?.aborted) {
                finish();
                return;
            }
            const since = Date.now() - queue.lastEnqueuedAt;
            if (since >= debounceMs) {
                finish();
                return;
            }
            timer = setTimeout(check, debounceMs - since);
        };
        abortSignal?.addEventListener("abort", finish, { once: true });
        check();
    });
}
/** Mark one queue as draining unless another drain is already active. */
export function beginQueueDrain(map, key) {
    const queue = map.get(key);
    if (!queue || queue.draining) {
        return undefined;
    }
    queue.draining = true;
    return queue;
}
export function removeQueuedItemsByRef(items, processed) {
    for (const item of processed) {
        const idx = items.indexOf(item);
        if (idx !== -1) {
            items.splice(idx, 1);
        }
    }
}
/** Run and remove the next queued item, returning false when empty. */
export async function drainNextQueueItem(items, run, options) {
    const next = items[0];
    if (!next) {
        return false;
    }
    // Mark the item as in-flight so applyQueueDropPolicy skips it during the
    // await window when the shared items array is still mutated by enqueuers.
    options?.inFlight?.add(next);
    try {
        await run(next);
        // Keep the identity protected until its successful by-reference removal.
        removeQueuedItemsByRef(items, [next]);
    }
    catch (error) {
        if (!(options?.shouldRestoreOnError?.(next) ?? true)) {
            removeQueuedItemsByRef(items, [next]);
            options?.onDiscard?.(next);
        }
        throw error;
    }
    finally {
        options?.inFlight?.delete(next);
    }
    return true;
}
/** Drain one collect step using mutable queue collection state. */
export async function drainCollectQueueStep(params) {
    if (!params.collectState.forceIndividualCollect && !params.isCrossChannel) {
        return "skipped";
    }
    if (params.isCrossChannel) {
        // Once cross-channel items appear, future collection stays individual to preserve ordering.
        params.collectState.forceIndividualCollect = true;
    }
    const drained = await drainNextQueueItem(params.items, params.run, params.reserveOptions);
    return drained ? "drained" : "empty";
}
/** Render a collect prompt from queued items and optional overflow summary. */
export function buildCollectPrompt(params) {
    const blocks = [params.title];
    if (params.summary) {
        blocks.push(params.summary);
    }
    params.items.forEach((item, idx) => {
        blocks.push(params.renderItem(item, idx));
    });
    return blocks.join("\n\n");
}
/** Return true when queued items span keys or explicitly mark cross-channel state. */
export function hasCrossChannelItems(items, resolveKey) {
    const keys = new Set();
    for (const item of items) {
        const resolved = resolveKey(item);
        if (resolved.cross) {
            return true;
        }
        if (!resolved.key) {
            continue;
        }
        keys.add(resolved.key);
    }
    return keys.size > 1;
}
