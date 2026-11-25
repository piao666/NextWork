import { randomUUID } from 'node:crypto';

import type Database from 'better-sqlite3';

import {
  type DistillationInput, type DistillationJob, type DistillationPlan, DistillationStatus, type DistillationWorkflow, type ExperienceUnit,
} from '../../shared/agentDistillation/contracts';
import type { DistillationArtifacts } from './artifacts';
import { logDistillationResult } from './diagnostics';
import type { DistillationPrompts } from './prompts';
import type { SkillReuseSnapshot } from './skillReuse/service';
import type { V13Checkpoint } from './v13/pipeline';
import type { TwoPhaseCheckpoint } from './v13/twoPhase';

export interface StoredJob {
  skillReuse?: SkillReuseSnapshot;
  workflow?: DistillationWorkflow;
  twoPhase?: TwoPhaseCheckpoint;
  listSessionId?: string;
  v13?: V13Checkpoint;
  accountFacts?: Record<string, string>;
  owner: string;
  input: DistillationInput;
  job: DistillationJob;
  prompts: DistillationPrompts;
  plan?: DistillationPlan;
  candidates: Record<string, ExperienceUnit[]>;
  artifacts?: DistillationArtifacts;
  prepared: boolean;
  publicationPending?: boolean;
  published?: boolean;
  runtimeModel?: string;
  accepted?: ExperienceUnit[];
  quarantined?: ExperienceUnit[];
  reconciledCount?: number;
}

export class DistillationStore {
  private readonly listSessionId = randomUUID();

  constructor(private readonly db: Database.Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS agent_distillation_jobs (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, request_id TEXT NOT NULL,
      payload TEXT NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(owner, request_id)
    ); CREATE TABLE IF NOT EXISTS agent_profile_versions (
      agent_id TEXT NOT NULL, revision TEXT NOT NULL, payload TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY(agent_id, revision)
    ); CREATE TABLE IF NOT EXISTS agent_distillation_job_summaries (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, agent_id TEXT NOT NULL,
      job TEXT NOT NULL, icon TEXT NOT NULL, status TEXT NOT NULL,
      has_file_errors INTEGER NOT NULL, list_session_id TEXT NOT NULL,
      needs_recovery INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_distillation_summary_owner_updated
      ON agent_distillation_job_summaries(owner, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_distillation_summary_agent
      ON agent_distillation_job_summaries(agent_id);`);
    this.migrateSummaries();
    const rows = db.prepare('SELECT id, owner FROM agent_distillation_job_summaries WHERE needs_recovery=1')
      .all() as Array<{ id: string; owner: string }>;
    for (const row of rows) {
      const stored = this.get(row.id, row.owner);
      if (!stored) continue;
      if (stored.publicationPending) db.prepare('UPDATE agents SET enabled=0 WHERE id=?').run(stored.job.agentId);
      if (stored.job.status === DistillationStatus.Running || stored.job.status === DistillationStatus.Queued
        || (stored.prompts.v13 && stored.job.status === DistillationStatus.AwaitingReview)) {
        stored.job.status = stored.published ? DistillationStatus.Succeeded : DistillationStatus.Interrupted;
        stored.job.reviewCount = 0;
        stored.job.activeModelRequests = [];
        stored.job.modelStartedAt = undefined;
        this.save(stored);
        logDistillationResult(stored, randomUUID());
      }
    }
  }

  save(stored: StoredJob): void {
    stored.listSessionId = this.listSessionId;
    stored.job.updatedAt = Date.now();
    this.db.transaction(() => {
      this.db.prepare(`INSERT INTO agent_distillation_jobs(id, owner, request_id, payload, updated_at)
        VALUES(?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload, updated_at=excluded.updated_at`)
        .run(stored.job.id, stored.owner, stored.input.requestId, JSON.stringify(stored), stored.job.updatedAt);
      this.saveSummary(stored);
    })();
  }

  private migrateSummaries(): void {
    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM agent_distillation_job_summaries
        WHERE id NOT IN (SELECT id FROM agent_distillation_jobs)`).run();
      const missing = this.db.prepare(`SELECT jobs.id, jobs.owner, jobs.updated_at FROM agent_distillation_jobs jobs
        LEFT JOIN agent_distillation_job_summaries summary ON summary.id=jobs.id
        WHERE summary.id IS NULL OR summary.updated_at<>jobs.updated_at OR summary.owner<>jobs.owner`)
        .all() as Array<{ id: string; owner: string; updated_at: number }>;
      for (const row of missing) {
        const stored = this.get(row.id, row.owner);
        if (stored) this.saveSummary(stored, row.updated_at);
      }
    })();
  }

  private saveSummary(stored: StoredJob, updatedAt = stored.job.updatedAt): void {
    const needsRecovery = stored.publicationPending || stored.job.status === DistillationStatus.Running
      || stored.job.status === DistillationStatus.Queued
      || (stored.prompts.v13 && stored.job.status === DistillationStatus.AwaitingReview);
    this.db.prepare(`INSERT INTO agent_distillation_job_summaries
      (id, owner, agent_id, job, icon, status, has_file_errors, list_session_id, needs_recovery, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET
      owner=excluded.owner, agent_id=excluded.agent_id, job=excluded.job, icon=excluded.icon,
      status=excluded.status, has_file_errors=excluded.has_file_errors, list_session_id=excluded.list_session_id,
      needs_recovery=excluded.needs_recovery, updated_at=excluded.updated_at`)
      .run(stored.job.id, stored.owner, stored.job.agentId, JSON.stringify(stored.job), stored.input.icon ?? '',
        stored.job.status, Number(stored.job.files.some(file => !!file.errorCode)), stored.listSessionId ?? '',
        Number(!!needsRecovery), updatedAt);
  }

  get(id: string, owner: string): StoredJob | undefined {
    const row = this.db.prepare('SELECT payload FROM agent_distillation_jobs WHERE id=? AND owner=?').get(id, owner) as { payload: string } | undefined;
    return row ? JSON.parse(row.payload) : undefined;
  }

  findRequest(requestId: string, owner: string): StoredJob | undefined {
    const row = this.db.prepare('SELECT payload FROM agent_distillation_jobs WHERE request_id=? AND owner=?').get(requestId, owner) as { payload: string } | undefined;
    return row ? JSON.parse(row.payload) : undefined;
  }

  ownerForAgent(agentId: string): string | undefined {
    const row = this.db.prepare('SELECT owner FROM agent_distillation_job_summaries WHERE agent_id=? LIMIT 1').get(agentId) as { owner: string } | undefined;
    return row?.owner;
  }

  list(owner: string): DistillationJob[] {
    const rows = this.db.prepare(`SELECT job, icon FROM agent_distillation_job_summaries WHERE owner=?
      AND ((status NOT IN (?, ?) AND NOT (status=? AND has_file_errors=1)) OR list_session_id=?)
      ORDER BY updated_at DESC LIMIT 50`).all(owner, DistillationStatus.Failed, DistillationStatus.Interrupted,
      DistillationStatus.Succeeded, this.listSessionId) as Array<{ job: string; icon: string | null }>;
    return rows.map(row => ({ ...JSON.parse(row.job) as DistillationJob, icon: row.icon ?? '' }));
  }

  saveProfile(agentId: string, revision: string, payload: unknown): void {
    this.db.prepare('INSERT OR IGNORE INTO agent_profile_versions(agent_id, revision, payload, created_at) VALUES (?, ?, ?, ?)')
      .run(agentId, revision, JSON.stringify(payload), Date.now());
  }
}
