import type { ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { checkCancelled } from '../errors';
import type { GenerateText } from '../generation';
import type { EvidenceInput } from './evidence';
import { bindFactReview, type FactLedger, rebaseFactBindings } from './factLedger';
import { reviewLongExperience } from './longExperienceReview';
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
    const reasons = new Map<string, string>();
    const review = async (expandedFacts: boolean) => {
      const ids = requested.filter(id => !options.ledger.facts[id].binding && !options.ledger.facts[id].reference);
      if (!ids.length) return [];
      const facts = ids.map(id => options.ledger.facts[id]);
      const sources = uniqueSources([...options.context, ...facts.flatMap(fact => fact.sources), ...factOriginSources(facts, options.referenceArchive ?? [])]);
      options.progress();
      return reviewLongExperience({ candidate: options.candidate, learnings: facts,
        factUnits: facts, expandedFacts, sources: expandedFacts ? uniqueSources([...sources, ...options.sources]) : sources,
        compactSources: true, generate: options.generate, signal: options.signal, onValidationError: options.onValidationError,
        referenceArchive: options.referenceArchive,
        save: result => {
          bindFactReview(options.ledger, ids, options.candidate, result, options.referenceArchive);
          for (const entry of result.result.coverage) reasons.set(ids[entry.index], entry.reason);
          options.save();
        } });
    };
    let missing = await review(false);
    if (missing.length && !options.preflight) missing = await review(true);
    for (const id of requested) {
      if (!options.ledger.facts[id].binding && !options.ledger.facts[id].reference) issues.push({ factId: id,
        reason: reasons.get(id) ?? missing.join('\n') });
    }
  };
  const groupSize = options.referenceArchive ? 16 : 6;
  for (let start = 0; start < unresolved.length; start += groupSize) {
    await verify(unresolved.slice(start, start + groupSize));
  }
  return issues;
}
