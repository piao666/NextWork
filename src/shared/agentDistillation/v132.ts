export const RenderingContract = { V132: 'engineer-v1.3.2', V140: 'engineer-v1.4.0' } as const;
export type RenderingContract = typeof RenderingContract[keyof typeof RenderingContract];
