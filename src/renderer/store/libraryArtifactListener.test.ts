import { describe, expect, test } from 'vitest';

import type { Artifact } from '../types/artifact';
import { isTianwenAutoUploadArtifact } from './libraryArtifactListener';

const artifact = (filePath?: string): Artifact => ({
  id: 'artifact-1',
  messageId: 'message-1',
  sessionId: 'session-1',
  type: 'document',
  title: 'report',
  content: '',
  filePath,
  createdAt: 1,
});

describe('isTianwenAutoUploadArtifact', () => {
  test.each([
    'D:\\workspace\\report.docx',
    '/workspace/report.PDF',
    '/workspace/slides.pptx',
    '/workspace/data.xlsx',
    '/workspace/notes.md',
  ])('accepts supported generated documents: %s', filePath => {
    expect(isTianwenAutoUploadArtifact(artifact(filePath))).toBe(true);
  });

  test.each([
    '/workspace/image.png',
    '/workspace/video.mp4',
    '/workspace/site.html',
    '/workspace/no-extension',
  ])('does not auto-upload unsupported artifacts: %s', filePath => {
    expect(isTianwenAutoUploadArtifact(artifact(filePath))).toBe(false);
  });
});
