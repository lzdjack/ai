// Host tools an engine may expose to its model (docs/06 §5.4, §5.7). Each call is checked again here,
// whatever the engine already checked: the round token, whether the node allows the tool, the
// parameters, and facts the model claims (files must really exist). Facts such as changed files and
// commit SHAs are never taken from the model; the executor reads them from git afterwards.
// ask_user (P11c): the step stops and the flow waits for a person's answer (06 §5.6).
// submit_diagnosis (M1d): no code has to change. ack_supplement: what the
// model does with a person's note that came while it ran (06 §5.5). submit_repro: the bug is shown
// before any code changes (06 §5.1). report_progress: which milestone of the step the model is at.
// browser_open / browser_snapshot / browser_action (M2i-2): the Bot's own browser on the test
// environment, run by the executor; here only the parameters are checked and the call handed on.
import fs from 'node:fs';
import path from 'node:path';
import {
  BrowserRepro,
  DIAGNOSIS_CATEGORIES,
  type DiagnosisCategory,
  browserReproErrors,
  normalizeBrowserRepro,
  type HostToolDecl,
} from '@cloudcraft/core-protocol';
import { Type, type Static } from 'typebox';

export const SUBMIT_DELIVERY = 'submit_delivery';
export const SUBMIT_DIAGNOSIS = 'submit_diagnosis';
export const READ_SKILL = 'read_skill';
export const STOP_FOR_PEOPLE = 'stop_for_people';
export const ASK_USER = 'ask_user';
export const ACK_SUPPLEMENT = 'ack_supplement';
export const SUBMIT_REPRO = 'submit_repro';
export const REPORT_PROGRESS = 'report_progress';

/** Test files of the workspace the model names. */
const testFiles = (description: string) =>
  Type.Optional(
    Type.Array(Type.String({ minLength: 1, maxLength: 300 }), { maxItems: 10, description }),
  );
const BrowserReproParam = Type.Optional(
  Type.Object(BrowserRepro.properties, {
    additionalProperties: false,
    description:
      'Only for a repository marked browser-verified. Steps the host runs in a real browser on the ' +
      'deployed test environment with your build of that repository swapped in. It must stop on an ' +
      'expect_text step before your fix and pass after it. Each locator uses exactly one of role ' +
      '(with optional name), text, label or css, plus an optional 0-based nth. goto takes a path ' +
      'on the environment, e.g. /#/approvals. Base texts and locators on the source code.',
  }),
);

export const SubmitDeliveryParams = Type.Object({
  root_cause: Type.String({
    minLength: 1,
    maxLength: 2000,
    description: 'Where the bug comes from: file, function and what was wrong.',
  }),
  summary: Type.String({
    minLength: 1,
    maxLength: 3000,
    description: 'What you changed and why it fixes the bug.',
  }),
  repro_tests: testFiles(
    'Test files you wrote that reproduce the bug: they fail before your fix and pass after it. ' +
      'Paths relative to the workspace, starting with the repository directory, e.g. demo-web/src/x/y.test.ts.',
  ),
  browser_repro: BrowserReproParam,
  verification: Type.String({
    minLength: 1,
    maxLength: 3000,
    description: 'Commands you ran to verify (tests, typecheck) and their results.',
  }),
});
export type SubmitDelivery = Static<typeof SubmitDeliveryParams>;

/** What a tool sees of the round. */
export interface ToolRound {
  /** the workspace on the host */
  workDir: string;
  /** the workspace as the engine sees it (a container path, or the host directory itself) */
  workPath: string;
  /** repository directories of the workspace */
  repos: string[];
  /** repositories whose fix is also replayed in a browser (verify_strategy browser_dist_replace) */
  browserRepos?: string[];
  /** Skills the step may read on demand (docs/06 §5.9): `ref` is the version id */
  skills?: { ref: string; name: string; summary: string; body: string }[];
  /** screenshots of the ticket the step may refer to; `ref` is what the model is given */
  evidence?: { ref: string; id: string }[];
  /** people's notes the step has been given while it ran */
  supplements?: Set<string>;
  /** the Bot's browser on the test environment (06 §5.2), when the step may use one */
  browser?: RoundBrowser;
  /** roles of the environment accounts a browser_repro may name to be signed in as */
  accountRoles?: string[];
  /** the step may change code only once the bug was shown (06 §5.1 「交了复现证据才能改代码」) */
  repro?: ReproGate;
  /** what the step's progress bar shows, in order */
  milestones?: string[];
}

/** The bug as the model shows it: test files relative to the workspace, steps in a browser. */
export interface Repro {
  repro_tests: string[];
  browser_repro?: BrowserRepro;
}

