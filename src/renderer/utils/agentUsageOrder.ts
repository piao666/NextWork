interface AgentUsage {
  lastUsedAt?: number | null;
  createdAt?: number;
}

const timestamp = (value?: number | null): number => (
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
);

export function latestAgentUsageAt(previous: AgentUsage | undefined, incoming: AgentUsage): number | null {
  const recreated = previous?.createdAt && incoming.createdAt && previous.createdAt !== incoming.createdAt;
  return Math.max(recreated ? 0 : timestamp(previous?.lastUsedAt), timestamp(incoming.lastUsedAt)) || null;
}

export function compareAgentUsage(left: AgentUsage, right: AgentUsage): number {
  const leftUsedAt = timestamp(left.lastUsedAt);
  const rightUsedAt = timestamp(right.lastUsedAt);
  if (Boolean(leftUsedAt) !== Boolean(rightUsedAt)) return leftUsedAt ? 1 : -1;
  return rightUsedAt - leftUsedAt || timestamp(right.createdAt) - timestamp(left.createdAt);
}
