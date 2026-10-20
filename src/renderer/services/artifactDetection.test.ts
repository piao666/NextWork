import { describe, expect, test, vi } from 'vitest';

import { ShareDeploymentCandidateSource } from '../../shared/shareDeployment/constants';
import type { CoworkMessage } from '../types/cowork';
import { type Artifact, ArtifactTypeValue } from '../types/artifact';
import { collectSessionArtifacts, loadDetectedFileArtifact } from './artifactDetection';

const CWD = '/Users/admin/project012';

const assistantMessage = (id: string, content: string): CoworkMessage => ({
  id,
  type: 'assistant',
  content,
  timestamp: Date.now(),
} as CoworkMessage);

const editToolUse = (id: string, filePath: string, toolName = 'Edit'): CoworkMessage => ({
  id,
  type: 'tool_use',
  content: '',
  timestamp: Date.now(),
  metadata: {
    toolName,
    toolUseId: `tu-${id}`,
    toolInput: { file_path: filePath, old_string: 'a', new_string: 'b' },
  },
} as CoworkMessage);

const toolResult = (toolUseMsg: CoworkMessage, isError = false): CoworkMessage => ({
  id: `result-${toolUseMsg.id}`,
  type: 'tool_result',
  content: isError ? 'failed' : 'OK',
  timestamp: Date.now(),
  metadata: { toolUseId: toolUseMsg.metadata?.toolUseId, ...(isError ? { isError: true } : {}) },
} as CoworkMessage);

