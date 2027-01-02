// pnpm mobile:gen — the phone app's generated code, from the same sources as PC (06 §1.3, §9):
//   openapi.json      → apps/mobile/lib/api/   (swagger_parser + build_runner)
//   tokens/theme.css  → apps/mobile/lib/gen/tokens.dart
//   core-protocol 的默认页面配置（item-page.ts） → apps/mobile/lib/gen/item_page.dart
//   i18n/*.json       → apps/mobile/lib/l10n/*.arb → flutter gen-l10n
//   ui-kit icons      → apps/mobile/assets/        (the app logo and the Dock icons drawn as files)
// Uses the project's own Flutter SDK (tools/mobile/bin, version in apps/mobile/.flutter-version); not part of `pnpm gen` (verify runs that without Flutter). Outputs are gitignored.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_ITEM_PAGE } from '@cloudcraft/core-protocol';
import { cssColors, cssWall, dartTokens, readTheme } from './tokens.ts';

const ROOT = path.resolve(import.meta.dirname, '../..');
const APP = path.join(ROOT, 'apps/mobile');
const BIN = path.join(ROOT, 'tools/mobile/bin');

function sh(cmd: string, args: string[]) {
  const r = spawnSync(path.join(BIN, cmd), args, {
    cwd: APP,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} 失败：\n${r.stdout}${r.stderr}`);
  return r.stdout;
}

type Json = Record<string, unknown>;
const pascal = (s: string) =>
  s.replace(/(^|[^A-Za-z0-9]+)([A-Za-z0-9])/g, (_, __, c: string) => c.toUpperCase());

/** swagger_parser names an inline type after its field alone. When an object and a set of choices share the field's
 *  name, one can come out as the other: `LogSourceRow.place` was read as the choices of a plugin page's `place`, and
 *  the whole answer failed (SE10c). Such an object gets a name with its owner's in front, `LogSourceRowPlace`. */
function nameClashing(api: { components: { schemas: Record<string, Json> } }) {
  const { schemas } = api.components;
  const choices = new Set<string>();
  const objects: { holder: Json; key: string; name: string; type: string }[] = [];
  const walk = (s: Json, owner: string, field: string | null) => {
    if (field && s.enum) choices.add(field);
    for (const [k, v] of Object.entries((s.properties ?? {}) as Record<string, Json>)) {
      const name = pascal(k);
      if (v.properties)
        objects.push({ holder: s.properties as Json, key: k, name, type: owner + name });
      // 一串里的每一项也按这一项的名字起名：筛选里的 `fields` 和改了哪几样的 `fields`
      else if ((v.items as Json | undefined)?.properties)
        objects.push({ holder: v, key: 'items', name, type: owner + name });
      walk(v, owner + name, name);
    }
    if (s.items) walk(s.items as Json, owner, field);
  };
  for (const [name, s] of Object.entries(schemas)) walk(s, name, null);
  // 和 Dart 自带的类型重名（事项页的 `list`）也一样：到处的 List<…> 都会读成它
  const core = new Set(['List', 'Map', 'Set', 'String', 'Object', 'Function', 'Record', 'Type']);
  const hit = objects.filter((o) => (choices.has(o.name) || core.has(o.name)) && !schemas[o.type]);
  for (const o of hit) {
    const { nullable, ...rest } = o.holder[o.key] as Json;
    schemas[o.type] = rest;
    const ref = { $ref: `#/components/schemas/${o.type}` };
    o.holder[o.key] = nullable ? { allOf: [ref], nullable } : ref;
  }
  return hit.map((o) => o.type);
}

/** 联合类型里只是「另一个类型的别名」的那几项，直接写成那个类型：swagger_parser 给别名生成的类没有字段，编译不过 */
function unionAliases(api: { components: { schemas: Record<string, unknown> } }) {
  const schemas = api.components.schemas as Record<string, Json>;
  const at = (x: Json) => String(x.$ref ?? '').replace('#/components/schemas/', '');
  for (const s of Object.values(schemas))
    for (const x of (s.anyOf ?? []) as Json[]) {
      const alias = at(x);
      const to = schemas[alias];
      if (!to?.$ref || Object.keys(to).length > 1) continue;
      x.$ref = to.$ref;
      delete schemas[alias];
    }
}

