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

/** 在授权窗每次页面加载完成后，注入右上角 ✕ 关闭按钮。
 *  注入脚本是纯 JS 模板字符串（executeJavaScript 在页面里是 JS 环境，
 *  绝不能带 TS 语法，否则整段 reject 被 catch 吞掉、按钮永远出不来）。
 *  除了 ✕，还做两件事：
 *   - 把右上角语言切换（class/id 含 lang/语言 且贴近右上角的元素）x 轴左移
 *     30px，给右上角关闭按钮让位——用户点名要求语言向左 30px。
 *   - 可选 bannerText：在窗口顶部居中盖一条说明横幅（B 轨二次授权时用来
 *     解释"为什么还要再授权、为什么还要选企业/人员"，A 轨扫码不传）。
 *  SPA 页面渲染会把 DOM 换掉，did-finish-load 之外再补 did-navigate-in-page，
 *  幂等重挂，防丢。 */
export function attachDingtalkAuthCloseButton(
  authWindow: BrowserWindow,
  bannerText?: string,
): void {
  const BANNER_JS = JSON.stringify(bannerText ?? null);
  const inject = (): void => {
    // 各页都可能重复触发，注入前先清旧元素防重复。
    authWindow.webContents.executeJavaScript(`
      (function () {
        var oldBtn = document.getElementById('__ddAuthClose__');
        if (oldBtn) oldBtn.remove();

        // 右上角 ✕ 关闭按钮（系统标题栏之外的应用内关闭入口）。
        // 无边框窗口（frame:false）下没有系统按钮，✕ 是唯一关闭入口，
        // 用 !important 兜底防被远端页面样式盖掉，并贴牢右上角。
        var btn = document.createElement('button');
        btn.id = '__ddAuthClose__';
        btn.type = 'button';
        btn.setAttribute('aria-label', '关闭');
        btn.textContent = '✕';
        btn.style.cssText = 'position:fixed !important;top:10px !important;right:12px !important;' +
          'z-index:2147483647 !important;' +
          'width:34px;height:34px;border:0;border-radius:50%;' +
          'background:rgba(20,24,32,.55);color:#fff;font-size:15px;' +
          'line-height:34px;text-align:center;cursor:pointer;' +
          'font-family:-apple-system,"Segoe UI",sans-serif;' +
          'box-shadow:0 2px 8px rgba(0,0,0,.28);padding:0;';
        btn.style.setProperty('position', 'fixed', 'important');
        btn.style.setProperty('top', '10px', 'important');
        btn.style.setProperty('right', '12px', 'important');
        btn.style.setProperty('z-index', '2147483647', 'important');
        btn.addEventListener('click', function () {
          if (window.dingtalkAuthClose) window.dingtalkAuthClose();
        });
        document.documentElement.appendChild(btn);

        // 语言切换 x 轴左移 30px：找右上角一带、类名/文本像语言切换的控件，
        // translateX(-30px) 让位给 ✕。找不到就等 SPA 渲染后再试几次。
        // 注意：不能靠 [data-dd-lang-shifted] 短路——SPA 重渲染会把 DOM 换掉、
        // 位移丢失，但标记还在，短路会让轮询白白放弃。每次轮询都重新找、
        // 重新用 !important 强压，防被页面自身样式覆盖。
        var LANG_SHIFT_PX = -30;
        function logCandidates(reason) {
          var all = document.querySelectorAll('*');
          var hits = [];
          for (var i = 0; i < all.length; i++) {
            var el = all[i];
            if (el.id === '__ddAuthClose__') continue;
            var hint = String(el.className || '') + ' ' + String(el.id || '');
            var r = el.getBoundingClientRect();
            if (!r.width || !r.height || r.top < 0 || r.bottom > 120) continue;
            var rightGap = window.innerWidth - r.right;
            if (rightGap < 0 || rightGap > 220) continue;
            var text = (el.textContent || '').replace(/\s+/g, ' ').trim();
            hits.push(tagStr(el) + ' cls=' + JSON.stringify(hint) + ' text=' + JSON.stringify(text.slice(0, 40)) + ' right=' + Math.round(r.right));
          }
          console.log('[dingtalk-auth-window] lang candidates (' + reason + '):', JSON.stringify(hits.slice(0, 8)));
        }
        function tagStr(el) {
          var id = el.id ? '#' + el.id : '';
          return el.tagName + id;
        }
        function shiftLanguageLeft() {
          var all = document.querySelectorAll('*');
          var best = null;
          var bestArea = 0;
          for (var i = 0; i < all.length; i++) {
            var el = all[i];
            if (el.id === '__ddAuthClose__') continue;
            var tag = el.tagName;
            if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' || tag === 'META') continue;
            var hint = String(el.className || '') + ' ' + String(el.id || '');
            if (!/lang|language|translate|切换/i.test(hint)) continue;
            var r = el.getBoundingClientRect();
            if (!r.width || !r.height || r.top < 0 || r.bottom > 120) continue;
            var rightGap = window.innerWidth - r.right;
            if (rightGap < 0 || rightGap > 220) continue;
            var text = (el.textContent || '').replace(/\s+/g, ' ').trim();
            if (!text || text.length > 60) continue;
            if (!/中文|简体|English|EN|Language|语言|繁體|繁体/i.test(text)) continue;
            var area = r.width * r.height;
            if (area > bestArea) { bestArea = area; best = el; }
          }
          if (best) {
            best.style.setProperty('transform', 'translateX(' + LANG_SHIFT_PX + 'px)', 'important');
            best.style.setProperty('transition', 'transform .2s ease', 'important');
            best.setAttribute('data-dd-lang-shifted', '1');
            return true;
          }
          return false;
        }

        // 顶部说明横幅（第二次授权为何还要再授权一次/选企业与人员）。
        var bannerText = ${BANNER_JS};
        function mountBanner() {
          var old = document.getElementById('__ddAuthBanner__');
          if (old) old.remove();
          if (!bannerText) return;
          var band = document.createElement('div');
          band.id = '__ddAuthBanner__';
          band.textContent = bannerText;
          band.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);' +
            'z-index:2147483647;max-width:70%;box-sizing:border-box;' +
            'background:rgba(255,255,255,.97);border:1px solid #d8e0ea;border-radius:8px;' +
            'padding:8px 12px;font-size:12px;line-height:1.6;color:#1f2329;' +
            'box-shadow:0 2px 10px rgba(20,24,32,.12);' +
            'font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;';
          document.documentElement.appendChild(band);
        }

        shiftLanguageLeft();
        mountBanner();
        // SPA 缓渲染：语言切换可能晚于首帧出现，最多轮询 12 次补移。
        // 试满还没找到候选时打一次候选清单，方便确认是「控件确实不在
        // 右上角这几处规则内」还是注入没跑——别让用户等来等去白试。
        var retries = 0;
        var pollInterval = setInterval(function () {
          retries += 1;
          var done = shiftLanguageLeft();
          if (done || retries >= 12) {
            if (!done) logCandidates('give up after ' + retries + ' polls');
            clearInterval(pollInterval);
          }
        }, 500);
      })();
    `).catch((reason: unknown) => {
      // 远端页面拒绝注入（极少见）时静默跳过；窗口仍可通过系统标题栏关闭。
      console.warn('[dingtalk-auth-window] close button inject failed:', reason);
    });
  };
  authWindow.webContents.on('did-finish-load', inject);
  authWindow.webContents.on('did-navigate-in-page', inject);
}