// Skills (docs/06 §5.9): reusable instructions for AI steps. Five layers decide what a step loads —
// workspace defaults (P1), project rules (P2), the step's own mounts and words (P3), this round's
// human input (P4) and the platform's safety limits (P5); the higher one wins. A Skill keeps
// immutable versions; a round freezes the versions it uses, so edits reach the next round only.
import { Type, type Static } from 'typebox';

export const SKILL_KINDS = ['coding', 'verify'] as const;
export const SKILL_LOAD_MODES = ['always_on', 'on_demand'] as const;
export const SKILL_PROVENANCES = ['official', 'manual', 'ai_draft', 'imported'] as const;
/** T0 official, T1 reviewed by a person, T2 imported and not reviewed: loaded on demand only */
export const SKILL_TRUST_TIERS = ['T0', 'T1', 'T2'] as const;
export const SKILL_STATUSES = ['draft', 'active', 'archived'] as const;
/** where a loaded Skill came from: P1 workspace default, P2 project rule, P3 the step's mount */
export const SKILL_LAYERS = ['workspace', 'project', 'node'] as const;
export const SKILL_MOUNT_MODES = ['merge', 'override'] as const;
/**
 * how a Skill came in (01 §13): written on the page, a file, a file link of a connected code source,
 * pasted text, a copy of another Skill, an answer to the Bot (06 §5.6), drafted by AI and taken by a person
 */
export const SKILL_ORIGINS = ['online', 'file', 'link', 'paste', 'copy', 'answer', 'ai'] as const;

export type SkillKind = (typeof SKILL_KINDS)[number];
export type SkillLoadMode = (typeof SKILL_LOAD_MODES)[number];
export type SkillTrustTier = (typeof SKILL_TRUST_TIERS)[number];
export type SkillLayer = (typeof SKILL_LAYERS)[number];
export type SkillMountMode = (typeof SKILL_MOUNT_MODES)[number];

/** Recommended defaults (06 §5.9); a step may set `skill_budget_tokens` in its config. */
export const SKILL_BUDGET_TOKENS = 3000;
export const SKILL_ALWAYS_ON_CAP = 1500;

/** What a masked secret becomes. */
export const SECRET_MASK = '********';
const SECRET_VALUE =
  /((?:密码|口令|password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)\s*(?:是|为)?\s*[:：=]\s*)(\S+)/gi;
const ACCOUNT_PAIR =
  /((?:测试账号|账号|帐号|账户|account|用户名|username|login)\s*[:：]?\s*[\w.@+-]+\s*(?:\/|:|：)\s*)(\S+)/gi;

/**
 * Lines that look like an account's password or a key (01 §13.2): the value becomes ********, so
 * it never reaches a Skill. Returns the text and the 1-based lines changed.
 */
export function maskSecrets(text: string): { text: string; lines: number[] } {
  const lines: number[] = [];
  const keep = (m: string, k: string, v: string) => (v === SECRET_MASK ? m : k + SECRET_MASK);
  const out = text.split('\n').map((line, i) => {
    let next = line.replace(SECRET_VALUE, keep);
    if (next === line) next = line.replace(ACCOUNT_PAIR, keep);
    if (next !== line) lines.push(i + 1);
    return next;
  });
  return { text: out.join('\n'), lines };
}

/** Rough token count for budgets: a CJK character is about one token, other text about four chars. */
export function estimateTokens(text: string): number {
  let wide = 0;
  let narrow = 0;
  for (const ch of text) {
    if (ch.codePointAt(0)! >= 0x2e80) wide++;
    else narrow++;
  }
  return wide + Math.ceil(narrow / 4);
}

/** One Skill mounted on a step: `merge` adds it, `override` also drops outer ones with its key. */
export const SkillMount = Type.Object(
  {
    skill_id: Type.String(),
    mode: Type.Union([Type.Literal('merge'), Type.Literal('override')]),
  },
  { additionalProperties: false },
);
export type SkillMount = Static<typeof SkillMount>;

// ---------- what a round's plan hands the AI step ----------

