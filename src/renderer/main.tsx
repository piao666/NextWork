import './index.css';

import ReactDOM from 'react-dom/client';

import { BRAND_MIGRATION_QUERY } from '../shared/branding/migration';

const element = document.getElementById('root');
if (!element) throw new Error('Failed to find the root element');
const root = ReactDOM.createRoot(element);

// Never import App/store/services before the migration and main IPC setup finish.
if (new URLSearchParams(location.search).has(BRAND_MIGRATION_QUERY)) {
  void import('./components/BrandMigrationPage').then(({ BrandMigrationPage }) => {
    root.render(<BrandMigrationPage onReady={async () => {
      const { mountApplication } = await import('./mountApplication');
      return () => {
        const url = new URL(location.href);
        url.searchParams.delete(BRAND_MIGRATION_QUERY);
        history.replaceState(null, '', url.href);
        mountApplication(root);
      };
    }} />);
  });
} else {
  void import('./mountApplication').then(({ mountApplication }) => mountApplication(root));
}