/** swagger_parser names an untagged union's class `<Name>Sealed` but leaves the references as `<Name>`
 *  (02「接口描述 openapi.json」): point those files at the sealed class. */
function fixSealedRefs(dir: string) {
  let fixed = 0;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.dart'))) {
    const file = path.join(dir, f);
    let src = fs.readFileSync(file, 'utf8');
    for (const m of [...src.matchAll(/^import '([a-z0-9_]+)\.dart';$/gm)]) {
      const base = m[1]!;
      if (fs.existsSync(path.join(dir, `${base}.dart`))) continue;
      if (!fs.existsSync(path.join(dir, `${base}_sealed.dart`))) continue;
      const type = base.replace(/(^|_)([a-z0-9])/g, (_, __, c: string) => c.toUpperCase());
      src = src
        .replace(m[0], `import '${base}_sealed.dart';`)
        .replace(`export '${base}.dart';`, `export '${base}_sealed.dart';`)
        .replace(new RegExp(`\\b${type}\\b(?!Sealed)`, 'g'), `${type}Sealed`);
      fixed++;
    }
    fs.writeFileSync(file, src);
  }
  return fixed;
}

/** swagger_parser writes a tagged union's kinds (`class MessageBlockMessageBlockText extends MessageBlock implements
 *  MessageBlockText`) without the `@JsonKey(name: 'fallback_text')` its own model of the kind has, so they read
 *  `fallbackText` and fail on every snake_case field (M3c-3): give each field the key its model has. */
function fixSealedKeys(dir: string) {
  let fixed = 0;
  const snake = (s: string) =>
    s.replace(/[A-Z]/g, (c, i: number) => (i ? '_' : '') + c.toLowerCase());
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.dart'))) {
    const file = path.join(dir, f);
    const src = fs.readFileSync(file, 'utf8');
    const out = src.replace(
      /^class \w+ extends \w+ implements (\w+) \{\n([\s\S]*?)^\}/gm,
      (whole, kind: string, body: string) => {
        const model = path.join(dir, `${snake(kind)}.dart`);
        if (!fs.existsSync(model)) return whole;
        const keys = new Map<string, string>();
        for (const m of fs
          .readFileSync(model, 'utf8')
          .matchAll(/^ {2}(@JsonKey\([^\n]*\))\n {2}final [^\n;]+ (\w+);$/gm))
          keys.set(m[2]!, m[1]!);
        const next = body.replace(
          /^ {2}@override\n {2}final ([^\n;]+) (\w+);$/gm,
          (field, _t: string, name: string) => {
            const key = keys.get(name);
            if (!key) return field;
            fixed++;
            return `  ${key}\n${field}`;
          },
        );
        return whole.replace(body, next);
      },
    );
    if (out !== src) fs.writeFileSync(file, out);
  }
  return fixed;
}

/** A query parameter that is one string or several (a repeatable one, like the ticket list's `field`) comes out as
 *  `dynamic`, and retrofit then calls `.toJson()` on it — which throws even when it is left out: ask for a list. */
function fixRepeatableQueries(dir: string) {
  let fixed = 0;
  for (const f of fs
    .readdirSync(dir)
    .filter((x) => x.endsWith('.dart') && !x.endsWith('.g.dart'))) {
    const file = path.join(dir, f);
    const src = fs.readFileSync(file, 'utf8');
    const out = src.replace(/(@Query\('[^']+'\)) dynamic (\w+)/g, (_, q: string, name: string) => {
      fixed++;
      return `${q} List<String>? ${name}`;
    });
    if (out !== src) fs.writeFileSync(file, out);
  }
  return fixed;
}

/** 复数里的 `#` 代表那个数；Flutter 的生成器不认，会原样显示出来，换成写明的 `{n}` */
export const spellHash = (text: string) =>
  text.replace(/\{(\w+), plural,(?:[^{}]|\{[^{}]*\})*\}/g, (all, n: string) =>
    all.replaceAll('#', `{${n}}`),
  );

