import { BrowserWindow, ipcMain } from 'electron';
import path from 'path';
import fs from 'fs';

// 钉钉授权窗（A轨扫码窗 + B轨 dws 授权窗）的公共设施：
//
// 1) 授权窗加载的是钉钉远端页面（login.dingtalk.com …），页面里没有可用的
//    「关闭本窗口」语义（window.close() 对非脚本打开的顶层窗口无效），所以
//    走 preload + IPC：preload 暴露 window.dingtalkAuthClose()，注入的 ✕ 按钮
//    点击时发起 IPC，这里统一关掉对应的 BrowserWindow。
// 2) 扫码页/成功页都可能在窗口生命周期里多次导航（钉钉登录→同意→回调 →
//    我们覆写的成功页），所以按钮在每次 did-finish-load 后戴上，避免丢。
//
// 两个授权窗各自创建（dingtalkMcpAuth / dingtalkDwsInstall），拿到窗口后调
// attachDingtalkAuthCloseButton() 即可。

function resolveDingtalkAuthPreloadPath(): string | null {
  const candidates = [
    path.join(__dirname, '..', 'dingtalkAuthWindowPreload.js'),
    path.join(__dirname, 'dingtalkAuthWindowPreload.js'),
    path.join(__dirname, '../dist-electron/dingtalkAuthWindowPreload.js'),
  ];
  return candidates.find(candidate => fs.existsSync(candidate)) ?? null;
}

const DINGTALK_AUTH_CLOSE_CHANNEL = 'dingtalk-auth-window-close';

let closeChannelRegistered = false;

/** 注册一次全局 IPC：渲染端点 ✕ 时关闭对应的授权窗。 */
export function registerDingtalkAuthCloseChannel(): void {
  if (closeChannelRegistered) return;
  closeChannelRegistered = true;
  ipcMain.on(DINGTALK_AUTH_CLOSE_CHANNEL, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) win.close();
  });
}

/** 给授权窗戴上 preload（必须在窗口创建前调用，返回 webPreferences 片段）。 */
export function dingtalkAuthWebPreferences(): Electron.WebPreferences {
  const preload = resolveDingtalkAuthPreloadPath();
  return preload ? { preload } : {};
}

/** 在授权窗每次页面加载完成后，注入右上角 ✕ 关闭按钮。 */
export function attachDingtalkAuthCloseButton(authWindow: BrowserWindow): void {
  authWindow.webContents.on('did-finish-load', () => {
    // 各页都可能重复触发，注入前先清旧按钮防重复。
    authWindow.webContents.executeJavaScript(`
      (() => {
        const old = document.getElementById('__ddAuthClose__');
        if (old) old.remove();
        const btn = document.createElement('button');
        btn.id = '__ddAuthClose__';
        btn.type = 'button';
        btn.setAttribute('aria-label', '关闭');
        btn.textContent = '✕';
        btn.style.cssText = [
          'position:fixed', 'top:14px', 'right:14px', 'z-index:2147483647',
          'width:34px', 'height:34px', 'border:0', 'border-radius:50%',
          'background:rgba(20,24,32,.55)', 'color:#fff',
          'font-size:15px', 'line-height:34px', 'text-align:center',
          'cursor:pointer', 'font-family:-apple-system,"Segoe UI",sans-serif',
          'box-shadow:0 2px 8px rgba(0,0,0,.28)', 'padding:0',
        ].join(';');
        btn.addEventListener('click', () => {
          const closer = (window as unknown as { dingtalkAuthClose?: () => void }).dingtalkAuthClose;
          closer?.();
        });
        document.documentElement.appendChild(btn);
      })();
    `).catch(() => {
      // 远端页面拒绝注入（极少见）时静默跳过；窗口仍可通过系统标题栏关闭。
    });
  });
}