export interface ReproGate {
  done(): boolean;
  /** the executor looks at the checkout and runs the tests; accepted once it answers ok */
  check(r: Repro): Promise<ToolResult>;
}

export type ToolResult = { ok: true; text: string; record?: unknown } | { ok: false; text: string };

export interface RoundBrowser {
  open(path: string): Promise<ToolResult>;
  snapshot(): Promise<ToolResult>;
  act(a: BrowserAction): Promise<ToolResult>;
  /** the host signs in as the environment account of this role; the model never sees its secret */
  login(role: string): Promise<ToolResult>;
}

export interface HostTool {
  decl: HostToolDecl;
  /** called once per round at most when true; later calls are refused */
  once: boolean;
  /** params already passed the schema */
  handle(params: never, round: ToolRound): ToolResult | Promise<ToolResult>;
}

/**
 * A path the model gave, relative to the workspace or absolute as the engine sees it; the path
 * relative to the workspace, or null unless it names a file inside one of the repos.
 */
export function workFile(round: ToolRound, p: string): string | null {
  const base = round.workPath.replace(/\/+$/, '');
  const rel = path.posix.normalize(p.startsWith(`${base}/`) ? p.slice(base.length + 1) : p);
  const [repo] = rel.split('/');
  if (rel.startsWith('..') || path.posix.isAbsolute(rel) || !repo || !round.repos.includes(repo))
    return null;
  const abs = path.join(round.workDir, rel);
  try {
    // no symlinks out of the work dir
    const real = fs.realpathSync(abs);
    if (!real.startsWith(fs.realpathSync(round.workDir) + path.sep)) return null;
    return fs.statSync(real).isFile() ? rel : null;
  } catch {
    return null;
  }
}

/** The repro a call brings, its files found and its browser steps checked; or what is wrong with it. */
function reproOf(
  params: { repro_tests?: string[]; browser_repro?: BrowserRepro },
  round: ToolRound,
): Repro | string {
  const b = params.browser_repro && normalizeBrowserRepro(params.browser_repro);
  const tests = params.repro_tests ?? [];
  if (!tests.length && !b) return 'give repro_tests, browser_repro, or both';
  if (b && !round.browserRepos?.includes(b.repo))
    return `${b.repo} is not browser-verified; browser_repro works for: ${round.browserRepos?.join(', ') || 'none'}`;
  if (b?.account && !round.accountRoles?.includes(b.account))
    return `browser_repro.account: no account "${b.account}" on the test environment; there are: ${round.accountRoles?.join(', ') || 'none'}`;
  const bad = b ? browserReproErrors(b) : [];
  if (bad.length) return `browser_repro: ${bad.join('; ')}`;
  const files = tests.map((p) => [p, workFile(round, p)] as const);
  const absent = files.filter(([, f]) => !f).map(([p]) => p);
  if (absent.length)
    return `repro test files not found in the repositories of the workspace: ${absent.join(', ')}`;
  return { repro_tests: files.map(([, f]) => f!), ...(b ? { browser_repro: b } : {}) };
}

const submitDelivery: HostTool = {
  decl: {
    name: SUBMIT_DELIVERY,
    label: 'Submit delivery',
    description:
      'Call exactly once when the fix is done and verified. The host commits your changes, ' +
      'replays your repro (tests and/or browser steps) before and after the fix, and reports the verdict.',
    parameters: SubmitDeliveryParams,
  },
  once: true,
  handle(params: SubmitDelivery, round) {
    if (round.repro && !round.repro.done())
      return {
        ok: false,
        text:
          `show the bug first: undo your code changes, call ${SUBMIT_REPRO} and fix the bug after it ` +
          `is accepted. When you cannot make the bug happen, call ${ASK_USER} or ${SUBMIT_DIAGNOSIS}`,
      };
    const repro = reproOf(params, round);
    if (typeof repro === 'string') return { ok: false, text: repro };
    return {
      ok: true,
      text: 'Delivery received. The host will commit your changes and replay the repro tests. You are done; stop here.',
      record: { ...params, ...repro },
    };
  },
};

export const SubmitReproParams = Type.Object({
  repro_tests: testFiles(
    'The test files you wrote that show the bug. The host runs them now, on the code without a ' +
      'fix: they must fail. Paths relative to the workspace, starting with the repository directory.',
  ),
  browser_repro: BrowserReproParam,
});