describe('collectSessionArtifacts', () => {
  test('edit-only turn without any link in the reply still yields an artifact', () => {
    const toolUse = editToolUse('tool1', `${CWD}/随便写一个 Markdown.md`);
    const messages = [
      toolUse,
      toolResult(toolUse),
      assistantMessage('a1', '改好了。'),
    ];

    const detected = collectSessionArtifacts(messages, 'sess1', CWD);
    expect(detected).toHaveLength(1);
    expect(detected[0].type).toBe('markdown');
    expect(detected[0].messageId).toBe('tool1');
    expect(detected[0].filePath).toBe(`${CWD}/随便写一个 Markdown.md`);
  });

  test('plain-path markdown link in the reply yields an artifact', () => {
    const messages = [
      assistantMessage('a1', `全部检查通过：[使用Agent.html](${CWD}/使用Agent.html)`),
    ];

    const detected = collectSessionArtifacts(messages, 'sess1', CWD);
    expect(detected).toHaveLength(1);
    expect(detected[0].type).toBe('html');
    expect(detected[0].messageId).toBe('a1');
    expect(detected[0].filePath).toBe(`${CWD}/使用Agent.html`);
  });

  test('relative markdown link is resolved against the session cwd', () => {
    const messages = [
      assistantMessage('a1', '产出：[报告](./output/report.html)'),
    ];

    const detected = collectSessionArtifacts(messages, 'sess1', CWD);
    expect(detected).toHaveLength(1);
    expect(detected[0].filePath).toBe(`${CWD}/output/report.html`);
  });

  test('assistant MEDIA output yields a file artifact outside the session cwd', () => {
    const mediaPath = '/Users/admin/Library/Application Support/NextWork/openclaw/state/workspace-agent/report.xlsx';
    const messages = [assistantMessage('a1', `MEDIA:${mediaPath}`)];

    const detected = collectSessionArtifacts(messages, 'sess1', CWD);
    expect(detected).toHaveLength(1);
    expect(detected[0].type).toBe('document');
    expect(detected[0].messageId).toBe('a1');
    expect(detected[0].filePath).toBe(mediaPath);
  });

  test('linked files under .cowork-temp are suppressed', () => {
    const messages = [
      assistantMessage('a1', `[草稿](${CWD}/.cowork-temp/draft.md)`),
    ];

    expect(collectSessionArtifacts(messages, 'sess1', CWD)).toHaveLength(0);
  });

  test('write/edit tool artifacts under .cowork-temp are suppressed', () => {
    const toolUse = editToolUse('tool1', `${CWD}/.cowork-temp/rebuild.md`, 'Write');
    const messages = [toolUse, toolResult(toolUse)];

    expect(collectSessionArtifacts(messages, 'sess1', CWD)).toHaveLength(0);
  });

  test('bare paths in prose are kept only inside the session cwd', () => {
    const messages = [
      assistantMessage('a1', [
        `已生成 ${CWD}/dist/index.html`,
        '参考了 /etc/config/other/sample.md',
      ].join('\n')),
    ];

    const detected = collectSessionArtifacts(messages, 'sess1', CWD);
    expect(detected).toHaveLength(1);
    expect(detected[0].filePath).toBe(`${CWD}/dist/index.html`);
  });

  test('linked files outside the cwd (e.g. Desktop) are kept', () => {
    const messages = [
      assistantMessage('a1', '[便笺.md](/Users/admin/Desktop/便笺.md)'),
    ];

    const detected = collectSessionArtifacts(messages, 'sess1', CWD);
    expect(detected).toHaveLength(1);
    expect(detected[0].filePath).toBe('/Users/admin/Desktop/便笺.md');
  });

  test('bare OpenClaw workspace deliverables are kept outside the session cwd', () => {
    const workspaceReport = '/Users/admin/Library/Application Support/NextWork/openclaw/state/workspace-main/reports/daily.html';
    const messages = [
      assistantMessage('a1', [
        `Generated: ${workspaceReport}`,
        'Reference only: /Users/admin/other/private.md',
      ].join('\n')),
    ];

    const detected = collectSessionArtifacts(messages, 'sess1', CWD);
    expect(detected).toHaveLength(1);
    expect(detected[0].filePath).toBe(workspaceReport);
  });

  // v2026.8.1 起引擎 home 由 openclaw 改名为 openclaw-8.1，这类产物曾整批从列表消失。
  test('keeps workspace deliverables under a versioned engine home (openclaw-8.1)', () => {
    const workspaceReport = '/Users/admin/Library/Application Support/NextWork/openclaw-8.1/state/workspace-main/reports/weekly.html';
    const messages = [
      assistantMessage('a1', [
        `Generated: ${workspaceReport}`,
        'Reference only: /Users/admin/other/private.md',
      ].join('\n')),
    ];

    const detected = collectSessionArtifacts(messages, 'sess1', CWD);
    expect(detected).toHaveLength(1);
    expect(detected[0].filePath).toBe(workspaceReport);
  });

  // 引擎工作区里的持久 agent 文件不是交付物：定时任务为了跨会话记住「今天已发送」
  // 而写 MEMORY.md，曾让界面冒出一张莫名的 md 卡片（2026-10-20 定位）。
  test('agent internal workspace files are not deliverables', () => {
    const workspaceRoot = '/Users/admin/Library/Application Support/NextWork/openclaw-8.1/state/workspace-main';
    const internalPaths = [
      `${workspaceRoot}/MEMORY.md`,
      `${workspaceRoot}/USER.md`,
      `${workspaceRoot}/IDENTITY.md`,
      `${workspaceRoot}/memory/2026-10-20.md`,
      // 反斜杠形态（Windows）同样要收住。
      'C:\\Users\\admin\\AppData\\Roaming\\NextWork\\openclaw-8.1\\state\\workspace-main\\MEMORY.md',
    ];
    for (const internalPath of internalPaths) {
      const messages = [assistantMessage('a1', `Write: ${internalPath}`)];
      const detected = collectSessionArtifacts(messages, 'sess1', CWD);
      expect(detected).toHaveLength(0);
    }
  });

  // 同一个收口必须罩住 write/edit 工具出口 —— 定时任务里模型写 MEMORY.md 走的正是这条路。
  test('write tool targeting an agent internal workspace file yields no artifact', () => {
    const memoryPath = '/Users/admin/Library/Application Support/NextWork/openclaw-8.1/state/workspace-main/MEMORY.md';
    const toolUse = editToolUse('tool1', memoryPath, 'write');
    const messages = [toolUse, toolResult(toolUse), assistantMessage('a1', '记好了。')];

    const detected = collectSessionArtifacts(messages, 'sess1', CWD);
    expect(detected).toHaveLength(0);
  });

  // 用户在会话工作目录下自己要的 USER.md 不能被误伤。
  test('user-requested USER.md inside the working directory is still a deliverable', () => {
    const messages = [assistantMessage('a1', `已生成：${CWD}/USER.md`)];
    const detected = collectSessionArtifacts(messages, 'sess1', CWD);
    expect(detected).toHaveLength(1);
    expect(detected[0].filePath).toBe(`${CWD}/USER.md`);
  });

  test('collects localhost service urls alongside file artifacts', () => {
    const messages = [
      assistantMessage('a1', `服务已启动 http://localhost:5173 页面 [首页](${CWD}/index.html)`),
    ];

    const detected = collectSessionArtifacts(messages, 'sess1', CWD);
    const types = detected.map(artifact => artifact.type).sort();
    expect(types).toEqual(['html', 'local-service']);
  });

  test('preserves project context for detected local services', () => {
    const messages = [
      {
        id: 'tool1',
        type: 'tool_use',
        content: '',
        timestamp: Date.now(),
        metadata: {
          toolName: 'Bash',
          toolInput: { command: `cd ${CWD}/app && npm run dev` },
        },
      },
      assistantMessage('a1', '服务已启动：http://localhost:5173'),
    ] as CoworkMessage[];

    const detected = collectSessionArtifacts(messages, 'sess1', CWD);
    const localService = detected.find(artifact => artifact.type === 'local-service');
    expect(localService?.localService?.projectDirectory).toBe(`${CWD}/app`);
    expect(localService?.localService?.projectCandidates?.[0].source).toBe(
      ShareDeploymentCandidateSource.ToolCdCommand,
    );
  });

  test('failed edit tool calls yield no artifacts', () => {
    const toolUse = editToolUse('tool1', `${CWD}/report.md`);
    const messages = [toolUse, toolResult(toolUse, true)];

    expect(collectSessionArtifacts(messages, 'sess1', CWD)).toHaveLength(0);
  });
});

