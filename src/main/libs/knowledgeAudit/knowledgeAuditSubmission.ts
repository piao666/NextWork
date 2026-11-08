/** Skip unchanged, already-admitted sources before creating audit jobs. History remains untouched. */
import path from 'path';

import type { LocalKbDocument } from '../../../shared/docClassify/constants';
import { isSupportedKnowledgeAuditFile } from './localDocumentParser';
import type { HistoryScope, KnowledgeAuditJobRow } from './localKnowledgeStore';

interface SubmissionFilterInput {
  filePaths: string[];
  scope: HistoryScope;
  jobs: KnowledgeAuditJobRow[];
  documents: LocalKbDocument[];
  hashFile: (filePath: string) => Promise<string>;
}

export async function excludeUnchangedAdmittedFiles(input: SubmissionFilterInput): Promise<string[]> {
  const documents = new Map(input.documents.map((doc) => [doc.id, doc]));
  const byPath = new Map<string, KnowledgeAuditJobRow[]>();
  for (const job of input.jobs) {
    if (job.ownerScope !== input.scope.ownerScope || job.tenantId !== input.scope.tenantId
      || job.knowledgeBaseId !== input.scope.knowledgeBaseId || !job.fileHash
      || !job.localDocumentId || !documents.has(job.localDocumentId)) continue;
    const key = path.resolve(job.filePath);
    const candidates = byPath.get(key) ?? [];
    candidates.push(job);
    byPath.set(key, candidates);
  }

  const pending: string[] = [];
  for (const filePath of input.filePaths) {
    const candidates = byPath.get(path.resolve(filePath));
    let unchanged = false;
    if (candidates?.length && isSupportedKnowledgeAuditFile(filePath)) {
      try {
        const hash = await input.hashFile(filePath);
        for (const job of candidates) {
          if (job.fileHash !== hash) continue;
          const document = documents.get(job.localDocumentId!);
          if (!document) continue;
          try {
            // A stale admission link or an edited/missing local copy is not a reason to drop an input.
            if (await input.hashFile(document.filePath) === hash) {
              unchanged = true;
              break;
            }
          } catch {
            // Continue looking for another valid admission of this exact source.
          }
        }
      } catch {
        // Normal audit handling reports missing/unreadable sources; never silently skip them.
      }
    }
    if (!unchanged) pending.push(filePath);
  }
  return pending;
}
