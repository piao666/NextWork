import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { DistillationWarning, DistillationWorkflow } from '../../shared/agentDistillation/contracts';
import {
DISTILLATION_EXTENSIONS,
DistillationErrorCode,   type DistillationInput, distillationInputSchema, type DistillationJob, DistillationLimits,   DistillationStage, DistillationStatus,
  type DocumentBlock, extractionSchema, isDistillationActive, type ParsedDocument,
planSchema, } from '../../shared/agentDistillation/contracts';
import { distillationProgress } from '../../shared/agentDistillation/progress';
import { ResolutionContract } from '../../shared/agentDistillation/v131';
import { renderArtifacts, upgradeDefaultUserProfile } from './artifacts';
import { logDistillationResult, logDistillationStarted } from './diagnostics';
import { checkCancelled, DistillationError, errorCode } from './errors';
import {
  applyExperienceDecision, chunkBlocks, type GenerateText, generateValidated, materializeExperience,
MergeDecision,   mergeDecisionSchema, planModelInput, reconciliationInput, validateEvidence, validateMergeDecision,
} from './generation';
import { assertReferenceKnowledge, prepareKnowledgeReferences } from './knowledgeReferences';
import { retryModelRequest } from './modelRetry';
import { type DistillationPrompts, promptFingerprint } from './prompts';
import { modelRequestTimeoutMs } from './requestPolicy';
import { DistillationStore, type StoredJob } from './store';
import { pickAccountFacts } from './v13/account';
import { runV13Pipeline } from './v13/pipeline';
import { runTwoPhasePipeline } from './v13/twoPhase';
import { recognizeDocumentImages } from './vision';

export interface DistillationDependencies {
  root: string;
  owner: () => string;
  account?: () => Record<string, unknown> | null;
  prompts: () => DistillationPrompts;
  generate: GenerateText;
  parse: (filePath: string, signal: AbortSignal, selectedModel?: string) => Promise<ParsedDocument>;
  imageText: (filePath: string, prompts: DistillationPrompts, signal: AbortSignal, expectedModel?: string, selectedModel?: string, imageData?: Uint8Array, locator?: string) => Promise<string>;
  model?: () => string;
  runtimeModel?: () => string;
  modelLimits?: (model?: string) => { contextWindow?: number; maxTokens?: number } | undefined;
  publish: (stored: StoredJob, signal: AbortSignal) => Promise<void>;
  prepareSkills?: (stored: StoredJob, signal: AbortSignal, generate: GenerateText) => Promise<void>;
}

export class DistillationService {
  private readonly running = new Map<string, AbortController>();
  private queue = Promise.resolve();

  constructor(private readonly store: DistillationStore, private readonly deps: DistillationDependencies) {}

  start(raw: DistillationInput): DistillationJob {
    const parsed = distillationInputSchema.safeParse(raw);
    if (!parsed.success) throw new DistillationError(DistillationErrorCode.InvalidInput);
    const input = parsed.data;
    const owner = this.deps.owner();
    const existing = this.store.findRequest(input.requestId, owner);
    if (existing) return existing.job;
    const prompts = this.deps.prompts();
    const id = crypto.randomUUID();
    const stored: StoredJob = {
      workflow: prompts.v13?.resolutionContract === ResolutionContract.V131 ? DistillationWorkflow.BaseThenExperience : undefined,
      accountFacts: prompts.v13 ? pickAccountFacts(this.deps.account?.() ?? null) : undefined,
      owner, input, prompts, prepared: false, candidates: {}, runtimeModel: input.model || this.deps.runtimeModel?.(),
      job: { id, agentId: `twin-${id}`, name: input.name, icon: input.icon, status: DistillationStatus.Queued,
        stage: DistillationStage.Prepare, completed: 0, total: input.files.length,
        files: [], warnings: [], createdAt: Date.now(), updatedAt: Date.now(),
        promptVersion: promptFingerprint(prompts), model: '' },
    };
    this.store.save(stored);
    this.enqueue(stored);
    return structuredClone(stored.job);
  }

