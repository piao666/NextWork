import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

const { configureQQRuntimeEntry, QQ_PACKAGE_NAME, QQ_RUNTIME_ENTRY } = require('../scripts/openclaw-plugin-preparers/qqbot.cjs');

const publishedQrLogin = fs.readFileSync(path.resolve('tests/fixtures/qqbot-2.0.1-qr-login.cjs'), 'utf8');

// 上游那版模板还带着 `installExitHooksOnce` —— 那是它自己的 exit-hook 补丁要改的部分，
// 我方 preparer 不做 exit-hook 改写。这里只需要一个带 id 的模块壳包住真实的 2.0.1 QR 段：
// QR 段必须逐字节来自发布包，`patchQQQrLogin` 的锚点校验就建立在这份文本上。
const publishedRuntime = `module.exports = { id: "openclaw-qqbot" };\n${publishedQrLogin}\n`;

let tempDir: string;
beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-package-test-'));
  fs.mkdirSync(path.join(tempDir, 'dist'));
  fs.writeFileSync(path.join(tempDir, 'dist/index.cjs'), publishedRuntime);
  fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify({
    name: QQ_PACKAGE_NAME, version: '2.0.1', openclaw: { extensions: ['./preload.cjs'] },
    peerDependencies: { openclaw: '*' },
  }));
  fs.writeFileSync(path.join(tempDir, 'openclaw.plugin.json'), JSON.stringify({
    id: 'openclaw-qqbot', channels: ['qqbot'], extensions: ['./preload.cjs'],
  }));
});
afterEach(() => fs.rmSync(tempDir, { recursive: true, force: true }));

describe('Tencent QQ bundled runtime entry', () => {
  test('loads the published runtime without invoking the global SDK symlink bootstrap', () => {
    fs.writeFileSync(path.join(tempDir, 'preload.cjs'), 'throw new Error("global SDK lookup must not run");');
    configureQQRuntimeEntry(tempDir);
    // 准备流程现在会改写 QR 生命周期，幂等性要和「改写后」的文本比，不能再和原文比。
    const adaptedRuntime = fs.readFileSync(path.join(tempDir, 'dist/index.cjs'), 'utf8');
    configureQQRuntimeEntry(tempDir);
    const pkg = JSON.parse(fs.readFileSync(path.join(tempDir, 'package.json'), 'utf8'));
    const manifest = JSON.parse(fs.readFileSync(path.join(tempDir, 'openclaw.plugin.json'), 'utf8'));
    expect(pkg.openclaw.extensions).toEqual([QQ_RUNTIME_ENTRY]);
    expect(pkg.openclaw.runtimeExtensions).toEqual([QQ_RUNTIME_ENTRY]);
    expect(manifest.extensions).toEqual([QQ_RUNTIME_ENTRY]);
    expect(pkg.peerDependencies).toEqual({ openclaw: '*' });
    expect(require(path.join(tempDir, pkg.openclaw.extensions[0])).id).toBe(manifest.id);
    expect(fs.readFileSync(path.join(tempDir, 'dist/index.cjs'), 'utf8')).toBe(adaptedRuntime);
  });

  test('fails before repacking an unreviewed release or a missing runtime', () => {
    fs.rmSync(path.join(tempDir, 'dist/index.cjs'));
    expect(() => configureQQRuntimeEntry(tempDir)).toThrow();
    fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify({ name: QQ_PACKAGE_NAME, version: '9.0.0' }));
    expect(() => configureQQRuntimeEntry(tempDir)).toThrow('Review the bundled runtime entry');
  });

  test('contains QR cancellation and early failures without losing a newer login', () => {
    configureQQRuntimeEntry(tempDir);
    // An unobserved rejection must terminate the subprocess, as it does Gateway.
    execFileSync(process.execPath, ['--unhandled-rejections=strict', '-e', `
      const fs = require('node:fs');
      const vm = require('node:vm');
      const assert = require('node:assert/strict');
      const calls = [];
      const moduleUnderTest = { exports: {} };
      const code = fs.readFileSync(process.argv[1], 'utf8');
      vm.runInNewContext(code + '\\nmodule.exports = { startQrLogin, waitQrLogin };', {
        module: moduleUnderTest, Error,
        l2: callbacks => {
          calls.push(callbacks);
          return () => queueMicrotask(() => callbacks.onFailure(new Error('cancelled')));
        },
      });
      const { startQrLogin, waitQrLogin } = moduleUnderTest.exports;
      const tick = () => new Promise(resolve => setImmediate(resolve));
      (async () => {
        const first = startQrLogin();
        calls[0].onQrDisplayed('old-qr');
        await first;
        const second = startQrLogin();
        calls[1].onQrDisplayed('new-qr');
        await second;
        await tick();
        const current = waitQrLogin();
        calls[1].onSuccess([{ appId: 'new-account' }]);
        assert.equal((await current).connected, true);

        const earlyFailure = startQrLogin();
        calls[2].onFailure(new Error('network failed'));
        assert.equal((await earlyFailure).message, 'network failed');
        await tick();
        assert.match((await waitQrLogin()).message, /network failed/);

        const oldStart = startQrLogin();
        calls[3].onQrDisplayed('old-qr');
        await oldStart;
        const oldWait = waitQrLogin();
        const newStart = startQrLogin();
        calls[4].onQrDisplayed('new-qr');
        await newStart;
        assert.match((await oldWait).message, /cancelled/);
        const newWait = waitQrLogin();
        calls[4].onSuccess([{ appId: 'new-account' }]);
        assert.equal((await newWait).connected, true);
        await tick();
      })().catch(error => { console.error(error); process.exitCode = 1; });
    `, path.join(tempDir, 'dist/index.cjs')], { stdio: 'pipe' });
  });

  test('rejects an unexpected QR implementation instead of shipping a partial patch', () => {
    fs.writeFileSync(path.join(tempDir, 'dist/index.cjs'), publishedRuntime.replace(
      'onFailure: (err) => credentialsReject(err)', 'onFailure: reportFailure',
    ));
    expect(() => configureQQRuntimeEntry(tempDir)).toThrow('Review the published QQ QR login lifecycle');
    expect(JSON.parse(fs.readFileSync(path.join(tempDir, 'package.json'), 'utf8')).openclaw.extensions)
      .toEqual(['./preload.cjs']);
  });
});
