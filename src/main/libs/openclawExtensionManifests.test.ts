import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

const repoRoot = path.resolve(__dirname, '../../../');

function readManifest(extensionId: string): Record<string, unknown> {
  const manifestPath = path.join(repoRoot, 'openclaw-extensions', extensionId, 'openclaw.plugin.json');
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
}

function readContractTools(extensionId: string): string[] {
  const manifest = readManifest(extensionId);
  const contracts = manifest.contracts as { tools?: unknown } | undefined;
  return Array.isArray(contracts?.tools)
    ? contracts.tools.filter((tool): tool is string => typeof tool === 'string')
    : [];
}

function readPackageOpenClawExtensions(extensionId: string): string[] {
  const packagePath = path.join(repoRoot, 'openclaw-extensions', extensionId, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8')) as { openclaw?: { extensions?: unknown } };
  return Array.isArray(pkg.openclaw?.extensions)
    ? pkg.openclaw.extensions.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

describe('OpenClaw extension manifests', () => {
  test('declares the AskUserQuestion agent tool contract', () => {
    expect(readContractTools('ask-user-question')).toEqual(['AskUserQuestion']);
  });

  test('declares LobsterAI media generation and skin agent tool contracts', () => {
    expect(readContractTools('lobster-media-generation')).toEqual([
      'nextclaw_image_generate',
      'nextclaw_video_generate',
      'lobsterai_skin_manage',
    ]);
  });

  test('widget renderer is a startup-activated hook plugin that needs a bridge callback', () => {
    const manifest = readManifest('nextwork-widget-renderer');
    expect(manifest.activation).toEqual({ onStartup: true });
    expect((manifest.configSchema as { required?: string[] }).required).toEqual(['callbackUrl', 'secret']);
    expect(readPackageOpenClawExtensions('nextwork-widget-renderer')).toEqual(['./index.ts']);
  });

  test('declares TypeScript entries for local extensions that are precompiled for packaging', () => {
    expect(readPackageOpenClawExtensions('mcp-bridge')).toEqual(['./index.ts']);
    expect(readPackageOpenClawExtensions('ask-user-question')).toEqual(['./index.ts']);
    expect(readPackageOpenClawExtensions('lobster-media-generation')).toEqual(['./index.ts']);
    expect(readPackageOpenClawExtensions('lobsterai-model-compat')).toEqual(['./index.ts']);
  });

  test('declares a strict allowlisted model-profile config for LobsterAI compatibility', () => {
    const manifest = readManifest('lobsterai-model-compat');
    expect(manifest.providers).toEqual(['lobsterai-model-compat']);
    expect(manifest.configSchema).toEqual({
      type: 'object',
      additionalProperties: false,
      properties: {
        modelProfiles: {
          type: 'object',
          minProperties: 1,
          propertyNames: {
            pattern: '^[^/\\s]+/[^\\s]+$',
          },
          additionalProperties: {
            type: 'string',
            enum: ['moonshot-kimi-k3'],
          },
        },
        // 插件侧已不再消费 thinkingProfiles（index.ts 只保留 Kimi K3 的硬编码档位），
        // 但 config-sync 仍会把服务端 thinkingConfig 写进来——hasModelCompatConfig
        // 允许"只带 thinkingProfiles"的条目，所以 schema 必须宽松接受它，且顶层
        // 不能要求 modelProfiles 必填（anyOf 才是对的：两者至少有一个）。
        thinkingProfiles: {
          type: 'object',
        },
      },
      anyOf: [
        { required: ['modelProfiles'] },
        { required: ['thinkingProfiles'] },
      ],
    });
  });
});
