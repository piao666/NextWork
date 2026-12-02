import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 结构守卫：这几条断言守的是「单测全绿、但插件在真实安装形态下静默失效」的坑。
 * 两个都是 2026-12-02 做钉钉考勤闸门时真踩到的——单元测试、类型检查、钩子模拟
 * 全部通过，闸门在线上却根本不会生效。只有按应用启动时的真实流程走一遍才暴露。
 *
 * 应用启动时对每个自研扩展做的事（openclawLocalExtensions.ts）：
 *   1. 把 openclaw-extensions/<id>/ 整个目录拷到运行时 third-party-extensions/<id>/
 *   2. 在**那个位置**用 esbuild bundle 打包 index.ts，只外置 openclaw/plugin-sdk
 *   3. 引擎解析 openclaw.plugin.json；清单无效则插件被静默忽略，allow/entries 里的
 *      声明退化成「stale config entry」——只是 warning，不报错
 * 另外本文件还守一条：源码目录里不得出现 .test.ts——整个目录会被拷进产品，
 * 测试按仓库约定放在 tests/openclaw-extensions/<id>/ 下（就是本文件所在位置）。
 */
// 被测的是「源码目录」而不是本文件所在目录：__dirname 是 tests/…，插件在仓库根的
// openclaw-extensions/ 下。路径按本文件位置数三级上去。
const PLUGIN_DIR = path.resolve(__dirname, '..', '..', '..', 'openclaw-extensions', 'nextwork-dingtalk-guard');
const RUNTIME_ENTRY = path.join(PLUGIN_DIR, 'index.ts');
const MANIFEST_PATH = path.join(PLUGIN_DIR, 'openclaw.plugin.json');

describe('nextwork-dingtalk-guard · 真实安装形态守卫', () => {
  it('清单里必须有 configSchema（引擎硬性要求，缺失则插件被静默忽略）', () => {
    // 引擎 openclaw/src/plugins/manifest.ts：configSchema 不是对象 → 清单直接判无效。
    // 本插件不接收任何配置（身份走网关进程 env），所以是「无字段的空 schema」——
    // 不能因为「不需要配置」把整块删掉，那是两回事。
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Record<string, unknown>;
    expect(manifest.id).toBe('nextwork-dingtalk-guard');
    expect(manifest.configSchema).toEqual({ type: 'object', additionalProperties: false, properties: {} });
  });

  it('源码不得跨目录引用（运行时位置解析不到 ../../src/…，esbuild 会直接失败）', () => {
    // 插件目录被拷到运行时后，从那里出发 ../../src/… 不存在。任何指向仓库其他目录的
    // 相对 import 都会让打包失败、插件没有产物。判定逻辑因此必须留在本目录。
    const offenders: string[] = [];
    const sources = readdirSync(PLUGIN_DIR).filter((f) => f.endsWith('.ts') && f !== 'openclaw-plugin-sdk.d.ts' && !f.endsWith('.test.ts'));
    expect(sources.length).toBeGreaterThan(0);
    for (const file of sources) {
      const text = readFileSync(path.join(PLUGIN_DIR, file), 'utf8');
      const importRe = /from\s+['"]([^'"]+)['"]/g;
      let m: RegExpExecArray | null;
      while ((m = importRe.exec(text)) !== null) {
        const spec = m[1];
        // 允许且只允许三类：引擎 SDK（打包时外置）、node 内置模块、本目录内的相对引用。
        // 「../」一律不允许——运行时位置往上没有仓库源码。
        const isSdk = spec.startsWith('openclaw/plugin-sdk');
        const isNodeBuiltin = spec.startsWith('node:');
        const isSameDir = spec.startsWith('./') && !spec.startsWith('./../');
        if (!(isSdk || isNodeBuiltin || isSameDir)) {
          offenders.push(`${file}: ${spec}`);
        }
      }
    }
    expect(offenders).toEqual([]);
    expect(existsSync(RUNTIME_ENTRY)).toBe(true);
  });

  it('入口确实注册了 before_tool_call 钩子（闸门的唯一生效点）', () => {
    const entry = readFileSync(RUNTIME_ENTRY, 'utf8');
    expect(entry).toContain("api.on('before_tool_call'");
    expect(entry).toContain("event.toolName !== 'exec'");
  });

  it('源码目录里不放测试文件（整目录会被拷进产品）', () => {
    // 仓库约定：自研扩展的测试放 tests/openclaw-extensions/<id>/。源码目录里出现
    // *.test.ts 就会被启动时的整目录拷贝带进用户机器的运行时。
    const offenders = readdirSync(PLUGIN_DIR).filter(
      (f) => f.endsWith('.test.ts') || f.endsWith('.spec.ts'),
    );
    expect(offenders).toEqual([]);
  });

  it('目录里只有运行时需要的文件', () => {
    // 防止以后往目录里顺手放 README、草稿、临时脚本之类——它们都会进产品。
    // 改这个白名单前先想清楚：新文件是不是真的需要被带进运行时。
    expect(readdirSync(PLUGIN_DIR).sort()).toEqual([
      'attendanceGuard.ts',
      'index.ts',
      'openclaw-plugin-sdk.d.ts',
      'openclaw.plugin.json',
      'package.json',
    ]);
  });
});
