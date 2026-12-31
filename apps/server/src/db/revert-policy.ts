// What a recorded change can be restored to (docs/06 §2.11). Only the listed configuration kinds can be
// deleted and brought back; only the listed fields of flat configuration are written back; versioned
// things go back by pointing at an earlier version. Everything else (tickets, rounds, reviews,
// releases, roles, identities, secrets) is recorded and never rewound.

/** Track A: soft deleted with who / why / which batch, restorable from the recycle list. */
export const SOFT_DELETABLE = [
  'projects',
  'repos',
  'repo_targets',
  'release_configs',
  'environments',
  'env_accounts',
  'log_sources',
  'connectors',
  'triggers',
  'ticket_requests',
  'workflow_templates',
  'skills',
  'ui_layouts',
  'item_kinds',
  'module_configs',
  'shared_lessons',
] as const;
export type SoftDeletable = (typeof SOFT_DELETABLE)[number];

/** Flat configuration: the fields a restore_before writes back (column names). */
export const RESTORE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  projects: [
    'risk_rules',
    'evidence_purge',
    'evidence_keep_days',
    'evidence_keep_from',
    'evidence_purge_hour',
    'no_owner_policy',
    'fallback_owner_user_id',
    'log_settings',
  ],
  // whether the AI may look in it; where it is was tried before it was saved and is not rewound
  log_sources: ['enabled', 'name', 'environment_id', 'timezone'],
  // edits not published yet; the published ones go back by version (VERSION_FIELDS)
  workflow_templates: ['name', 'draft'],
  skills: ['draft'],
  // a plugin's settings (「插件设置」); a secret comes back only while it was not cleared
  module_configs: ['config_json'],
  environments: ['name', 'env_tier', 'entry_url', 'sort_order'],
  // its test branch and who does each delivery step
  repo_targets: [
    'package_dir',
    'test_branch',
    'manual_overrides',
    'test_reviewers',
    'main_reviewers',
    'test_deployers',
    'prod_deployers',
    'retest_policy',
  ],
  // where a repository is released on its provider
  release_configs: ['target_ref'],
  // the projects it opens to its people (default_package) are access, not rewound
  org_units: ['name', 'parent_id', 'lead_user_id', 'sort_order'],
  // what it may do (roles) and its keys are not rewound
  runners: ['name', 'drain_mode'],
  // the limits and the model are not rewound: the next change sets them
  ai_settings: ['prompt', 'browser_repro', 'learn_from_feedback', 'join_same', 'fast_model'],
  // collect_since is the trigger's cursor: never rewound
  triggers: [
    'mode',
    'poll_interval_sec',
    'retry_count',
    'stale_after_sec',
    'condition',
    'env_field_mapping',
    'priority_mapping',
    'field_conditions',
  ],
  // which custom fields come with its reports (06 §4.8), which repositories the AI may look in (06
  // §16.20.1 第 39 条); settings and credentials are not rewound
  connectors: ['ticket_fields', 'field_unmatched', 'ai_access'],
  // what it says; whether it is in use is decided by a person each time and is not rewound
  shared_lessons: ['text', 'match'],
};

/**
 * Restorable fields whose values are shown only to who may manage the row (06 §16.20.1 第 39 条): the
 * record stays listed for everyone who reads 操作记录, its preview leaves these out.
 */
export const MANAGER_FIELDS: Readonly<Record<string, readonly string[]>> = {
  connectors: ['ai_access'],
};

/**
 * Restorable fields that hold only under another field's value (06 §16.20.1 第 39 条): the groups the AI
 * may look in were granted on the platform `config` pointed at. Once that field changed, in the same
 * change or later, the old value is only looked at.
 */
export const GRANTED_UNDER: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  connectors: { ai_access: 'config' },
};

/** Track B: versioned things go back by pointing at an earlier, unchangeable version. */
export const VERSION_FIELDS: Readonly<Record<string, readonly string[]>> = {
  workflow_templates: ['current_version_id'],
  project_skills: ['version_id', 'enabled'],
};

export type RevertModeOf = 'version_pointer' | 'restore_before' | 'non_revertible';

/** The revert mode an update of `table` that changed `changed` gets when the caller says nothing. */
export function updateRevertMode(table: string, changed: readonly string[]): RevertModeOf {
  const hit = (fields: readonly string[] | undefined) =>
    !!fields && changed.some((f) => fields.includes(f));
  if (hit(VERSION_FIELDS[table])) return 'version_pointer';
  if (hit(RESTORE_FIELDS[table])) return 'restore_before';
  return 'non_revertible';
}

/**
 * What a flow writes about itself while it runs, whoever set it off: 操作记录 counts these as system
 * records and leaves them out unless asked (06 §2.11, item 5). A person's own decisions (the ticket, a
 * review, a release, a retest) are in their own tables and stay listed.
 */
export const PROCESS_TYPES = [
  'flow_instances',
  'node_runs',
  'rounds',
  'round_repo_slices',
  'evidences',
  'verify_runs',
  'release_steps',
  'notifications',
  'workflow_nodes',
  'workflow_edges',
] as const;
