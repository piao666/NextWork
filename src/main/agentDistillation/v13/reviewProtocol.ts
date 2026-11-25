import { DistillationErrorCode } from '../../../shared/agentDistillation/contracts';
import { checkCancelled, DistillationError, TruncatedModelOutputError } from '../errors';

export const ReviewRecoveryLimits = { Checks: 31 } as const;

export function reviewTargets(paths: ReadonlyMap<string, string>) {
  const locations = new Set(paths.values());
  const ids = [...paths.keys()];
  return {
    ids,
    example: ids[0],
    resolve(selector: string): string {
      const selected = selector.trim();
      const mapped = paths.get(selected);
      if (mapped) return mapped;
      const canonical = selected.startsWith('/') ? selected.slice(1).split('/').map((part, index) => {
        const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
        return /^\d+$/.test(key) ? `[${key}]` : `${index ? '.' : ''}${key}`;
      }).join('') : selected;
      if (locations.has(canonical)) return canonical;
      throw new Error(`Unknown review target ${JSON.stringify(selector.slice(0, 160))}. Select an issued ID from reviewTargets (${ids.slice(0, 6).join(', ') || 'no selectable clauses'}). Return a complete report; do not guess a path or change the employee.`);
    },
  };
}

export async function reviewPartitions<Item, Result>(options: {
  items: Item[]; signal: AbortSignal; review: (items: Item[]) => Promise<Result>;
}): Promise<Result[]> {
  let checks = 0;
  const visit = async (items: Item[]): Promise<Result[]> => {
    checkCancelled(options.signal);
    checks += 1;
    if (checks > ReviewRecoveryLimits.Checks) throw new DistillationError(DistillationErrorCode.ReviewInvalid,
      'Report recovery reached its bounded partition budget; completed reviews are retained and remaining facts are not approved');
    try {
      const result = await options.review(items);
      checkCancelled(options.signal);
      return [result];
    } catch (error) {
      checkCancelled(options.signal);
      const recoverable = error instanceof TruncatedModelOutputError || error instanceof DistillationError
        && (error.code === DistillationErrorCode.ReviewInvalid || error.code === DistillationErrorCode.TooLarge);
      if (!recoverable || items.length < 2) throw error;
      const middle = Math.ceil(items.length / 2);
      const first = await visit(items.slice(0, middle));
      return [...first, ...await visit(items.slice(middle))];
    }
  };
  return options.items.length ? visit(options.items) : [];
}
