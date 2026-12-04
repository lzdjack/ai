// pnpm i18n:sync：把 zh-CN.json 里新加或改过的词条交给模型补译成 en-US.json（06 §9.2）。
//   --dry   只列要译多少条，不调模型
//   --fake  不调模型，用占位译文跑通流程（不要提交这样的结果）
// 模型用 ~/.cloudcraft-dev/.env 的 CC_LLM_*（I18N_LLM_MODEL 可另指一个轻模型）；会花钱，跑前确认。
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '@cloudcraft/config';
import { LLM_ENDPOINTS, chatBody, chatText } from '@cloudcraft/llm-gateway';
import { fakeEnglish, fingerprint, pending, problemOf, prompt, type Book } from './lib.ts';

const DIR = path.resolve(import.meta.dirname, '../../i18n');
const read = (f: string): Book =>
  fs.existsSync(path.join(DIR, f)) ? JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')) : {};
const write = (f: string, b: Book) =>
  fs.writeFileSync(path.join(DIR, f), `${JSON.stringify(b, null, 2)}\n`);

const zh = read('zh-CN.json');
const en = read('en-US.json');
const source = read('en-US.source.json');
const todo = pending(zh, en, source);
const dry = process.argv.includes('--dry');
const fake = process.argv.includes('--fake');
const chars = todo.reduce((n, k) => n + zh[k]!.length, 0);
console.log(`要译 ${todo.length} 条（约 ${chars} 个字）`);

const BATCH = 60;
async function translate(keys: string[]): Promise<Book> {
  if (fake) return Object.fromEntries(keys.map((k) => [k, fakeEnglish(zh[k]!)]));
  const c = loadConfig();
  const api = c.CC_LLM_API ?? 'openai-completions';
  const model = c.I18N_LLM_MODEL ?? c.CC_LLM_MODEL;
  if (!c.CC_LLM_BASE_URL || !c.CC_LLM_API_KEY || !model)
    throw new Error('~/.cloudcraft-dev/.env 里没填 CC_LLM_BASE_URL、CC_LLM_API_KEY 或模型');
  const base = c.CC_LLM_BASE_URL.replace(/\/+$/, '');
  const end = LLM_ENDPOINTS[api];
  const url = base.endsWith('/v1') && end.startsWith('/v1/') ? base + end.slice(3) : base + end;
  const ask = Object.fromEntries(keys.map((k) => [k, zh[k]!]));
  const body = chatBody(api, model, {
    system: prompt(read('glossary.json')),
    turns: [{ role: 'user', text: JSON.stringify(ask, null, 1) }],
    maxTokens: 8000,
  });
  const r = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${c.CC_LLM_API_KEY}`,
      'x-api-key': c.CC_LLM_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180_000),
  });
  if (!r.ok) throw new Error(`模型返回 ${r.status}`);
  const text = chatText(api, await r.json());
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  return JSON.parse(json) as Book;
}

if (!dry && todo.length) {
  const failed: string[] = [];
  for (let i = 0; i < todo.length; i += BATCH) {
    const keys = todo.slice(i, i + BATCH);
    let got: Book = {};
    // a batch that fails or comes back broken is asked once more; what stays broken is left out
    for (let attempt = 0; attempt < 2 && keys.some((k) => !got[k]); attempt++) {
      try {
        got = { ...got, ...(await translate(keys.filter((k) => !got[k]))) };
      } catch (e) {
        console.error(`第 ${i / BATCH + 1} 批失败：${(e as Error).message}`);
      }
      for (const k of keys) if (got[k] && problemOf(zh[k]!, got[k]!)) delete got[k];
    }
    for (const k of keys) {
      if (!got[k]) failed.push(k);
      else {
        en[k] = got[k]!;
        source[k] = fingerprint(zh[k]!);
      }
    }
    console.log(`${Math.min(i + BATCH, todo.length)} / ${todo.length}`);
  }
  if (failed.length)
    console.error(
      `没译成 ${failed.length} 条，再跑一次只补这些：${failed.slice(0, 10).join('、')}`,
    );
}
// keys gone from Chinese go from English too
for (const k of Object.keys(en)) if (zh[k] === undefined) delete en[k];
for (const k of Object.keys(source)) if (zh[k] === undefined) delete source[k];
if (!dry) {
  const order = (b: Book) =>
    Object.fromEntries(
      Object.keys(zh)
        .filter((k) => b[k] !== undefined)
        .map((k) => [k, b[k]!]),
    );
  write('en-US.json', order(en));
  write('en-US.source.json', order(source));
}
