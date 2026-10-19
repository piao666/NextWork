// 启动期外部脚本（与 index.html 拆分，原因：生产 CSP `script-src 'self'` 禁 inline script，
// 打包版首帧主题预设此前被拦，导致 splash 阶段无主题、bundle 加载完才钉色 → 首开闪动）。
// 本文件同步加载于 <head>，在首帧绘制前设置 html class + backgroundColor。

// Startup timing anchor: earliest mark of the loading flow (pre-React splash).
// Read by EngineStartupOverlay to report total load → engine running.
window.__startupStartTs = Date.now();

// 在页面加载前预设主题，避免闪烁。
// 'lobster-theme-appearance' 由 theme-manager.ts 在每次应用主题时写入。
// 首开（localStorage 为空）：主进程把 config 主题经 ?theme= 注入，
// 挂载前取之，退而求其次才回落到系统配色。
(function () {
  try {
    var appearance = localStorage.getItem('lobster-theme-appearance');
    if (appearance !== 'dark' && appearance !== 'light') {
      var injected = new URLSearchParams(window.location.search).get('theme');
      appearance = injected === 'dark' || injected === 'light'
        ? injected
        : (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    }
    document.documentElement.classList.add(appearance);
    document.documentElement.style.backgroundColor = appearance === 'dark' ? '#0F1117' : '#F8F9FB';
  } catch (e) {
    console.error('Error applying theme early:', e);
  }
})();