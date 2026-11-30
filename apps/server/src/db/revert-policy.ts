// What a recorded change can be restored to (docs/06 §2.11). Only the nine configuration kinds can be
// deleted and brought back; only the listed fields of flat configuration are written back; versioned
// things go back by pointing at an earlier version. Everything else (tickets, rounds, reviews,
// releases, roles, identities, secrets) is recorded and never rewound.

/** Track A: soft deleted with who / why / which batch, restorable from the recycle list. */
export const SOFT_DELETABLE = [
  'projects',
  'repos',
  'repo_targets',
  'environments',
  'env_accounts',
  'connectors',
  'triggers',
  'workflow_templates',
  'skills',
  'module_configs',
] as const;

/** Flat configuration: the fields a restore_before writes back (column names). */
export const RESTORE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  projects: ['risk_rules'],
  // a plugin's settings (「插件设置」); a secret comes back only while it was not cleared
  module_configs: ['config_json'],
  environments: ['name', 'env_tier', 'entry_url', 'sort_order'],
  repo_targets: ['package_dir', 'test_branch', 'manual_overrides'],
  // an environment's release settings: reviewers, who releases, retest, the provider target
  release_configs: [
    'target_ref',
    'test_branch_reviewers',
    'main_branch_reviewers',
    'env_deployer_rules',
    'retest_policy',
  ],
  // the limits and the model are not rewound: the next change sets them
  ai_settings: ['prompt', 'browser_repro', 'stop_rules'],
  // collect_since is the trigger's cursor: never rewound
  triggers: [
    'mode',
    'poll_interval_sec',
    'retry_count',
    'stale_after_sec',
    'condition',
    'env_field_mapping',
    'priority_mapping',
  ],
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
