import { randomUUID } from 'node:crypto';

import type Database from 'better-sqlite3';

import {
  type DistillationInput, type DistillationJob, type DistillationPlan, DistillationStatus, type DistillationWorkflow, type ExperienceUnit,
} from '../../shared/agentDistillation/contracts';
import type { DistillationArtifacts } from './artifacts';
import { logDistillationResult } from './diagnostics';
import type { DistillationPrompts } from './prompts';
import type { V13Checkpoint } from './v13/pipeline';
import type { TwoPhaseCheckpoint } from './v13/twoPhase';

export interface StoredJob {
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
    );`);
    const rows = db.prepare('SELECT payload FROM agent_distillation_jobs').all() as Array<{ payload: string }>;
    for (const row of rows) {
      const stored = JSON.parse(row.payload) as StoredJob;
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
    this.db.prepare(`INSERT INTO agent_distillation_jobs(id, owner, request_id, payload, updated_at)
      VALUES(?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload, updated_at=excluded.updated_at`)
      .run(stored.job.id, stored.owner, stored.input.requestId, JSON.stringify(stored), stored.job.updatedAt);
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
    const row = this.db.prepare("SELECT owner FROM agent_distillation_jobs WHERE json_extract(payload, '$.job.agentId')=? LIMIT 1").get(agentId) as { owner: string } | undefined;
    return row?.owner;
  }

  list(owner: string): DistillationJob[] {
    const rows = this.db.prepare(`SELECT json_extract(payload, '$.job') AS job, json_extract(payload, '$.input.icon') AS icon
      FROM agent_distillation_jobs WHERE owner=?
      AND ((json_extract(payload, '$.job.status') NOT IN (?, ?)
        AND NOT (json_extract(payload, '$.job.status')=? AND EXISTS (
          SELECT 1 FROM json_each(payload, '$.job.files') AS file
          WHERE COALESCE(json_extract(file.value, '$.errorCode'), '') <> ''
        ))) OR json_extract(payload, '$.listSessionId')=?)
      ORDER BY updated_at DESC LIMIT 50`).all(owner, DistillationStatus.Failed, DistillationStatus.Interrupted,
      DistillationStatus.Succeeded, this.listSessionId) as Array<{ job: string; icon: string | null }>;
    return rows.map(row => ({ ...JSON.parse(row.job) as DistillationJob, icon: row.icon ?? '' }));
  }

  saveProfile(agentId: string, revision: string, payload: unknown): void {
    this.db.prepare('INSERT OR IGNORE INTO agent_profile_versions(agent_id, revision, payload, created_at) VALUES (?, ?, ?, ?)')
      .run(agentId, revision, JSON.stringify(payload), Date.now());
  }
}
