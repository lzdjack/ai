// 网页构建完给文本文件各存一份压缩好的（.br、.gz），接口服务按浏览器的 Accept-Encoding 直接选用
// （apps/server/src/routes/static-pages.ts）：服务器前面没有会压缩的代理，也不在每次请求时现压。
// 用法：node tools/web/precompress.mjs <构建产物目录>，接在 vite build 后面（各包 package.json 的 build）。
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

// 图片、woff2 这类已经压过的不再压
const TEXT = new Set(['.html', '.js', '.css', '.svg', '.json', '.txt', '.map']);
// 一个网络包就装得下的，压了也不会更快
const MIN_BYTES = 1024;

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

const dir = process.argv[2];
if (!dir) {
  console.error('用法：node tools/web/precompress.mjs <构建产物目录>');
  process.exit(1);
}

const kb = (n) => `${(n / 1024).toFixed(1)} kB`;
const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true });
for (const e of entries) {
  if (!e.isFile() || !TEXT.has(path.extname(e.name))) continue;
  const file = path.join(e.parentPath, e.name);
  const raw = await fs.readFile(file);
  if (raw.length < MIN_BYTES) continue;
  const [br, gz] = await Promise.all([
    brotli(raw, {
      params: {
        [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
      },
    }),
    gzip(raw, { level: 9 }),
  ]);
  await Promise.all([fs.writeFile(`${file}.br`, br), fs.writeFile(`${file}.gz`, gz)]);
  console.log(
    `${path.relative(dir, file)}  ${kb(raw.length)} │ br ${kb(br.length)} │ gzip ${kb(gz.length)}`,
  );
}
