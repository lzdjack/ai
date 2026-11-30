// The YAML of a no-code plugin (docs/06 §12.1 L1): commands and the steps that run them in order, with
// stops where a person has to go on. Read here and nowhere else; everything wrong is told with the line
// it is on, so whoever writes it can see it in the file.
import {
  CRAFT_PLUGIN_SLOTS,
  YAML_VARS,
  type YamlIssue,
  type YamlSpec,
  type YamlStep,
  type YamlVar,
} from '@cloudcraft/core-protocol';
import { LineCounter, isMap, isScalar, isSeq, parseDocument, type Node, type Pair } from 'yaml';

const TOP = ['name', 'version', 'description', 'commands', 'steps', 'craft'] as const;
const STEP = ['run', 'wait_for', 'title'] as const;
const VERSION = /^\d+\.\d+\.\d+$/;
const COMMAND = /^[a-z][a-z0-9_-]{0,39}$/;
const VAR = /\{\{\s*([^{}]*?)\s*\}\}/g;

/** The closest of some words, when it is close enough to be what was meant. */
export function nearest(word: string, words: readonly string[]): string | null {
  const distance = (a: string, b: string) => {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    let before: number[] = [];
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) {
        let n = Math.min(
          row[j]! + 1,
          next[j - 1]! + 1,
          row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
        );
        // two letters swapped count as one slip
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
          n = Math.min(n, before[j - 2]! + 1);
        next.push(n);
      }
      before = row;
      row = next;
    }
    return row[b.length]!;
  };
  const best = words
    .map((w) => ({ w, d: distance(word.toLowerCase(), w.toLowerCase()) }))
    .sort((a, b) => a.d - b.d)[0];
  return best && best.d <= Math.max(1, Math.floor(best.w.length / 3)) ? best.w : null;
}

export interface YamlContext {
  /** the names of the workspace's roles a step may wait for */
  roles: readonly string[];
  /** the file this one replaces: a changed file needs a higher version */
  was?: { source: string; version: string } | null;
}

const higher = (a: string, b: string) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number)) as [number[], number[]];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return false;
};

