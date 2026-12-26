// Declarative browser repro (docs/06 §5.7 item 1, §5.2): a JSON script the bot hands in and the host
// interprets in the browser sandbox, against the test environment with the bot's build swapped in.
// It must fail on the base build and pass on the fix. Only the assert steps decide the verdict; a
// script that breaks on a click or a missing element proves nothing.
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { Nullable } from './schema-kit.ts';

const Text = Type.String({ minLength: 1, maxLength: 300 });

/** How a step finds an element; exactly one of role / text / label / css, optionally the n-th match. */
export const BrowserLocator = Type.Object(
  {
    role: Type.Optional(
      Type.String({
        maxLength: 40,
        description: 'ARIA role, e.g. button, link, row, cell, combobox',
      }),
    ),
    name: Type.Optional(Type.String({ maxLength: 300, description: 'accessible name, with role' })),
    text: Type.Optional(Type.String({ maxLength: 300, description: 'visible text (substring)' })),
    label: Type.Optional(Type.String({ maxLength: 300, description: 'form field label' })),
    css: Type.Optional(Type.String({ maxLength: 300, description: 'CSS selector' })),
    nth: Type.Optional(
      Type.Integer({ minimum: 0, maximum: 1000, description: '0-based match index' }),
    ),
  },
  { additionalProperties: false },
);
export type BrowserLocator = Static<typeof BrowserLocator>;

/** One selector kind per locator (the schema cannot say "exactly one of"); null when fine. */
export function locatorError(l: BrowserLocator): string | null {
  const kinds = (['role', 'text', 'label', 'css'] as const).filter((k) => l[k] !== undefined);
  if (kinds.length !== 1) return 'a locator needs exactly one of role, text, label, css';
  if (l.name !== undefined && !l.role) return 'name only goes with role';
  return null;
}

export const BrowserStep = Type.Union([
  Type.Object(
    {
      goto: Type.String({
        maxLength: 500,
        description: 'path on the test environment, e.g. /#/list',
      }),
    },
    { additionalProperties: false },
  ),
  Type.Object({ click: BrowserLocator }, { additionalProperties: false }),
  Type.Object(
    { fill: BrowserLocator, value: Type.String({ maxLength: 2000 }) },
    { additionalProperties: false },
  ),
  Type.Object(
    { select: BrowserLocator, value: Type.String({ maxLength: 300 }) },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      /** assert: the element (or the whole page) contains / does not contain / equals the text */
      expect_text: Text,
      in: Type.Optional(BrowserLocator),
      mode: Type.Optional(
        Type.Union([
          Type.Literal('contains'),
          Type.Literal('not_contains'),
          Type.Literal('equals'),
        ]),
      ),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { screenshot: Type.String({ pattern: '^[a-z0-9-]{1,40}$', description: 'name of the shot' }) },
    { additionalProperties: false },
  ),
]);
export type BrowserStep = Static<typeof BrowserStep>;

/**
 * A canned answer for requests the page makes (06 §5.2 route interception, §14.6 item 6): a contract's
 * mock response injected in the sandbox browser instead of calling the real API. The first rule whose
 * url (and method, when given) matches answers; the page's own environment is never asked.
 */
export const MockRule = Type.Object(
  {
    /** URL pattern, in the same form as repo_targets.asset_url_patterns */
    url: Type.String({ minLength: 1, maxLength: 500 }),
    method: Type.Optional(Type.String({ minLength: 1, maxLength: 10 })),
    status: Type.Integer({ minimum: 100, maximum: 599 }),
    content_type: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
    body: Type.String({ maxLength: 1_000_000 }),
  },
  { additionalProperties: false },
);
export type MockRule = Static<typeof MockRule>;

export const BrowserRepro = Type.Object(
  {
    /** the repository whose build is swapped into the page */
    repo: Type.String({ minLength: 1, maxLength: 100 }),
    account: Type.Optional(
      Type.String({
        maxLength: 40,
        description:
          'role of the environment account the host signs in as before the steps (as for browser_login); leave out when the pages need no sign-in',
      }),
    ),
    steps: Type.Array(BrowserStep, { minItems: 2, maxItems: 40 }),
    mock_rules: Type.Optional(
      Type.Array(MockRule, {
        maxItems: 20,
        description:
          'answers for API requests the environment cannot give (a contract not deployed yet); same rules before and after',
      }),
    ),
  },
  { additionalProperties: false },
);
export type BrowserRepro = Static<typeof BrowserRepro>;

