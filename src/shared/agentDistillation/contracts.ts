import { z } from 'zod';

import { containsAgentsManagedMarker } from '../agent/agentsMd';
import type { MaterialInspection, MaterialInspectionInput } from './materialPreflight';
import type { SkillReuseReport } from './skillReuse';
import type { ExtractionKey } from './v13';

export { AGENTS_MANAGED_MARKER } from '../agent/agentsMd';

export const DistillationIpc = {
  Start: 'agents:distillation:start',
  List: 'agents:distillation:list',
  Retry: 'agents:distillation:retry',
  Cancel: 'agents:distillation:cancel',
  InspectFiles: 'agents:distillation:inspect-files',
  CancelInspection: 'agents:distillation:cancel-inspection',
  ProfileRead: 'agents:profile:read',
  ProfileSave: 'agents:profile:save',
} as const;

export const DistillationStatus = {
  Queued: 'queued', Running: 'running', Failed: 'failed', Interrupted: 'interrupted',
  Cancelled: 'cancelled', Succeeded: 'succeeded', AwaitingReview: 'awaiting_review',
} as const;
export type DistillationStatus = typeof DistillationStatus[keyof typeof DistillationStatus];

export const DistillationStage = {
  Prepare: 'prepare', Plan: 'plan', Parse: 'parse', Extract: 'extract',
  Reconcile: 'reconcile', Validate: 'validate', Publish: 'publish', Complete: 'complete', Review: 'review', Render: 'render', Resolve: 'resolve', Verify: 'verify',
} as const;
export type DistillationStage = typeof DistillationStage[keyof typeof DistillationStage];

export const DistillationWorkflow = { BaseThenExperience: 'base-then-experience-v1' } as const;
export type DistillationWorkflow = typeof DistillationWorkflow[keyof typeof DistillationWorkflow];
export const DistillationPhase = { Base: 'base', Experience: 'experience', Publication: 'publication' } as const;
export type DistillationPhase = typeof DistillationPhase[keyof typeof DistillationPhase];

export const DistillationWarning = {
  SkillReuseDeferred: 'skill_reuse_deferred', SkillReuseReview: 'skill_reuse_review',
  PendingCapabilities: 'pending_capabilities',
  FutureRule: 'future_rule', RejectedRule: 'rejected_rule', SupersededRule: 'superseded_rule',
  UnresolvedConflict: 'unresolved_conflict', CapacityReview: 'capacity_review', OcrReview: 'ocr_review',
} as const;

export const DistillationErrorCode = {
  InvalidInput: 'invalid_input', InvalidOutput: 'invalid_output', Unsupported: 'unsupported',
  ProfileEmpty: 'profile_empty',
  KnowledgeIncomplete: 'knowledge_incomplete', BusinessBoundaryInvalid: 'business_boundary_invalid',
  ReviewInvalid: 'review_invalid', ProcessingBudget: 'processing_budget',
  TooLarge: 'too_large', MaterialTooLarge: 'material_too_large', MaterialTooDense: 'material_too_dense',
  SkillCapacity: 'skill_capacity', DraftCapacity: 'draft_capacity',
  VisionPagesExceeded: 'vision_pages_exceeded',
  Empty: 'empty', ParseFailed: 'parse_failed', OcrRequired: 'ocr_required',
  ConversionUnavailable: 'conversion_unavailable', ModelUnavailable: 'model_unavailable',
  ModelFailed: 'model_failed', Timeout: 'timeout', Cancelled: 'cancelled',
  SourceMismatch: 'source_mismatch', Conflict: 'conflict', Security: 'security',
  Publishing: 'publishing',
  PublishFailed: 'publish_failed', AccountChanged: 'account_changed', NotFound: 'not_found',
  MissingFacts: 'missing_facts', UnresolvedConflict: 'unresolved_conflict',
} as const;
export type DistillationErrorCode = typeof DistillationErrorCode[keyof typeof DistillationErrorCode];

