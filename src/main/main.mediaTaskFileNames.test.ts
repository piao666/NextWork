import fs from 'fs';
import path from 'path';
import { describe, expect, test } from 'vitest';

// main.ts 是 Electron 入口：import 它会把整个 app 启动起来，所以这里读源码做断言
// （与 main.quitAttribution.test.ts / main.repairGatewayState.test.ts 同一套做法）。
//
// [2026-11-28 诊断包 da8db5be 回归锚点] 模型调 nextclaw_video_generate 时传了
// filename: "blue-kitten-meow.mp4"，落盘却是 generated-video-20261128-164959-1.mp4，
// 模型于是自己 cp 了一份友好名的副本，会话里出现两张内容相同的视频卡。
//
// 根因是视频**异步**：generate 只拿回 taskId，真正落盘在终态轮询，那里的 asset
// 是重新构造的、没有 filename。修法是 generate 时按 sessionId:taskId 记下文件名，
// 每条落盘路径落盘前套回去。这一组断言钉住「每条落盘路径都套了」——
// 逻辑本身在 libs/mediaTaskFileNames.test.ts 里真执行测试，这里只管接线。
// main.ts 在磁盘上是 CRLF（仓库其它地方有 LF 也有 CRLF），断言里的多行匹配按 LF 写，
// 所以读进来先把行尾归一——不然 `a;\n    b;` 这种断言在 CRLF 文件上会假失败。
const mainSource = fs.readFileSync(path.resolve('src/main/main.ts'), 'utf8').replace(/\r\n/g, '\n');

/** 切出 [startMarker, endMarker) 之间的源码段；定位不到返回空串，让断言直接失败。 */
const region = (startMarker: string, endMarker: string): string => {
  const start = mainSource.indexOf(startMarker);
  if (start < 0) return '';
  const end = mainSource.indexOf(endMarker, start);
  return end < 0 ? '' : mainSource.slice(start, end);
};