/** A Skill loaded into the step's instructions. `ref` is the version id. */
export interface SkillRule {
  ref: string;
  name: string;
  layer: SkillLayer;
  body: string;
}

/** A Skill the step may read when it needs it (read_skill), listed by its one-line summary. */
export interface SkillCatalogEntry {
  ref: string;
  name: string;
  summary: string;
  body: string;
}

export interface NodeSkills {
  rules: SkillRule[];
  catalog: SkillCatalogEntry[];
}

/** What a round froze for one step (rounds.skills_snapshot[node_key]): no bodies, only versions. */
export interface SkillSnapshotEntry {
  skill_id: string;
  version_id: string;
  version_no: number;
  name: string;
  layer: SkillLayer;
  /** P3 only */
  mode: SkillMountMode | null;
  tokens: number;
  /** in the instructions; false: in the catalog */
  loaded: boolean;
  /** moved to the catalog because the step's budget was full */
  folded: boolean;
}
export type SkillsSnapshot = Record<string, SkillSnapshotEntry[]>;

/** A Skill a finished step used (node_runs.used_skill_versions; the delivery card's chips). */
export const UsedSkill = Type.Object({
  version_id: Type.String(),
  name: Type.String(),
  version_no: Type.Integer(),
});
export type UsedSkill = Static<typeof UsedSkill>;

// ---------- API ----------

export const SkillVersionView = Type.Object({
  id: Type.String(),
  version_no: Type.Integer(),
  summary: Type.String(),
  body: Type.String(),
  token_estimate: Type.Integer(),
  note: Type.Union([Type.String(), Type.Null()]),
  /** a person's id (names in `people`), null: the platform's */
  created_by: Type.Union([Type.String(), Type.Null()]),
  created_at: Type.String(),
});
export type SkillVersionView = Static<typeof SkillVersionView>;

export const SkillView = Type.Object({
  id: Type.String(),
  skill_key: Type.String(),
  name: Type.String(),
  kind: Type.Enum(SKILL_KINDS),
  description: Type.String(),
  /** null: the workspace's; set: one project's own rule */
  project_id: Type.Union([Type.String(), Type.Null()]),
  load_mode: Type.Enum(SKILL_LOAD_MODES),
  provenance: Type.Enum(SKILL_PROVENANCES),
  trust_tier: Type.Enum(SKILL_TRUST_TIERS),
  status: Type.Enum(SKILL_STATUSES),
  /** loaded by every project of the workspace unless a project turns it off (P1) */
  default_on: Type.Boolean(),
  latest: SkillVersionView,
  /** official Skills are copied, never edited */
  editable: Type.Boolean(),
});
export type SkillView = Static<typeof SkillView>;

/** A Skill as one project sees it: whether it applies there and which version a new round uses. */
export const ProjectSkillView = Type.Object({
  ...SkillView.properties,
  /** P1 / P2 for this project; a Skill that does not apply can still be mounted on a step */
  applies: Type.Boolean(),
  /** pinned by the project, null: the latest */
  pinned_version_id: Type.Union([Type.String(), Type.Null()]),
  version: SkillVersionView,
});
export type ProjectSkillView = Static<typeof ProjectSkillView>;

export const ProjectSkillList = Type.Object({
  items: Type.Array(ProjectSkillView),
  next_cursor: Type.Union([Type.String(), Type.Null()]),
  has_more: Type.Boolean(),
});
export type ProjectSkillList = Static<typeof ProjectSkillList>;

/** How a Skill came in; a copy names what it was copied from. */
export const SkillOriginView = Type.Object({
  via: Type.Enum(SKILL_ORIGINS),
  file_name: Type.Optional(Type.String()),
  /** link: the address it was read from */
  url: Type.Optional(Type.String()),
  /** answer: the Bot's question it was kept from, and its ticket */
  question_id: Type.Optional(Type.String()),
  ticket_no: Type.Optional(Type.String()),
  from_skill_id: Type.Optional(Type.String()),
  from_name: Type.Optional(Type.String()),
  from_version_no: Type.Optional(Type.Integer()),
});
export type SkillOriginView = Static<typeof SkillOriginView>;

