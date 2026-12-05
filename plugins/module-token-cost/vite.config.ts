// Builds the plugin's own interface (src/ui) into one HTML file, dist/cost.html, that onResource serves
// as the MCP App resource ui://module-token-cost/cost (docs/06 §12.2 「两种渲染」). It must be one file:
// the sandbox page writes the HTML in and lets nothing else load, so the script, the styles and any
// picture go inline.
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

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

export default defineConfig({
  root: 'src/ui',
  base: './',
  plugins: [react(), inline()],
  build: {
    outDir: '../../dist',
    emptyOutDir: true,
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    cssCodeSplit: false,
    modulePreload: false,
    rollupOptions: { input: 'src/ui/cost.html' },
  },
});
