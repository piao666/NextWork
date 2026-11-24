export const SkillReuseStatus = { Matched: 'matched', Unmatched: 'unmatched', Deferred: 'deferred' } as const;
export type SkillReuseStatus = typeof SkillReuseStatus[keyof typeof SkillReuseStatus];
export const SkillReuseMode = { Reuse: 'reuse', Recommend: 'recommend' } as const;
export const SkillReuseCoverage = { Full: 'full', Partial: 'partial' } as const;
export const SkillReuseFiles = { Directory: 'skill-reuse', Manifest: 'skill-reuse/manifest.json', Guide: 'skill-reuse/README.md' } as const;
export const SkillReusePolicy = 'skill-reuse-v1';
export const SkillReuseMatchingRevision = 2;
export const SkillCompatibility = { Compatible: 'compatible', Conflict: 'conflict', Uncertain: 'uncertain' } as const;

export interface SkillCompatibilityAssessment {
  status: typeof SkillCompatibility[keyof typeof SkillCompatibility];
  reason: string;
  evidenceQuote: string;
}

export interface SkillReuseMatch {
  id: string;
  name: string;
  mode: typeof SkillReuseMode[keyof typeof SkillReuseMode];
  coverage: typeof SkillReuseCoverage[keyof typeof SkillReuseCoverage];
  taskIds: string[];
  reason: string;
  prerequisites: string[];
  compatibility?: SkillCompatibilityAssessment;
  hash: string;
  version?: string;
}

export interface SkillReuseReport {
  status: SkillReuseStatus;
  matches: SkillReuseMatch[];
  generatedCount: number;
  replacedCount: number;
  incompleteCatalog?: boolean;
}
