// What is filled in on 设置 → 项目 → 服务器日志 before it is saved (docs/06 §16.23.1).
import type {
  LogLocation,
  LogSettings,
  LogSourceList,
  LogSourceRow,
  SaveLogSettingsRequest,
} from '@cloudcraft/core-protocol';

/** Only what was touched: what someone else changed meanwhile shows through. */
export interface ListDraft {
  on: Record<string, boolean>;
  settings?: Partial<LogSettings>;
}

/** Sends the switches that were turned and nothing of the others. */
export const changesOf = (
  data: LogSourceList,
  draft: ListDraft,
  rev: number,
): SaveLogSettingsRequest => ({
  rev,
  raw_viewers: draft.settings?.raw_viewers ?? data.settings.raw_viewers,
  mask_fields: draft.settings?.mask_fields ?? data.settings.mask_fields,
  enabled: Object.fromEntries(
    data.items.flatMap((r) => {
      const on = draft.on[r.id];
      return on === undefined || on === r.enabled ? [] : [[r.id, on]];
    }),
  ),
});

export interface LogDraft {
  kind: LogLocation['kind'];
  runner_id: string;
  paths: string[];
  module_id: string;
  remote_source: string;
  name: string;
  environment_id: string;
}

export const NEW_LOG: LogDraft = {
  kind: 'files',
  runner_id: '',
  paths: [''],
  module_id: '',
  remote_source: '',
  name: '',
  environment_id: '',
};

export const draftOf = (r: LogSourceRow): LogDraft => ({
  kind: r.kind,
  runner_id: r.location?.runner_id ?? '',
  paths: r.location?.paths ?? [''],
  module_id: r.location?.module_id ?? '',
  remote_source: r.location?.remote_source ?? '',
  name: r.name,
  environment_id: r.environment_id,
});

/** null: not filled in yet */
export function locationOf(f: LogDraft): LogLocation | null {
  const none = { runner_id: null, paths: null, module_id: null, remote_source: null };
  if (f.kind === 'files') {
    const paths = [...new Set(f.paths.map((x) => x.trim()).filter(Boolean))];
    return f.runner_id && paths.length
      ? { ...none, kind: 'files', runner_id: f.runner_id, paths }
      : null;
  }
  const remote = f.remote_source.trim();
  return f.module_id && remote
    ? { ...none, kind: 'service', module_id: f.module_id, remote_source: remote }
    : null;
}

export const sameLocation = (a: LogLocation, b: LogLocation) =>
  a.kind === b.kind &&
  a.runner_id === b.runner_id &&
  a.module_id === b.module_id &&
  a.remote_source === b.remote_source &&
  JSON.stringify(a.paths) === JSON.stringify(b.paths);

/** what to run on that computer, with an example folder: its executor leaves the folder to be filled in */
export const commandFor = (command: string) => `${command} /data/logs`;
