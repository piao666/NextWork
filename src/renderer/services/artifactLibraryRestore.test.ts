import { beforeEach, describe, expect, test, vi } from 'vitest';

import { LibraryArtifactType, LibraryAvailability } from '../../shared/library/constants';
import type { LibrarySessionArtifactFile } from '../../shared/library/types';
import { ArtifactTypeValue } from '../types/artifact';
import {
  buildRestoredArtifacts,
  mapLibraryArtifactType,
  toRestoredArtifact,
} from './artifactLibraryRestore';

const file = (overrides: Partial<LibrarySessionArtifactFile> = {}): LibrarySessionArtifactFile => ({
  artifactId: 'artifact-1',
  filePath: '/workspace/report.pdf',
  fileName: 'report.pdf',
  artifactType: LibraryArtifactType.Document,
  availability: LibraryAvailability.Available,
  lastMessageId: 'message-1',
  sessionArtifactId: 'artifact-media-message-1-0',
  lastRelatedAt: 100,
  ...overrides,
});

describe('artifactLibraryRestore', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  test('maps library artifact types onto renderer artifact types', () => {
    expect(mapLibraryArtifactType('document')).toBe(ArtifactTypeValue.Document);
    expect(mapLibraryArtifactType('image')).toBe(ArtifactTypeValue.Image);
    expect(mapLibraryArtifactType('markdown')).toBe(ArtifactTypeValue.Markdown);
    expect(mapLibraryArtifactType('local-service')).toBeNull();
    expect(mapLibraryArtifactType('unknown')).toBeNull();
  });

  test('restores an available file into a file-backed artifact without content', () => {
    const artifact = toRestoredArtifact(file(), 'session-1');
    expect(artifact).toMatchObject({
      id: 'artifact-restored-artifact-1',
      messageId: 'message-1',
      sessionId: 'session-1',
      type: ArtifactTypeValue.Document,
      title: 'report.pdf',
      fileName: 'report.pdf',
      filePath: '/workspace/report.pdf',
      source: 'file',
      createdAt: 100,
    });
    expect(artifact?.content).toBe('');
  });

  test('skips missing files and non-mappable types', () => {
    expect(toRestoredArtifact(file({ availability: LibraryAvailability.Missing }), 's')).toBeNull();
    expect(toRestoredArtifact(file({ artifactType: 'nonsense' as never }), 's')).toBeNull();
  });

  test('uses a sentinel messageId when the relation has no message id', () => {
    const artifact = toRestoredArtifact(file({ lastMessageId: null }), 'session-1');
    expect(artifact?.messageId).toBe('__library__');
  });

  test('dedupes files by message id and normalized file path, keeping the newest first', () => {
    const artifacts = buildRestoredArtifacts([
      file({ artifactId: 'a-new', filePath: '/workspace/report.pdf', lastRelatedAt: 300 }),
      file({ artifactId: 'a-old', filePath: '/workspace/report.pdf', lastRelatedAt: 100 }),
      file({ artifactId: 'b', filePath: '/workspace/other.png', artifactType: LibraryArtifactType.Image, lastRelatedAt: 50 }),
    ], 'session-1');
    expect(artifacts.map(artifact => artifact.id)).toEqual([
      'artifact-restored-a-new',
      'artifact-restored-b',
    ]);
  });

  test('returns nothing when the library bridge is missing and swallows IPC failures', async () => {
    const { fetchRestoredArtifacts } = await import('./artifactLibraryRestore');
    vi.stubGlobal('window', {});
    await expect(fetchRestoredArtifacts('session-1')).resolves.toEqual([]);

    vi.stubGlobal('window', {
      electron: {
        library: {
          getSessionArtifactFiles: vi.fn(() => { throw new Error('ipc down'); }),
        },
      },
    });
    await expect(fetchRestoredArtifacts('session-1')).resolves.toEqual([]);

    vi.stubGlobal('window', {
      electron: {
        library: {
          getSessionArtifactFiles: vi.fn(() => ({ success: false, code: 'internal_error', error: 'boom' })),
        },
      },
    });
    await expect(fetchRestoredArtifacts('session-1')).resolves.toEqual([]);
  });
});
