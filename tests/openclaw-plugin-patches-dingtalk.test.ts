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
