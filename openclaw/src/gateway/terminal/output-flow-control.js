import { TerminalOutputCoalescer } from "./output-coalescer.js";
const TERMINAL_OUTPUT_HIGH_WATER_BYTES = 4 * 1024 * 1024;
const TERMINAL_OUTPUT_LOW_WATER_BYTES = 512 * 1024;
const TERMINAL_OUTPUT_REASSERT_MS = 5000;
const INTERACTIVE_OUTPUT_BYTES = 1024;
const INTERACTIVE_OUTPUT_WINDOW_MS = 100;
/** Couples PTY output batching to the live recipient WebSockets' send pressure. */
export class TerminalOutputController {
    backend;
    getConnIds;
    getBufferedAmount;
    record;
    emit;
    now;
    coalescer;
    endOffsetValue = 0;
    emittedOffset = 0;
    lastInputAtMs = Number.NEGATIVE_INFINITY;
    desiredPaused = false;
    reassertTimer = null;
    constructor(options) {
        this.backend = options.backend;
        this.getConnIds = options.getConnIds;
        this.getBufferedAmount = options.getBufferedAmount;
        this.record = options.record;
        this.emit = options.emit;
        this.now = options.now ?? Date.now;
        this.coalescer = new TerminalOutputCoalescer((data) => this.emitBuffered(data));
    }
    /** Cumulative UTF-16 end offset across streamed and detached output. */
    get endOffset() {
        return this.endOffsetValue;
    }
    push(chunk) {
        this.record(chunk);
        this.endOffsetValue += chunk.length;
        const connIds = this.getConnIds();
        if (connIds.length === 0) {
            return;
        }
        if (this.coalescer.isEmpty) {
            this.reconcile(connIds);
        }
        const interactive = Buffer.byteLength(chunk, "utf8") <= INTERACTIVE_OUTPUT_BYTES &&
            this.now() - this.lastInputAtMs <= INTERACTIVE_OUTPUT_WINDOW_MS;
        this.coalescer.push(chunk, { flushNow: interactive });
    }
    noteInput() {
        this.lastInputAtMs = this.now();
    }
    /** Reassesses flow control immediately when the live recipient set changes. */
    reconcileRecipients() {
        this.reconcile(this.getConnIds());
    }
    /** Flushes existing viewers, then aligns live frames after the attach snapshot. */
    prepareViewerAttach() {
        this.coalescer.flush();
        this.emittedOffset = this.endOffsetValue;
    }
    resetOwnership() {
        this.coalescer.clear();
        // Cleared bytes remain in the attach snapshot; the next live frame starts
        // after that authoritative replay high-water mark.
        this.emittedOffset = this.endOffsetValue;
        this.lastInputAtMs = Number.NEGATIVE_INFINITY;
        if (this.reassertTimer) {
            this.desiredPaused = false;
            this.tryResume();
        }
    }
    dispose(opts) {
        this.coalescer.dispose(opts);
        if (this.reassertTimer) {
            clearInterval(this.reassertTimer);
            this.reassertTimer = null;
            this.desiredPaused = false;
            this.tryResume();
        }
    }
    emitBuffered(data) {
        const connIds = this.getConnIds();
        if (connIds.length === 0) {
            return;
        }
        this.emittedOffset += data.length;
        this.emit(connIds, data, this.emittedOffset);
        this.reconcile(connIds);
    }
    reconcile(connIds) {
        const bufferedAmount = this.maxBufferedAmount(connIds);
        if (bufferedAmount === undefined) {
            return;
        }
        if (bufferedAmount >= TERMINAL_OUTPUT_HIGH_WATER_BYTES) {
            this.ensureReassertTimer();
            if (!this.desiredPaused) {
                this.desiredPaused = true;
                this.tryPause();
            }
            return;
        }
        if (bufferedAmount <= TERMINAL_OUTPUT_LOW_WATER_BYTES && this.desiredPaused) {
            this.desiredPaused = false;
            this.tryResume();
        }
    }
    ensureReassertTimer() {
        if (this.reassertTimer) {
            return;
        }
        this.reassertTimer = setInterval(() => {
            const bufferedAmount = this.maxBufferedAmount(this.getConnIds());
            if (bufferedAmount !== undefined) {
                if (bufferedAmount >= TERMINAL_OUTPUT_HIGH_WATER_BYTES) {
                    this.desiredPaused = true;
                }
                else if (bufferedAmount <= TERMINAL_OUTPUT_LOW_WATER_BYTES) {
                    this.desiredPaused = false;
                }
            }
            else {
                this.desiredPaused = false;
            }
            // Reassert both states. A missed native resume must not wedge the shell.
            if (this.desiredPaused) {
                this.tryPause();
            }
            else {
                this.tryResume();
            }
        }, TERMINAL_OUTPUT_REASSERT_MS);
        this.reassertTimer.unref?.();
    }
    maxBufferedAmount(connIds) {
        let maximum;
        for (const connId of connIds) {
            const amount = this.getBufferedAmount(connId);
            if (amount !== undefined && (maximum === undefined || amount > maximum)) {
                maximum = amount;
            }
        }
        return maximum;
    }
    tryPause() {
        try {
            this.backend.pause();
        }
        catch {
            // The failsafe timer retries while pressure remains high.
        }
    }
    tryResume() {
        try {
            this.backend.resume();
        }
        catch {
            // The failsafe timer retries after a prior pause.
        }
    }
}
