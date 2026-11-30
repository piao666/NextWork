import type { DistillationJob } from '../../shared/agentDistillation/contracts';
import { sanitizeTextForLog } from '../libs/sanitizeForLog';
import { loadDistillationPrompts } from './prompts';
import type { StoredJob } from './store';

const detailLimit = 1200;
const chunkSize = 240;
const protocolVersion = 'source-and-coverage-recovery-v3';
export const DistillationDiagnosticEvent = {
  Started: 'started', Result: 'result', File: 'file', Validation: 'validation',
} as const;
type DiagnosticEvent = typeof DistillationDiagnosticEvent[keyof typeof DistillationDiagnosticEvent];

function safeText(value: string, limit = chunkSize): string {
  return sanitizeTextForLog(value)
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[email]')
    .replace(/(?<!\d)(?:\+?86[- ]?)?1[3-9]\d{9}(?!\d)/g, '[phone]')
    .replace(/[\r\n\t]/g, ' ').slice(0, limit);
}

function detailChunks(detail = ''): string[] {
  const safe = safeText(detail, detailLimit);
  return Array.from({ length: Math.ceil(safe.length / chunkSize) }, (_, index) => safe.slice(index * chunkSize, (index + 1) * chunkSize));
}

function write(event: DiagnosticEvent, jobId: string, data: Record<string, unknown>): void {
  try { console.log(`[DistillationDiagnostics] ${event} job=${jobId}`, data); }
  catch { return; }
}

export function logDistillationValidation(job: DistillationJob, issue: NonNullable<DistillationJob['validationIssues']>[number]): void {
  write(DistillationDiagnosticEvent.Validation, job.id, {
    at: issue.at, stage: issue.stage, phase: issue.phase, task: issue.extractionKey, attempt: issue.attempt,
    modelCall: issue.modelCall, protocolVersion, detailChunks: detailChunks(issue.detail),
  });
}

export function logDistillationStarted(stored: StoredJob, runId: string, startedAt: number): void {
  write(DistillationDiagnosticEvent.Started, stored.job.id, {
    runId, startedAt, protocolVersion, name: safeText(stored.job.name), agentId: stored.job.agentId,
    requestedModel: safeText(stored.input.model || stored.runtimeModel || ''),
    promptVersion: safeText(stored.job.promptVersion), adapterVersion: loadDistillationPrompts().version,
    previousModelCalls: stored.job.modelCalls ?? 0, uploadCount: stored.input.files.length,
  });
}

export function logDistillationResult(stored: StoredJob, runId: string, startedAt?: number): void {
  const job = stored.job;
  write(DistillationDiagnosticEvent.Result, job.id, {
    runId, at: Date.now(), protocolVersion, validationCounts: job.validationCounts, name: safeText(job.name), agentId: job.agentId,
    status: job.status, stage: job.stage, phase: job.phase, workflow: stored.workflow, errorCode: job.errorCode,
    model: safeText(job.model || stored.input.model || stored.runtimeModel || ''), promptVersion: safeText(job.promptVersion),
    elapsedMs: startedAt === undefined ? undefined : Math.max(0, Date.now() - startedAt),
    cumulativeModelCalls: job.modelCalls ?? 0, cumulativeModelDurationMs: job.modelDurationMs ?? 0,
    failedRequest: job.failedModelRequest, warnings: job.warnings, pendingCapabilityCount: job.pendingCapabilities?.length ?? 0,
    fileCount: job.files.length, skippedFileCount: job.files.filter(file => file.errorCode).length,
    longMaterial: job.longMaterial,
    detailChunks: detailChunks(job.diagnostic),
  });
  for (const file of job.files) {
    write(DistillationDiagnosticEvent.File, job.id, {
      runId, id: file.id, name: safeText(file.name), size: file.size, errorCode: file.errorCode,
      extracted: file.extractionComplete ?? false, excluded: file.excluded ?? false,
      blockCount: file.blockCount, unitCount: file.unitCount, acceptedCount: file.acceptedCount, ocrUsed: file.ocrUsed,
    });
  }
  for (const issue of (job.validationIssues ?? []).slice(-10)) logDistillationValidation(job, issue);
}
