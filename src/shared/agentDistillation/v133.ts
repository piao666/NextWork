export const ExtractionContract = { V133: 'engineer-v1.3.3', V140: 'engineer-v1.4.0' } as const;
export const DerivationKind = { Role: '岗位通用补全', Rule: '规则推导' } as const;
export type DerivationKind = typeof DerivationKind[keyof typeof DerivationKind];