// 「交了复现证据才能改代码」 (06 §5.1): nothing but the repro may have changed when it is handed in, and
// its tests fail on the code as it is. The engine's own tools can always write, so the host looks at the
// checkout instead of trusting the order the model says it worked in.
const submitRepro: HostTool = {
  decl: {
    name: SUBMIT_REPRO,
    label: 'Submit repro',
    description:
      'Call before you change any code, with what shows the bug: test files that fail on the code as ' +
      'it is, browser steps for a page of a browser-verified repository, or both. The host checks ' +
      'that nothing else changed and runs the tests. Change code only after it was accepted.',
    parameters: SubmitReproParams,
  },
  once: false,
  async handle(params: Static<typeof SubmitReproParams>, round) {
    if (!round.repro || round.repro.done())
      return { ok: true, text: 'The repro was accepted already. Go on with the fix.' };
    const repro = reproOf(params, round);
    return typeof repro === 'string' ? { ok: false, text: repro } : round.repro.check(repro);
  },
};

export const ReportProgressParams = Type.Object({
  milestone: Type.String({
    minLength: 1,
    maxLength: 80,
    description: 'The milestone you start on now, exactly as your instructions list it.',
  }),
});

const reportProgress: HostTool = {
  decl: {
    name: REPORT_PROGRESS,
    label: 'Report progress',
    description:
      'Call when you start on the next milestone of your instructions, so people see where the work is.',
    parameters: ReportProgressParams,
  },
  once: false,
  handle(params: Static<typeof ReportProgressParams>, round) {
    const milestone = params.milestone.trim();
    if (!round.milestones?.includes(milestone))
      return {
        ok: false,
        text: `no such milestone; use one of: ${round.milestones?.join(', ') || 'none'}`,
      };
    return { ok: true, text: 'Noted. Go on.', record: milestone };
  },
};

export const SubmitDiagnosisParams = Type.Object({
  category: Type.Unsafe<DiagnosisCategory>(
    Type.Union(
      DIAGNOSIS_CATEGORIES.map((c) => Type.Literal(c)),
      {
        description:
          'data: wrong business data; config: wrong environment or settings; third_party: another ' +
          'system; by_design: the code does what was asked for; not_reproduced: you followed the ' +
          'report and could not make it happen.',
      },
    ),
  ),
  root_cause: Type.String({
    minLength: 1,
    maxLength: 2000,
    description: 'Where the reported behavior comes from, or why nothing is wrong.',
  }),
  summary: Type.String({
    minLength: 1,
    maxLength: 3000,
    description: 'Why no code has to change, with the code you read as the basis.',
  }),
  attempts: Type.Array(Type.String({ minLength: 4, maxLength: 1000 }), {
    minItems: 1,
    maxItems: 20,
    description: 'Each step of the report you followed and what you saw.',
  }),
  repro_tests: testFiles(
    'Test files that assert the expected behavior of the report. The host runs them on the code ' +
      'as it is: they must pass. Paths relative to the workspace, starting with the repository directory.',
  ),
  next_step: Type.Optional(
    Type.String({
      maxLength: 1000,
      description: 'What people should do now, e.g. which record or setting to correct.',
    }),
  ),
});
export type SubmitDiagnosis = Static<typeof SubmitDiagnosisParams>;

// no code has to change (06 §5.7 no_code_fix): the reviewer closes the ticket or sends it back
const submitDiagnosis: HostTool = {
  decl: {
    name: SUBMIT_DIAGNOSIS,
    label: 'Submit diagnosis',
    description:
      'Call once instead of submit_delivery when no code has to change. Undo everything you changed ' +
      'first, except new test files listed in repro_tests.',
    parameters: SubmitDiagnosisParams,
  },
  once: true,
  handle(params: SubmitDiagnosis, round) {
    const files = (params.repro_tests ?? []).map((p) => [p, workFile(round, p)] as const);
    const absent = files.filter(([, f]) => !f).map(([p]) => p);
    if (absent.length)
      return {
        ok: false,
        text: `test files not found in the repositories of the workspace: ${absent.join(', ')}`,
      };
    return {
      ok: true,
      text: 'Diagnosis received. People decide on it. You are done; stop here.',
      record: { ...params, repro_tests: files.map(([, f]) => f!) },
    };
  },
};

export const ReadSkillParams = Type.Object({
  skill: Type.String({
    minLength: 1,
    maxLength: 200,
    description: 'The name of a Skill from the list in your instructions.',
  }),
});

