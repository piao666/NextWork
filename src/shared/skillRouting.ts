export type TurnSkillIndexEntry = {
  id: string;
  name: string;
  description: string;
};

const MAX_CANDIDATES = 3;
const LATIN_TOKEN_PATTERN = /[a-z0-9][a-z0-9_-]+/g;
const HAN_SEQUENCE_PATTERN = /[\u3400-\u9fff]+/g;

function normalize(value: string): string {
  return value.trim().toLocaleLowerCase();
}

function buildSearchTerms(value: string): Set<string> {
  const normalized = normalize(value);
  const terms = new Set(normalized.match(LATIN_TOKEN_PATTERN) ?? []);
  for (const sequence of normalized.match(HAN_SEQUENCE_PATTERN) ?? []) {
    if (sequence.length <= 2) {
      terms.add(sequence);
      continue;
    }
    for (let index = 0; index < sequence.length - 1; index++) {
      terms.add(sequence.slice(index, index + 2));
    }
  }
  return terms;
}

function scoreCandidate(prompt: string, entry: TurnSkillIndexEntry): number {
  const normalizedPrompt = normalize(prompt);
  const id = normalize(entry.id);
  const name = normalize(entry.name);
  let score = 0;

  if (id && normalizedPrompt.includes(id)) score += 30;
  if (name && normalizedPrompt.includes(name)) score += 35;

  const promptTerms = buildSearchTerms(prompt);
  const nameTerms = buildSearchTerms(entry.name);
  const descriptionTerms = buildSearchTerms(entry.description);
  for (const term of promptTerms) {
    if (nameTerms.has(term)) score += 5;
    if (descriptionTerms.has(term)) score += 2;
  }
  return score;
}

export function rankTurnSkillCandidates(
  prompt: string,
  index: readonly TurnSkillIndexEntry[],
  limit = MAX_CANDIDATES,
): TurnSkillIndexEntry[] {
  if (!prompt.trim() || limit <= 0) return [];

  return index
    .map((entry, position) => ({ entry, position, score: scoreCandidate(prompt, entry) }))
    .filter(item => item.score >= 4)
    .sort((left, right) => right.score - left.score || left.position - right.position)
    .slice(0, Math.min(limit, MAX_CANDIDATES))
    .map(item => item.entry);
}
