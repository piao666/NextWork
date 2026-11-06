import { DistillationErrorCode } from '../../../shared/agentDistillation/contracts';
import type { ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { checkCancelled, DistillationError } from '../errors';
import type { GenerateText } from '../generation';
import type { EvidenceInput } from './evidence';
import { bindFactReview, type FactLedger, rebaseFactBindings } from './factLedger';
import { type LongCoverageCheckpoint, reviewLongExperience } from './longExperienceReview';
import type { ValidationFeedback } from './model';

const uniqueSources = (sources: EvidenceInput[]) => [...new Map(sources.map(source => [JSON.stringify(source), source])).values()];

export async function reviewFactLedger(options: {
  ledger: FactLedger; candidate: ExtractionV13; context: EvidenceInput[]; sources: EvidenceInput[];
  generate: GenerateText; signal: AbortSignal; save: () => void; progress: () => void;
  onValidationError?: (feedback: ValidationFeedback) => void;
}): Promise<Array<{ factId: string; reason: string }>> {
  const unresolved = rebaseFactBindings(options.ledger, options.candidate);
  options.save();
  const issues: Array<{ factId: string; reason: string }> = [];
  const verify = async (requested: string[]): Promise<void> => {
    checkCancelled(options.signal);
    const ids = requested.filter(id => !options.ledger.facts[id].binding);
    if (!ids.length) return;
    const facts = ids.map(id => options.ledger.facts[id]);
    const sources = uniqueSources([...options.context, ...facts.flatMap(fact => fact.sources)]);
    let latest: LongCoverageCheckpoint | undefined;
    const review = async (expandedFacts: boolean) => {
      options.progress();
      return reviewLongExperience({ candidate: options.candidate, learnings: facts,
        factUnits: facts, expandedFacts, sources: expandedFacts ? uniqueSources([...sources, ...options.sources]) : sources,
        compactSources: true, generate: options.generate, signal: options.signal, onValidationError: options.onValidationError,
        save: result => { latest = result; bindFactReview(options.ledger, ids, options.candidate, result); options.save(); } });
    };
    try {
      let missing = await review(false);
      if (missing.length) missing = await review(true);
      for (const id of ids) {
        if (!options.ledger.facts[id].binding) issues.push({ factId: id,
          reason: latest?.result.coverage.find(entry => ids[entry.index] === id)?.reason ?? missing.join('\n') });
      }
    } catch (error) {
      checkCancelled(options.signal);
      if (!(error instanceof DistillationError) || error.code !== DistillationErrorCode.InvalidOutput || ids.length < 2) throw error;
      const middle = Math.ceil(ids.length / 2);
      await verify(ids.slice(0, middle));
      await verify(ids.slice(middle));
    }
  };
  for (let start = 0; start < unresolved.length; start += 6) await verify(unresolved.slice(start, start + 6));
  return issues;
}
