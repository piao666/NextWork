import * as lifecycleOps from "./service/ops-lifecycle.js";
import * as mutationOps from "./service/ops-mutations.js";
import * as readOps from "./service/ops-read.js";
import * as runOps from "./service/ops-run.js";
import { createCronServiceState, } from "./service/state.js";
/** Public cron service facade that owns mutable scheduler state and delegates to locked ops. */
export class CronService {
    stopAndDrain;
    state;
    startInProgress = 0;
    startState = null;
    constructor(deps) {
        this.state = createCronServiceState(deps);
    }
    async start() {
        const generation = this.state.lifecycleGeneration;
        const pending = this.startState;
        if (pending) {
            try {
                await pending.promise;
            }
            catch (err) {
                if (pending.generation === generation) {
                    throw err;
                }
            }
            if (pending.generation === generation) {
                return;
            }
            await this.start();
            return;
        }
        const promise = this.startOnce(generation);
        this.startState = { generation, promise };
        try {
            await promise;
        }
        finally {
            if (this.startState?.promise === promise) {
                this.startState = null;
            }
        }
    }
    async startOnce(generation) {
        this.startInProgress += 1;
        this.state.schedulerStarted = false;
        try {
            await lifecycleOps.start(this.state);
            if (generation !== this.state.lifecycleGeneration) {
                lifecycleOps.stop(this.state);
                return;
            }
            this.state.schedulerStarted = !this.state.stopped;
        }
        finally {
            this.startInProgress -= 1;
        }
    }
    stop() {
        lifecycleOps.stop(this.state);
    }
    pauseScheduling() {
        lifecycleOps.pauseScheduling(this.state);
    }
    resumeScheduling() {
        lifecycleOps.resumeScheduling(this.state);
    }
    getSuspensionBlockerCount() {
        return this.startInProgress;
    }
    async status() {
        return await readOps.status(this.state);
    }
    async list(opts) {
        return await readOps.list(this.state, opts);
    }
    async listPage(opts) {
        return await readOps.listPage(this.state, opts);
    }
    async add(input, opts) {
        return await mutationOps.add(this.state, input, opts);
    }
    async removeStaleJobFamily(family) {
        return await mutationOps.removeStaleJobFamily(this.state, family);
    }
    async update(id, patch, opts) {
        return await mutationOps.update(this.state, id, patch, opts);
    }
    async updateWithPrecondition(id, patch, precondition, opts) {
        return await mutationOps.updateWithPrecondition(this.state, id, patch, precondition, opts);
    }
    async remove(id, opts) {
        return await mutationOps.remove(this.state, id, opts);
    }
    async removeAgentJobsTransactional(agentId, commit) {
        return await mutationOps.removeAgentJobsTransactional(this.state, agentId, commit);
    }
    async run(id, mode, opts) {
        return await runOps.run(this.state, id, mode, opts);
    }
    async enqueueRun(id, mode, opts) {
        const result = await runOps.enqueueRun(this.state, id, mode, opts);
        if (result.ok && "runnable" in result) {
            // ops.enqueueRun resolves runnable dispositions before crossing the
            // public facade; leaking one would expose an internal scheduler detail.
            throw new Error("cron enqueueRun returned unresolved runnable disposition");
        }
        return result;
    }
    getJob(id) {
        return this.state.store?.jobs.find((job) => job.id === id);
    }
    /** In-memory job snapshot; undefined until the store is loaded. */
    getLoadedJobs() {
        return this.state.store?.jobs;
    }
    async readJob(id) {
        return await readOps.readJob(this.state, id);
    }
    async readScratch(id) {
        return await readOps.readScratch(this.state, id);
    }
    async writeScratch(id, params) {
        return await readOps.writeScratch(this.state, id, params);
    }
    async recordExternalFailure(id, error, statePatch, source) {
        await readOps.recordExternalFailure(this.state, id, error, statePatch, source);
    }
    async updateExternalState(id, streamScheduleKey, streamSourceIdentity, statePatch) {
        return await readOps.updateExternalState(this.state, id, streamScheduleKey, streamSourceIdentity, statePatch);
    }
    async retireExternalStreamSource(id, streamScheduleKey, streamSourceIdentity) {
        return await readOps.retireExternalStreamSource(this.state, id, streamScheduleKey, streamSourceIdentity);
    }
    async updateExternalCounters(id, counters) {
        await readOps.updateExternalCounters(this.state, id, counters);
    }
    getDefaultAgentId() {
        return this.state.deps.defaultAgentId;
    }
    wake(opts) {
        return runOps.wakeNow(this.state, opts);
    }
}
