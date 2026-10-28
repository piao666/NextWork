import { type ResolutionResult, ResolutionStrategy } from '../../../shared/agentDistillation/v131';
import { type EvidenceInput, evidenceQuotes } from '../v13/evidence';
import { pathsOverlap } from './changes';

export interface RestrictionFact { text: string; evidence: string; confidence?: string; path: string }
export interface RestrictionReviewCheck {
  original: RestrictionFact;
  candidates: RestrictionFact[];
  decisions: Array<Pick<ResolutionResult['decisions'][number], 'strategy' | 'reason' | 'evidence'>>;
}
export const resolutionValidationPolicy = 'grounded-restriction-coverage-v3';

const normalizedText = (text: string) => text.replace(/\s+/g, '').replace(/[。.!?！？；;，,]+$/u, '');
const normalizedQuote = (quote: string) => quote.trim().replace(/[。.!?！？；;，,]+$/u, '');
const factCollection = (location: string) => location.replace(/\[\d+\]$/, '[]');

function relatedEvidence(first: string, second: string, sources: EvidenceInput[]): boolean {
  return evidenceQuotes(first, sources).some(original => evidenceQuotes(second, sources).some(retained => {
    if (original.source !== retained.source) return false;
    const originalQuote = normalizedQuote(original.quote);
    const retainedQuote = normalizedQuote(retained.quote);
    return originalQuote.length > 0 && retainedQuote.length > 0
      && (originalQuote.includes(retainedQuote) || retainedQuote.includes(originalQuote));
  }));
}

function isBoundary(fact: RestrictionFact): boolean {
  return /^agents\.(rules\.(must|must_not)\[|escalate\[|mission\.excluded$)/.test(fact.path)
    || /^skills\[\d+\]\.(notes\[|steps\[|scope\.(applies|excludes)$)/.test(fact.path);
}

function restrictionClauses(text: string): string[] {
  const complete = normalizedText(text);
  const clauses = complete.split(/[，,；;。]/).filter(Boolean);
  return clauses.length > 1 && clauses.every(clause => /^(不得|不能|禁止|不可|不允许|不实际|不承诺|不采集)/.test(clause))
    ? clauses : [complete];
}

export function assertRestrictionEvidence(original: RestrictionFact[], current: RestrictionFact[], result: ResolutionResult, sources: EvidenceInput[], requestReview?: (check: RestrictionReviewCheck) => void): void {
  for (const fact of original) {
    const restriction = /^agents\.(rules\.(must|must_not)\[|escalate\[)/.test(fact.path)
      || fact.path.includes('.cross_task_candidates[') || /禁止|不得|不能|不允许|不可|必须|审批|授权|仅限/.test(fact.text);
    if (!restriction) continue;
    if (current.some(item => (factCollection(item.path) === factCollection(fact.path) || isBoundary(item)) && item.text === fact.text && item.evidence === fact.evidence)) continue;
    const decisions = result.decisions.filter(item => item.strategy !== ResolutionStrategy.Keep && item.paths.some(location => pathsOverlap(location, fact.path)));
    const audited = decisions.some(decision => decision.evidence.some(evidence => relatedEvidence(fact.evidence, evidence, sources)));
    const candidates = current.filter(item => isBoundary(item) && relatedEvidence(fact.evidence, item.evidence, sources));
    const clauses = restrictionClauses(fact.text);
    const covered = clauses.every(clause => candidates.some(item => normalizedText(item.text) === clause));
    if (covered && audited) continue;
    const executionBoundaries = current.filter(isBoundary);
    if (requestReview && audited && executionBoundaries.length) {
      requestReview({ original: fact, candidates: executionBoundaries, decisions: decisions.map(({ strategy, reason, evidence }) => ({ strategy, reason, evidence })) });
      continue;
    }
    const rewritten = decisions.some(decision => {
      if (decision.strategy === ResolutionStrategy.Conservative) {
        return candidates.length > 0 || decision.evidence.some(evidence => current.some(item => isBoundary(item) && relatedEvidence(item.evidence, evidence, sources)));
      }
      return decision.strategy === ResolutionStrategy.Conditional || decision.strategy === ResolutionStrategy.ScopeReduction
        ? candidates.some(item => (item.confidence === 'medium' || item.confidence === 'low') && /禁止|不得|不能|不允许|不可|必须|审批|授权|仅限/.test(item.text)) : false;
    });
    if (!audited || !rewritten) {
      throw new Error(`Restriction must retain every clause and grounded audit: ${fact.path}; auditMatched=${audited}; missing=${clauses.filter(clause => !candidates.some(item => normalizedText(item.text) === clause)).join(' / ')}. Shorter quotes from the same source are allowed; retain all conditions and prohibitions in executable boundaries.`);
    }
  }
}
