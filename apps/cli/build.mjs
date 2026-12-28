// 打成一个文件 dist/cloudcraft.mjs，拿到别的电脑上有 Node 22 就能用；词典只带命令行自己的几句。
import { build } from 'esbuild';
import fs from 'node:fs';

await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/cloudcraft.mjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  charset: 'utf8',
  plugins: [
    {
      name: 'own-words',
      setup: (b) =>
        b.onLoad({ filter: /[\\/]i18n[\\/][^\\/]+\.json$/ }, (a) => ({
          loader: 'json',
          contents: JSON.stringify(
            Object.fromEntries(
              Object.entries(JSON.parse(fs.readFileSync(a.path, 'utf8'))).filter(([k]) =>
                k.startsWith('cli.'),
              ),
            ),
          ),
        })),
    },
  ],
});
fs.chmodSync('dist/cloudcraft.mjs', 0o755);
