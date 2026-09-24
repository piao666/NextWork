export interface CoworkSkillPlacement {
  skillId: string;
  offset: number;
}

export type CoworkSkillPlacementSegment =
  | { kind: 'text'; text: string }
  | { kind: 'skill'; skillId: string };

export const buildCoworkSkillPlacementSegments = (
  content: string,
  placements: readonly CoworkSkillPlacement[],
): CoworkSkillPlacementSegment[] => {
  const ordered = placements
    .map((placement, index) => ({
      ...placement,
      offset: Math.min(content.length, Math.max(0, Math.trunc(placement.offset))),
      index,
    }))
    .filter(placement => placement.skillId.trim().length > 0)
    .sort((left, right) => left.offset - right.offset || left.index - right.index);

  const segments: CoworkSkillPlacementSegment[] = [];
  let cursor = 0;
  for (const placement of ordered) {
    if (placement.offset > cursor) {
      segments.push({ kind: 'text', text: content.slice(cursor, placement.offset) });
    }
    segments.push({ kind: 'skill', skillId: placement.skillId });
    cursor = placement.offset;
  }
  if (cursor < content.length) {
    segments.push({ kind: 'text', text: content.slice(cursor) });
  }
  return segments;
};
