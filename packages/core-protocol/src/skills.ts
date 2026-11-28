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

export type SkillKind = (typeof SKILL_KINDS)[number];
export type SkillLoadMode = (typeof SKILL_LOAD_MODES)[number];
export type SkillTrustTier = (typeof SKILL_TRUST_TIERS)[number];
export type SkillLayer = (typeof SKILL_LAYERS)[number];
export type SkillMountMode = (typeof SKILL_MOUNT_MODES)[number];

/** Recommended defaults (06 §5.9); a step may set `skill_budget_tokens` in its config. */
export const SKILL_BUDGET_TOKENS = 3000;
export const SKILL_ALWAYS_ON_CAP = 1500;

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
export interface UsedSkill {
  version_id: string;
  name: string;
  version_no: number;
}

// ---------- API ----------

export const SkillVersionView = Type.Object({
  id: Type.String(),
  version_no: Type.Integer(),
  summary: Type.String(),
  body: Type.String(),
  token_estimate: Type.Integer(),
  note: Type.Union([Type.String(), Type.Null()]),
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

export const SkillDetail = Type.Object({
  ...SkillView.properties,
  versions: Type.Array(SkillVersionView),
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
  },
  { additionalProperties: false },
);
export type CreateSkillRequest = Static<typeof CreateSkillRequest>;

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