/** `auth.email.placeholder` → `authEmailPlaceholder`; gen-l10n wants Dart identifiers. */
export const arbKey = (k: string) =>
  k
    .replace(/[^a-zA-Z0-9]+([a-zA-Z0-9])/g, (_, c: string) => c.toUpperCase())
    .replace(/[^a-zA-Z0-9]/g, '')
    .replace(/^[0-9]/, 'k$&');

function writeArb(locale: string, file: string, keys: Map<string, string>) {
  const src = JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n', file), 'utf8')) as Record<
    string,
    string
  >;
  const out: Record<string, string> = { '@@locale': locale };
  for (const [arb, k] of keys) if (src[k] !== undefined) out[arb] = spellHash(src[k]);
  fs.writeFileSync(
    path.join(APP, `lib/l10n/app_${locale}.arb`),
    `${JSON.stringify(out, null, 2)}\n`,
  );
}

function genL10n() {
  const zh = JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n/zh-CN.json'), 'utf8')) as Record<
    string,
    string
  >;
  const keys = new Map<string, string>();
  for (const k of Object.keys(zh)) {
    const a = arbKey(k);
    const had = keys.get(a);
    if (had) throw new Error(`词条 ${had} 和 ${k} 转成同一个 Dart 名 ${a}`);
    keys.set(a, k);
  }
  fs.mkdirSync(path.join(APP, 'lib/l10n'), { recursive: true });
  writeArb('zh', 'zh-CN.json', keys);
  writeArb('en', 'en-US.json', keys);
  sh('flutter', ['gen-l10n']);
  return keys.size;
}

/** 事项页面的默认配置：和电脑同一份 */
const dartItemPage = () =>
  `// 生成物，不手改：pnpm mobile:gen 从 packages/core-protocol/src/item-page.ts 生成\n` +
  `const defaultItemPage = <String, Object?>${JSON.stringify(DEFAULT_ITEM_PAGE, null, 2)};\n`;

const t0 = Date.now();
// Start clean, or a type dropped from openapi.json keeps its old file and code still using it passes. The *.g.dart
// stay: build_runner drops the ones whose source is gone and rebuilds only what changed.
for (const dir of ['lib/gen', 'lib/l10n'])
  fs.rmSync(path.join(APP, dir), { recursive: true, force: true });
for (const f of fs.globSync('lib/api/**/*.dart', { cwd: APP }))
  if (!f.endsWith('.g.dart')) fs.rmSync(path.join(APP, f));
const api = JSON.parse(fs.readFileSync(path.join(ROOT, 'openapi.json'), 'utf8')) as Parameters<
  typeof nameClashing
>[0];
const renamed = nameClashing(api);
unionAliases(api);
fs.mkdirSync(path.join(APP, '.dart_tool'), { recursive: true });
fs.writeFileSync(path.join(APP, '.dart_tool/openapi.json'), JSON.stringify(api));
sh('dart', ['run', 'swagger_parser']);
const sealed = fixSealedRefs(path.join(APP, 'lib/api/models'));
const sealedKeys = fixSealedKeys(path.join(APP, 'lib/api/models'));
const queries = fixRepeatableQueries(path.join(APP, 'lib/api/clients'));
const theme = readTheme(path.join(ROOT, 'tokens/theme.css'));
fs.mkdirSync(path.join(APP, 'lib/gen'), { recursive: true });
fs.writeFileSync(
  path.join(APP, 'lib/gen/tokens.dart'),
  dartTokens(cssColors(theme), cssWall(theme), theme),
);
fs.writeFileSync(path.join(APP, 'lib/gen/item_page.dart'), dartItemPage());
const words = genL10n();
fs.mkdirSync(path.join(APP, 'assets'), { recursive: true });
for (const f of ['app-logo.svg', 'dock-release.svg'])
  fs.copyFileSync(path.join(ROOT, 'packages/ui-kit/src/assets', f), path.join(APP, 'assets', f));
sh('dart', ['run', 'build_runner', 'build', '--delete-conflicting-outputs']);
console.log(
  `手机端生成完成：接口客户端（重名的类型改名 ${renamed.length} 个、修正联合类型引用 ${sealed} 处、字段名 ${sealedKeys} 处、可重复的查询参数 ${queries} 处）、token、词条 ${words} 条，${Math.round((Date.now() - t0) / 1000)}s`,
);
