import { z } from 'zod';

import { type DistillationErrorCode, distillationInputSchema } from './contracts';

export const materialInspectionSchema = z.object({
  requestId: z.string().uuid(),
  files: distillationInputSchema.shape.files,
  model: distillationInputSchema.shape.model,
}).strict();
export type MaterialInspectionInput = z.infer<typeof materialInspectionSchema>;

export const MaterialIssue = {
  Characters: 'characters', References: 'references', Batches: 'batches', VisionPages: 'vision_pages', Files: 'files',
} as const;
export type MaterialIssue = typeof MaterialIssue[keyof typeof MaterialIssue];

export interface InspectedMaterialFile {
  name: string;
  characters: number;
  references: number;
  visionPages: number;
  errorCode?: DistillationErrorCode;
}

export interface MaterialInspection {
  files: InspectedMaterialFile[];
  characters: number;
  references: number;
  visionPages: number;
  issue?: MaterialIssue;
  errorCode?: DistillationErrorCode;
}

export function documentCharacters(document: { blocks: ReadonlyArray<{ text: string }> }): number {
  return document.blocks.reduce((total, block) => total + block.text.length, 0);
}
