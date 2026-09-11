// Shared command-queue runtime state, split out of command-queue.ts so the
// capacity-group policy can read lane state without importing the queue itself.
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
const INITIAL_QUEUE_RING_CAPACITY = 16;
function createQueueRing() {
    return { entries: [], head: 0, length: 0 };
}
export function createLaneQueue() {
    return {
        background: createQueueRing(),
        normal: createQueueRing(),
        foreground: createQueueRing(),
        length: 0,
    };
}
function getPriorityRing(queue, priority) {
    switch (priority) {
        case 1:
            return queue.foreground;
        case -1:
            return queue.background;
        default:
            return queue.normal;
    }
}
function appendQueueRing(ring, entry) {
    if (ring.length === ring.entries.length) {
        const nextCapacity = Math.max(INITIAL_QUEUE_RING_CAPACITY, ring.length * 2);
        const nextEntries = Array.from({ length: nextCapacity });
        for (let index = 0; index < ring.length; index += 1) {
            nextEntries[index] = ring.entries[(ring.head + index) % ring.entries.length];
        }
        ring.entries = nextEntries;
        ring.head = 0;
    }
    ring.entries[(ring.head + ring.length) % ring.entries.length] = entry;
    ring.length += 1;
}
function peekQueueRing(ring) {
    return ring.length > 0 ? ring.entries[ring.head] : undefined;
}
function dequeueQueueRing(ring) {
    if (ring.length === 0) {
        return undefined;
    }
    const entry = ring.entries[ring.head];
    ring.entries[ring.head] = undefined;
    ring.length -= 1;
    if (ring.length === 0) {
        // Release a drained burst's backing allocation rather than retaining each
        // lane's historical high-water capacity indefinitely.
        ring.entries = [];
        ring.head = 0;
    }
    else {
        ring.head = (ring.head + 1) % ring.entries.length;
    }
    return entry;
}
/** Append to one of three fixed priority FIFOs and return the queued work ahead. */
export function enqueueLaneQueue(queue, entry) {
    const ring = getPriorityRing(queue, entry.priority);
    const queuedAhead = ring.length +
        (entry.priority <= 0 ? queue.foreground.length : 0) +
        (entry.priority < 0 ? queue.normal.length : 0);
    appendQueueRing(ring, entry);
    queue.length += 1;
    return queuedAhead;
}
export function peekLaneQueue(queue) {
    return (peekQueueRing(queue.foreground) ??
        peekQueueRing(queue.normal) ??
        peekQueueRing(queue.background));
}
export function dequeueLaneQueue(queue) {
    const entry = dequeueQueueRing(queue.foreground) ??
        dequeueQueueRing(queue.normal) ??
        dequeueQueueRing(queue.background);
    if (entry) {
        queue.length -= 1;
    }
    return entry;
}
/**
 * Keep queue runtime state on globalThis so every bundled entry/chunk shares
 * the same lanes, counters, and draining flag in production builds.
 */
const COMMAND_QUEUE_STATE_KEY = Symbol.for("openclaw.commandQueueState");
export function getQueueState() {
    const state = resolveGlobalSingleton(COMMAND_QUEUE_STATE_KEY, () => ({
        lanes: new Map(),
        nextTaskId: 1,
        nextQueueSequence: 1,
        queueFormatVersion: 1,
    }));
    if (!state.nextQueueSequence) {
        state.nextQueueSequence = 1;
    }
    // SIGUSR1 restarts can preserve the singleton created by the shipped array-backed queue.
    // Convert it once so steady-state state reads do not rescan every queued entry.
    if (state.queueFormatVersion !== 1) {
        let maxQueueSequence = state.nextQueueSequence - 1;
        for (const lane of state.lanes.values()) {
            if (!Array.isArray(lane.queue)) {
                continue;
            }
            const legacyQueue = lane.queue;
            const queue = createLaneQueue();
            for (const [index, entry] of legacyQueue.entries()) {
                entry.priority = entry.priority === 1 || entry.priority === -1 ? entry.priority : 0;
                if (typeof entry.sequence !== "number") {
                    entry.sequence = state.nextQueueSequence++;
                }
                maxQueueSequence = Math.max(maxQueueSequence, entry.sequence);
                if (typeof entry.queuedAheadAtEnqueue !== "number") {
                    entry.queuedAheadAtEnqueue = index;
                }
                if (typeof entry.activeAheadAtEnqueue !== "number") {
                    entry.activeAheadAtEnqueue = lane.activeTaskIds.size;
                }
                enqueueLaneQueue(queue, entry);
            }
            lane.queue = queue;
        }
        if (state.nextQueueSequence <= maxQueueSequence) {
            state.nextQueueSequence = maxQueueSequence + 1;
        }
        state.queueFormatVersion = 1;
    }
    return state;
}
export function normalizeLane(lane) {
    return lane.trim() || "main" /* CommandLane.Main */;
}
