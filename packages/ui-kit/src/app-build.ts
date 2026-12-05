// How a plugin builds its own interface (06 §12.2 「两种渲染」): one HTML file in the plugin's dist/ that
// its onResource serves as the MCP App resource. It must be one file: the sandbox page writes the HTML
// in and lets nothing else load, so the script, the styles and any picture go inline. A plugin's
// vite.config.ts is `export default appBuild('src/ui/<page>.html')`.
// Import it as '@cloudcraft/ui-kit/app-build' (build time only, never in a page).
import react from '@vitejs/plugin-react';
import type { Plugin, UserConfig } from 'vite';

/** puts the bundle's script and styles into the HTML and drops them as files */
function inline(): Plugin {
  return {
    name: 'cc-inline',
    enforce: 'post',
    generateBundle(_, bundle) {
      for (const page of Object.values(bundle)) {
        if (page.type !== 'asset' || !page.fileName.endsWith('.html')) continue;
        let html = String(page.source);
        for (const [name, file] of Object.entries(bundle)) {
          const ref = new RegExp(
            `<(script|link)[^>]*?(?:src|href)="[^"]*?${name.replace(/[.]/g, '\\.')}"[^>]*?>(?:</script>)?`,
          );
          if (file.type === 'chunk' && ref.test(html)) {
            const code = file.code.replace(/<\/script/gi, '<\\/script');
            html = html.replace(ref, () => `<script type="module">${code}</script>`);
            delete bundle[name];
          } else if (file.type === 'asset' && name.endsWith('.css') && ref.test(html)) {
            const css = String(file.source).replace(/<\/style/gi, '<\\/style');
            html = html.replace(ref, () => `<style>${css}</style>`);
            delete bundle[name];
          }
        }
        page.source = html;
      }
    },
  };
}

/** the build of one interface page, `src/ui/<name>.html` of the plugin, into dist/<name>.html */
export function appBuild(page: string): UserConfig {
  const at = page.lastIndexOf('/');
  return {
    root: page.slice(0, at),
    base: './',
    plugins: [react(), inline()],
    build: {
      outDir: `${page
        .slice(0, at)
        .split('/')
        .map(() => '..')
        .join('/')}/dist`,
      emptyOutDir: true,
      assetsInlineLimit: Number.MAX_SAFE_INTEGER,
      cssCodeSplit: false,
      modulePreload: false,
      rollupOptions: { input: page },
    },
  };
}