  list(): DistillationJob[] { return this.store.list(this.deps.owner()); }

  retry(id: string): DistillationJob {
    const stored = this.get(id);
    if (this.running.has(id) || isDistillationActive(stored.job.status) || stored.job.status === DistillationStatus.Succeeded) return stored.job;
    stored.job.status = DistillationStatus.Queued;
    stored.job.errorCode = undefined;
    this.store.save(stored);
    this.enqueue(stored);
    return stored.job;
  }

  cancel(id: string): DistillationJob {
    const stored = this.get(id);
    if (stored.job.status === DistillationStatus.Succeeded) return stored.job;
    if (stored.job.stage === DistillationStage.Publish && this.running.has(id)) throw new DistillationError(DistillationErrorCode.Publishing);
    this.running.get(id)?.abort();
    stored.job.status = DistillationStatus.Cancelled;
    this.store.save(stored);
    return stored.job;
  }

  private get(id: string): StoredJob {
    const stored = this.store.get(id, this.deps.owner());
    if (!stored) throw new DistillationError(DistillationErrorCode.NotFound);
    return stored;
  }

  private enqueue(stored: StoredJob): void {
    this.queue = this.queue.catch(() => {}).then(async () => {
      const current = this.store.get(stored.job.id, stored.owner);
      if (current?.job.status !== DistillationStatus.Queued) return;
      await this.execute(current);
    });
  }

