import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

const {
  findDingtalkDistMessageHandlers,
  findDingtalkDistRuntimeBundles,
  patchDingtalk,
} = require('../scripts/openclaw-plugin-patches/dingtalk.cjs');

describe('openclaw DingTalk plugin patches', () => {
  test('patches Windows file URLs in source and dist message handlers', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dingtalk-plugin-patch-'));
    const pluginDir = path.join(tempDir, 'dingtalk-connector');
    const sourceHandler = path.join(pluginDir, 'src', 'core', 'message-handler.ts');
    const distHandler = path.join(pluginDir, 'dist', 'message-handler-test.mjs');
    fs.mkdirSync(path.dirname(sourceHandler), { recursive: true });
    fs.mkdirSync(path.dirname(distHandler), { recursive: true });
    fs.mkdirSync(path.join(pluginDir, 'src', 'utils'), { recursive: true });

    fs.writeFileSync(
      sourceHandler,
      "const imageMarkdown = imageLocalPaths.map(p => `![image](file://${p})`).join('\\n');\n",
    );
    fs.writeFileSync(
      distHandler,
      'const imageMarkdown = imageLocalPaths.map((p) => `![image](file://${p})`).join("\\n");\n',
    );
    fs.writeFileSync(path.join(pluginDir, 'src', 'utils', 'agent.ts'), 'export {};\n');

    patchDingtalk({ runtimeExtensionsDir: tempDir, log: () => {} });

    const patchedSource = fs.readFileSync(sourceHandler, 'utf-8');
    const patchedDist = fs.readFileSync(distHandler, 'utf-8');
    expect(patchedSource).toContain('file:///${n}');
    expect(patchedDist).toContain('file:///${n}');
    expect(patchedDist).not.toContain('imageLocalPaths.map((p) => `![image](file://${p})`)');

    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test('finds hashed dist message handler bundles', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dingtalk-plugin-patch-'));
    const pluginDir = path.join(tempDir, 'dingtalk-connector');
    const distDir = path.join(pluginDir, 'dist');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, 'message-handler-abc123.mjs'), 'export {};\n');
    fs.writeFileSync(path.join(distDir, 'message-handler-abc123.d.mts'), 'export {};\n');
    fs.writeFileSync(path.join(distDir, 'runtime-abc123.mjs'), 'export {};\n');

    expect(findDingtalkDistMessageHandlers(pluginDir)).toEqual([
      path.join(distDir, 'message-handler-abc123.mjs'),
    ]);

    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test('finds hashed dist runtime bundles', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dingtalk-plugin-patch-'));
    const pluginDir = path.join(tempDir, 'dingtalk-connector');
    const distDir = path.join(pluginDir, 'dist');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, 'runtime-abc123.mjs'), 'export {};\n');
    fs.writeFileSync(path.join(distDir, 'runtime-abc123.d.mts'), 'export {};\n');
    fs.writeFileSync(path.join(distDir, 'message-handler-abc123.mjs'), 'export {};\n');

    expect(findDingtalkDistRuntimeBundles(pluginDir)).toEqual([
      path.join(distDir, 'runtime-abc123.mjs'),
    ]);

    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test('propagates failed outbound text sends from source and dist channel runtimes', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dingtalk-plugin-patch-'));
    const pluginDir = path.join(tempDir, 'dingtalk-connector');
    const sourceChannel = path.join(pluginDir, 'src', 'channel.ts');
    const distRuntime = path.join(pluginDir, 'dist', 'runtime-test.mjs');
    fs.mkdirSync(path.dirname(sourceChannel), { recursive: true });
    fs.mkdirSync(path.dirname(distRuntime), { recursive: true });
    const outboundSource = [
      'const result = await sendTextToDingTalk({',
      '  config: resolvedConfig,',
      '  target: to,',
      '  text,',
      '  replyToId,',
      '});',
      'return {',
      '  channel: CHANNEL_ID,',
      '  messageId: result.processQueryKey ?? result.cardInstanceId ?? "unknown",',
      '};',
    ].join('\n');
    fs.writeFileSync(sourceChannel, outboundSource);
    fs.writeFileSync(distRuntime, outboundSource);

    patchDingtalk({ runtimeExtensionsDir: tempDir, log: () => {} });
    patchDingtalk({ runtimeExtensionsDir: tempDir, log: () => {} });

    for (const patchedPath of [sourceChannel, distRuntime]) {
      const patched = fs.readFileSync(patchedPath, 'utf-8');
      expect(patched).toContain('dingtalk_outbound_error_propagation_patch');
      expect(patched.match(/dingtalk_outbound_error_propagation_patch/g)).toHaveLength(1);
      expect(patched).toContain("result.error || 'DingTalk outbound send failed'");
      expect(patched.indexOf('if (!result.ok)')).toBeLessThan(patched.indexOf('return {'));
    }

    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  // BUG-002：单行超过 limit 时旧 chunker 原样放行（currentChunk = line），
  // 产出超限块被钉钉拒收/截断。patch 后必须硬切成 ≤ limit 的块且拼接无损。
  test('chunker hard-splits over-limit lines in source and dist runtimes', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dingtalk-plugin-patch-'));
    const pluginDir = path.join(tempDir, 'dingtalk-connector');
    const sourceChannel = path.join(pluginDir, 'src', 'channel.ts');
    const distRuntime = path.join(pluginDir, 'dist', 'runtime-test.mjs');
    fs.mkdirSync(path.dirname(sourceChannel), { recursive: true });
    fs.mkdirSync(path.dirname(distRuntime), { recursive: true });
    const chunkerSource = [
      'outbound: {',
      '  deliveryMode: "direct",',
      '  chunker: (text, limit) => {',
      '    const chunks: string[] = [];',
      '    const lines = text.split("\\n");',
      '    let currentChunk = "";',
      '    for (const line of lines) {',
      '      const testChunk = currentChunk + (currentChunk ? "\\n" : "") + line;',
      '      if (testChunk.length <= limit) {',
      '        currentChunk = testChunk;',
      '      } else {',
      '        if (currentChunk) chunks.push(currentChunk);',
      '        currentChunk = line;',
      '      }',
      '    }',
      '    if (currentChunk) chunks.push(currentChunk);',
      '    return chunks;',
      '  },',
      '  chunkerMode: "markdown",',
      '  textChunkLimit: 2000,',
      '}',
    ].join('\n');
    fs.writeFileSync(sourceChannel, chunkerSource);
    // dist bundle 是 tab 缩进的同源形态
    fs.writeFileSync(distRuntime, chunkerSource.replace(/^  /gm, '\t'));

    patchDingtalk({ runtimeExtensionsDir: tempDir, log: () => {} });
    patchDingtalk({ runtimeExtensionsDir: tempDir, log: () => {} }); // 幂等

    for (const patchedPath of [sourceChannel, distRuntime]) {
      const patched = fs.readFileSync(patchedPath, 'utf-8');
      expect(patched).toContain('dingtalk_chunker_hard_split_patch');
      expect(patched.match(/dingtalk_chunker_hard_split_patch/g)).toHaveLength(1);
      // 注释必须闭合为合法块注释——首版 patch 的「*/ 在首行闭合、续行裸文本」
      // 是语法错误，会炸掉整个插件加载。
      expect(patched).not.toMatch(/\/\* dingtalk_chunker_hard_split_patch \*\/ BUG-002/);
      expect(patched).toContain('chunkerMode: "markdown",');

      // 行为验证：从 patch 后文本提取 chunker 函数体（括号配平），跑三组用例。
      const start = patched.indexOf('chunker: (text, limit) => {');
      const bodyStart = patched.indexOf('{', start) + 1;
      let depth = 1;
      let i = bodyStart;
      while (depth > 0 && i < patched.length) {
        const c = patched[i];
        if (c === '{') depth++;
        else if (c === '}') depth--;
        i++;
      }
      // eslint-disable-next-line no-new-func
      const chunker = new Function('text', 'limit', patched.slice(bodyStart, i - 1) + ' return chunks;');

      // ① 单行 5000 → 3 块，块块 ≤ limit，拼接无损
      const longLine = 'x'.repeat(5000);
      const hard = chunker(longLine, 2000);
      expect(hard).toHaveLength(3);
      expect(hard.every((chunk: string) => chunk.length <= 2000)).toBe(true);
      expect(hard.join('')).toBe(longLine);
      // ② 混合：先有累积块，遇超长行先 flush 再切
      const mixed = chunker('line1\n' + 'y'.repeat(4500) + '\nline2', 2000);
      expect(mixed[0]).toBe('line1');
      expect(mixed[mixed.length - 1]).toBe('line2');
      expect(mixed.every((chunk: string) => chunk.length <= 2000)).toBe(true);
      // ③ 短行贪心合并不回归
      expect(chunker('a\nb\nc', 2000)).toEqual(['a\nb\nc']);
    }

    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  // 2026-11-13：cron 投递产出 >2000 被引擎侧 chunker 拆成多块、每块各建一张
  // AI Card——收件人看到「一张连续卡片变多段」。2000 是普通消息 API 口径，
  // 对默认走 AI Card 的 outbound 过于保守（交互路径 final 整段入卡从不拆条）。
  // patch 后 chunk limit 提到 20000，典型产出整块入一张卡。
  test('raises outbound textChunkLimit for single-card AI delivery in source and dist runtimes', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dingtalk-plugin-patch-'));
    const pluginDir = path.join(tempDir, 'dingtalk-connector');
    const sourceChannel = path.join(pluginDir, 'src', 'channel.ts');
    const distRuntime = path.join(pluginDir, 'dist', 'runtime-test.mjs');
    fs.mkdirSync(path.dirname(sourceChannel), { recursive: true });
    fs.mkdirSync(path.dirname(distRuntime), { recursive: true });

    const channelSource = [
      'outbound: {',
      '  deliveryMode: "direct",',
      '  chunker: (text, limit) => {',
      '    return [text];',
      '  },',
      '  chunkerMode: "markdown",',
      '  textChunkLimit: 2000,',
      '}',
    ].join('\n');
    fs.writeFileSync(sourceChannel, channelSource);
    // dist bundle 形态：tab 缩进 + 2e3 数字字面量
    fs.writeFileSync(
      distRuntime,
      channelSource.replace(/^  /gm, '\t').replace('textChunkLimit: 2000', 'textChunkLimit: 2e3'),
    );

    patchDingtalk({ runtimeExtensionsDir: tempDir, log: () => {} });
    patchDingtalk({ runtimeExtensionsDir: tempDir, log: () => {} }); // 幂等

    const patchedSource = fs.readFileSync(sourceChannel, 'utf-8');
    const patchedDist = fs.readFileSync(distRuntime, 'utf-8');
    expect(patchedSource).toContain('textChunkLimit: 20000, /* dingtalk_outbound_chunk_limit_patch */');
    expect(patchedDist).toContain('textChunkLimit: 2e4, /* dingtalk_outbound_chunk_limit_patch */');
    expect(patchedSource.match(/dingtalk_outbound_chunk_limit_patch/g)).toHaveLength(1);
    expect(patchedDist.match(/dingtalk_outbound_chunk_limit_patch/g)).toHaveLength(1);
    // chunkerMode 等邻位配置不动
    expect(patchedSource).toContain('chunkerMode: "markdown",');

    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  // 2026-11-13（Patch B）：chunk limit 提到 20000 后，sendTextToDingTalk 若 AI Card
  // 失败，默认 fallbackToNormal=true 会把 ≤20000 整段灌进 batchSend 普通消息 API
  // ——超限被截断/拒收（BUG-002 同口径）。patch 后：>2000 首发送禁用普通消息降级
  // （失败直接返 ok:false，不发超限消息不留半截），失败再按 2000 硬切降级重发；
  // ≤2000 短内容行为不变（首发即带 fallbackToNormal=true，一次调用）。
  test('hard-splits fallback normal sends when AI Card delivery fails (messaging source and dist)', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dingtalk-plugin-patch-'));
    const pluginDir = path.join(tempDir, 'dingtalk-connector');
    const sourceMessaging = path.join(pluginDir, 'src', 'services', 'messaging.ts');
    const distMessaging = path.join(pluginDir, 'dist', 'messaging-test.mjs');
    fs.mkdirSync(path.dirname(sourceMessaging), { recursive: true });
    fs.mkdirSync(path.dirname(distMessaging), { recursive: true });

    // sendTextToDingTalk 尾部的真实形态：src 4 空格缩进 + replyToId 尾逗号
    const messagingSource = [
      'export async function sendTextToDingTalk(params: {',
      '  config: DingtalkConfig;',
      '}) {',
      '  const { config, target, text, replyToId } = params;',
      '  const targetParam = parseDingtalkTargetParam(target);',
      '  return sendProactive(config, targetParam, text, {',
      '    msgType: "text",',
      '    replyToId,',
      '  });',
      '}',
    ].join('\n');
    fs.writeFileSync(sourceMessaging, messagingSource);
    // dist bundle 形态：tab 缩进 + replyToId 无尾逗号（原本是末属性）
    fs.writeFileSync(
      distMessaging,
      [
        'async function sendTextToDingTalk(params) {',
        '\tconst { config, target, text, replyToId } = params;',
        '\tconst targetParam = parseDingtalkTargetParam(target);',
        '\treturn sendProactive(config, targetParam, text, {',
        '\t\tmsgType: "text",',
        '\t\treplyToId',
        '\t});',
        '}',
      ].join('\n'),
    );

    patchDingtalk({ runtimeExtensionsDir: tempDir, log: () => {} });
    patchDingtalk({ runtimeExtensionsDir: tempDir, log: () => {} }); // 幂等

    for (const patchedPath of [sourceMessaging, distMessaging]) {
      const patched = fs.readFileSync(patchedPath, 'utf-8');
      expect(patched).toContain('dingtalk_proactive_fallback_chunk_patch');
      expect(patched.match(/dingtalk_proactive_fallback_chunk_patch/g)).toHaveLength(1);
      // 首发送必须带 fallbackToNormal: text.length <= 2000
      expect(patched).toContain('fallbackToNormal: text.length <= 2000,');
    }

    // 行为验证（dist 形态）：提取 patch 后的函数体，桩掉依赖跑四组用例。
    const patched = fs.readFileSync(distMessaging, 'utf-8');
    const header = 'async function sendTextToDingTalk(params) {';
    const fnStart = patched.indexOf(header);
    expect(fnStart).toBeGreaterThanOrEqual(0);
    let depth = 1;
    let i = fnStart + header.length;
    while (depth > 0 && i < patched.length) {
      const c = patched[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      i++;
    }
    const body = patched.slice(fnStart + header.length, i - 1);
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    // eslint-disable-next-line no-new-func
    const sendTextToDingTalk = new AsyncFunction(
      'params',
      'sendProactive',
      'createLoggerFromConfig',
      'parseDingtalkTargetParam',
      body + '; return sendTextToDingTalk(params);',
    );
    const parseStub = (target: string) =>
      target.startsWith('user:')
        ? { type: 'user', userId: target.slice(5) }
        : { type: 'group', openConversationId: target.slice(6) };
    const run = async (text: string) => {
      const calls: Array<{ len: number; fallbackToNormal: unknown }> = [];
      // 桩语义：>2000 且 fallbackToNormal=false（AI Card 失败且不许降级）→ 失败；
      // 其余（≤2000，或允许降级的普通消息）→ 成功。
      const stub = async (
        _config: unknown,
        _targetParam: unknown,
        content: string,
        options: { fallbackToNormal?: boolean },
      ) => {
        calls.push({ len: content.length, fallbackToNormal: options.fallbackToNormal });
        if (content.length > 2000 && options.fallbackToNormal === false) {
          return { ok: false, error: 'Failed to create AI Card', usedAICard: false };
        }
        return { ok: true, processQueryKey: `k${calls.length}`, usedAICard: true };
      };
      const result = await sendTextToDingTalk(
        { config: { clientId: 'x' }, target: 'user:u1', text },
        stub,
        () => ({ info: () => {}, error: () => {} }),
        parseStub,
      );
      return { calls, result };
    };

    // ① 5000 单行：首发（fb=false）失败 + 3 块 2000/2000/1000
    const c1 = await run('x'.repeat(5000));
    expect(c1.calls.map((c) => c.len)).toEqual([5000, 2000, 2000, 1000]);
    expect(c1.calls[0].fallbackToNormal).toBe(false);
    expect(c1.result.ok).toBe(true);
    // ② 短文：单次调用、允许降级（旧行为不变）
    const c2 = await run('short');
    expect(c2.calls).toHaveLength(1);
    expect(c2.calls[0].fallbackToNormal).toBe(true);
    expect(c2.result.ok).toBe(true);
    // ③ 混合：首发失败 + line1 + 4500 行切 3 块 + line2，块块 ≤2000
    const c3 = await run('line1\n' + 'y'.repeat(4500) + '\nline2');
    expect(c3.calls[0].len).toBe(4512);
    expect(c3.calls[0].fallbackToNormal).toBe(false);
    expect(c3.calls.slice(1).every((c) => c.len <= 2000)).toBe(true);
    expect(c3.result.ok).toBe(true);
    // ④ 恰好 2000：边界按「允许降级」处理，单次调用
    const c4 = await run('a'.repeat(2000));
    expect(c4.calls).toHaveLength(1);
    expect(c4.calls[0].fallbackToNormal).toBe(true);

    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  // 2026-12-04：定时任务投递的 AI Card 成败留痕。
  // 背景：2026-12-03 测试机钉钉收到「竖线文本」形态的长表格，会话库完整，但诊断包里搜不到
  // 任何卡片发送记录（这条链路的日志 info 受 config.debug 控制，现场恒为 false）。
  // patch 后：九个关口用 console 直接落日志（主进程会收进 main-*.log），且只补日志不改行为。
  test('traces AI Card delivery outcomes in messaging source and dist (trace only, no behavior change)', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dingtalk-plugin-patch-'));
    const pluginDir = path.join(tempDir, 'dingtalk-connector');
    const sourceCard = path.join(pluginDir, 'src', 'services', 'messaging', 'card.ts');
    const sourceMessaging = path.join(pluginDir, 'src', 'services', 'messaging.ts');
    const distMessaging = path.join(pluginDir, 'dist', 'messaging-test.mjs');
    fs.mkdirSync(path.dirname(sourceCard), { recursive: true });
    fs.mkdirSync(path.dirname(distMessaging), { recursive: true });

    // src card.ts 的真实形态：createAICardForTarget 在文件顶层（2 空格缩进），
    // finishAICard 的 FINISHED 失败是 `} else {` 多行 + 限流重试 catch。
    const cardSource = [
      'export async function createAICardForTarget(config, target, log) {',
      '  try {',
      '    return { cardInstanceId: "c" };',
      '  } catch (err: any) {',
      '    log?.error?.(',
      '      `[DingTalk][AICard] 创建卡片失败 (${targetDesc}): ${err.message}`,',
      '    );',
      '    return null;',
      '  }',
      '}',
      'export async function finishAICard(card, content, config, log) {',
      '  try {',
      '    await putFinished();',
      '  } catch (err: any) {',
      '    if (isQpsLimitError(err)) {',
      '      try {',
      '        await retry();',
      '      } catch (retryErr: any) {',
      '        log?.error?.(',
      '          `[DingTalk][AICard] FINISHED 重试失败：${retryErr.message}`,',
      '        );',
      '      }',
      '    } else {',
      '      log?.error?.(`[DingTalk][AICard] FINISHED 更新失败：${err.message}`);',
      '    }',
      '  }',
      '}',
    ].join('\n');
    fs.writeFileSync(sourceCard, cardSource);

    // src messaging.ts 的真实形态：4 空格缩进、多行 return。
    const messagingSource = [
      'async function sendProactiveInternal(config, target, content, options) {',
      '  const log = createLoggerFromConfig(config, "sendProactiveInternal");',
      '  const { msgType = "text", useAICard = true, fallbackToNormal = true, log: externalLog } = options;',
      '  const isMediaMessage = MEDIA_MSG_TYPES.has(msgType);',
      '  if (useAICard && !isMediaMessage) {',
      '    try {',
      '      const card = await createAICardForTarget(config, target, externalLog);',
      '      if (card) {',
      '        await finishAICard(card, content, config, externalLog);',
      '        return {',
      '          ok: true,',
      '          cardInstanceId: card.cardInstanceId,',
      '          usedAICard: true,',
      '        };',
      '      }',
      '      if (!fallbackToNormal) {',
      '        return {',
      '          ok: false,',
      '          error: "Failed to create AI Card",',
      '          usedAICard: false,',
      '        };',
      '      }',
      '    } catch (err: any) {',
      '      externalLog?.error?.(`AI Card 发送失败: ${err.message}`);',
      '      if (!fallbackToNormal) {',
      '        return { ok: false, error: err.message, usedAICard: false };',
      '      }',
      '    }',
      '  }',
      '  try {',
      '    const isUser = target.type === "user";',
      '    const targetId = isUser ? target.userId : target.openConversationId;',
      "    externalLog?.info?.(",
      "      `发送${isUser ? '单聊' : '群聊'}消息：${isUser ? 'userIds=' : 'openConversationId='}${targetId}`,",
      '    );',
      '    const resp = await post();',
      '    return { ok: true, usedAICard: false };',
      '  } catch (err: any) {',
      '    const status = err?.response?.status;',
      '    const baseMsg = String(err.message);',
      '    const extra = "";',
      '    const msg = `发送${target.type === "user" ? "单聊" : "群聊"}消息失败：${baseMsg}${extra}`;',
      '    log.error(msg);',
      '    return { ok: false, error: baseMsg, usedAICard: false };',
      '  }',
      '}',
    ].join('\n');
    fs.writeFileSync(sourceMessaging, messagingSource);

    // dist 形态：tab 缩进、try 与 if 同行、单行 return；card.ts 与 messaging.ts 合并为一个文件。
    // 开头的 sendTextToDingTalk 定义体不能省：patchDingtalk 按内容（含该函数名）筛选要打补丁的 dist chunk。
    const distSource = [
      'async function sendTextToDingTalk(params) {',
      '\treturn sendProactive(params.config, params.target, params.text, { msgType: "text" });',
      '}',
      'async function createAICardForTarget(config, target, log) {',
      '\ttry {',
      '\t\treturn { cardInstanceId: "c" };',
      '\t} catch (err) {',
      '\t\tlog?.error?.(`[DingTalk][AICard] 创建卡片失败 (${targetDesc}): ${err.message}`);',
      '\t\treturn null;',
      '\t}',
      '}',
      'async function finishAICard(card, content, config, log) {',
      '\ttry {',
      '\t\tawait putFinished();',
      '\t} catch (err) {',
      '\t\tif (isQpsLimitError(err)) {',
      '\t\t\ttry {',
      '\t\t\t\tawait retry();',
      '\t\t\t} catch (retryErr) {',
      '\t\t\t\tlog?.error?.(`[DingTalk][AICard] FINISHED 重试失败：${retryErr.message}`);',
      '\t\t\t}',
      '\t\t} else log?.error?.(`[DingTalk][AICard] FINISHED 更新失败：${err.message}`);',
      '\t}',
      '}',
      'async function sendProactiveInternal(config, target, content, options) {',
      '\tconst log = createLoggerFromConfig(config, "sendProactiveInternal");',
      '\tconst { msgType = "text", useAICard = true, fallbackToNormal = true, log: externalLog } = options;',
      '\tconst isMediaMessage = MEDIA_MSG_TYPES.has(msgType);',
      '\tif (useAICard && !isMediaMessage) try {',
      '\t\tconst card = await createAICardForTarget(config, target, externalLog);',
      '\t\tif (card) {',
      '\t\t\tawait finishAICard(card, content, config, externalLog);',
      '\t\t\treturn {',
      '\t\t\t\tok: true,',
      '\t\t\t\tcardInstanceId: card.cardInstanceId,',
      '\t\t\t\tusedAICard: true',
      '\t\t\t};',
      '\t\t}',
      '\t\tif (!fallbackToNormal) return {',
      '\t\t\tok: false,',
      '\t\t\terror: "Failed to create AI Card",',
      '\t\t\tusedAICard: false',
      '\t\t};',
      '\t} catch (err) {',
      '\t\texternalLog?.error?.(`AI Card 发送失败: ${err.message}`);',
      '\t\tif (!fallbackToNormal) return {',
      '\t\t\tok: false,',
      '\t\t\terror: err.message,',
      '\t\t\tusedAICard: false',
      '\t\t};',
      '\t}',
      '\ttry {',
      '\t\tconst isUser = target.type === "user";',
      '\t\tconst targetId = isUser ? target.userId : target.openConversationId;',
      '\t\texternalLog?.info?.(`发送${isUser ? "单聊" : "群聊"}消息：${isUser ? "userIds=" : "openConversationId="}${targetId}`);',
      '\t\tconst resp = await post();',
      '\t\treturn { ok: true, usedAICard: false };',
      '\t} catch (err) {',
      '\t\tconst status = err?.response?.status;',
      '\t\tconst baseMsg = String(err.message);',
      '\t\tconst extra = "";',
      '\t\tconst msg = `发送${target.type === "user" ? "单聊" : "群聊"}消息失败：${baseMsg}${extra}`;',
      '\t\tlog.error(msg);',
      '\t\treturn { ok: false, error: baseMsg, usedAICard: false };',
      '\t}',
      '}',
    ].join('\n');
    fs.writeFileSync(distMessaging, distSource);

    patchDingtalk({ runtimeExtensionsDir: tempDir, log: () => {} });
    patchDingtalk({ runtimeExtensionsDir: tempDir, log: () => {} }); // 幂等

    // 九个关口：src 分散在两个文件（messaging 6 条 + card 3 条），dist 合并在一个文件（9 条）。
    const GATES = [
      'AI Card 尝试',
      'AI Card 成功',
      'AI Card 创建返回空',
      'AI Card 写入抛错',
      'AI Card 创建失败',
      'AI Card FINISHED 失败',
      'AI Card FINISHED 限流重试仍失败',
      '普通消息发送',
      '普通消息发送失败',
    ];
    const sourceAll = `${fs.readFileSync(sourceMessaging, 'utf-8')}\n${fs.readFileSync(sourceCard, 'utf-8')}`;
    const distPatched = fs.readFileSync(distMessaging, 'utf-8');
    for (const gate of GATES) {
      expect(sourceAll, `src missing gate: ${gate}`).toContain(`[DingTalk][Delivery] ${gate}'`);
      expect(distPatched, `dist missing gate: ${gate}`).toContain(`[DingTalk][Delivery] ${gate}'`);
    }
    // 日志只记长度、状态码、错误信息这类原始值（不记消息正文），直接用 JSON.stringify，不引入辅助函数。
    for (const file of [sourceMessaging, sourceCard, distMessaging]) {
      const text = fs.readFileSync(file, 'utf-8');
      expect(text.startsWith('function safeJson')).toBe(false);
      expect(text).toContain('dingtalk_delivery_trace_patch');
    }

    // 行为验证：对 src 与 dist 两种形态各跑同一组用例。两份是同一套逻辑的两种写法，
    // 只测 dist 的话，src 那份补丁被改坏（级别写错、返回值写错）时测试不会变红。
    // 只补日志不改行为 —— 返回值必须与补丁前一致。
    const vm = await import('node:vm');
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const extractFunction = (text: string, name: string): string => {
      const header = `async function ${name}(`;
      const start = text.indexOf(header);
      expect(start, `${name} not found`).toBeGreaterThanOrEqual(0);
      // 用解析器找函数终点：从声明处逐字加长，第一次能被解析为合法表达式即为终点。
      // 手写括号计数会被函数体内的字符串 / `?? {}` 带偏。
      for (let len = header.length; start + len <= text.length; len += 1) {
        const candidate = text.slice(start, start + len);
        try {
          new vm.Script(`(${candidate})`);
          return candidate;
        } catch {
          /* 还没到函数终点 */
        }
      }
      throw new Error(`${name}: end not found`);
    };
    const runIn = async (fnSource: string, opts: {
      createAICard: () => Promise<unknown>;
      finishAICard: () => Promise<void>;
      options?: { fallbackToNormal?: boolean; useAICard?: boolean };
      post?: () => Promise<unknown>;
    }) => {
      const logs: Array<{ level: string; text: string }> = [];
      const record = (level: string) => (...args: unknown[]) => {
        logs.push({ level, text: args.map(String).join(' ') });
      };
      const original = { log: console.log, warn: console.warn };
      console.log = record('log');
      console.warn = record('warn');
      let httpCalls = 0;
      const stubs: Record<string, unknown> = {
        createLoggerFromConfig: () => ({
          info: () => {},
          warn: () => {},
          error: () => {},
          debug: () => {},
        }),
        MEDIA_MSG_TYPES: new Set(['image', 'file', 'video', 'voice']),
        createAICardForTarget: opts.createAICard,
        finishAICard: opts.finishAICard,
        post: async () => {
          httpCalls += 1;
          if (opts.post) return opts.post();
          return { status: 200, data: { processQueryKey: 'pk' } };
        },
      };
      let result: unknown;
      try {
        // AsyncFunction 构造出的是 async 函数，调用它得到 Promise<函数>，要 await
        // eslint-disable-next-line @typescript-eslint/no-implied-eval
        const fn = await new AsyncFunction(
          ...Object.keys(stubs),
          `${fnSource}; return sendProactiveInternal;`,
        )(...Object.values(stubs));
        result = await (
          fn as (c: unknown, t: unknown, text: string, o: Record<string, unknown>) => Promise<unknown>
        )({ clientId: 'x' }, { type: 'user', userId: 'u1' }, 'hello', opts.options ?? {});
      } finally {
        console.log = original.log;
        console.warn = original.warn;
      }
      return { logs, result, httpCalls };
    };
    const traceOf = (r: { logs: Array<{ level: string; text: string }> }) =>
      r.logs
        .filter((l) => l.text.includes('[Delivery]'))
        .map((l) => l.text.replace(/ \{.*$/s, '').replace('[DingTalk][Delivery] ', ''));

    // src 是带类型标注的 .ts，先去掉类型再提取函数（项目里已有的 esbuild）
    const esbuild = await import('esbuild');
    const sourceJs: string = (
      await esbuild.transform(fs.readFileSync(sourceMessaging, 'utf-8'), { loader: 'ts' })
    ).code;
    const forms: Array<[string, string]> = [
      ['src', sourceJs],
      ['dist', distPatched],
    ];
    for (const [form, text] of forms) {
      const fnSource = extractFunction(text, 'sendProactiveInternal');
      expect(fnSource, `${form}: patch marker missing`).toContain('dingtalk_delivery_trace_patch');
      const run = (opts: Parameters<typeof runIn>[1]) => runIn(fnSource, opts);
      const why = (name: string) => `[${form}] ${name}`;

      // ① AI Card 成功：尝试 + 成功，不调普通消息接口
      const ok = await run({
        createAICard: async () => ({ cardInstanceId: 'c1' }),
        finishAICard: async () => {},
      });
      expect(traceOf(ok), why('成功：日志')).toEqual(['AI Card 尝试', 'AI Card 成功']);
      expect(ok.result, why('成功：返回')).toEqual({ ok: true, cardInstanceId: 'c1', usedAICard: true });
      expect(ok.httpCalls, why('成功：不调普通消息接口')).toBe(0);
      // ② 创建返回空 + 允许降级：降级为普通消息，返回 usedAICard:false（原语义）
      const created = await run({
        createAICard: async () => null,
        finishAICard: async () => {},
      });
      expect(traceOf(created), why('创建空→降级：日志')).toEqual(['AI Card 尝试', 'AI Card 创建返回空', '普通消息发送']);
      expect(created.result, why('创建空→降级：返回')).toEqual({ ok: true, usedAICard: false });
      // ③ 创建返回空 + 不许降级（补丁 B 的首发，>2000 字）：ok:false 且不发普通消息
      const refused = await run({
        createAICard: async () => null,
        finishAICard: async () => {},
        options: { fallbackToNormal: false },
      });
      expect(traceOf(refused), why('创建空+不许降级：日志')).toEqual(['AI Card 尝试', 'AI Card 创建返回空']);
      expect(refused.result, why('创建空+不许降级：返回')).toEqual({
        ok: false,
        error: 'Failed to create AI Card',
        usedAICard: false,
      });
      expect(refused.httpCalls, why('创建空+不许降级：未发普通消息')).toBe(0);
      // ④ 写入抛错：日志带 status / code，随后按原语义降级
      const httpError = Object.assign(new Error('Request failed with status code 400'), {
        response: { status: 400, data: { code: 'InvalidParameter' } },
      });
      const writeFailed = await run({
        createAICard: async () => ({ cardInstanceId: 'c2' }),
        finishAICard: async () => {
          throw httpError;
        },
      });
      expect(traceOf(writeFailed), why('写入抛错→降级：日志')).toEqual(['AI Card 尝试', 'AI Card 写入抛错', '普通消息发送']);
      expect(writeFailed.logs[1]?.text, why('写入抛错：status')).toContain('"status":400');
      expect(writeFailed.logs[1]?.text, why('写入抛错：code')).toContain('"code":"InvalidParameter"');
      expect(writeFailed.result, why('写入抛错→降级：返回')).toEqual({ ok: true, usedAICard: false });
      // ⑤ 写入抛错 + 不许降级：ok:false（补丁 B 据此硬切）
      const writeRefused = await run({
        createAICard: async () => ({ cardInstanceId: 'c3' }),
        finishAICard: async () => {
          throw new Error('stream put failed');
        },
        options: { fallbackToNormal: false },
      });
      expect(traceOf(writeRefused), why('写入抛错+不许降级：日志')).toEqual(['AI Card 尝试', 'AI Card 写入抛错']);
      expect(writeRefused.result, why('写入抛错+不许降级：返回')).toEqual({
        ok: false,
        error: 'stream put failed',
        usedAICard: false,
      });
      // ⑥ 普通消息接口失败：失败日志带 status
      const postFailed = await run({
        createAICard: async () => null,
        finishAICard: async () => {},
        post: async () => {
          throw Object.assign(new Error('Request failed with status code 429'), {
            response: { status: 429, data: { message: 'too many' } },
          });
        },
      });
      expect(traceOf(postFailed).at(-1), why('普通消息失败：日志')).toBe('普通消息发送失败');
      expect(postFailed.logs.at(-1)?.text, why('普通消息失败：status')).toContain('"status":429');
      expect(postFailed.result, why('普通消息失败：返回')).toEqual({
        ok: false,
        error: 'Request failed with status code 429',
        usedAICard: false,
      });
      // ⑦ 级别与隐私：尝试 / 成功用 console.log，失败用 console.warn；日志里不出现消息正文
      expect(ok.logs.map((l) => l.level), why('级别')).toEqual(['log', 'log']);
      expect(created.logs.map((l) => l.level), why('级别')).toEqual(['log', 'warn', 'log']);
      expect(writeRefused.logs.map((l) => l.level), why('级别')).toEqual(['log', 'warn']);
      for (const r of [ok, created, refused, writeFailed, writeRefused, postFailed]) {
        for (const l of r.logs) expect(l.text, why('不泄露正文')).not.toContain('hello');
      }
    }

    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  // ask_user 选项提示：引擎按 kind="tool" + channelData.askUser 投递，插件原先把它静默丢弃，
  // 钉钉端（尤其手机）完全看不到选项。patch 后必须按普通消息发出，且 src / dist 缩进各自一致。
  test('delivers ask_user option prompts as plain messages in source and dist dispatchers', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dingtalk-plugin-patch-'));
    const pluginDir = path.join(tempDir, 'dingtalk-connector');
    const sourceDispatcher = path.join(pluginDir, 'src', 'reply-dispatcher.ts');
    const distDispatcher = path.join(pluginDir, 'dist', 'message-handler-test.mjs');
    fs.mkdirSync(path.dirname(sourceDispatcher), { recursive: true });
    fs.mkdirSync(path.dirname(distDispatcher), { recursive: true });
    fs.mkdirSync(path.join(pluginDir, 'src', 'utils'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'src', 'utils', 'agent.ts'), 'export {};\n');

    // deliver 体的典型形态：锚点前面有裸文件路径处理，后面跟 final 分支。
    const dispatcherSource = [
      '      deliver: async (payload, info) => {',
      '        let text = payload.text ?? "";',
      '        if (info?.kind === "final" && text.trim()) {',
      '          text = await processRawMediaPaths(text);',
      '        }',
      '        const hasText = Boolean(text.trim());',
      '        if (info?.kind === "final") {',
      '          await sendTextMessage(account.config as DingtalkConfig, sessionWebhook, text, { cfg });',
      '        }',
      '      },',
    ].join('\n');
    fs.writeFileSync(sourceDispatcher, dispatcherSource);
    // dist 是 tsdown 产物：同源形态、tab 缩进、无类型断言。
    fs.writeFileSync(
      distDispatcher,
      dispatcherSource
        .replace(/^        /gm, '\t\t\t')
        .replace(/ as DingtalkConfig/g, ''),
    );

    patchDingtalk({ runtimeExtensionsDir: tempDir, log: () => {} });
    patchDingtalk({ runtimeExtensionsDir: tempDir, log: () => {} }); // 幂等

    for (const patchedPath of [sourceDispatcher, distDispatcher]) {
      const patched = fs.readFileSync(patchedPath, 'utf-8');
      expect(patched).toContain('dingtalk_ask_user_prompt_patch');
      expect(patched.match(/dingtalk_ask_user_prompt_patch/g)).toHaveLength(1);
      // 分支必须在锚点之前，否则 hasText 之后的分支会先 return。
      expect(patched.indexOf('askUserBinding')).toBeLessThan(patched.indexOf('const hasText'));
      expect(patched).toContain('payload');
      expect(patched).toContain('channelData');
      // 不写进 final 去重集合，也不走 asyncMode 累积。
      expect(patched).not.toMatch(/askUser[\s\S]{0,800}deliveredFinalTexts\.add/);
    }

    // 缩进必须与所在文件一致：src 全空格，dist 全 tab，不能混出 tab+空格。
    const sourcePatched = fs.readFileSync(sourceDispatcher, 'utf-8');
    const distPatched = fs.readFileSync(distDispatcher, 'utf-8');
    const sourceInjected = sourcePatched.slice(
      sourcePatched.indexOf('// ===== ask_user'),
      sourcePatched.indexOf('const hasText'),
    );
    const distInjected = distPatched.slice(
      distPatched.indexOf('// ===== ask_user'),
      distPatched.indexOf('const hasText'),
    );
    expect(sourceInjected).not.toMatch(/^\t/m);
    expect(distInjected.split('\n').filter((l) => l.trim())).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/^\t+ /)]),
    );

    // dist 里不得出现 TS 类型断言（裸 JS 会直接语法错误）。
    expect(distPatched).not.toContain(' as DingtalkConfig');
    expect(distPatched).not.toContain('as any');

    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  // closeStreaming 的兜底灰条：原实现先发「⚠️ 媒体文件处理失败，已发送文字回复」再降级
  // 发送正文，导致用户拿到完整正文的同时多一条误导性灰条。patch 后必须挪到降级发送之后，
  // 只有「没内容可发」或「降级发送也失败」时才补发。
  test('sends the closeStreaming media-failure notice only when the fallback reply failed', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dingtalk-plugin-patch-'));
    const pluginDir = path.join(tempDir, 'dingtalk-connector');
    const sourceDispatcher = path.join(pluginDir, 'src', 'reply-dispatcher.ts');
    const distDispatcher = path.join(pluginDir, 'dist', 'message-handler-test.mjs');
    fs.mkdirSync(path.dirname(sourceDispatcher), { recursive: true });
    fs.mkdirSync(path.dirname(distDispatcher), { recursive: true });
    fs.mkdirSync(path.join(pluginDir, 'src', 'utils'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'src', 'utils', 'agent.ts'), 'export {};\n');

    const closeStreamingSource = [
      '  const closeStreaming = async () => {',
      '    try {',
      '      await finishAICard(cardSnapshot as any, finalText, account.config as DingtalkConfig, log);',
      '    } catch (error: any) {',
      '      log.error(`[DingTalk][closeStreaming] ❌ AI Card 关闭失败：${error?.message || String(error)}`);',
      "      await sendFallbackErrorMessage('mediaProcess', error?.message || String(error));",
      '      if (accumulatedText.trim()) {',
      '        try {',
      '          log.info(`[DingTalk][closeStreaming] 降级发送普通消息`);',
      '          await sendMessage(account.config as DingtalkConfig, sessionWebhook, accumulatedText, { useMarkdown: true });',
      '          outboundUserVisibleThisTurn = true;',
      '          log.info(`[DingTalk][closeStreaming] ✅ 降级发送成功`);',
      '        } catch (sendErr: any) {',
      '          log.error(`[DingTalk][closeStreaming] ❌ 降级发送失败：${sendErr.message}`);',
      '        }',
      '      }',
      '    } finally {',
      '      // currentCardTarget 已在函数开头清空，此处只需重置累积文本',
      '      accumulatedText = "";',
      '    }',
      '  };',
    ].join('\n');
    fs.writeFileSync(sourceDispatcher, closeStreamingSource);
    // dist 是 tsdown 产物：tab 缩进（每 2 空格 = 1 tab）、双引号、无类型断言。
    // （真实 dist 还会把 `if (...) { try { } }` 压成 `if (...) try { }`，但本 patch 的
    //   三个锚点都不涉及那层括号，形态差异不影响命中。）
    fs.writeFileSync(
      distDispatcher,
      closeStreamingSource
        .replace(/^ +/gm, (spaces) => '\t'.repeat(spaces.length / 2))
        .replace(/ as DingtalkConfig/g, '')
        .replace(/\(error: any\)/g, '(error)')
        .replace(/\(sendErr: any\)/g, '(sendErr)')
        .replace("'mediaProcess'", '"mediaProcess"'),
    );

    patchDingtalk({ runtimeExtensionsDir: tempDir, log: () => {} });
    patchDingtalk({ runtimeExtensionsDir: tempDir, log: () => {} }); // 幂等

    for (const patchedPath of [sourceDispatcher, distDispatcher]) {
      const patched = fs.readFileSync(patchedPath, 'utf-8');
      expect(patched).toContain('dingtalk_close_streaming_fallback_patch');
      expect(patched.match(/dingtalk_close_streaming_fallback_patch/g)).toHaveLength(1);

      // 灰条调用必须在「降级发送成功」之后，且被 !closeFallbackDelivered 守住。
      const guardIdx = patched.indexOf('if (!closeFallbackDelivered)');
      expect(guardIdx).toBeGreaterThan(patched.indexOf('降级发送成功'));
      expect(guardIdx).toBeGreaterThan(patched.indexOf('降级发送失败'));
      expect(guardIdx).toBeLessThan(patched.indexOf('} finally {'));
      // 成功分支里必须置位，否则守卫生效后每次都不发。
      expect(patched.indexOf('closeFallbackDelivered = true;')).toBeLessThan(
        patched.indexOf('降级发送成功'),
      );
      // 原「先发灰条再降级」的顺序不得残留：灰条出现次数从 1 变成 1（只是位置变了）。
      expect(patched.match(/sendFallbackErrorMessage\(\s*["']mediaProcess["']/g)).toHaveLength(1);
    }

    // 缩进必须与所在文件一致，且守卫语句属于 catch 体，缩进要跟 catch 体走。
    const sourcePatched = fs.readFileSync(sourceDispatcher, 'utf-8');
    const distPatched = fs.readFileSync(distDispatcher, 'utf-8');
    expect(sourcePatched).toContain('      if (!closeFallbackDelivered) {');
    expect(sourcePatched).toMatch(/^        await sendFallbackErrorMessage\('mediaProcess'/m);
    expect(distPatched).toContain('\t\t\tif (!closeFallbackDelivered) {');
    expect(distPatched).toMatch(/^\t\t\t\tawait sendFallbackErrorMessage\("mediaProcess"/m);
    // dist 里不得出现 TS 类型断言（裸 JS 会直接语法错误）。
    expect(distPatched).not.toContain(' as DingtalkConfig');
    expect(distPatched).not.toContain('catch (error: any)');

    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test('patches bundled dist workspace resolver', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dingtalk-plugin-patch-'));
    const pluginDir = path.join(tempDir, 'dingtalk-connector');
    const sourceHandler = path.join(pluginDir, 'src', 'core', 'message-handler.ts');
    const distHandler = path.join(pluginDir, 'dist', 'message-handler-test.mjs');
    fs.mkdirSync(path.dirname(sourceHandler), { recursive: true });
    fs.mkdirSync(path.dirname(distHandler), { recursive: true });
    fs.mkdirSync(path.join(pluginDir, 'src', 'utils'), { recursive: true });
    fs.writeFileSync(sourceHandler, 'export {};\n');
    fs.writeFileSync(
      distHandler,
      [
        'function resolveAgentWorkspaceDir(cfg, agentId) {',
        '\tconst agentConfig = cfg.agents?.list?.find((a) => a.id === agentId);',
        '\tif (agentConfig?.workspace) return agentConfig.workspace.startsWith("~") ? path$1.join(os.homedir(), agentConfig.workspace.slice(1)) : agentConfig.workspace;',
        '\tif (agentId === "main" || agentId === cfg.defaultAgent) return path$1.join(os.homedir(), ".openclaw", "workspace");',
        '\treturn path$1.join(os.homedir(), ".openclaw", `workspace-${agentId}`);',
        '}',
      ].join('\n'),
    );
    fs.writeFileSync(path.join(pluginDir, 'src', 'utils', 'agent.ts'), 'export {};\n');

    patchDingtalk({ runtimeExtensionsDir: tempDir, log: () => {} });

    const patchedDist = fs.readFileSync(distHandler, 'utf-8');
    expect(patchedDist).toContain('dingtalk_agent_workspace_defaults_patch');
    expect(patchedDist).toContain('cfg.agents?.defaults?.workspace?.trim()');
    expect(patchedDist).toContain('path$1.join(expandWorkspacePath(fallbackWorkspace), agentId)');

    fs.rmSync(tempDir, { recursive: true, force: true });
  });
});


// [P-54/S6b 回归锁] 未知前缀 target 收口——2026-10-10 四问题 B 的仓内落地。
// npm 包任何已发布版本不含该修复（parseDingtalkTargetParam 全仓仅命中文档）。
describe('DingTalk target prefix validation (bug P-54)', () => {
  const { patchDingtalkTargetPrefixValidation } = require('../scripts/openclaw-plugin-patches/dingtalk.cjs');

  test('adds prefix guard to sendTextToDingTalk and sendMediaToDingTalk entry', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dingtalk-target-prefix-'));
    const channelPath = path.join(tempDir, 'channel.ts');
    fs.mkdirSync(tempDir, { recursive: true });
    // 造一个含两个发送函数的 channel.ts
    fs.writeFileSync(
      channelPath,
      [
        'async function sendTextToDingTalk({ target, text }) {',
        '  const result = await api.call("send", { target });',
        '  return { ok: true };',
        '}',
        '',
        'async function sendMediaToDingTalk({ target, media }) {',
        '  const result = await api.call("media", { target, media });',
        '  return { ok: true };',
        '}',
      ].join('\n'),
    );

    patchDingtalkTargetPrefixValidation(channelPath, 'test-channel', () => {});

    const patched = fs.readFileSync(channelPath, 'utf8');
    // 两个函数入口都注入了前缀守卫
    expect(patched).toContain('dingtalk_target_prefix_validation_patch');
    expect(patched).toContain('Unrecognized target prefix');
    // 幂等：二次 patch 不重复
    patchDingtalkTargetPrefixValidation(channelPath, 'test-channel', () => {});
    const patchedAgain = fs.readFileSync(channelPath, 'utf8');
    expect(patchedAgain.match(/dingtalk_target_prefix_validation_patch/g)?.length).toBe(2);

    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test('skips gracefully when send functions are not found', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dingtalk-target-prefix-'));
    const channelPath = path.join(tempDir, 'channel.ts');
    fs.mkdirSync(tempDir, { recursive: true });
    fs.writeFileSync(channelPath, 'export const foo = 1;\n');

    const logs = [];
    patchDingtalkTargetPrefixValidation(channelPath, 'test-channel', (msg) => logs.push(msg));

    expect(logs.some(l => l.includes('pattern not found'))).toBe(true);
    // 文件未被修改
    expect(fs.readFileSync(channelPath, 'utf8')).toBe('export const foo = 1;\n');

    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test('patches dist runtime bundles symmetrically', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dingtalk-target-prefix-'));
    const distRuntime = path.join(tempDir, 'runtime-test.mjs');
    fs.mkdirSync(tempDir, { recursive: true });
    fs.writeFileSync(
      distRuntime,
      'async function sendTextToDingTalk({ target }) { return { ok: true }; }\n',
    );

    patchDingtalkTargetPrefixValidation(distRuntime, 'test-dist', () => {});

    const patched = fs.readFileSync(distRuntime, 'utf8');
    expect(patched).toContain('Unrecognized target prefix');

    fs.rmSync(tempDir, { recursive: true, force: true });
  });
});
