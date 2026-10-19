import { describe, expect, it } from 'vitest';
import { collectSessionArtifacts } from './artifactDetection';
import { parseSavedFilePathsFromText } from './artifactParser';
import type { CoworkMessage } from '../types/cowork';

describe('two-video transcript (regression: second link "file not found")', () => {
  const cwd = 'C:\\Users\\123\\NextWork\\project';
  const v1 = `${cwd}\\generated-video-20260902-095007-1.mp4`;

  const mediaToolResultMessage = (id: string, artifact: { filename: string; filePath: string }, url: string, ts: number): CoworkMessage => ({
    id,
    sessionId: 's',
    type: 'tool_result',
    content: `Task ID: ${id}\nModel: doubao-seedance-2-0-260128\nStatus: succeeded\nResults:\n  - [${artifact.filename}](file:///C:/Users/123/NextWork/project/${artifact.filename})`,
    timestamp: ts,
    metadata: {
      toolUseId: `tu-${id}`,
      toolResultDetails: {
        status: 'succeeded',
        mediaType: 'video',
        taskId: id,
        model: 'doubao-seedance-2-0-260128',
        assets: [{ type: 'video', url, mimeType: 'video/mp4', filename: artifact.filename, filePath: artifact.filePath, localPath: artifact.filePath }],
      },
    },
  } as CoworkMessage);

  it('never turns the saved-file label into a bogus relative path', () => {
    const messages: CoworkMessage[] = [
      mediaToolResultMessage('tr-a', { filename: 'generated-video-20260902-095007-1.mp4', filePath: v1 }, 'https://cdn/a.mp4', 1756792207000),
      {
        id: 'asst-a',
        sessionId: 's',
        type: 'assistant',
        content: [
          '视频已保存到工作目录：[generated-video-20260902-095007-1.mp4](file:///C:/Users/123/NextWork/project/generated-video-20260902-095007-1.mp4)',
          '',
          '生成信息：使用模型：doubao-seedance-2-0-260128。视频时长：5秒。分辨率：720p。',
          '',
          '视频已保存到工作目录：generated-video-20260902-095027-1.mp4',
          '',
          `C:\\Users\\123\\NextWork\\project\\generated-video-20260902-095027-1.mp4 在文件夹中显示`,
        ].join('\n'),
        timestamp: 1756792208000,
        metadata: { isFinal: true },
      } as CoworkMessage,
    ];

    const artifacts = collectSessionArtifacts(messages, 's', cwd);
    const videoArtifacts = artifacts.filter(a => a.type === 'video');
    for (const a of videoArtifacts) {
      // Every video artifact must resolve to a real absolute path under cwd.
      expect(a.filePath).toBeTruthy();
      expect(a.filePath!.replace(/\\/g, '/')).toMatch(/^C:\/Users\/123\/NextWork\/project\/generated-video-20260902-\d+-1\.mp4$/);
      expect(a.filePath!.includes('工作目录') || a.filePath!.includes('](') || a.filePath!.includes(']')).toBe(false);
    }
    // Both distinct videos surface.
    const distinct = new Set(videoArtifacts.map(a => a.filePath!.replace(/\\/g, '/').toLowerCase()));
    expect(distinct.size).toBe(2);
  });
});

describe('parseSavedFilePathsFromText', () => {
  const sessionId = 's';

  it('skips markdown-link tails (they are captured by parseFileLinksFromMessage)', () => {
    const artifacts = parseSavedFilePathsFromText(
      '视频已保存到工作目录：[report.xlsx](file:///C:/work/report.xlsx)',
      'm1',
      sessionId,
    );
    expect(artifacts).toEqual([]);
  });

  it('strips the 工作目录 prefix leak so a relative path stays intact', () => {
    const artifacts = parseSavedFilePathsFromText(
      '文件已保存到工作目录：subdir/report.xlsx',
      'm2',
      sessionId,
    );
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0].filePath).toBe('subdir/report.xlsx');
  });

  it('keeps a valid absolute path after the label', () => {
    const artifacts = parseSavedFilePathsFromText(
      '文件路径：C:\\Users\\123\\NextWork\\project\\video.mp4',
      'm3',
      sessionId,
    );
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0].filePath).toBe('C:\\Users\\123\\NextWork\\project\\video.mp4');
  });

  it('bounds the path at the extension, ignoring trailing prose on the line', () => {
    const artifacts = parseSavedFilePathsFromText(
      '保存到 C:\\Users\\123\\NextWork\\project\\video.mp4 在文件夹中显示',
      'm4',
      sessionId,
    );
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0].filePath).toBe('C:\\Users\\123\\NextWork\\project\\video.mp4');
  });

  it('does not create an artifact from a bare filename ("保存到桌面" style prose)', () => {
    const artifacts = parseSavedFilePathsFromText(
      '视频已保存到工作目录：generated-video-20260902-095007-1.mp4',
      'm5',
      sessionId,
    );
    expect(artifacts).toEqual([]);
  });

  it('keeps spaces in file names like "download (7)"', () => {
    const artifacts = parseSavedFilePathsFromText(
      '文件已保存：C:\\Users\\123\\Downloads\\archive download (7).xlsx',
      'm6',
      sessionId,
    );
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0].filePath).toBe('C:\\Users\\123\\Downloads\\archive download (7).xlsx');
  });
});