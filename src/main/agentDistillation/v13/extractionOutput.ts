import type { z } from 'zod';

import { extractionSchemaV13, leafSchema } from '../../../shared/agentDistillation/v13';
import { type EvidenceInput, validateExtractionEvidence } from './evidence';
import type { OutputContract } from './outputContract';
import { prepareReferenceFields } from './sourceReferences';

export function extractionOutputContract(schema: z.ZodType, sources: EvidenceInput[], allowDerivations = false): OutputContract {
  return {
    schema,
    prepare: value => {
      const raw = schema === extractionSchemaV13 && value && typeof value === 'object'
        && Object.keys(value).length === 1 && 'resolved_extraction' in value ? value.resolved_extraction : value;
      return prepareReferenceFields(raw, sources);
    },
    evidenceLeaf: value => {
      const parsed = leafSchema.safeParse(prepareReferenceFields(value, sources));
      if (!parsed.success) return undefined;
      validateExtractionEvidence(parsed.data, sources, '', allowDerivations);
      return parsed.data;
    },
  };
}
