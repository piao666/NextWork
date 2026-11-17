import { DistillationErrorCode } from '../../../shared/agentDistillation/contracts';
import type { ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { checkCancelled, DistillationError, TruncatedModelOutputError } from '../errors';
import type { GenerateText } from '../generation';
import type { EvidenceInput } from './evidence';
import { bindFactReview, type FactLedger, rebaseFactBindings } from './factLedger';
import { type LongCoverageCheckpoint, reviewLongExperience } from './longExperienceReview';
import type { ValidationFeedback } from './model';
import { factOriginSources } from './referenceFacts';

const uniqueSources = (sources: EvidenceInput[]) => [...new Map(sources.map(source => [JSON.stringify(source), source])).values()];

export async function reviewFactLedger(options: {
  ledger: FactLedger; candidate: ExtractionV13; context: EvidenceInput[]; sources: EvidenceInput[];
  generate: GenerateText; signal: AbortSignal; save: () => void; progress: () => void;
  onValidationError?: (feedback: ValidationFeedback) => void;
  referenceArchive?: EvidenceInput[];
  preflight?: boolean;
}): Promise<Array<{ factId: string; reason: string }>> {
  const unresolved = rebaseFactBindings(options.ledger, options.candidate);
  options.save();
  const issues: Array<{ factId: string; reason: string }> = [];
  const verify = async (requested: string[]): Promise<void> => {
    checkCancelled(options.signal);
    const ids = requested.filter(id => !options.ledger.facts[id].binding && !options.ledger.facts[id].reference);
    if (!ids.length) return;
    const facts = ids.map(id => options.ledger.facts[id]);
    const sources = uniqueSources([...options.context, ...facts.flatMap(fact => fact.sources), ...factOriginSources(facts, options.referenceArchive ?? [])]);
    let latest: LongCoverageCheckpoint | undefined;
    const review = async (expandedFacts: boolean) => {
      options.progress();
      return reviewLongExperience({ candidate: options.candidate, learnings: facts,
        factUnits: facts, expandedFacts, sources: expandedFacts ? uniqueSources([...sources, ...options.sources]) : sources,
        compactSources: true, generate: options.generate, signal: options.signal, onValidationError: options.onValidationError,
        referenceArchive: options.referenceArchive,
        save: result => { latest = result; bindFactReview(options.ledger, ids, options.candidate, result, options.referenceArchive); options.save(); } });
    };
    try {
      let missing = await review(false);
      if (missing.length && !options.preflight) missing = await review(true);
      for (const id of ids) {
        if (!options.ledger.facts[id].binding && !options.ledger.facts[id].reference) issues.push({ factId: id,
          reason: latest?.result.coverage.find(entry => ids[entry.index] === id)?.reason ?? missing.join('\n') });
      }
    } catch (error) {
      checkCancelled(options.signal);
      if (!(error instanceof TruncatedModelOutputError || error instanceof DistillationError && error.code === DistillationErrorCode.TooLarge) || ids.length < 2) throw error;
      const middle = Math.ceil(ids.length / 2);
      await verify(ids.slice(0, middle));
      await verify(ids.slice(middle));
    }
  };
  const groupSize = options.referenceArchive ? 16 : 6;
  for (let start = 0; start < unresolved.length; start += groupSize) await verify(unresolved.slice(start, start + groupSize));
  return issues;
}
