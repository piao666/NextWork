export const AgentsMdManagedMarker = {
  Current: '<!-- System managed: do not edit or share below this line -->',
  LegacySystem: '<!-- System managed: do not edit below this line -->',
  LegacyNextClaw: '<!-- NextClaw managed: do not edit below this line -->',
  LegacyLobsterAI: '<!-- LobsterAI managed: do not edit below this line -->',
} as const;

export type AgentsMdManagedMarker = typeof AgentsMdManagedMarker[keyof typeof AgentsMdManagedMarker];

export const AGENTS_MANAGED_MARKER = AgentsMdManagedMarker.Current;
export const AGENTS_MANAGED_MARKERS = Object.values(AgentsMdManagedMarker);

export function findAgentsManagedMarkerIndex(content: string): number {
  const indexes = AGENTS_MANAGED_MARKERS
    .map(marker => content.indexOf(marker))
    .filter(index => index >= 0);
  return indexes.length > 0 ? Math.min(...indexes) : -1;
}

export function containsAgentsManagedMarker(content: string): boolean {
  return findAgentsManagedMarkerIndex(content) >= 0;
}