export const ProfileFile = {
  Agents: 'AGENTS.md', Identity: 'IDENTITY.md', Soul: 'SOUL.md', User: 'USER.md',
} as const;
export type ProfileFile = typeof ProfileFile[keyof typeof ProfileFile];
export const PROFILE_FILES = Object.values(ProfileFile);
export const DISTILLED_SKILL_PREFIX = 'distilled-';
export const DistillationLimits = {
  Name: 20, Goal: 4000, TaskPlan: 12000, InitialSoulCharacters: 12000, Note: 1000, FileCount: 10,
  FileBytes: 20 * 1024 * 1024, ExpandedBytes: 64 * 1024 * 1024,
  MaterialCharacters: 500_000,
  PdfVisionPages: 20, PdfVisionPageBytes: 5 * 1024 * 1024, DistillationVisionPages: 20,
  TextCharacters: 2_000_000, ChunkCharacters: 6000, ModelResponseBytes: 256 * 1024,
  TaskCount: 8, ModelTimeoutMs: 120000, ParserTimeoutMs: 120000,
  StructuredExtractionTimeoutMs: 180000,
  ModelOutputTokens: 8192, ResolvedOutputTokens: 16384,
} as const;
export const DISTILLATION_EXTENSIONS = ['jpg', 'jpeg', 'png', 'pdf', 'ppt', 'pptx', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'txt', 'md'];

export const initialProfileSchema = z.object({
  [ProfileFile.Agents]: z.string().max(8000),
  [ProfileFile.Identity]: z.string().max(600),
  [ProfileFile.Soul]: z.string().max(DistillationLimits.InitialSoulCharacters),
  [ProfileFile.User]: z.string().max(4000),
}).partial().strict().refine(files => Object.values(files).every(content => content === undefined
  || (!containsAgentsManagedMarker(content) && !content.includes('\0'))));
export type InitialProfile = z.infer<typeof initialProfileSchema>;
export const initialIMBindingsSchema = z.array(z.string().min(1).max(200)).max(100);

const singleLine = z.string().trim().min(1).max(180).refine(value => !/[\r\n]/.test(value));
export const distillationInputSchema = z.object({
  requestId: z.string().uuid(),
  name: z.string().trim().min(1).refine(value => Array.from(value).length <= DistillationLimits.Name),
  model: z.string().trim().max(300).default(''),
  goal: z.string().trim().min(1),
  taskPlan: z.string().max(DistillationLimits.TaskPlan).default(''),
  icon: z.string().max(2_000_000).default(''),
  files: z.array(z.object({
    path: z.string().min(1).max(4096), name: z.string().min(1).max(255),
    note: z.string().max(DistillationLimits.Note).default(''),
  }).strict()).max(DistillationLimits.FileCount).default([]),
  skillIds: z.array(z.string().min(1).max(160)).max(100).default([]),
  collaboratorAgentIds: z.array(z.string().min(1).max(160)).max(100).default([]),
  initialProfile: initialProfileSchema.optional(),
  imBindings: initialIMBindingsSchema.optional(),
}).strict();
export type DistillationInput = z.infer<typeof distillationInputSchema>;

export const planSchema = z.object({
  mission: singleLine,
  exclusions: z.array(singleLine).max(12),
  rules: z.array(singleLine).max(24),
  escalations: z.array(singleLine).max(12),
  tasks: z.array(z.object({
    name: singleLine, trigger: singleLine, exclusions: singleLine,
    inputs: z.array(singleLine).min(1).max(8),
    steps: z.array(singleLine).min(3).max(9),
    outputs: z.array(singleLine).min(1).max(6),
    checks: z.array(singleLine).min(3).max(6),
    cautions: z.array(singleLine).max(5),
  }).strict()).min(1).max(DistillationLimits.TaskCount),
}).strict();
export type DistillationPlan = z.infer<typeof planSchema>;