describe('media task filename — main.ts wiring', () => {
  test('reads the implementation regions out of main.ts', () => {
    expect(mainSource).toContain("from './libs/mediaTaskFileNames'");
    expect(mainSource).toContain('const mediaTaskRequestedFileNames = new Map<string, string>();');
    // 4 条落盘路径的身份标记都要能定位到，否则下面的断言会退化成对空串的检查
    expect(region('if (shouldUseDirectNewapiVideoStatus({', 'const mediaType = toolKind')).not.toBe('');
    expect(region("console.log(`[MediaGeneration] checking ${mediaType} task status", 'const lines = [')).not.toBe('');
    expect(region("if (tracker.mediaType === 'video' && tracker.backendKind === 'newapi-video') {", 'const endpoint = tracker.mediaType')).not.toBe('');
    expect(region("} else if (status === 'succeeded' && tracker.mediaType === 'video') {", '} else {\n            const resultLines = tracker.mediaType')).not.toBe('');
  });

  test('every async persist path hands the requested filename to persistGeneratedVideos', () => {
    // 5 处落盘调用 = 4 处异步（必须套名字）+ 1 处 server 同步（asset 自带 filename，见下一条）
    const persistCalls = mainSource.match(/await persistGeneratedVideos\(/g) ?? [];
    expect(persistCalls).toHaveLength(5);

    const wrappedCalls = mainSource.match(
      /await persistGeneratedVideos\(\s*(?:tracker\.sessionId|sessionId),\s*withMediaTaskRequestedFileName\(/g,
    ) ?? [];
    expect(wrappedCalls).toHaveLength(4);

    // 落盘调用里不允许再出现「只传裸 assets」以外的第三种写法（比如只传了 sessionId）
    const bareCalls = mainSource.match(/await persistGeneratedVideos\((?:tracker\.sessionId|sessionId), assets\)/g) ?? [];
    expect(bareCalls).toHaveLength(1);
  });

  test('直连 NewAPI status 轮询落盘套名字（本案现场走的就是这条）', () => {
    const r = region('if (shouldUseDirectNewapiVideoStatus({', 'const mediaType = toolKind');
    expect(r).toContain(
      'withMediaTaskRequestedFileName(assets, sessionId, taskId)',
    );
    // 套名字发生在落盘之前、脱敏之后：原始 assets 仍不带 filename，
    // 落盘失败时回退外发的 redactMediaAssetHeaders(assets) 不受影响
    const redactAt = r.indexOf('let detailsAssets: unknown[] = redactMediaAssetHeaders(assets);');
    const persistAt = r.indexOf('await persistGeneratedVideos(');
    expect(redactAt).toBeGreaterThanOrEqual(0);
    expect(persistAt).toBeGreaterThan(redactAt);
  });

  test('server status 轮询落盘套名字', () => {
    const r = region("console.log(`[MediaGeneration] checking ${mediaType} task status", 'const lines = [');
    expect(r).toContain(
      'withMediaTaskRequestedFileName(assets, sessionId, taskId)',
    );
  });

  test('直连 NewAPI 后台轮询落盘套名字', () => {
    const r = region("if (tracker.mediaType === 'video' && tracker.backendKind === 'newapi-video') {", 'const endpoint = tracker.mediaType');
    expect(r).toContain(
      'withMediaTaskRequestedFileName(assets, tracker.sessionId, taskId)',
    );
    // 后台轮询没有 trackedTask 可用，只能靠 sessionId:taskId 查表——
    // 这里必须是 taskId（循环变量），不能写成别的 id
    expect(r).toContain('const assets = resolveDirectNewapiVideoResultAssets({ baseUrl, apiKey, taskId, task, status });');
  });

  test('server 后台轮询落盘套名字', () => {
    const r = region("} else if (status === 'succeeded' && tracker.mediaType === 'video') {", '} else {\n            const resultLines = tracker.mediaType');
    expect(r).toContain(
      'withMediaTaskRequestedFileName(assets, tracker.sessionId, taskId)',
    );
  });

  test('server generate 同步落盘保持裸调：asset 自带 args.filename，不需要也不能再套', () => {
    const r = region('} else if (status === \'succeeded\' && mediaType === \'video\' && sessionId) {', 'lines.push(`Results:');
    expect(r).toContain('await persistGeneratedVideos(sessionId, assets);');
    expect(r).not.toContain('withMediaTaskRequestedFileName');
    // 前提：这条路径的 assets 确实带了 filename（否则「不套」就变成漏洞）
    const serverGenerate = region('const task = body.data!;', '// Register async media tasks for background polling');
    expect(serverGenerate).toContain('...(args.filename ? { filename: args.filename as string } : {}),');
  });

  test('直连 NewAPI generate：拿到 taskId 后登记文件名，且不依赖 tracker 是否建立', () => {
    const r = region("if (mediaType === 'video' && isDirectNewapiVideoModel(selectedModel)) {", 'return {\n          content: [{\n            type: \'text\',\n            text: [\n              \'Video generation task created.\',');
    expect(r).toContain('rememberMediaTaskFileName(sessionId, taskId, args.filename);');

    // 登记必须在 `if (sessionId && !TERMINAL_MEDIA_TASK_STATUSES.has(status))` 之前：
    // 那个条件只在未终态时才建 tracker，而任务同步 succeeded 时同步返回里就会落盘
    const rememberAt = r.indexOf('rememberMediaTaskFileName(sessionId, taskId, args.filename);');
    const trackerGateAt = r.indexOf('if (sessionId && !TERMINAL_MEDIA_TASK_STATUSES.has(status)) {');
    expect(rememberAt).toBeGreaterThanOrEqual(0);
    expect(trackerGateAt).toBeGreaterThan(rememberAt);
  });

  test('server generate：taskId 与 upstreamTaskId 都登记（模型回传的是后者）', () => {
    const r = region('// Register async media tasks for background polling', 'return {\n        content: [{ type: \'text\', text: lines.join');
    // 工具结果给模型看的 Task ID 是 upstreamTaskId || taskId，status 带回来的也是它；
    // 两者不同时只记 taskId 的话 status 查表会 miss
    expect(r).toContain('rememberMediaTaskFileName(sessionId, String(task.taskId), args.filename);');
    expect(r).toContain('rememberMediaTaskFileName(sessionId, String(task.upstreamTaskId), args.filename);');
    expect(r).toContain('if (task.upstreamTaskId) {');
  });

  test('文件名登记不挂在 MediaTaskTracker 上（它会被 status 轮询提前删掉）', () => {
    const trackerRegion = region('interface MediaTaskTracker {', 'const pendingMediaTasks = new Map<string, MediaTaskTracker>();');
    expect(trackerRegion).not.toBe('');
    expect(trackerRegion).not.toMatch(/filename|fileName/i);
  });

  test('删会话与退出都会清表，不留跨会话残留', () => {
    expect(mainSource).toContain('clearMediaStatusPollCountsForSession(sessionId);\n      clearMediaTaskFileNamesForSession(sessionId);');
    expect(mainSource.match(/^\s*clearMediaTaskFileNamesForSession\(sessionId\);$/gm) ?? []).toHaveLength(1);
    // 与 mediaStatusPollCounts 同生命周期：它被 clear 的地方，文件名表也要被 clear
    expect(mainSource).toContain('mediaStatusPollCounts.clear();\n    mediaTaskRequestedFileNames.clear();');
    expect(mainSource.match(/mediaTaskRequestedFileNames\.clear\(\);/g) ?? []).toHaveLength(1);
  });
});
