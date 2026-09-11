class SessionCatalogListBusyError extends Error {
    code = "catalog_busy";
    constructor(maxConcurrent, maxQueued) {
        super(`session catalog is busy (${maxConcurrent} active, ${maxQueued} queued); retry shortly`);
        this.name = "SessionCatalogListBusyError";
    }
}
export class SessionCatalogListAdmission {
    maxConcurrent;
    maxQueued;
    active = 0;
    queue = [];
    constructor(maxConcurrent, maxQueued) {
        this.maxConcurrent = maxConcurrent;
        this.maxQueued = maxQueued;
        if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
            throw new Error("maxConcurrent must be a positive integer");
        }
        if (!Number.isInteger(maxQueued) || maxQueued < 0) {
            throw new Error("maxQueued must be a non-negative integer");
        }
    }
    run(task) {
        if (this.active < this.maxConcurrent) {
            return this.start(task);
        }
        if (this.queue.length >= this.maxQueued) {
            return Promise.reject(new SessionCatalogListBusyError(this.maxConcurrent, this.maxQueued));
        }
        return new Promise((resolve, reject) => {
            this.queue.push({
                start: () => {
                    void this.start(task).then(resolve, reject);
                },
            });
        });
    }
    async start(task) {
        this.active += 1;
        try {
            return await task();
        }
        finally {
            // Release before draining so every settlement, including rejection, hands
            // exactly one slot to the oldest waiter instead of leaking capacity.
            this.active -= 1;
            this.drain();
        }
    }
    drain() {
        while (this.active < this.maxConcurrent) {
            const next = this.queue.shift();
            if (!next) {
                return;
            }
            next.start();
        }
    }
}
