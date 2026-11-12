import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

const settings = readFileSync('src/renderer/components/Settings.tsx', 'utf8');

/**
 * 1112 报障：设置弹窗（含 IM 机器人页）点「保存」后半天没反应。
 *
 * 症状：保存成功的 toast 与关窗都排在 `imService.saveAndSyncConfig()` 之后，而这条
 * 链路要经过主进程 `im:config:sync` → `runImConfigSyncNow` → `syncOpenClawConfig`
 * （含 `ensureMcpBridgeStarted` 与按需重启网关）。网关冷启动/重启时能拖到几十秒，
 * 期间弹窗挂着、按钮停在「保存中...」，用户看到的只有「点了没反应」。
 *
 * 判据：本地配置（`configService.updateConfig`）已经落盘就是真保存 ⇒ 反馈
 * （`app:showToast`）与 `onClose()` 必须排在 IM 同步之前；同步失败改用错误 toast
 * 补偿，不能靠 throw 走 setError 弹窗（那时弹窗已经关了，错误无处显示）。
 */
describe('settings save feedback ordering', () => {
  const submitBody = settings.slice(
    settings.indexOf('const handleSubmit = async'),
    settings.indexOf('// 标签页切换处理'),
  );

  test('toast and close happen before the engine-backed IM config sync', () => {
    const successToastAt = submitBody.indexOf("i18nService.t('settingsSaved')");
    const closeAt = submitBody.indexOf('onClose();');
    const syncAt = submitBody.indexOf('imService.saveAndSyncConfig()');

    expect(successToastAt).toBeGreaterThan(-1);
    expect(closeAt).toBeGreaterThan(-1);
    expect(syncAt).toBeGreaterThan(-1);

    // 同步必须在「已保存」反馈 + 关窗之后，否则网关冷启动的几十秒会挡住反馈。
    expect(successToastAt).toBeLessThan(syncAt);
    expect(closeAt).toBeLessThan(syncAt);
  });

  test('the sync is fire-and-forget and reports failure through a toast rather than setError', () => {
    // 不 await：await 会把主线程的「保存中...」状态一直挂到同步结束。
    expect(submitBody).toContain('void imService.saveAndSyncConfig()');

    // 失败路径：弹窗已经关闭，setError 无处展示 ⇒ 必须发错误 toast。
    const afterSync = submitBody.slice(submitBody.indexOf('imService.saveAndSyncConfig()'));
    expect(afterSync).toContain("i18nService.t('settingsSavedButOpenClawSyncFailed')");
    expect(afterSync).toContain("new CustomEvent('app:showToast'");
    // 同步失败不得再抛进 catch 走 setError。
    expect(afterSync).not.toContain('throw new Error');
  });
});