// on-demand Skills (06 §5.9): the step reads the full text only when it needs it; the host records
// which ones it read, for the delivery card
const readSkill: HostTool = {
  decl: {
    name: READ_SKILL,
    label: 'Read skill',
    description:
      'Read the full text of one of the Skills listed in your instructions. ' +
      'Read a Skill only when the task needs it.',
    parameters: ReadSkillParams,
  },
  once: false,
  handle(params: Static<typeof ReadSkillParams>, round) {
    const want = params.skill.trim();
    const all = round.skills ?? [];
    const hit = all.find((s) => s.ref === want || s.name === want);
    if (!hit)
      return {
        ok: false,
        text: all.length
          ? `No such skill. Available: ${all.map((s) => s.name).join(', ')}`
          : 'No skills are available for this step.',
      };
    return { ok: true, text: hit.body, record: hit.ref };
  },
};

export const StopForPeopleParams = Type.Object({
  reason: Type.String({
    minLength: 4,
    maxLength: 500,
    description: 'Which of the conditions applies, and what a person has to decide or provide.',
  }),
});
export type StopForPeople = Static<typeof StopForPeopleParams>;

// the workspace's own stop conditions (06 §5.4; 全局 AI): the step ends without a delivery and the
// ticket asks for a person, with this reason
const stopForPeople: HostTool = {
  decl: {
    name: STOP_FOR_PEOPLE,
    label: 'Stop for people',
    description:
      'Call once when one of the stop conditions in your instructions applies. ' +
      'The run ends and people take over; nothing is delivered.',
    parameters: StopForPeopleParams,
  },
  once: true,
  handle: (params: StopForPeople) => ({
    ok: true,
    text: 'Understood. People take over; stop here.',
    record: params,
  }),
};

export const AskUserParams = Type.Object({
  title: Type.String({
    minLength: 2,
    maxLength: 80,
    description: 'The question in one short line, e.g. "Which role should the repro use?"',
  }),
  why: Type.String({
    minLength: 4,
    maxLength: 1000,
    description: 'Why you cannot go on without the answer, and what you found so far.',
  }),
  tried: Type.Optional(
    Type.String({
      maxLength: 500,
      description: 'What you already tried (accounts, environments, inputs), one fact per line.',
    }),
  ),
  options: Type.Array(Type.String({ minLength: 1, maxLength: 40 }), {
    maxItems: 4,
    description: 'Up to 4 short ready answers a person can pick with one click; may be empty.',
  }),
  evidence: Type.Optional(
    Type.Array(Type.String({ minLength: 1, maxLength: 80 }), {
      maxItems: 3,
      description:
        'Refs of screenshots from the list in your task that show what the question is about.',
    }),
  ),
});
export type AskUser = Static<typeof AskUserParams>;

// the Bot asks people (06 §5.6): the run ends without a delivery, the ticket shows the question and
// the step starts over with the answer (the executor drops the workspace when the step ends)
const askUser: HostTool = {
  decl: {
    name: ASK_USER,
    label: 'Ask user',
    description:
      'Call once when you cannot go on without information only a person has (which account or ' +
      'role to use, what the expected behavior is). The run ends; this step starts over with the ' +
      'answer. Do not ask what you can find in the code or the report.',
    parameters: AskUserParams,
  },
  once: true,
  handle(params: AskUser, round) {
    const known = new Map((round.evidence ?? []).map((e) => [e.ref, e.id]));
    const unknown = (params.evidence ?? []).filter((r) => !known.has(r));
    if (unknown.length)
      return {
        ok: false,
        text: `no such screenshot: ${unknown.join(', ')}; available: ${[...known.keys()].join(', ') || 'none'}`,
      };
    const options = [...new Set(params.options.map((o) => o.trim()).filter(Boolean))];
    return {
      ok: true,
      text: 'Question sent. Stop here; this step runs again with the answer.',
      record: {
        ...params,
        options,
        evidence: [...new Set((params.evidence ?? []).map((r) => known.get(r)!))],
      },
    };
  },
};

export const AckSupplementParams = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 80, description: 'The id of the <supplement>.' }),
  adopted: Type.Boolean({
    description: 'true: you do what it says in this run; false: you do not, and note says why.',
  }),
  note: Type.String({
    minLength: 2,
    maxLength: 300,
    description: 'One sentence for the person: what you will do about it, or why not now.',
  }),
});
export type AckSupplement = Static<typeof AckSupplementParams>;

// a person's note reached the running step (06 §5.5); the host tells them what the model said
const ackSupplement: HostTool = {
  decl: {
    name: ACK_SUPPLEMENT,
    label: 'Answer a note',
    description:
      'Call once for each <supplement> a person sends while you work, right after reading it.',
    parameters: AckSupplementParams,
  },
  once: false,
  handle(params: AckSupplement, round) {
    if (!round.supplements?.has(params.id))
      return { ok: false, text: `no such supplement: ${params.id}` };
    return { ok: true, text: 'Noted. Go on.', record: params };
  },
};