  private async execute(stored: StoredJob): Promise<void> {
    const runId = crypto.randomUUID();
    const startedAt = Date.now();
    const controller = new AbortController();
    this.running.set(stored.job.id, controller);
    const signal = controller.signal;
    const activeCalls = new Map<number, NonNullable<DistillationJob['activeModelRequests']>[number]>();
    let modelSequence = stored.job.modelCalls ?? 0;
    const assertActive = (): void => {
      checkCancelled(signal);
      if (this.deps.owner() !== stored.owner) throw new DistillationError(DistillationErrorCode.AccountChanged);
    };
    const stage = (value: DistillationStage, completed = 0, total = 0): void => {
      assertActive();
      stored.job.stage = value; stored.job.completed = completed; stored.job.total = total;
      stored.job.progressPercent = distillationProgress(stored.job);
      this.store.save(stored);
    };
    const generateOnce: GenerateText = async request => {
      assertActive();
      const startedAt = Date.now();
      const call = ++modelSequence;
      const requestStage = request.stage ?? (stored.prompts.v13 ? stored.job.stage : undefined);
      const requestState = { id: call, extractionKey: request.extractionKey, stage: requestStage, startedAt, timeoutMs: modelRequestTimeoutMs(request.extractionKey, requestStage) };
      activeCalls.set(call, requestState);
      stored.job.activeModelRequests = [...activeCalls.values()];
      stored.job.modelStartedAt = Math.min(...stored.job.activeModelRequests.map(item => item.startedAt));
      stored.job.modelCalls = (stored.job.modelCalls ?? 0) + 1;
      stored.job.modelAttempt = request.attempt ?? 1;
      this.store.save(stored);
      console.log(`[Distillation] Model request started job=${stored.job.id} stage=${stored.job.stage} task=${request.extractionKey ?? stored.job.stage} call=${stored.job.modelCalls} attempt=${request.attempt ?? 1} timeoutMs=${requestState.timeoutMs} systemChars=${request.system.length} inputChars=${request.input.length}`);
      try {
        const result = await this.deps.generate({ ...request, stage: requestStage, expectedModel: stored.job.model, selectedModel: stored.input.model || stored.runtimeModel });
        assertActive();
        const model = this.deps.model?.();
        if (stored.job.model && model && model !== stored.job.model) throw new DistillationError(DistillationErrorCode.Conflict);
        if (model) stored.job.model = model;
        return result;
      } catch (error) {
        if (error instanceof DistillationError && error.code === DistillationErrorCode.Timeout) stored.job.failedModelRequest = { extractionKey: request.extractionKey, stage: requestStage, timeoutMs: requestState.timeoutMs };
        console.warn(`[Distillation] Model request failed job=${stored.job.id} task=${request.extractionKey ?? stored.job.stage} call=${call} code=${errorCode(error)}`);
        throw error;
      } finally {
        const duration = Date.now() - startedAt;
        stored.job.modelDurationMs = (stored.job.modelDurationMs ?? 0) + duration;
        activeCalls.delete(call);
        stored.job.activeModelRequests = [...activeCalls.values()];
        stored.job.modelStartedAt = activeCalls.size ? Math.min(...stored.job.activeModelRequests.map(item => item.startedAt)) : undefined;
        this.store.save(stored);
        console.log(`[Distillation] Model request ended job=${stored.job.id} stage=${stored.job.stage} task=${request.extractionKey ?? stored.job.stage} call=${call} durationMs=${duration}`);
      }
    };
    const generate: GenerateText = request => retryModelRequest(() => generateOnce(request), signal, assertActive,
      (attempt, delayMs) => console.warn(`[Distillation] Retrying transient model request job=${stored.job.id} stage=${request.stage ?? stored.job.stage} task=${request.extractionKey ?? request.stage ?? stored.job.stage} retry=${attempt} delayMs=${delayMs}`));
    try {
      logDistillationStarted(stored, runId, startedAt);
      if (stored.published) {
        stored.job.status = DistillationStatus.Succeeded;
        this.store.save(stored);
        return;
      }
      stored.job.status = DistillationStatus.Running;
      stored.job.errorCode = undefined;
      stored.job.diagnostic = undefined;
      stored.job.modelStartedAt = undefined;
      stored.job.activeModelRequests = [];
      stored.job.failedModelRequest = undefined;
      stage(DistillationStage.Prepare, 0, stored.input.files.length);
      const directory = path.join(this.deps.root, stored.job.id);
      await fs.mkdir(directory, { recursive: true });
      if (!stored.prepared) {
        for (let index = 0; index < stored.input.files.length; index += 1) {
          assertActive();
          const input = stored.input.files[index];
          const extension = path.extname(input.name).slice(1).toLowerCase();
          if (!DISTILLATION_EXTENSIONS.includes(extension)) throw new DistillationError(DistillationErrorCode.Unsupported);
          const id = `file-${index + 1}.${extension}`;
          const target = path.join(directory, id);
          const cached = stored.job.files.find(file => file.id === id);
          if (cached) {
            const hash = crypto.createHash('sha256').update(await fs.readFile(target)).digest('hex');
            if (hash !== cached.hash) throw new DistillationError(DistillationErrorCode.SourceMismatch);
            continue;
          }
          const info = await fs.lstat(input.path);
          if (!info.isFile() || info.isSymbolicLink()) throw new DistillationError(DistillationErrorCode.Security);
          if (info.size > DistillationLimits.FileBytes) throw new DistillationError(DistillationErrorCode.TooLarge);
          await fs.copyFile(input.path, target);
          const content = await fs.readFile(target);
          if (content.length !== info.size) throw new DistillationError(DistillationErrorCode.SourceMismatch);
          const hash = crypto.createHash('sha256').update(content).digest('hex');
          stored.job.files.push({ id, name: input.name, note: input.note, size: info.size, hash });
          stage(DistillationStage.Prepare, index + 1, stored.input.files.length);
        }
        stored.prepared = true;
        this.store.save(stored);
      }
      if (stored.prompts.v13) {
        const pipeline = stored.workflow === DistillationWorkflow.BaseThenExperience ? runTwoPhasePipeline : runV13Pipeline;
        const ready = await pipeline({ stored, deps: this.deps, directory, generate, signal, stage, assertActive, save: () => this.store.save(stored) });
        if (!ready) return;
        prepareKnowledgeReferences(stored);
        assertReferenceKnowledge(stored);
        this.store.save(stored);
        await this.deps.prepareSkills?.(stored, signal, generateOnce);
        assertActive();
        stage(DistillationStage.Publish);
        await this.deps.publish(stored, signal);
        assertActive();
        stored.job.status = DistillationStatus.Succeeded;
        stage(DistillationStage.Complete, 1, 1);
        return;
      }
      stage(DistillationStage.Plan);
      if (!stored.plan) {
        stored.plan = await generateValidated({ generate, prompts: stored.prompts, system: stored.prompts.plan,
          input: planModelInput(stored.input), schema: planSchema, signal,
          validate: plan => { renderArtifacts(stored.job.agentId, stored.input, plan, []); } });
        this.store.save(stored);
      }
      let visionPagesUsed = 0;
      for (const file of stored.job.files) {
        assertActive();
        if (stored.candidates[file.id]) continue;
        file.errorCode = undefined;
        try {
          stage(DistillationStage.Parse, stored.job.files.indexOf(file), stored.job.files.length);
          const filePath = path.join(directory, file.id);
          const hash = crypto.createHash('sha256').update(await fs.readFile(filePath)).digest('hex');
          if (hash !== file.hash) throw new DistillationError(DistillationErrorCode.SourceMismatch);
          const source = await this.deps.parse(filePath, signal, stored.input.model || stored.runtimeModel);
          const vision = await recognizeDocumentImages({ filePath, parsed: source,
            prompts: stored.prompts, signal, expectedModel: stored.job.model,
            selectedModel: stored.input.model || stored.runtimeModel,
            maxPages: DistillationLimits.DistillationVisionPages - visionPagesUsed, imageText: this.deps.imageText });
          let parsed = vision.parsed;
          visionPagesUsed += vision.recognizedPages;
          file.ocrUsed = vision.recognizedPages > 0 || undefined;
          assertActive();
          file.blockCount = parsed.blocks.length;
          const chunks = chunkBlocks(parsed.blocks);
          const candidates = [];
          for (let index = 0; index < chunks.length; index += 1) {
            stage(DistillationStage.Extract, index, chunks.length);
            const blocks: DocumentBlock[] = chunks[index];
            const cachePath = path.join(directory, `${file.id}.chunk-${index}.json`);
            let result;
            try {
              result = extractionSchema.parse(JSON.parse(await fs.readFile(cachePath, 'utf8')));
              validateEvidence(result.units, blocks, stored.plan.tasks.length);
            } catch {
              result = await generateValidated({ generate, prompts: stored.prompts, system: stored.prompts.extract,
                input: { goal: stored.input.goal, tasks: stored.plan.tasks.map(task => task.name), note: file.note, blocks },
                schema: extractionSchema, signal, validate: value => validateEvidence(value.units, blocks, stored.plan!.tasks.length) });
              await fs.writeFile(cachePath, JSON.stringify(result), { mode: 0o600 });
            }
            candidates.push(...result.units.map(unit => materializeExperience(unit, blocks.find(block => block.id === unit.blockId)!, file.id, file.name)));
            if (candidates.length > 150) throw new DistillationError(DistillationErrorCode.TooLarge);
          }
          stored.candidates[file.id] = candidates;
          file.unitCount = candidates.length;
        } catch (error) {
          assertActive();
          file.errorCode = errorCode(error);
        }
        this.store.save(stored);
      }
      const failedFile = stored.job.files.find(file => file.errorCode);
      if (failedFile) throw new DistillationError(failedFile.errorCode!);
      if (!stored.artifacts) {
        const candidates = Object.values(stored.candidates).flat();
        if (candidates.length > 200) throw new DistillationError(DistillationErrorCode.TooLarge);
        const resumeIndex = stored.reconciledCount ?? 0;
        let accepted: typeof candidates = resumeIndex ? stored.accepted ?? [] : [];
        let quarantined: typeof candidates = resumeIndex ? stored.quarantined ?? [] : [];
        if (!resumeIndex) stored.job.warnings = stored.job.files.some(file => file.ocrUsed) ? [DistillationWarning.OcrReview] : [];
        const checkpoint = (count: number): void => {
          stored.accepted = accepted;
          stored.quarantined = quarantined;
          stored.reconciledCount = count;
          this.store.save(stored);
        };
        for (let index = resumeIndex; index < candidates.length; index += 1) {
          const candidate = candidates[index];
          stage(DistillationStage.Reconcile, index, candidates.length);
          const known = [...accepted, ...quarantined];
          const exact = known.find(unit => unit.id === candidate.id);
          const decision = exact ? { decision: MergeDecision.Duplicate, existingId: exact.id }
            : await generateValidated({ generate, prompts: stored.prompts, system: stored.prompts.reconcile,
              input: { context: reconciliationInput(stored.plan, known, candidate), originalRequirements: planModelInput(stored.input) },
              schema: mergeDecisionSchema, signal, validate: value => validateMergeDecision(value, known) });
          const blocked = quarantined.find(unit => unit.id === decision.existingId || (unit.key === candidate.key && unit.target === candidate.target && unit.taskIndex === candidate.taskIndex));
          if (blocked) {
            quarantined.push(candidate);
            stored.job.warnings.push(DistillationWarning.UnresolvedConflict);
            checkpoint(index + 1);
            continue;
          }
          const result = applyExperienceDecision(accepted, candidate, decision, new Date(stored.job.createdAt).toISOString().slice(0, 10));
          if (result.warning === DistillationWarning.UnresolvedConflict) {
            quarantined = [...quarantined, candidate, ...accepted.filter(unit => unit.id === decision.existingId)];
          }
          try {
            renderArtifacts(stored.job.agentId, stored.input, stored.plan, result.units);
            accepted = result.units;
          } catch (error) {
            if (!(error instanceof DistillationError) || error.code !== DistillationErrorCode.InvalidOutput) throw error;
            accepted = result.units.filter(unit => unit.id !== candidate.id);
            stored.job.warnings.push(DistillationWarning.CapacityReview);
          }
          if (result.warning) stored.job.warnings.push(result.warning);
          checkpoint(index + 1);
        }
        stage(DistillationStage.Validate);
        stored.accepted = accepted;
        stored.quarantined = quarantined;
        for (const file of stored.job.files) file.acceptedCount = accepted.filter(unit => unit.sources.some(source => source.fileId === file.id)).length;
        stored.artifacts = renderArtifacts(stored.job.agentId, stored.input, stored.plan, accepted);
        this.store.save(stored);
      }
      if (!stored.publicationPending && !stored.published) {
        upgradeDefaultUserProfile(stored.artifacts);
      }
      await this.deps.prepareSkills?.(stored, signal, generateOnce);
      assertActive();
      stage(DistillationStage.Publish);
      await this.deps.publish(stored, signal);
      assertActive();
      stored.job.status = DistillationStatus.Succeeded;
      stage(DistillationStage.Complete, 1, 1);
    } catch (error) {
      if (error instanceof DistillationError && (error.code === DistillationErrorCode.InvalidOutput || error.code === DistillationErrorCode.MissingFacts || error.code === DistillationErrorCode.TooLarge || error.code === DistillationErrorCode.UnresolvedConflict
        || error.code === DistillationErrorCode.KnowledgeIncomplete || error.code === DistillationErrorCode.BusinessBoundaryInvalid
        || error.code === DistillationErrorCode.ReviewInvalid || error.code === DistillationErrorCode.ProcessingBudget
        || error.code === DistillationErrorCode.SkillCapacity || error.code === DistillationErrorCode.DraftCapacity
        || error.code === DistillationErrorCode.MaterialTooDense)) stored.job.diagnostic = error.message.slice(0, 1200);
      stored.job.errorCode = stored.job.stage === DistillationStage.Publish && !(error instanceof DistillationError)
        ? DistillationErrorCode.PublishFailed : errorCode(error);
      stored.job.status = signal.aborted ? DistillationStatus.Cancelled : DistillationStatus.Failed;
      this.store.save(stored);
      console.error(`[Distillation] Job ${stored.job.id} failed at ${stored.job.stage}`, error);
    } finally {
      this.running.delete(stored.job.id);
      try { logDistillationResult(stored, runId, startedAt); }
      catch (error) { console.warn(`[Distillation] Could not record diagnostics job=${stored.job.id}`, error); }
    }
  }
}