export const ExperienceTarget = { Rule: 'rule', Escalation: 'escalation', Task: 'task' } as const;
export type ExperienceTarget = typeof ExperienceTarget[keyof typeof ExperienceTarget];
export const experienceSchema = z.object({
  key: singleLine, text: z.string().trim().min(1).max(400),
  target: z.enum(Object.values(ExperienceTarget)), taskIndex: z.number().int().min(0).max(7),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  blockId: z.string().min(1).max(120), quote: z.string().trim().min(1).max(1500),
}).strict();
export const extractionSchema = z.object({ units: z.array(experienceSchema).max(30) }).strict();
export type ExperienceCandidate = z.infer<typeof experienceSchema>;
export interface ExperienceUnit extends ExperienceCandidate {
  id: string;
  sources: Array<{ fileId: string; fileName: string; locator: string; quote: string }>;
}
export interface DocumentBlock { id: string; locator: string; text: string }
export interface ParsedDocument {
  blocks: DocumentBlock[];
  recognizedPages?: number;
  image?: boolean;
  pageImages?: Array<{ locator: string; data: Uint8Array }>;
}
export interface DistillationFile {
  extractionComplete?: boolean;
  excluded?: boolean;
  id: string; name: string; note: string; size: number; hash: string;
  errorCode?: DistillationErrorCode; blockCount?: number; unitCount?: number; acceptedCount?: number; ocrUsed?: boolean;
}
export interface DistillationJob {
  skillReuse?: SkillReuseReport;
  longMaterial?: { sourceCharacters: number; batches: number; ignored: number; completedBatches?: number; totalBatches?: number;
    requests?: number; requestLimit?: number; referenceFacts?: number };
  progressPercent?: number;
  phase?: DistillationPhase;
  icon?: string;
  activeModelRequests?: Array<{ id: number; extractionKey?: ExtractionKey; stage?: DistillationStage; startedAt: number; timeoutMs: number }>;
  failedModelRequest?: { extractionKey?: ExtractionKey; stage?: DistillationStage; timeoutMs: number };
  validationIssues?: Array<{ stage: DistillationStage; phase?: DistillationPhase; modelCall?: number;
    extractionKey?: ExtractionKey; attempt: number; detail: string; at: number }>;
  validationCounts?: Record<string, number>;
  pendingCapabilities?: string[];
  modelAttempt?: number;
  reviewCount?: number; diagnostic?: string;
  modelCalls?: number; modelStartedAt?: number; modelDurationMs?: number;
  id: string; agentId: string; name: string; status: DistillationStatus; stage: DistillationStage;
  completed: number; total: number; files: DistillationFile[];
  warnings: string[]; errorCode?: DistillationErrorCode;
  createdAt: number; updatedAt: number; promptVersion: string; model: string;
}
export interface ProfileSnapshot {
  agentId: string; revision: string; files: Record<ProfileFile, string>;
}
export const AgentProfileMetadataLimits = { Name: 100 } as const;

export const profileSaveSchema = z.object({
  agentId: z.string().min(1).max(160), revision: z.string().min(1).max(100),
  updates: z.object({
    name: z.string().trim().min(1).max(AgentProfileMetadataLimits.Name), description: z.string(),
    model: z.string().max(300), workingDirectory: z.string().max(4096), icon: z.string().max(2_000_000),
    skillIds: z.array(z.string()).max(100), subagentAllowAgentIds: z.array(z.string()).max(100),
    dialogMainTitle: z.string().max(300).optional(), dialogSubTitle: z.string().optional(),
    usageExample: z.string().max(30000).optional(),
    quickCommands: z.array(z.object({ title: z.string(), prompt: z.string(), isDefault: z.boolean().optional() }).strict()).max(100).optional(),
    marketUpdateTime: z.string().max(100).optional(), marketContentUpdateTime: z.string().max(100).optional(),
  }).strict().optional(),
  files: z.object({
    'AGENTS.md': z.string().max(8000), 'IDENTITY.md': z.string().max(600),
    'SOUL.md': z.string().max(3000), 'USER.md': z.string().max(4000),
  }).strict(),
}).strict();
export const marketProfileSaveSchema = profileSaveSchema.extend({
  marketEmployeeId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  files: profileSaveSchema.shape.files.extend({
    [ProfileFile.Agents]: z.string().max(30000),
    [ProfileFile.Identity]: z.string().max(30000),
    [ProfileFile.Soul]: z.string().max(30000),
    [ProfileFile.User]: z.string().max(30000),
  }).refine(files => [files[ProfileFile.Agents], files[ProfileFile.User]]
    .every(content => !containsAgentsManagedMarker(content) && !content.includes('\0'))),
}).strict();
export const profileSaveRequestSchema = z.union([profileSaveSchema, marketProfileSaveSchema]);
export type ProfileSaveInput = z.infer<typeof profileSaveRequestSchema>;
export type DistillationResult<Result> = { success: true; value: Result } | { success: false; errorCode: DistillationErrorCode; detail?: string };
export interface DistillationApi {
  inspectFiles: (input: MaterialInspectionInput) => Promise<DistillationResult<MaterialInspection>>;
  cancelInspection: (requestId: string) => Promise<DistillationResult<void>>;
  start: (input: DistillationInput) => Promise<DistillationResult<DistillationJob>>;
  list: () => Promise<DistillationResult<DistillationJob[]>>;
  retry: (id: string) => Promise<DistillationResult<DistillationJob>>;
  cancel: (id: string) => Promise<DistillationResult<DistillationJob>>;
  readProfile: (agentId: string) => Promise<DistillationResult<ProfileSnapshot>>;
  saveProfile: (input: ProfileSaveInput) => Promise<DistillationResult<ProfileSnapshot>>;
}

export function isDistillationActive(status: DistillationStatus): boolean {
  return status === DistillationStatus.Queued || status === DistillationStatus.Running;
}
