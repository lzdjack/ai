// The preview table of a restore, one line per setting (docs/06 §2.11, item 5): a JSON column is opened
// into its keys, grouped, each side in words. No column names, no ids: a person is their name, a secret
// is only ever "填过", and a key nobody has words for is 「其他设置」.
import type { RestorePreview } from '@cloudcraft/core-protocol';
import type { useT } from '@cloudcraft/ui-kit';

type Translate = ReturnType<typeof useT>;
type Obj = Record<string, unknown>;

export interface DiffRow {
  id: string;
  /** a group's heading; its lines name it as `parent` */
  group?: true;
  parent?: string;
  label: string;
  restored: string;
  current: string;
  changed: boolean;
}

interface Words {
  /** people by id */
  names: Record<string, string>;
  plugin: string | null;
}

const SECONDS = ['poll_interval_sec', 'stale_after_sec'];
const LINES = ['l0_max_lines', 'l1_max_lines'];
const FILES = ['l0_max_files', 'l1_max_files'];
/** their keys are what people typed (an environment's code, a raw value), shown as they are */
const OPEN_KEYS = ['env_map', 'values'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isPolicy = (v: unknown) =>
  isObj(v) &&
  typeof v.type === 'string' &&
  Object.keys(v).every((k) => k === 'type' || k === 'users');
const isSecret = (v: unknown) => isObj(v) && '$secret' in v;
/** shown on one line */
const isLeaf = (v: unknown) => !Array.isArray(v) && (!isObj(v) || isPolicy(v) || isSecret(v));
const same = (a: unknown, b: unknown) => stable(a) === stable(b);

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join()}]`;
  if (isObj(v))
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${k}:${stable(v[k])}`)
      .join()}}`;
  return JSON.stringify(v ?? null);
}

export function diffRows(t: Translate, changes: RestorePreview['changes'], w: Words): DiffRow[] {
  const has = (key: string) => {
    const s = t(key);
    return s === key ? null : s;
  };
  const word = (key: string) =>
    (w.plugin && has(`plugin.${w.plugin}.${key}`)) || has(`ol.key.${key}`) || null;
  const label = (key: string) =>
    w.names[key] ?? word(key) ?? has(`ol.field.${key}`) ?? t('ol.field.other');

  const text = (key: string, v: unknown, side: 'restored' | 'current', other: unknown): string => {
    if (isSecret(v))
      return isSecret(other) && !same(v, other) ? t(`ol.val.secret.${side}`) : t('ol.val.set');
    if (isPolicy(v)) {
      const { type, users } = v as { type: string; users?: string[] };
      if (type !== 'users') return has(`rel.policy.${type}`) ?? t('ol.val.set');
      const names = (users ?? []).map((u) => w.names[u] ?? t('ol.val.someone'));
      return names.length ? names.join(t('ol.val.sep')) : t('ol.val.unset');
    }
    if (v === null || v === undefined || v === '') return t('ol.val.unset');
    if (typeof v === 'boolean') return t(v ? 'ol.val.on' : 'ol.val.off');
    if (typeof v === 'number') {
      if (SECONDS.includes(key)) return t('ol.val.sec', { n: v });
      if (LINES.includes(key)) return t('ol.val.lines', { n: v });
      if (FILES.includes(key)) return t('ol.val.files', { n: v });
      return String(v);
    }
    const s = String(v);
    if (w.names[s]) return w.names[s];
    if (UUID.test(s)) return t('ol.val.set');
    return (
      has(`ol.v.${s}`) ??
      (key === 'env_tier' ? has(`ob.tier.${s}`) : null) ??
      (key.endsWith('_field') ? word(s) : null) ??
      s
    );
  };

  /** an entry of a list: what it says */
  const entry = (v: unknown, n: number): string => {
    if (typeof v === 'string' && w.names[v]) return w.names[v];
    if (typeof v === 'string' && !UUID.test(v)) return has(`ol.v.${v}`) ?? v;
    // a group the AI may look in, and what it may do there
    if (isObj(v) && typeof v.path === 'string' && typeof v.level === 'string')
      return `${v.path} · ${has(`ol.v.${v.level}`) ?? v.level}`;
    return nth(n);
  };
  const nth = (n: number) => t('ol.val.nth', { n: n + 1 });

  const out: DiffRow[] = [];
  const leaf = (
    id: string,
    parent: string | undefined,
    name: string,
    key: string,
    a: unknown,
    b: unknown,
  ) =>
    out.push({
      id,
      parent,
      label: name,
      restored: text(key, a, 'restored', b),
      current: text(key, b, 'current', a),
      changed: !same(a, b),
    });
  const group = (id: string, name: string) =>
    out.push({ id, group: true, label: name, restored: '', current: '', changed: false });

  const list = (id: string, name: string, a: unknown[], b: unknown[]) => {
    const all = [...a, ...b.filter((x) => !a.some((y) => same(x, y)))];
    if (!all.length) return;
    group(id, name);
    all.forEach((x, n) => {
      const was = a.some((y) => same(x, y));
      const is = b.some((y) => same(x, y));
      out.push({
        id: `${id}.${n}`,
        parent: id,
        label: entry(x, n),
        restored: t(was ? 'ol.val.has' : 'ol.val.not_there'),
        current: t(is ? 'ol.val.has' : was ? 'ol.val.gone' : 'ol.val.not_there'),
        changed: was !== is,
      });
    });
    if (!same(a, b) && out.every((r) => r.parent !== id || !r.changed))
      out.push({
        id: `${id}.order`,
        parent: id,
        label: t('ol.field.sort_order'),
        restored: t('ol.val.order.restored'),
        current: t('ol.val.order.current'),
        changed: true,
      });
  };

  const open = (id: string, key: string, name: string, a: Obj, b: Obj, deep: boolean) => {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
    // a key that means something else in this setting has words of its own
    const nameOf = (k: string) =>
      OPEN_KEYS.includes(key) ? k : (has(`ol.field.${key}.${k}`) ?? label(k));
    const flat = keys.filter((k) => isLeaf(a[k]) && isLeaf(b[k]));
    if (flat.length) {
      group(id, name);
      for (const k of flat) leaf(`${id}.${k}`, id, nameOf(k), k, a[k], b[k]);
    }
    for (const k of keys.filter((x) => !flat.includes(x)))
      any(`${id}.${k}`, k, deep ? `${name} · ${nameOf(k)}` : nameOf(k), a[k], b[k]);
  };

  const any = (id: string, key: string, name: string, a: unknown, b: unknown) => {
    if (Array.isArray(a) || Array.isArray(b))
      list(id, name, Array.isArray(a) ? a : [], Array.isArray(b) ? b : []);
    else if (!isLeaf(a) || !isLeaf(b))
      open(id, key, name, isObj(a) ? a : {}, isObj(b) ? b : {}, id.includes('.'));
    else leaf(id, undefined, name, key, a, b);
  };

  for (const c of changes) any(c.field, c.field, label(c.field), c.restored, c.current);
  return out;
}
