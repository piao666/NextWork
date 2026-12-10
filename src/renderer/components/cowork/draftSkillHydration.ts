export interface PendingDraftSkillHydration {
  draftKey: string;
  skillIds: string[];
}

const haveSameSkillIds = (left: string[], right: string[]): boolean => (
  left.length === right.length && left.every((skillId, index) => skillId === right[index])
);

/**
 * Draft restoration and persistence run as sibling effects. On the first render
 * for a new draft, activeSkillIds still belongs to the previous view. Do not
 * write that stale snapshot into the newly selected draft while hydration is
 * still in progress.
 */
export const isDraftSkillHydrationComplete = ({
  draftKey,
  activeSkillIds,
  pendingHydration,
}: {
  draftKey: string;
  activeSkillIds: string[];
  pendingHydration: PendingDraftSkillHydration | null;
}): boolean => (
  pendingHydration === null
  || pendingHydration.draftKey !== draftKey
  || haveSameSkillIds(activeSkillIds, pendingHydration.skillIds)
);
