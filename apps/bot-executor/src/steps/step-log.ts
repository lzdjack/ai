// A step's log as the reviewer reads it (docs/06 §6.2): sections of lines, colour codes dropped and
// secrets masked on the host, sent when the step ends. The page reads it whole, so it keeps to 4 MiB
// (recordings may be bigger: EVIDENCE_LIMIT is the upload cap, not this).
import { redactText, redactUrl, type BrowserRunResult } from '@cloudcraft/browser-sandbox';
import {
  type AgentEvent,
  type StepLog,
  type StepLogLine,
  type StepLogSection,
} from '@cloudcraft/core-protocol';

const LOG_LIMIT = 4 * 1024 * 1024;

/** a command's log as kept from the container (tail) */
export const SECTION_BYTES = 256 * 1024;
const LINE = 2000;

// eslint-disable-next-line no-control-regex -- terminal colour codes are control characters
const ANSI = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))/g;
const URL_LIKE = /\bhttps?:\/\/[^\s"'<>)\]]+/g;
const KNOWN_TOKEN =
  /\b(?:glpat-|gh[pousr]_|github_pat_|sk-|cc_run_key_|xox[abp]-)[A-Za-z0-9_-]{8,}|\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*/g;

const clean = (s: string) =>
  redactText(
    s
      .replace(ANSI, '')
      .replace(URL_LIKE, (u) => redactUrl(u.replace(/\/\/[^/@\s]+@/, '//***@')))
      .replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 ***')
      .replace(KNOWN_TOKEN, '***'),
  ).slice(0, LINE);

const level = (s: string): StepLogLine['level'] =>
  /\b(error|failed|failure|exception|fatal)\b|AssertionError|✗|✖|×\s|\bFAIL\b/i.test(s)
    ? 'error'
    : /\b(warn(ing)?|deprecated)\b/i.test(s)
      ? 'warn'
      : undefined;

export function textSection(
  o: Omit<StepLogSection, 'lines' | 'omitted'>,
  text: string,
  omitted = 0,
): StepLogSection {
  // only what went wrong is worth colouring: a test that passes may well print "error"
  const bad = o.ok === false;
  const lines = text
    .replace(/\n+$/, '')
    .split(/\r?\n/)
    .map((raw): StepLogLine => {
      const t = clean(raw);
      const l = bad ? level(t) : undefined;
      return { text: t, ...(l ? { level: l } : {}) };
    });
  return { ...o, lines, omitted };
}

/** The engine's events, one line each: what it ran, what it said, what went wrong. */
export function agentSection(jsonl: string): StepLogSection {
  const lines: StepLogLine[] = [];
  const add = (at: number, text: string, l?: StepLogLine['level']) => {
    for (const t of text.split('\n').filter((x) => x.trim()))
      lines.push({ at: new Date(at).toISOString(), text: clean(t), ...(l ? { level: l } : {}) });
  };
  for (const raw of jsonl.split('\n')) {
    if (!raw) continue;
    let e: AgentEvent & { at: number };
    try {
      e = JSON.parse(raw) as AgentEvent & { at: number };
    } catch {
      continue; // a line cut off when the executor died
    }
    if (e.type === 'tool_start') add(e.at, `$ ${e.tool} ${e.summary}`);
    else if (e.type === 'tool_end' && e.is_error) add(e.at, `${e.tool} failed`, 'error');
    else if (e.type === 'text') add(e.at, e.text);
    else if (e.type === 'error') add(e.at, e.message, 'error');
  }
  return { kind: 'agent', lines, omitted: 0 };
}

export function browserSection(side: 'base' | 'head', r: BrowserRunResult): StepLogSection {
  const lines: StepLogLine[] = [
    ...r.steps.map((s): StepLogLine => ({
      text: clean(
        `${s.step + 1}. ${s.op} · ${s.ok ? 'ok' : 'failed'} · ${s.ms} ms${s.error ? ` · ${s.error}` : ''}${
          s.actual ? ` · actual: ${s.actual}` : ''
        }`,
      ),
      ...(s.ok ? {} : { level: 'error' as const }),
    })),
    ...r.console_errors.map((e): StepLogLine => ({ text: clean(`console: ${e}`), level: 'error' })),
    ...r.network_errors.map((e): StepLogLine => ({
      text: clean(`network: ${e.status} ${e.url}`),
      level: 'warn',
    })),
    ...(r.error ? [{ text: clean(r.error), level: 'error' as const }] : []),
  ];
  return {
    kind: `browser-${side}`,
    ok: side === 'base' ? r.failed_on_assert : r.passed,
    lines,
    omitted: 0,
  };
}

/** Serialised within LOG_LIMIT: the longest sections give up their oldest lines first. */
export function packLog(sections: StepLogSection[]): Buffer {
  const log: StepLog = { schema: 1, sections: sections.map((s) => ({ ...s })) };
  for (;;) {
    const data = Buffer.from(JSON.stringify(log));
    if (data.length <= LOG_LIMIT) return data;
    const longest = log.sections.reduce((a, b) => (b.lines.length > a.lines.length ? b : a));
    const drop = Math.ceil(longest.lines.length / 2);
    longest.lines = longest.lines.slice(drop);
    longest.omitted += drop;
  }
}