/** Edits not yet published as a version (01 §13「保存草稿」): one per Skill, reaches no round. */
export const SkillDraftView = Type.Object({
  name: Type.String(),
  kind: Type.Enum(SKILL_KINDS),
  description: Type.String(),
  body: Type.String(),
  saved_at: Type.String(),
  saved_by: Type.Union([Type.String(), Type.Null()]),
});
export type SkillDraftView = Static<typeof SkillDraftView>;

/** Where a workspace Skill applies: projects it is turned on in, and the version each uses. */
export const SkillUse = Type.Object({
  project_id: Type.String(),
  project_name: Type.String(),
  version_no: Type.Integer(),
});
export type SkillUse = Static<typeof SkillUse>;

/** A row of the Skills page (Dock「Skills」): the Skill, its draft and where it is used. */
export const SkillListItem = Type.Object({
  ...SkillView.properties,
  draft: Type.Union([SkillDraftView, Type.Null()]),
  origin: Type.Union([SkillOriginView, Type.Null()]),
  /** projects that turned it on (P2) */
  usage: Type.Array(SkillUse),
  /** a workspace default every project loads unless it turns it off (P1) */
  everywhere: Type.Boolean(),
});
export type SkillListItem = Static<typeof SkillListItem>;

export const SkillList = Type.Object({
  items: Type.Array(SkillListItem),
  next_cursor: Type.Union([Type.String(), Type.Null()]),
  has_more: Type.Boolean(),
  /** ids → display names of the people named in drafts and versions */
  people: Type.Record(Type.String(), Type.String()),
  /** platforms connected here whose file links the caller may import */
  link_sources: Type.Array(Type.String()),
});
export type SkillList = Static<typeof SkillList>;

/** One project as the Skill's page sees it (01 §13「启用到项目」「在哪些项目用」). */
export const SkillProjectUse = Type.Object({
  project_id: Type.String(),
  name: Type.String(),
  /** a new round there loads it (P1 or P2) */
  applies: Type.Boolean(),
  /** the version a new round there uses; null when it does not apply */
  version_id: Type.Union([Type.String(), Type.Null()]),
  version_no: Type.Union([Type.Integer(), Type.Null()]),
  /** the caller may turn it on or off there */
  can_manage: Type.Boolean(),
  /** a copy: the Skill it was copied from, as that project uses it now (turned off when this is on) */
  replaces: Type.Union([
    Type.Object({ name: Type.String(), version_no: Type.Integer() }),
    Type.Null(),
  ]),
});
export type SkillProjectUse = Static<typeof SkillProjectUse>;

/** A round that froze this Skill (rounds.skills_snapshot): what its reviewer can look back at. */
export const SkillRoundUse = Type.Object({
  ticket_id: Type.String(),
  ticket_no: Type.String(),
  round_no: Type.Integer(),
  version_id: Type.String(),
  version_no: Type.Integer(),
  at: Type.String(),
  /** still running: keeps this version whatever is enabled now */
  running: Type.Boolean(),
});
export type SkillRoundUse = Static<typeof SkillRoundUse>;

export const SkillDetail = Type.Object({
  ...SkillView.properties,
  rev: Type.Integer(),
  versions: Type.Array(SkillVersionView),
  draft: Type.Union([SkillDraftView, Type.Null()]),
  origin: Type.Union([SkillOriginView, Type.Null()]),
  projects: Type.Array(SkillProjectUse),
  /** newest first, at most 20 */
  rounds: Type.Array(SkillRoundUse),
  people: Type.Record(Type.String(), Type.String()),
});
export type SkillDetail = Static<typeof SkillDetail>;

const Body = Type.String({ minLength: 1, maxLength: 20000 });
const Summary = Type.String({ maxLength: 120 });