/**
 * What a round's task may hand in (06 §16.21 第 2 条): the page a reviewer looks at shows real answers,
 * so no canned ones.
 */
export type TaskPageRepro = Omit<BrowserRepro, 'mock_rules'>;

/** The forms of a step, as an AI reads them. */
export const BROWSER_STEP_FORMS = [
  '{"goto": "/#/list"}',
  '{"click": {"role": "button", "name": "Search"}}',
  '{"fill": {"label": "Title"}, "value": "abc"}',
  '{"select": {"css": "select"}, "value": "Approved"}',
  '{"expect_text": "Order 24", "in": {"css": "tbody tr", "nth": 0}, "mode": "equals"} (in and mode are optional; mode is contains, not_contains or equals)',
  '{"screenshot": "sorted-list"}',
].join('; ');

/**
 * A locator in that tool, without the words: it stands in every step four times over. Lengths, unknown
 * fields and "exactly one of" are left to browserReproErrors, which names the step.
 */
const StepLocator = Type.Object({
  role: Type.Optional(Type.String()),
  name: Type.Optional(Type.String()),
  text: Type.Optional(Type.String()),
  label: Type.Optional(Type.String()),
  css: Type.Optional(Type.String()),
  nth: Type.Optional(Type.Integer()),
});

/**
 * How the tool takes a TaskPageRepro. Of a union the model would hear about one form's missing fields
 * only, and some gateways flatten unions on the way; so a step is one flat object here, and
 * browserReproErrors says which form it breaks.
 */
export const TaskPageReproArgs = Type.Object(
  {
    repo: BrowserRepro.properties.repo,
    // which accounts there are, and whether one is needed, is said when it is handed in wrong
    account: Type.Optional(Type.String({ maxLength: 40 })),
    steps: Type.Array(
      Type.Object(
        {
          goto: Type.Optional(Type.String()),
          click: Type.Optional(StepLocator),
          fill: Type.Optional(StepLocator),
          select: Type.Optional(StepLocator),
          value: Type.Optional(Type.String()),
          expect_text: Type.Optional(Type.String()),
          in: Type.Optional(StepLocator),
          mode: Type.Optional(Type.String()),
          screenshot: Type.Optional(Type.String()),
        },
        {
          description:
            'one of: goto (a path, e.g. /#/list); click; fill + value; select + value; expect_text, optionally + in, + mode (contains, not_contains, equals); screenshot (a name)',
        },
      ),
      { minItems: 2, maxItems: 40 },
    ),
  },
  { additionalProperties: false },
);
export type TaskPageReproArgs = Static<typeof TaskPageReproArgs>;

const LOCATORS = ['click', 'fill', 'select', 'in'];
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Models that fill every optional field send "" (or {}) for the ones they do not use; those mean "not
 * given". Returns a copy without them. Filling a field with "" clears it, so that one stays.
 */
export function normalizeBrowserRepro(r: TaskPageReproArgs | BrowserRepro): BrowserRepro {
  const { account, ...rest } = r;
  const given = (o: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(o).filter(([, v]) => v !== ''));
  return {
    ...rest,
    ...(account ? { account } : {}),
    steps: r.steps.map((s) => {
      const raw = s as Record<string, unknown>;
      const x = given(raw);
      for (const k of LOCATORS)
        if (isObject(x[k])) {
          const l = given(x[k]);
          if (Object.keys(l).length) x[k] = l;
          else delete x[k];
        }
      if (raw.value === '' && (x.fill || x.select)) x.value = '';
      return x as BrowserStep;
    }),
  };
}

const FORMS = Object.fromEntries(
  BrowserStep.anyOf.map((f) => [Object.keys(f.properties)[0]!, f] as const),
);

function stepErrors(step: unknown): string[] {
  const x = isObject(step) ? step : {};
  const kinds = Object.keys(FORMS).filter((k) => k in x);
  if (kinds.length !== 1)
    return [
      kinds.length
        ? `${kinds.join(' and ')} are separate steps`
        : `needs one of ${Object.keys(FORMS).join(', ')}${Object.keys(x).length ? `; it has ${Object.keys(x).join(', ')}` : ''}`,
    ];
  const kind = kinds[0]!;
  const form = FORMS[kind]!;
  const extra = Object.keys(x).filter((k) => !(k in form.properties));
  if (extra.length) return [`${kind} does not take ${extra.join(', ')}`];
  if (kind === 'screenshot' && !Value.Check(form, x))
    return ['a screenshot name is 1 to 40 of a-z, 0-9 and -'];
  const wrong = [...Value.Errors(form, x)].map(
    (e) => `${e.instancePath.slice(1).replaceAll('/', '.') || kind} ${e.message}`,
  );
  if (wrong.length) return [...new Set(wrong)];
  const loc = LOCATORS.map((k) => x[k]).find((l) => l !== undefined) as BrowserLocator | undefined;
  const e = loc ? locatorError(loc) : null;
  return e ? [e] : [];
}

