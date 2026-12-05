// The 紧急回滚 page as the plugin's own interface: connects to the workbench, then draws in the
// workbench's look and language (built into one HTML file by vite.config.ts; served by onResource).
import '@cloudcraft/ui-kit/styles.css';
import './rollback.css';
import { I18nProvider } from '@cloudcraft/ui-kit';
import { connectApp, useAppHost, type CloudcraftApp } from '@cloudcraft/ui-kit/app';
import { createRoot } from 'react-dom/client';
import en from './i18n/en-US.json' with { type: 'json' };
import zh from './i18n/zh-CN.json' with { type: 'json' };
import { RollbackPage } from './page.tsx';

const EN = { ...zh, ...en };

function Root({ app }: { app: CloudcraftApp }) {
  const host = useAppHost(app);
  return (
    <I18nProvider messages={host.locale === 'en-US' ? EN : zh} locale={host.locale}>
      {/* a new subject (another notice) opens the page anew, as the core's page did */}
      <RollbackPage key={host.cloudcraft.focus ?? ''} app={app} host={host} />
    </I18nProvider>
  );
}

const root = document.getElementById('root')!;
connectApp({ name: 'module-rollback-apollo', version: '1.2.0' }).then(
  (app) => createRoot(root).render(<Root app={app} />),
  (e: unknown) => {
    root.textContent = e instanceof Error ? e.message : String(e);
  },
);
