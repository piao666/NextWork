import { describe, expect, test } from 'vitest';

import {
  PdfVisionBatchMaxBytes,
  PdfVisionBatchPages,
  PdfVisionMaxBatches,
} from '../../../shared/library/thumbnail';
import { COWORK_STEER_QUEUE_LIMIT } from '../../store/slices/coworkSlice';
import { planPdfVisionBatches } from './pdfVisionBatching';

/**
 * 这一组测试盯的是「一份 PDF 怎么被切成几批」（2026-10-23）。
 *
 * 背景：原来 10 页是**拒绝线**（超过就加不进来，用户手里的 50 页文档等于读不了），
 * 现在 10 页是**批大小**——切出来的第 1 批随本轮发出，其余批次排队续发。
 * 所以这里既要证明「远超旧上限的文档会被完整切完、不丢页」，也要证明
 * 「真正超容量时仍然整体拒绝、不静默丢页」。
 */

/** 造一张「解码后约 bytes 字节」的假页图。base64 每 4 字符 ≈ 3 字节。 */
const page = (bytes = 1024): string => (
  `data:image/png;base64,${'A'.repeat(Math.ceil((bytes * 4) / 3))}`
);

const pdfAttachment = (name: string, pages: number, bytesPerPage = 1024) => ({
  path: `C:/docs/${name}`,
  name,
  isImage: true,
  dataUrls: Array.from({ length: pages }, () => page(bytesPerPage)),
});

describe('planPdfVisionBatches', () => {
  test('keeps a document that fits one batch untouched', () => {
    const attachment = pdfAttachment('短文档.pdf', 3);

    const result = planPdfVisionBatches([attachment]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.followUpBatches).toHaveLength(0);
    expect(result.plan.splitAttachmentCount).toBe(0);
    expect(result.plan.primaryAttachments).toHaveLength(1);
    // 原样带走（同一引用）：不改写附件形态，卡片/预览/载荷组装都按原路走。
    expect(result.plan.primaryAttachments[0]).toBe(attachment);
    expect(result.plan.primaryAttachments[0].dataUrls).toHaveLength(3);
  });

  test('splits a 25-page document into 10/10/5 with the first batch riding the turn', () => {
    const result = planPdfVisionBatches([pdfAttachment('年度报告.pdf', 25)]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.primaryAttachments[0].dataUrls).toHaveLength(PdfVisionBatchPages);
    expect(
      result.plan.followUpBatches.map(batch => [
        batch.fileName,
        batch.batchIndex,
        batch.batchTotal,
        batch.pageFrom,
        batch.pageTo,
      ]),
    ).toEqual([
      ['年度报告.pdf', 2, 3, 11, 20],
      ['年度报告.pdf', 3, 3, 21, 25],
    ]);
    // 每一批的页图数量与页范围一致 —— 页不能丢，也不能重复。
    expect(result.plan.followUpBatches.map(b => b.attachments[0].dataUrls?.length)).toEqual([10, 5]);
    expect(result.plan.splitPageCount).toBe(25);
    expect(result.plan.maxBatchesInFile).toBe(3);
    expect(result.plan.splitAttachmentCount).toBe(1);
  });

  test('breaks a batch at the byte budget even when the page count is small', () => {
    // 每页占预算一半以上：页数远没到 10，也必须一页一批。
    const halfBudget = Math.ceil(PdfVisionBatchMaxBytes / 2) + 1;

    const result = planPdfVisionBatches([pdfAttachment('扫描件.pdf', 5, halfBudget)]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.followUpBatches).toHaveLength(4);
    expect(result.plan.followUpBatches.every(b => b.attachments[0].dataUrls?.length === 1)).toBe(true);
    expect(result.plan.followUpBatches.map(b => [b.pageFrom, b.pageTo])).toEqual([
      [2, 2],
      [3, 3],
      [4, 4],
      [5, 5],
    ]);
  });

  test('lets a single oversized page own its batch instead of dropping it', () => {
    const overBudget = PdfVisionBatchMaxBytes * 2;

    const result = planPdfVisionBatches([pdfAttachment('大页.pdf', 3, overBudget)]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // 三页 → 三批，没有空批，也没有任何一页被丢掉。
    expect(result.plan.primaryAttachments[0].dataUrls).toHaveLength(1);
    expect(result.plan.followUpBatches).toHaveLength(2);
    const totalPages = (result.plan.primaryAttachments[0].dataUrls?.length ?? 0)
      + result.plan.followUpBatches.reduce((sum, b) => sum + (b.attachments[0].dataUrls?.length ?? 0), 0);
    expect(totalPages).toBe(3);
  });

  test('refuses a document that would need more batches than the queue allows', () => {
    const overBudget = PdfVisionBatchMaxBytes * 2;

    const result = planPdfVisionBatches([
      pdfAttachment('巨型.pdf', PdfVisionMaxBatches + 1, overBudget),
    ]);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure.reason).toBe('too_many_batches');
    expect(result.failure.limit).toBe(PdfVisionMaxBatches);
    expect(result.failure.fileName).toBe('巨型.pdf');
  });

  test('keeps non-paged attachments in the primary batch', () => {
    const document = { path: 'C:/docs/说明.docx', name: '说明.docx' };

    const result = planPdfVisionBatches([document, pdfAttachment('需求.pdf', 12)]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.primaryAttachments[0]).toBe(document);
    expect(result.plan.primaryAttachments[1].dataUrls).toHaveLength(PdfVisionBatchPages);
    expect(result.plan.followUpBatches).toHaveLength(1);
  });

  test('orders follow-ups file by file so the first document finishes first', () => {
    const result = planPdfVisionBatches([
      pdfAttachment('a.pdf', 12),
      pdfAttachment('b.pdf', 12),
    ]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.followUpBatches.map(b => [b.fileName, b.pageFrom, b.pageTo])).toEqual([
      ['a.pdf', 11, 12],
      ['b.pdf', 11, 12],
    ]);
    expect(result.plan.splitAttachmentCount).toBe(2);
    expect(result.plan.splitPageCount).toBe(24);
  });

  test('keeps the batch ceiling inside the steer queue capacity', () => {
    // PdfVisionMaxBatches（shared/library）与 COWORK_STEER_QUEUE_LIMIT（store）是手工
    // 对齐的两个常量，分居两处。上限一旦超过队列容量，超出的批次会被 addPendingSteer
    // **静默 return** —— 用户以为整份读完了，实际只读到一半，日志里也不会有报错。
    expect(PdfVisionMaxBatches).toBeLessThanOrEqual(COWORK_STEER_QUEUE_LIMIT);
  });
});