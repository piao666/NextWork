import { EvidenceConfidence, type ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { ChangeOp, type ResolutionResult, resolutionResultSchema } from '../../../shared/agentDistillation/v131';
import { locatePath } from '../v13/decisions';
import { type EvidenceInput, validateExtractionEvidence } from '../v13/evidence';
import { assertChangesMatch, pathsOverlap } from './changes';
import { derivedConfidenceIssues } from './validation';

export const resolutionNormalizationPolicy = 'audited-resolution-metadata-v1';
export const ResolutionNormalizationKind = { KeepPath: 'keep_path', DerivedConfidence: 'derived_confidence' } as const;
export interface ResolutionMetadataCorrection {
  kind: typeof ResolutionNormalizationKind[keyof typeof ResolutionNormalizationKind];
  path: string;
  before: string;
  after?: string;
}
export interface ResolutionNormalizationAudit {
  policy: string;
  fingerprint: string;
  original: unknown;
  corrections: ResolutionMetadataCorrection[];
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function visit(value: unknown, operation: (item: Record<string, unknown>, location: string) => void, location = ''): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => visit(item, operation, `${location}[${index}]`));
    return;
  }
  const item = record(value);
  if (!item) return;
  operation(item, location);
  for (const [key, child] of Object.entries(item)) visit(child, operation, location ? `${location}.${key}` : key);
}

function factKey(item: Record<string, unknown>): string {
  return JSON.stringify([item.value ?? item.action ?? item.text, item.evidence]);
}

export function normalizeResolutionMetadata(original: ExtractionV13, value: unknown, sources: EvidenceInput[]): { result: ResolutionResult; corrections: ResolutionMetadataCorrection[] } {
  const input = structuredClone(value);
  const corrections: ResolutionMetadataCorrection[] = [];
  const decisions = record(input)?.decisions;
  if (Array.isArray(decisions)) decisions.forEach((value, decisionIndex) => {
    const decision = record(value);
    if (!decision || !Array.isArray(decision.changes) || !Array.isArray(decision.paths)) return;
    for (const [changeIndex, value] of decision.changes.entries()) {
      const change = record(value);
      if (!change || change.op !== ChangeOp.Keep || typeof change.path !== 'string' || Object.keys(change).some(key => key !== 'op' && key !== 'path')) continue;
      const location = change.path;
      if (!decision.paths.some(source => typeof source === 'string' && pathsOverlap(source, location))) continue;
      try { locatePath(original, location); } catch { continue; }
      delete change.path;
      corrections.push({ kind: ResolutionNormalizationKind.KeepPath, path: `decisions[${decisionIndex}].changes[${changeIndex}].path`, before: location });
    }
  });
  const parsed = resolutionResultSchema.parse(input);
  const changes = parsed.decisions.flatMap(decision => decision.changes);
  assertChangesMatch(original, parsed.resolved_extraction, changes);
  validateExtractionEvidence(parsed.resolved_extraction, sources);
  const derived = new Set(derivedConfidenceIssues(original, parsed.resolved_extraction, sources)
    .filter(fact => fact.confidence === EvidenceConfidence.High).map(fact => JSON.stringify([fact.text, fact.evidence])));
  const editable = new Set<string>();
  for (const change of changes) {
    if ('value' in change) visit(change.value, item => {
      if (item.confidence === EvidenceConfidence.High && derived.has(factKey(item))) editable.add(factKey(item));
    });
  }
  if (!editable.size) return { result: parsed, corrections };
  const result = structuredClone(parsed);
  const confidenceCorrections: ResolutionMetadataCorrection[] = [];
  const downgrade = (item: Record<string, unknown>) => {
    if (item.confidence === EvidenceConfidence.High && editable.has(factKey(item))) item.confidence = EvidenceConfidence.Low;
  };
  visit(result.resolved_extraction, (item, location) => {
    if (item.confidence !== EvidenceConfidence.High || !editable.has(factKey(item))) return;
    confidenceCorrections.push({ kind: ResolutionNormalizationKind.DerivedConfidence, path: `${location}.confidence`, before: EvidenceConfidence.High, after: EvidenceConfidence.Low });
    downgrade(item);
  });
  for (const change of result.decisions.flatMap(decision => decision.changes)) {
    if ('value' in change) visit(change.value, downgrade);
  }
  try { assertChangesMatch(original, result.resolved_extraction, result.decisions.flatMap(decision => decision.changes)); }
  catch { return { result: parsed, corrections }; }
  return { result, corrections: [...corrections, ...confidenceCorrections] };
}