export function readYaml(
  source: string,
  c: YamlContext,
): { spec: YamlSpec | null; issues: YamlIssue[] } {
  const lines = new LineCounter();
  // no aliases and no custom tags: a plain file, and one that cannot blow up when read
  const doc = parseDocument(source, { lineCounter: lines, schema: 'core', uniqueKeys: true });
  const issues: YamlIssue[] = [];
  const at = (offset: number | undefined) => Math.max(1, lines.linePos(offset ?? 0).line);
  const line = (n: unknown) => at((n as Node | null)?.range?.[0]);
  const bad = (l: number, code: string, params: Record<string, string> = {}) => {
    issues.push({ line: l, code, params });
  };
  for (const e of doc.errors) {
    if (e.code === 'DUPLICATE_KEY') bad(at(e.pos[0]), 'duplicate_key');
    else bad(at(e.pos[0]), e.code === 'TAB_AS_INDENT' ? 'tab' : 'syntax');
  }
  if (issues.length) return { spec: null, issues };
  const top = doc.contents;
  if (!isMap(top)) {
    bad(1, 'not_a_map');
    return { spec: null, issues };
  }

  const keyOf = (p: Pair) => (isScalar(p.key) ? String(p.key.value) : '');
  const unknown = (l: number, key: string, allowed: readonly string[]) => {
    const hint = nearest(key, allowed);
    bad(l, hint ? 'unknown_key_hint' : 'unknown_key', { key, ...(hint ? { hint } : {}) });
  };
  /** a short text; null after telling what is wrong */
  const text = (n: unknown, key: string, max: number): string | null => {
    if (!isScalar(n) || n.value === null || typeof n.value === 'object') {
      bad(line(n), 'not_text', { key });
      return null;
    }
    const v = (typeof n.value === 'string' ? n.value : (n.source ?? String(n.value))).trim();
    if (!v || v.length > max) {
      bad(line(n), v ? 'too_long' : 'empty', { key, max: String(max) });
      return null;
    }
    return v;
  };

  const part = new Map<string, unknown>();
  for (const p of top.items as Pair[]) {
    const key = keyOf(p);
    if ((TOP as readonly string[]).includes(key)) part.set(key, p.value);
    else unknown(line(p.key), key, TOP);
  }
  for (const key of ['name', 'version', 'commands', 'steps'])
    if (!part.has(key)) bad(1, 'missing', { key });

  const name = part.has('name') ? text(part.get('name'), 'name', 40) : null;
  const version = part.has('version') ? text(part.get('version'), 'version', 20) : null;
  if (version && !VERSION.test(version)) bad(line(part.get('version')), 'version_format');
  else if (version && c.was && c.was.source !== source && !higher(version, c.was.version))
    bad(line(part.get('version')), 'version_same', { version: c.was.version });
  const description = part.has('description')
    ? (text(part.get('description'), 'description', 500) ?? '')
    : '';

  const craft: string[] = [];
  if (part.has('craft')) {
    const n = part.get('craft');
    for (const x of isSeq(n) ? n.items : [n]) {
      const slot = text(x, 'craft', 20);
      if (!slot) continue;
      if ((CRAFT_PLUGIN_SLOTS as readonly string[]).includes(slot)) craft.push(slot);
      else bad(line(x), 'craft_slot', { slot, allowed: CRAFT_PLUGIN_SLOTS.join(' ') });
    }
  }

  const commands = new Map<string, string>();
  const vars = new Set<YamlVar>();
  const cmds = part.get('commands');
  if (part.has('commands') && (!isMap(cmds) || !cmds.items.length))
    bad(line(cmds), 'commands_empty');
  else if (isMap(cmds))
    for (const p of cmds.items as Pair[]) {
      const key = keyOf(p);
      if (!COMMAND.test(key)) bad(line(p.key), 'command_name', { key });
      const script = text(p.value, key, 2000);
      if (!script) continue;
      for (const m of script.matchAll(VAR)) {
        const v = m[1]!;
        if ((YAML_VARS as readonly string[]).includes(v)) vars.add(v as YamlVar);
        else
          bad(line(p.value), 'unknown_var', {
            name: v,
            allowed: YAML_VARS.map((x) => `{{${x}}}`).join(' '),
          });
      }
      commands.set(key, script);
    }

  const steps: YamlStep[] = [];
  const list = part.get('steps');
  if (part.has('steps') && (!isSeq(list) || !list.items.length)) bad(line(list), 'steps_empty');
  else if (isSeq(list)) {
    if (list.items.length > 20) bad(line(list), 'steps_many', { max: '20' });
    for (const item of list.items) {
      if (!isMap(item)) {
        bad(line(item), 'step_shape');
        continue;
      }
      const s = new Map<string, unknown>();
      let wrong = false;
      for (const p of item.items as Pair[]) {
        const key = keyOf(p);
        if ((STEP as readonly string[]).includes(key)) s.set(key, p.value);
        else {
          wrong = true;
          unknown(line(p.key), key, STEP);
        }
      }
      if (wrong) continue;
      if (s.has('run') === s.has('wait_for')) {
        bad(line(item), 'step_kind');
        continue;
      }
      const title = s.has('title') ? text(s.get('title'), 'title', 40) : null;
      if (s.has('run')) {
        const command = text(s.get('run'), 'run', 40);
        if (!command) continue;
        const script = commands.get(command);
        if (script === undefined) {
          const hint = nearest(command, [...commands.keys()]);
          bad(line(s.get('run')), hint ? 'unknown_command_hint' : 'unknown_command', {
            name: command,
            ...(hint ? { hint } : {}),
          });
          continue;
        }
        steps.push({ kind: 'run', command, title: title ?? command, script });
      } else {
        const role = text(s.get('wait_for'), 'wait_for', 40);
        if (!role) continue;
        if (!c.roles.includes(role)) {
          const hint = nearest(role, c.roles);
          bad(line(s.get('wait_for')), hint ? 'unknown_role_hint' : 'unknown_role', {
            name: role,
            ...(hint ? { hint } : {}),
          });
          continue;
        }
        steps.push({ kind: 'wait', role, title: title ?? role });
      }
    }
  }
  if (issues.length) {
    issues.sort((a, b) => a.line - b.line);
    return { spec: null, issues };
  }
  return {
    spec: {
      name: name!,
      version: version!,
      description,
      craft: [...new Set(craft)],
      vars: YAML_VARS.filter((v) => vars.has(v)),
      steps,
    },
    issues,
  };
}

/** A value that stands in a command line as one plain word. */
export const plainWord = (v: string) => /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(v);

export const fillVars = (script: string, values: Partial<Record<YamlVar, string>>) =>
  script.replace(VAR, (_, v: YamlVar) => values[v] ?? '');