const makeHtmlArtifact = (overrides: Partial<Artifact> = {}): Artifact => ({
  id: 'artifact-html-1',
  messageId: 'message-1',
  sessionId: 'sess1',
  type: ArtifactTypeValue.Html,
  title: 'render.html',
  content: '<!DOCTYPE html><html><body>rendered</body></html>',
  filePath: '/Users/limengke/NextWork/project/render.html',
  createdAt: 1,
  ...overrides,
});

const stubElectronStat = (statFile: ReturnType<typeof vi.fn>) => {
  vi.stubGlobal('window', {
    electron: {
      dialog: { statFile },
      artifact: {},
      clipboard: {},
    },
  });
};

describe('loadDetectedFileArtifact (HTML)', () => {
  test('stat success keeps inline content as a fallback', async () => {
    const statFile = vi.fn(async () => ({ success: true, isFile: true }));
    stubElectronStat(statFile);

    const loaded = await loadDetectedFileArtifact(makeHtmlArtifact());

    expect(loaded).not.toBeNull();
    expect(loaded?.filePath).toBe('/Users/limengke/NextWork/project/render.html');
    // Content must be retained so preview can fall back when the file later
    // disappears — regression guard for the old `content: ''` behavior.
    expect(loaded?.content).toBe('<!DOCTYPE html><html><body>rendered</body></html>');
    expect(loaded?.contentVersion).toBeTypeOf('number');
  });

  test('stat failure with content falls back to inline content and clears filePath', async () => {
    // Simulates the reported bug: the model wrote a macOS path that does not
    // resolve on this machine → stat throws ENOENT.
    const statFile = vi.fn(async () => {
      throw new Error("ENOENT: no such file or directory, stat '/Users/limengke/NextWork/project/render.html'");
    });
    stubElectronStat(statFile);

    const loaded = await loadDetectedFileArtifact(makeHtmlArtifact());

    expect(loaded).not.toBeNull();
    expect(loaded?.filePath).toBeUndefined();
    expect(loaded?.content).toBe('<!DOCTYPE html><html><body>rendered</body></html>');
  });

  test('stat failure without content returns null', async () => {
    const statFile = vi.fn(async () => {
      throw new Error('ENOENT');
    });
    stubElectronStat(statFile);

    const loaded = await loadDetectedFileArtifact(makeHtmlArtifact({ content: '' }));

    expect(loaded).toBeNull();
  });
});
