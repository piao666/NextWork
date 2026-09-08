// 启动屏 i18n 文案（与 index.html 拆分，原因同 theme-preset.js：生产 CSP 禁 inline script）。
// 本地化启动屏文案并固定显示首条小提示。
// 'lobster-language' 由 i18n.ts 在语言确定后写入；首次启动回退到系统语言。
// 文案需与 src/renderer/services/i18n.ts 中的 engineStarting* / loading 保持同步。
(function () {
  try {
    var lang = localStorage.getItem('lobster-language');
    if (lang !== 'zh' && lang !== 'en') {
      lang = navigator.language === 'zh-CN' ? 'zh' : 'en';
    }
    var texts = {
      zh: {
        title: 'AI 引擎启动中',
        subtitle: '加载中...',
        hint: '首次启动需要准备运行环境，可能耗时 1-2 分钟，请稍候',
        label: '小提示',
        tips: [
          '让 AI 生成 HTML、SVG 或 Mermaid 图表，右侧面板会实时预览效果',
          '在「技能」中开启 Word、Excel、PPT 技能，AI 可以直接为你生成办公文档',
          '用「定时任务」让 AI 在固定时间自动执行例行工作',
          '接入微信、飞书、钉钉等聊天工具，在 IM 里随时召唤 AI',
          '对 AI 说"记住……"，重要信息会写入长期记忆，下次对话自动生效',
          'AI 执行敏感操作前会先请求你的确认，可以放心交给它'
        ]
      },
      en: {
        title: 'Starting AI engine',
        subtitle: 'Loading...',
        hint: 'First launch prepares the runtime environment and may take 1-2 minutes',
        label: 'Tip',
        tips: [
          'Ask AI for HTML, SVG, or Mermaid diagrams — the side panel previews them live',
          'Enable Word, Excel, and PPT skills in Skills, and AI can generate office documents for you',
          'Use Scheduled Tasks to have AI run routine work automatically at fixed times',
          'Connect WeChat, Feishu, DingTalk and more to summon AI right from your IM apps',
          'Tell AI to "remember..." and it saves key facts to long-term memory for future chats',
          'AI asks for your approval before sensitive operations, so you stay in control'
        ]
      }
    };
    var t = texts[lang];
    document.getElementById('splash-title').textContent = t.title;
    document.getElementById('splash-subtitle').textContent = t.subtitle;
    document.getElementById('splash-hint').textContent = t.hint;
    // Slow-boot fallback: only reveal the "1-2 minutes" hint after 15s, so
    // fast boots never flash it. Mirrors EngineStartupOverlay's 15s gate.
    setTimeout(function () {
      var el = document.getElementById('splash-hint');
      if (el) el.style.opacity = '1';
    }, 15000);
    document.getElementById('splash-tips-label').textContent = t.label;

    var tipText = document.getElementById('splash-tip-text');
    var dots = document.getElementById('splash-tip-dots');
    var dotButtons = [];

    // React 侧的 EngineStartupOverlay 会读取该值，从同一条小提示继续轮播。
    function selectTip(idx) {
      tipText.textContent = t.tips[idx];
      for (var j = 0; j < dotButtons.length; j++) {
        dotButtons[j].className = j === idx ? 'splash-dot splash-dot-active' : 'splash-dot';
      }
      try {
        sessionStorage.setItem('lobster-splash-tip-index', String(idx));
      } catch (e) {
        /* storage unavailable */
      }
    }

    for (var i = 0; i < t.tips.length; i++) {
      var dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'splash-dot';
      dot.setAttribute('aria-label', t.label + ' ' + (i + 1));
      dot.addEventListener('click', selectTip.bind(null, i));
      dots.appendChild(dot);
      dotButtons.push(dot);
    }

    selectTip(0);
  } catch (e) {
    /* keep default zh texts */
  }
})();