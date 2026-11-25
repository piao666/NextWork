/**
 * 天问知识库文档和入云审核任务，给「知识库 → 文档」的合并列表用。
 *
 * 文档一次取全（分页拉到 total），用来和本地文档按文件名对上；有文档还在解析时定时刷新，
 * 审核任务跟着 knowledgeAudit.onChanged 刷新，任务变成「已上传」时再刷一次天问列表。
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import type { KnowledgeAuditJobView } from '../../../../shared/knowledgeAudit/constants';
import type { TianwenKbDocument } from '../../../../shared/tianwen/constants';
import { hasParsingCloudDocs } from './knowledgeDocMerge';
import { t } from './localKbUi';

const CLOUD_PAGE_SIZE = 100;
const CLOUD_MAX_PAGES = 20;
const PARSING_POLL_MS = 6000;

export interface KnowledgeCloudState {
  cloudDocs: TianwenKbDocument[];
  auditJobs: KnowledgeAuditJobView[];
  cloudLoaded: boolean;
  cloudLoading: boolean;
  cloudError: string;
  refreshCloud: () => Promise<void>;
}

export function useKnowledgeCloud(knowledgeBaseId: string | undefined): KnowledgeCloudState {
  const tw = window.electron?.tianwen;
  const audit = window.electron?.knowledgeAudit;
  const [cloudDocs, setCloudDocs] = useState<TianwenKbDocument[]>([]);
  const [auditJobs, setAuditJobs] = useState<KnowledgeAuditJobView[]>([]);
  const [cloudLoaded, setCloudLoaded] = useState(false);
  const [cloudLoading, setCloudLoading] = useState(false);
  const [cloudError, setCloudError] = useState('');
  const requestRef = useRef(0);

  const refreshCloud = useCallback(async () => {
    if (!knowledgeBaseId || !tw?.listKbDocuments) return;
    requestRef.current += 1;
    const requestId = requestRef.current;
    setCloudLoading(true);
    try {
      const all: TianwenKbDocument[] = [];
      for (let page = 1; page <= CLOUD_MAX_PAGES; page += 1) {
        const resp = await tw.listKbDocuments({ knowledgeBaseId, page, pageSize: CLOUD_PAGE_SIZE });
        if (requestId !== requestRef.current) return;
        if (!resp?.success) {
          setCloudError(resp?.message || t('tianwenKbLoadFailed'));
          return;
        }
        const list = resp.data ?? [];
        all.push(...list);
        if (list.length < CLOUD_PAGE_SIZE || all.length >= (resp.total ?? 0)) break;
      }
      setCloudDocs(all);
      setCloudError('');
    } catch (error) {
      if (requestId !== requestRef.current) return;
      console.error('[KnowledgeDocs] failed to list Tianwen documents:', error);
      setCloudError(error instanceof Error && error.message ? error.message : t('tianwenKbLoadFailed'));
    } finally {
      if (requestId === requestRef.current) {
        setCloudLoading(false);
        setCloudLoaded(true);
      }
    }
  }, [knowledgeBaseId, tw]);

  useEffect(() => {
    void refreshCloud();
  }, [refreshCloud]);

  // Audit jobs: initial list, then every change the main process pushes.
  useEffect(() => {
    if (!knowledgeBaseId || !audit?.list) return undefined;
    let alive = true;
    let requestId = 0;
    const load = (): void => {
      const currentRequest = ++requestId;
      void audit.list({}).then((jobs) => {
        if (alive && currentRequest === requestId) setAuditJobs(jobs ?? []);
      }).catch((error: unknown) => {
        if (!alive || currentRequest !== requestId) return;
        console.warn('[KnowledgeDocs] failed to list audit jobs:', error);
      });
    };
    load();
    const off = audit.onChanged(() => load());
    return () => {
      alive = false;
      off?.();
    };
  }, [audit, knowledgeBaseId]);

  // A job that just finished uploading shows up in Tianwen: refresh the document list.
  const uploadedKey = auditJobs.filter((job) => job.uploaded).map((job) => job.jobId).sort().join(',');
  const lastUploadedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const previous = lastUploadedKeyRef.current;
    lastUploadedKeyRef.current = uploadedKey;
    if (previous !== null && previous !== uploadedKey) void refreshCloud();
  }, [refreshCloud, uploadedKey]);

  // Keep polling while Tianwen is still parsing something.
  const parsing = hasParsingCloudDocs(cloudDocs);
  useEffect(() => {
    if (!parsing) return undefined;
    const timer = window.setInterval(() => void refreshCloud(), PARSING_POLL_MS);
    return () => window.clearInterval(timer);
  }, [parsing, refreshCloud]);

  return { cloudDocs, auditJobs, cloudLoaded, cloudLoading, cloudError, refreshCloud };
}
