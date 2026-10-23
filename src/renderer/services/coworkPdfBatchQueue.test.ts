import { describe, expect, test, vi } from 'vitest';

import { CoworkSteerStatus } from '../../shared/cowork/steer';
import type { PdfVisionFollowUpBatch } from '../components/cowork/pdfVisionBatching';
import type { RootState } from '../store';
import {
  buildPdfBatchFollowUpSteer,
  buildPdfBatchFollowUpText,
  resolvePdfBatchSessionId,
  toPdfBatchSteerAttachments,
} from './coworkPdfBatchQueue';

// 文案断言只认 key：真 i18nService 会按语言给不同字符串，那是另一个模块的事。
vi.mock('./i18n', () => ({
  i18nService: { t: (key: string) => `t:${key}` },
}));

const stateWithSession = (id: string | null): RootState => ({
  cowork: { currentSession: id ? { id } : null },
}) as unknown as RootState;

const makeBatch = (
  batchIndex: number,
  batchTotal: number,
  overrides: Partial<PdfVisionFollowUpBatch> = {},
): PdfVisionFollowUpBatch => ({
  attachments: [],
  fileName: '年度报告.pdf',
  pageFrom: 11,
  pageTo: 20,
  batchIndex,
  batchTotal,
  ...overrides,
});

/**
 * 这一组测试盯的是「后续批次怎么挂到正确的会话上、以及挂上去的是什么」（2026-10-23）。
 *
 * 最容易静默出错的点：home 页首条消息的会话还是 `temp-*`，拿它入队就永远等不到投递
 * （引擎事件里的 sessionId 是正式 id）——表现是「后续批次凭空消失」。
 */
describe('resolvePdfBatchSessionId', () => {
  test('uses a known non-temp session id without subscribing', async () => {
    const subscribe = vi.fn(() => () => undefined);

    await expect(resolvePdfBatchSessionId({
      getState: () => stateWithSession('session-real'),
      subscribe,
      knownSessionId: 'session-real',
    })).resolves.toBe('session-real');
    expect(subscribe).not.toHaveBeenCalled();
  });

  test('picks up the real session that replaced the temp one', async () => {
    let current = stateWithSession('temp-abc');
    let listener: (() => void) | null = null;

    const promise = resolvePdfBatchSessionId({
      getState: () => current,
      subscribe: (notify) => {
        listener = notify;
        return () => { listener = null; };
      },
      knownSessionId: 'temp-abc',
      timeoutMs: 5_000,
    });

    // 还停在 temp 上时不能提前返回，否则批次会挂在永远不会被投递的键上。
    expect(listener).not.toBeNull();
    current = stateWithSession('session-real');
    listener!();

    await expect(promise).resolves.toBe('session-real');
  });

  test('gives up when no stable session id ever appears', async () => {
    vi.useFakeTimers();
    try {
      const promise = resolvePdfBatchSessionId({
        getState: () => stateWithSession('temp-abc'),
        subscribe: () => () => undefined,
        knownSessionId: null,
        timeoutMs: 50,
      });

      await vi.advanceTimersByTimeAsync(60);

      await expect(promise).resolves.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('buildPdfBatchFollowUpText', () => {
  test('uses the continuing wording for a middle batch', () => {
    expect(buildPdfBatchFollowUpText(makeBatch(2, 5))).toBe('t:coworkPdfBatchFollowUp');
  });

  test('asks for the overall conclusion on the last batch', () => {
    expect(buildPdfBatchFollowUpText(makeBatch(5, 5))).toBe('t:coworkPdfBatchFollowUpLast');
  });
});

describe('buildPdfBatchFollowUpSteer', () => {
  test('carries the page images and skill context but no skill-selection fields', () => {
    const steer = buildPdfBatchFollowUpSteer({
      batch: makeBatch(2, 3, {
        attachments: [{
          path: 'C:/docs/年度报告.pdf',
          name: '年度报告.pdf',
          isImage: true,
          dataUrls: ['data:image/png;base64,AAAA', 'data:image/png;base64,BBBB'],
        }],
      }),
      sessionId: 'session-a',
      steerId: 'pdf-batch-1-0',
      skillPrompt: 'skill context',
      activeSkillIds: ['skill-a'],
      runtimeSkillIds: ['runtime-a'],
      allowAutomaticSkillRouting: true,
      modelSupportsImage: true,
      createdAt: 7,
    });

    expect(steer.status).toBe(CoworkSteerStatus.Pending);
    expect(steer.text).toBe('t:coworkPdfBatchFollowUp');
    expect(steer.attachments).toEqual([{
      path: 'C:/docs/年度报告.pdf',
      name: '年度报告.pdf',
      isImage: true,
      dataUrls: ['data:image/png;base64,AAAA', 'data:image/png;base64,BBBB'],
    }]);
    expect(steer.skillPrompt).toBe('skill context');
    expect(steer.activeSkillIds).toEqual(['skill-a']);
    // 这两个字段会让协调器在投递后重置用户选着的技能/知识包，自动批次不该带。
    expect(steer.selectedSkillIds).toBeUndefined();
    expect(steer.kitIds).toBeUndefined();
    expect(steer.createdAt).toBe(7);
  });

  test('omits the vision flag when the model cannot read images', () => {
    const steer = buildPdfBatchFollowUpSteer({
      batch: makeBatch(2, 2),
      sessionId: 'session-a',
      steerId: 'pdf-batch-1-1',
      createdAt: 7,
    });

    expect(steer.modelSupportsImage).toBe(false);
    expect(steer.attachments).toEqual([]);
  });
});

/**
 * 「运行中提交」那条排队支线也走这个函数把附件搬进队列项（2026-10-23）。
 *
 * 判据是**页图必须跟着队列项走**：协调器投递时手上只有 path，按 path 重读 .pdf
 * 拿到的是 application/pdf 字节，被当图片送给模型必坏 —— 这条路的附件以前正是
 * 这么构造的（只对 inline: 附件带 dataUrl，PDF 页图全丢）。
 */
describe('toPdfBatchSteerAttachments', () => {
  test('carries every page image of a multi-page pdf attachment', () => {
    const attachments = toPdfBatchSteerAttachments([{
      path: 'C:/docs/年度报告.pdf',
      name: '年度报告.pdf',
      isImage: true,
      dataUrls: ['data:image/png;base64,AAAA', 'data:image/png;base64,BBBB'],
    }]);

    expect(attachments).toEqual([{
      path: 'C:/docs/年度报告.pdf',
      name: '年度报告.pdf',
      isImage: true,
      dataUrls: ['data:image/png;base64,AAAA', 'data:image/png;base64,BBBB'],
    }]);
  });

  test('keeps a plain file attachment as a bare path', () => {
    const attachments = toPdfBatchSteerAttachments([{
      path: 'C:/docs/需求.docx',
      name: '需求.docx',
    }]);

    expect(attachments).toEqual([{
      path: 'C:/docs/需求.docx',
      name: '需求.docx',
    }]);
  });
});