export const BROWSER_OPEN = 'browser_open';
export const BROWSER_SNAPSHOT = 'browser_snapshot';
export const BROWSER_ACTION = 'browser_action';
export const BROWSER_LOGIN = 'browser_login';
/** What a node's `browser` tool brings: the four below, registered only with a test environment. */
export const BROWSER_TOOLS = [BROWSER_OPEN, BROWSER_SNAPSHOT, BROWSER_ACTION, BROWSER_LOGIN];

const noBrowser = { ok: false, text: 'no test environment for a browser in this step' } as const;

export const BrowserOpenParams = Type.Object({
  path: Type.String({
    minLength: 1,
    maxLength: 500,
    description: 'Path on the test environment, e.g. / or /orders?status=open',
  }),
});
const browserOpen: HostTool = {
  decl: {
    name: BROWSER_OPEN,
    label: 'Open a page',
    description:
      'Open a page of the deployed test environment (as it is, without your changes) and get its ' +
      'accessibility snapshot. Elements carry [ref=…] for browser_action.',
    parameters: BrowserOpenParams,
  },
  once: false,
  handle: (p: Static<typeof BrowserOpenParams>, round) =>
    round.browser ? round.browser.open(p.path) : noBrowser,
};

const browserSnapshot: HostTool = {
  decl: {
    name: BROWSER_SNAPSHOT,
    label: 'Look at the page',
    description:
      'The accessibility snapshot of the page as it is now, with new console and request errors.',
    parameters: Type.Object({}),
  },
  once: false,
  handle: (_p, round) => (round.browser ? round.browser.snapshot() : noBrowser),
};

export const BrowserActionParams = Type.Object({
  action: Type.Union([Type.Literal('click'), Type.Literal('fill'), Type.Literal('select')]),
  ref: Type.String({
    pattern: '^[a-z]?[0-9]{1,6}$|^f[0-9]+e[0-9]+$',
    description: 'The [ref=…] of the element in the latest snapshot',
  }),
  value: Type.Optional(
    Type.String({ maxLength: 500, description: 'Text to fill, or the option to select' }),
  ),
});
export type BrowserAction = Static<typeof BrowserActionParams>;
const browserAction: HostTool = {
  decl: {
    name: BROWSER_ACTION,
    label: 'Act on the page',
    description:
      'Click, fill or select an element by its ref, then get the new snapshot. With an account ' +
      'that may only look, controls that change data are refused.',
    parameters: BrowserActionParams,
  },
  once: false,
  handle: (p: BrowserAction, round) => {
    if (p.action !== 'click' && p.value === undefined)
      return { ok: false, text: `${p.action} needs a value` };
    return round.browser ? round.browser.act(p) : noBrowser;
  },
};

export const BrowserLoginParams = Type.Object({
  role: Type.String({
    minLength: 1,
    maxLength: 40,
    description: 'Role of an environment account, as listed in the task',
  }),
});
const browserLogin: HostTool = {
  decl: {
    name: BROWSER_LOGIN,
    label: 'Sign in',
    description:
      'Sign in on the test environment as one of its accounts, by role. The host fills in the ' +
      'credential; you never see it and must not ask for it. Returns the page after the sign-in.',
    parameters: BrowserLoginParams,
  },
  once: false,
  handle: (p: Static<typeof BrowserLoginParams>, round) =>
    round.browser ? round.browser.login(p.role) : noBrowser,
};

/** Every host tool by name; a node's allowed_tools picks from these. */
export const HOST_TOOLS: Record<string, HostTool> = {
  [SUBMIT_DELIVERY]: submitDelivery as HostTool,
  [SUBMIT_DIAGNOSIS]: submitDiagnosis as HostTool,
  [READ_SKILL]: readSkill as HostTool,
  [STOP_FOR_PEOPLE]: stopForPeople as HostTool,
  [ASK_USER]: askUser as HostTool,
  [ACK_SUPPLEMENT]: ackSupplement as HostTool,
  [SUBMIT_REPRO]: submitRepro as HostTool,
  [REPORT_PROGRESS]: reportProgress as HostTool,
  [BROWSER_OPEN]: browserOpen as HostTool,
  [BROWSER_SNAPSHOT]: browserSnapshot,
  [BROWSER_ACTION]: browserAction as HostTool,
  [BROWSER_LOGIN]: browserLogin as HostTool,
};

/**
 * Tools that end an AI node; without a call to one of them the run did not finish, and the first one
 * accepted is the result. A step that may deliver may also conclude that no code has to change.
 */
export const FINISHING_TOOLS = [SUBMIT_DELIVERY, SUBMIT_DIAGNOSIS];
