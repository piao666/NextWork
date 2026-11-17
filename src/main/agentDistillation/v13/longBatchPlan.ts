export interface LongBatchPlan {
  batchBytes: number; batchCharacters?: number; requestBytes: number; contextWindow?: number; parallelism: number;
}

export function createLongBatchPlan(model?: { contextWindow?: number; maxTokens?: number }): LongBatchPlan {
  const positive = (value: number | undefined, fallback: number) => Number.isFinite(value) && value! > 0 ? Math.floor(value!) : fallback;
  const contextWindow = positive(model?.contextWindow, 32000);
  const output = Math.min(8192, positive(model?.maxTokens, 8192));
  const batchCharacters = Math.max(1400, Math.min(10000, Math.floor((contextWindow - output - 6144) / 2), output));
  return { batchBytes: batchCharacters * 4, batchCharacters, requestBytes: (batchCharacters + 12000) * 4,
    contextWindow, parallelism: 2 };
}
