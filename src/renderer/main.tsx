import './index.css';

import ReactDOM from 'react-dom/client';
import { Provider } from 'react-redux';

import App from './App';
import { initRendererErrorCapture } from './services/debugCollect';
import { themeService } from './services/theme';
import { store } from './store';

// Capture window errors / unhandled rejections / console.error into a ring
// buffer from the very first frame, so the one-click debug pack can include
// what happened even after the fact.
initRendererErrorCapture();

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Failed to find the root element');
}

// Apply the persisted theme BEFORE the first React paint. Without this the first
// frames render with the light CSS-variable fallback and flip to dark ~350ms
// later when initialize() applies the config theme — a visible flicker only dark
// users see. Idempotent: initialize() reconciles from config afterwards.
themeService.applyPersistedThemeNow();

try {
  ReactDOM.createRoot(rootElement).render(
    // NOTE: deliberately NOT wrapped in <React.StrictMode>. In dev, StrictMode
    // double-mounts every component (mount -> unmount -> remount) to surface
    // side-effects. During startup that re-runs EngineStartupOverlay fresh,
    // so the loading bar visibly "restarts" ~43%->44% right after the static
    // splash is replaced — the exact duplicate-loading + font-jump glitch we
    // saw. This app is a local Electron build; the StrictMode safety net is not
    // worth a visible double-loading screen on every boot.
    <Provider store={store}>
      <App />
    </Provider>
  );
  // 对话主界面已完成首帧提交，通知 main 显示窗口（main 在 ready-to-show 时推迟了
  // 首次 show，等这里渲染出真实素面后才展示，避免"空框架 + 启动条"闪现）。rAF 为
  // 主路径（等一帧让已提交的 DOM 真正绘制）；show:false 窗口在后台可能节流 rAF，
  // setTimeout 兜底保证信号一定送达，且至多提前一个宏任务，无可见差异。
  // 窗口在首次 show 之前已关闭等极端场景下该信号被 main 侧安全忽略。
  const notifyMainFirstPaint = (): void => {
    const electronApi = (window as { electron?: { ipcRenderer?: { send: (channel: string) => void } } }).electron;
    if (electronApi?.ipcRenderer) {
      electronApi.ipcRenderer.send('window:renderer-first-paint');
    }
  };
  requestAnimationFrame(notifyMainFirstPaint);
  window.setTimeout(notifyMainFirstPaint, 50);
} catch (error) {
  console.error('Failed to render the app:', error);
}
