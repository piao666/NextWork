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