/** What is wrong with a script's steps, as `step N: …`, counted from 1 as the step log does. */
export const browserReproErrors = (r: { steps: readonly unknown[] }): string[] =>
  r.steps.flatMap((s, i) => stepErrors(s).map((e) => `step ${i + 1}: ${e}`));

/** Invariants of a dist-replacement run (06 §5.7, browser_dist_replace Hard Gate). */
export interface DistReplaceInvariants {
  entry_js_replaced: boolean;
  stale_prod_chunk_blocked: number;
  dist_asset_hits: number;
  page_crash: boolean;
}

export const invariantsHold = (i: DistReplaceInvariants) =>
  i.entry_js_replaced && i.stale_prod_chunk_blocked === 0 && i.dist_asset_hits > 0 && !i.page_crash;

/**
 * Why a page repro says nothing about the fix (06 §16.21 第 7 条): the reviewer is told, the round
 * neither fails nor waits for it. `account`, `base_build` and a page that is not set up (`env`,
 * `assets`) are known before a browser opens; the rest browserOutcome tells from the two runs.
 */
export const PAGE_UNPROVEN = [
  'no_browser',
  'account',
  'base_build',
  'sign_in',
  'env',
  'lost',
  'assets',
  'not_before',
  'before_broke',
  'after_broke',
] as const;
export type PageUnproven = (typeof PAGE_UNPROVEN)[number];

/**
 * Why a delivery that could have been shown on a page was not (06 §16.21 第 19 条): the runs said
 * nothing, or the AI handed in no steps and said why (`ai_skipped`, `note` in its words).
 */
export const NoPage = Type.Object({
  code: Type.Enum([...PAGE_UNPROVEN, 'ai_skipped'] as const),
  note: Nullable(Type.String()),
});
export type NoPage = Static<typeof NoPage>;

/** What browserOutcome looks at in one run of the script (browser-sandbox BrowserRunResult). */
export interface BrowserRunFacts {
  passed: boolean;
  /** it stopped on an expect_text that did not hold */
  failed_on_assert: boolean;
  steps: { op: string; ok: boolean }[];
  invariants: DistReplaceInvariants;
  /**
   * the run did not get to the end of its steps, and not because of the page: the browser never
   * started, the page to sign in on did not open, the account was not let in, the browser was gone or
   * out of time half way
   */
  stopped?: 'start' | 'env' | 'sign_in' | 'lost';
}

export type BrowserOutcome =
  { kind: 'proved' } | { kind: 'broken' } | { kind: 'unproven'; code: PageUnproven };

/**
 * What the same script on the build before and after the fix shows; the first that applies. Only
 * `broken` says the fix is wrong: the page still shows the bug, or only crashes with the fix.
 */
export function browserOutcome(base: BrowserRunFacts, head: BrowserRunFacts): BrowserOutcome {
  const either = (f: (r: BrowserRunFacts) => boolean) => f(base) || f(head);
  const unproven = (code: PageUnproven): BrowserOutcome => ({ kind: 'unproven', code });
  if (either((r) => r.stopped === 'start')) return unproven('no_browser');
  if (either((r) => r.stopped === 'sign_in')) return unproven('sign_in');
  // a page that crashes while it opens did open
  const shut = (r: BrowserRunFacts) =>
    r.stopped !== 'lost' &&
    !r.invariants.page_crash &&
    r.steps.find((s) => s.op === 'goto')?.ok === false;
  if (either((r) => r.stopped === 'env' || shut(r))) return unproven('env');
  if (base.failed_on_assert && head.invariants.page_crash && !base.invariants.page_crash)
    return { kind: 'broken' };
  if (either((r) => r.stopped === 'lost')) return unproven('lost');
  if (either((r) => !invariantsHold({ ...r.invariants, page_crash: false })))
    return unproven('assets');
  if (base.passed) return unproven('not_before');
  if (!base.failed_on_assert) return unproven('before_broke');
  if (head.passed) return { kind: 'proved' };
  return head.failed_on_assert ? { kind: 'broken' } : unproven('after_broke');
}
