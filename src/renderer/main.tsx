import './index.css';

import ReactDOM from 'react-dom/client';
import { Provider } from 'react-redux';

import App from './App';
import { themeService } from './services/theme';
import { store } from './store';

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
} catch (error) {
  console.error('Failed to render the app:', error);
}
