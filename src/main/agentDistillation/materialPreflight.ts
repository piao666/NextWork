import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { DISTILLATION_EXTENSIONS, DistillationErrorCode, type DistillationInput, distillationInputSchema, DistillationLimits, type ParsedDocument } from '../../shared/agentDistillation/contracts';
import { documentCharacters, type InspectedMaterialFile, type MaterialInspection, type MaterialInspectionInput, materialInspectionSchema, MaterialIssue } from '../../shared/agentDistillation/materialPreflight';
import { EvidenceSource } from '../../shared/agentDistillation/v13';
import { checkCancelled, DistillationError, errorCode } from './errors';
import type { DistillationPrompts } from './prompts';
import { nonEmptyDocument } from './readUpload';
import { assertSafePath } from './safeFiles';
import type { EvidenceInput } from './v13/evidence';
import { LongExperienceLimits, planLongExperience } from './v13/longExperience';
import { materialReferences } from './v13/materialReferences';
import { type ImageText, recognizeDocumentImages } from './vision';

interface Dependencies {
  owner: () => string;
  model: () => string;
  prompts: () => DistillationPrompts;
  parse: (filePath: string, signal: AbortSignal) => Promise<ParsedDocument>;
  imageText: ImageText;
}
interface CachedDocument { document: ParsedDocument; at: number }
const cacheLifetimeMs = 30 * 60 * 1000;

export class MaterialPreflight {
  private readonly cache = new Map<string, CachedDocument>();
  private readonly running = new Map<string, { owner: string; controller: AbortController }>();
  private queue = Promise.resolve();
  private cacheOwner = '';

  constructor(private readonly deps: Dependencies) {}

  cancel(requestId: string): void {
    const running = this.running.get(requestId);
    if (running?.owner === this.deps.owner()) running.controller.abort();
  }

  inspect(raw: MaterialInspectionInput): Promise<MaterialInspection> {
    const parsed = materialInspectionSchema.safeParse(raw);
    if (!parsed.success) return Promise.reject(new DistillationError(DistillationErrorCode.InvalidInput));
    const input = parsed.data;
    if (this.running.has(input.requestId)) return Promise.reject(new DistillationError(DistillationErrorCode.Conflict));
    const controller = new AbortController();
    const owner = this.deps.owner();
    this.running.set(input.requestId, { owner, controller });
    const task = this.queue.then(() => this.inspectFiles(input, owner, controller.signal));
    this.queue = task.then(() => {}, () => {});
    return task.finally(() => { this.running.delete(input.requestId); });
  }

  async validate(raw: DistillationInput): Promise<DistillationInput> {
    const parsed = distillationInputSchema.safeParse(raw);
    if (!parsed.success) throw new DistillationError(DistillationErrorCode.InvalidInput);
    const input = parsed.data;
    if (!input.files.length) return input;
    const report = await this.inspect({ requestId: crypto.randomUUID(), files: input.files, model: input.model });
    if (report.errorCode) throw new DistillationError(report.errorCode);
    return input;
  }

  async parse(filePath: string, signal: AbortSignal, selectedModel?: string): Promise<ParsedDocument> {
    const hash = await this.hash(filePath, signal);
    const document = this.cached(hash, selectedModel || this.deps.model());
    return document ? structuredClone(document) : this.deps.parse(filePath, signal);
  }

  private assertActive(owner: string, signal: AbortSignal): void {
    checkCancelled(signal);
    if (owner !== this.deps.owner()) throw new DistillationError(DistillationErrorCode.AccountChanged);
  }

  private cached(hash: string, model: string): ParsedDocument | undefined {
    const owner = this.deps.owner();
    if (this.cacheOwner !== owner) { this.cache.clear(); this.cacheOwner = owner; }
    for (const [key, cached] of this.cache) {
      if (Date.now() - cached.at > cacheLifetimeMs) this.cache.delete(key);
    }
    return (this.cache.get(`${hash}:${model}`) ?? this.cache.get(`${hash}:text`))?.document;
  }

  private remember(hash: string, model: string, document: ParsedDocument): void {
    const key = `${hash}:${document.recognizedPages ? model : 'text'}`;
    this.cache.delete(key);
    this.cache.set(key, { document, at: Date.now() });
    while (this.cache.size > DistillationLimits.FileCount) this.cache.delete(this.cache.keys().next().value!);
  }