export const CreateSkillRequest = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 40 }),
    kind: Type.Enum(SKILL_KINDS),
    description: Type.Optional(Type.String({ maxLength: 200 })),
    /** the same-name slot `override` matches on; defaults to the name */
    skill_key: Type.Optional(Type.String({ minLength: 1, maxLength: 60 })),
    /** omitted: a workspace Skill; set: that project's own rule */
    project_id: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    load_mode: Type.Enum(SKILL_LOAD_MODES),
    default_on: Type.Optional(Type.Boolean()),
    body: Body,
    summary: Type.Optional(Summary),
    /** true: a draft Skill that applies nowhere until it is enabled to a project (01 §13) */
    draft: Type.Optional(Type.Boolean()),
    /** how it came in; `file`, `link` and `paste` make it an imported Skill (T2), `ai` an AI draft */
    origin: Type.Optional(
      Type.Object(
        {
          via: Type.Union([
            Type.Literal('online'),
            Type.Literal('file'),
            Type.Literal('link'),
            Type.Literal('paste'),
            Type.Literal('ai'),
          ]),
          file_name: Type.Optional(Type.String({ maxLength: 200 })),
          url: Type.Optional(Type.String({ maxLength: 1000, pattern: '^https?://' })),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);
export type CreateSkillRequest = Static<typeof CreateSkillRequest>;

/** 文件链接: reads the file with the connector the link belongs to; nothing is stored. */
export const ImportSkillLinkRequest = Type.Object(
  { url: Type.String({ minLength: 1, maxLength: 1000 }) },
  { additionalProperties: false },
);
export type ImportSkillLinkRequest = Static<typeof ImportSkillLinkRequest>;

export const SkillLinkFile = Type.Object({
  file_name: Type.String(),
  path: Type.String(),
  text: Type.String(),
});
export type SkillLinkFile = Static<typeof SkillLinkFile>;

/** AI 帮你改 (with the rule as it stands in the editor) or AI 起草 (without). */
export const SkillAiRequest = Type.Object(
  {
    instruction: Type.String({ minLength: 1, maxLength: 1000, pattern: '\\S' }),
    kind: Type.Enum(SKILL_KINDS),
    current: Type.Optional(
      Type.Object(
        { name: Type.String({ maxLength: 40 }), body: Type.String({ maxLength: 20000 }) },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);
export type SkillAiRequest = Static<typeof SkillAiRequest>;

/** What the AI proposes; it is kept only when the person takes it. */
export const SkillAiDraft = Type.Object({
  name: Type.String(),
  description: Type.String(),
  body: Type.String(),
  /** files of the repositories it looked at, as repository/path */
  read: Type.Array(Type.String()),
});
export type SkillAiDraft = Static<typeof SkillAiDraft>;

export const SkillVersionRequest = Type.Object(
  {
    body: Body,
    summary: Type.Optional(Summary),
    note: Type.Optional(Type.String({ maxLength: 200 })),
  },
  { additionalProperties: false },
);
export type SkillVersionRequest = Static<typeof SkillVersionRequest>;

/** Turn a workspace Skill on or off for one project, or pin a version (null: the latest). */
export const SetProjectSkillRequest = Type.Object(
  {
    enabled: Type.Boolean(),
    version_id: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  },
  { additionalProperties: false },
);
export type SetProjectSkillRequest = Static<typeof SetProjectSkillRequest>;

/** 保存草稿: the editor's fields, kept until they are published by enabling them to a project. */
export const SaveSkillDraftRequest = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 40 }),
    kind: Type.Enum(SKILL_KINDS),
    description: Type.String({ maxLength: 200 }),
    body: Body,
    rev: Type.Integer(),
  },
  { additionalProperties: false },
);
export type SaveSkillDraftRequest = Static<typeof SaveSkillDraftRequest>;

/**
 * 启用到项目 (01 §13): publish the draft as the next version (or take `version_id`, default the
 * latest) and turn it on or off in each listed project. Rounds running now keep their versions.
 */
export const SkillRolloutRequest = Type.Object(
  {
    rev: Type.Integer(),
    publish_draft: Type.Optional(Type.Boolean()),
    version_id: Type.Optional(Type.String()),
    note: Type.Optional(Type.String({ maxLength: 200 })),
    projects: Type.Array(
      Type.Object(
        { project_id: Type.String(), enabled: Type.Boolean() },
        { additionalProperties: false },
      ),
      { maxItems: 200 },
    ),
  },
  { additionalProperties: false },
);
export type SkillRolloutRequest = Static<typeof SkillRolloutRequest>;
