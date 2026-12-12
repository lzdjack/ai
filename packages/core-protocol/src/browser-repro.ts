// Declarative browser repro (docs/06 §5.7 item 1, §5.2): a JSON script the bot hands in and the host
// interprets in the browser sandbox, against the test environment with the bot's build swapped in.
// It must fail on the base build and pass on the fix. Only the assert steps decide the verdict; a
// script that breaks on a click or a missing element proves nothing.
import { Type, type Static } from 'typebox';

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
 * Models that fill every optional field send "" for the selector kinds they do not use; those mean
 * "not given". Returns a copy without them.
 */
export function normalizeBrowserRepro(r: BrowserRepro): BrowserRepro {
  const clean = (l: BrowserLocator) =>
    Object.fromEntries(Object.entries(l).filter(([, v]) => v !== '')) as BrowserLocator;
  const { account, ...rest } = r;
  return {
    ...rest,
    ...(account ? { account } : {}),
    steps: r.steps.map((s) => {
      const x = { ...(s as Record<string, unknown>) };
      for (const k of ['click', 'fill', 'select', 'in'])
        if (x[k] && typeof x[k] === 'object') x[k] = clean(x[k] as BrowserLocator);
      return x as BrowserStep;
    }),
  };
}

/** Locator problems of a whole script, as `step N: …`. */
export function browserReproErrors(r: BrowserRepro): string[] {
  return r.steps.flatMap((s, i) => {
    const x = s as Record<string, unknown>;
    const loc = (x.click ?? x.fill ?? x.select ?? x.in) as BrowserLocator | undefined;
    const e = loc ? locatorError(loc) : null;
    return e ? [`step ${i}: ${e}`] : [];
  });
}

/** Invariants of a dist-replacement run (06 §5.7, browser_dist_replace Hard Gate). */
export interface DistReplaceInvariants {
  entry_js_replaced: boolean;
  stale_prod_chunk_blocked: number;
  dist_asset_hits: number;
  page_crash: boolean;
}

export const invariantsHold = (i: DistReplaceInvariants) =>
  i.entry_js_replaced && i.stale_prod_chunk_blocked === 0 && i.dist_asset_hits > 0 && !i.page_crash;