  private async hash(filePath: string, signal: AbortSignal): Promise<string> {
    checkCancelled(signal);
    assertSafePath(filePath);
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) throw new DistillationError(DistillationErrorCode.InvalidInput);
    if (stat.size > DistillationLimits.FileBytes) throw new DistillationError(DistillationErrorCode.TooLarge);
    if (!DISTILLATION_EXTENSIONS.includes(path.extname(filePath).slice(1).toLowerCase())) throw new DistillationError(DistillationErrorCode.Unsupported);
    const data = await fs.readFile(filePath, { signal });
    checkCancelled(signal);
    if (data.byteLength > DistillationLimits.FileBytes) throw new DistillationError(DistillationErrorCode.TooLarge);
    return `${path.extname(filePath).toLowerCase()}:${crypto.createHash('sha256').update(data).digest('hex')}`;
  }

  private async inspectFiles(input: MaterialInspectionInput, owner: string, signal: AbortSignal): Promise<MaterialInspection> {
    this.assertActive(owner, signal);
    const model = input.model || this.deps.model();
    const report: MaterialInspection = { files: [], characters: 0, references: 0, visionPages: 0 };
    const sources: EvidenceInput[] = [];
    for (const [index, file] of input.files.entries()) {
      this.assertActive(owner, signal);
      const result: InspectedMaterialFile = { name: file.name, characters: 0, references: 0, visionPages: 0 };
      report.files.push(result);
      try {
        if (path.extname(file.path).toLowerCase() !== path.extname(file.name).toLowerCase()) throw new DistillationError(DistillationErrorCode.InvalidInput);
        const hash = await this.hash(file.path, signal);
        let document = this.cached(hash, model);
        if (!document) {
          const parsed = nonEmptyDocument(await this.deps.parse(file.path, signal));
          this.assertActive(owner, signal);
          result.characters = documentCharacters(parsed);
          result.visionPages = parsed.image ? 1 : parsed.pageImages?.length ?? 0;
          if (result.visionPages + report.visionPages > DistillationLimits.DistillationVisionPages) {
            report.issue = MaterialIssue.VisionPages;
            throw new DistillationError(DistillationErrorCode.TooLarge);
          }
          if (result.characters + report.characters > DistillationLimits.MaterialCharacters) {
            document = parsed;
          } else {
            const vision = await recognizeDocumentImages({ filePath: file.path, parsed, signal, selectedModel: model,
              prompts: this.deps.prompts(), imageText: async (...args) => {
                this.assertActive(owner, signal);
                const text = await this.deps.imageText(...args);
                this.assertActive(owner, signal);
                return text;
              },
              maxPages: DistillationLimits.DistillationVisionPages - report.visionPages });
            document = nonEmptyDocument({ ...vision.parsed, recognizedPages: vision.recognizedPages });
          }
          this.assertActive(owner, signal);
          if (hash !== await this.hash(file.path, signal)) throw new DistillationError(DistillationErrorCode.Conflict);
          if (!document.image && !document.pageImages?.length && documentCharacters(document) <= DistillationLimits.MaterialCharacters) this.remember(hash, model, document);
        }
        this.assertActive(owner, signal);
        const documentSources = document.blocks.map(block => ({ src: EvidenceSource.Doc, text: block.text,
          label: `${file.name}§${block.locator}`, fileId: `file-${index + 1}${path.extname(file.path).toLowerCase()}` }));
        sources.push(...documentSources);
        result.characters = documentCharacters(document);
        result.references = materialReferences(documentSources).length;
        result.visionPages = document.recognizedPages ?? result.visionPages;
      } catch (error) {
        this.assertActive(owner, signal);
        result.errorCode = error instanceof DistillationError ? errorCode(error) : DistillationErrorCode.ParseFailed;
        if (result.errorCode === DistillationErrorCode.VisionPagesExceeded) report.issue = MaterialIssue.VisionPages;
      }
      report.characters += result.characters;
      report.references += result.references;
      report.visionPages += result.visionPages;
    }
    this.assertActive(owner, signal);
    if (report.characters > DistillationLimits.MaterialCharacters) report.issue = MaterialIssue.Characters;
    else if (report.visionPages > DistillationLimits.DistillationVisionPages) report.issue = MaterialIssue.VisionPages;
    else if (report.references > LongExperienceLimits.References) report.issue = MaterialIssue.References;
    if (!report.issue && report.files.some(file => file.errorCode)) report.issue = MaterialIssue.Files;
    if (!report.issue) {
      try { planLongExperience(sources); }
      catch (error) {
        if (!(error instanceof DistillationError) || error.code !== DistillationErrorCode.MaterialTooLarge) throw error;
        report.issue = MaterialIssue.Batches;
      }
    }
    if (report.issue) report.errorCode = report.issue === MaterialIssue.Files
      ? report.files.find(file => file.errorCode)!.errorCode : DistillationErrorCode.MaterialTooLarge;
    return report;
  }
}
