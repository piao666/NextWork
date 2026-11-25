import crypto from 'node:crypto';

import { DistillationErrorCode } from '../../../shared/agentDistillation/contracts';
import { checkCancelled, DistillationError } from '../errors';
import { BusinessRiskRejection } from '../v131/businessRisk';

export const IncrementalIssueKind = { Boundary: 'boundary', Coverage: 'coverage' } as const;
export interface IncrementalReviewIssue { kind: typeof IncrementalIssueKind[keyof typeof IncrementalIssueKind]; key: string; detail: string }
export const IncrementalReviewLimits = { Rounds: 6, SameIssue: 3 } as const;

export async function collectIncrementalIssues(options: {
  signal: AbortSignal; boundary: () => Promise<void>; coverage: () => Promise<IncrementalReviewIssue[]>;
}): Promise<IncrementalReviewIssue[]> {
  checkCancelled(options.signal);
  const issues: IncrementalReviewIssue[] = [];
  try { await options.boundary(); }
  catch (error) {
    if (!(error instanceof BusinessRiskRejection)) throw error;
    issues.push(...error.issues.map(issue => ({ kind: IncrementalIssueKind.Boundary,
      key: `boundary:${issue.path}:${issue.category ?? ''}:${issue.source?.id ?? ''}`, detail: error.describe(issue) })));
  }
  checkCancelled(options.signal);
  issues.push(...await options.coverage());
  checkCancelled(options.signal);
  return issues;
}

export class IncrementalReviewRecovery {
  private rounds = 0;
  private candidates = new Map<string, IncrementalReviewIssue[]>();
  private attempts = new Map<string, number>();

  previousIssues(candidate: unknown): IncrementalReviewIssue[] | undefined {
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify(candidate)).digest('hex');
    const issues = this.candidates.get(fingerprint);
    return issues ? structuredClone(issues) : undefined;
  }

  record(candidate: unknown, issues: IncrementalReviewIssue[]): { retry: boolean; reason: string } {
    this.rounds += 1;
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify(candidate)).digest('hex');
    const unchanged = this.candidates.has(fingerprint);
    this.candidates.set(fingerprint, structuredClone(issues));
    for (const key of new Set(issues.map(issue => issue.key))) this.attempts.set(key, (this.attempts.get(key) ?? 0) + 1);
    const repeated = issues.some(issue => this.attempts.get(issue.key)! >= IncrementalReviewLimits.SameIssue);
    return { retry: !unchanged && !repeated && this.rounds < IncrementalReviewLimits.Rounds,
      reason: unchanged ? 'Repair made no progress or returned to an earlier candidate'
        : repeated ? 'The same issue persists after targeted repairs' : 'Bounded review recovery exhausted' };
  }
}

export class IncrementalReviewError extends DistillationError {
  constructor(public readonly issues: IncrementalReviewIssue[], reason: string) {
    super(issues.some(issue => issue.kind === IncrementalIssueKind.Boundary)
      ? DistillationErrorCode.BusinessBoundaryInvalid : DistillationErrorCode.KnowledgeIncomplete,
    `${reason}\n${issues.map(issue => issue.detail).join('\n')}`);
  }
}
