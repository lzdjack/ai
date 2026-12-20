// Section 2 of a ticket source's drawer (06 §4.1, §10.3; design PC-步骤器-1-工单鉴权与触发条件): one
// rule per project, its fields rendered from the plugin's triggerSchema, and 试采 of the open rule.
// Rules are saved together with the connector by the drawer's one button.
import {
  DEFAULT_ENV_MAPPING,
  DEFAULT_PRIORITY_MAPPING,
  TRIGGER_DEFAULTS,
  type ConnectorRow,
  type EnvironmentRow,
  type PluginInfo,
  type PriorityMapping,
  type ProjectRow,
  type RemoteProject,
  type TriggerPreview,
  type TriggerRow,
} from '@cloudcraft/core-protocol';
import { CheckIcon, ChevronDownIcon, CloseIcon, LayersIcon, useT } from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  dayTime,
  enteredState,
  missingField,
  pluginText,
  triggerFields,
  withDefaults,
  type TriggerField,
} from './intake-parts.tsx';
import { errText, type OnboardingCalls } from './onboarding-parts.tsx';

const PRIORITIES = ['P0', 'P1', 'P2', 'P3'] as const;
const POLL_MINUTES = [1, 2, 5, 10, 30];

interface Draft {
  key: string;
  id: string | null;
  rev?: number;
  project_id: string;
  condition: Record<string, unknown>;
  env: string | null;
  priority: PriorityMapping;
  collect_since?: string;
  /** the platform query and the condition it was made from (JSON) */
  query?: { text: string; of: string };
  dirty: boolean;
}

let seq = 0;
const fromRow = (r: TriggerRow, fields: TriggerField[]): Draft => ({
  key: r.id,
  id: r.id,
  rev: r.rev,
  project_id: r.project_id,
  condition: withDefaults(fields, r.condition),
  env: r.env_field_mapping.default,
  priority: r.priority_mapping,
  collect_since: r.collect_since,
  query: { text: r.query_text, of: JSON.stringify(withDefaults(fields, r.condition)) },
  dirty: false,
});

export function useTriggerRules(p: {
  calls: OnboardingCalls;
  /** absent: not a ticket source being edited, and the hook stays idle */
  connector: ConnectorRow | undefined;
  plugin: PluginInfo | undefined;
  focusProject?: string;
}) {
  const t = useT();
  const { calls, connector, plugin } = p;
  const fields = useMemo(() => (plugin ? triggerFields(plugin.trigger_schema) : []), [plugin]);
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [removed, setRemoved] = useState<string[]>([]);
  const [cur, setCur] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [envs, setEnvs] = useState<Record<string, EnvironmentRow[]>>({});
  const [remote, setRemote] = useState<RemoteProject[] | null>(null);
  const [pollSec, setPollSec] = useState<number>(TRIGGER_DEFAULTS.poll_interval_sec);
  const [pollDirty, setPollDirty] = useState(false);
  const [dry, setDry] = useState<{ key: string; r: TriggerPreview } | null>(null);
  const [busy, setBusy] = useState<'preview' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pop, setPop] = useState<'remote' | 'priority' | 'poll' | null>(null);
  const [manual, setManual] = useState<Record<string, boolean>>({});

  const connectorId = connector?.id;
  useEffect(() => {
    if (!connectorId) return;
    void Promise.all([calls.triggers(connectorId), calls.projects()]).then(
      ([ts, ps]) => {
        const ds = ts.map((r) => fromRow(r, fields));
        setProjects(ps);
        setDrafts(ds);
        if (ts[0]) setPollSec(ts[0].poll_interval_sec);
        setCur(
          ds.find((d) => d.project_id === p.focusProject)?.key ??
            (p.focusProject && ps.some((x) => x.id === p.focusProject)
              ? null // a project without a rule yet: opened below
              : (ds[0]?.key ?? null)),
        );
        if (p.focusProject && !ds.some((d) => d.project_id === p.focusProject))
          addDraft(p.focusProject, ds);
        else if (!ds.length && ps[0]) addDraft(ps[0].id, ds);
      },
      (e: Error) => setError(e.message),
    );
    calls.remoteProjects(connectorId).then(setRemote, () => setRemote([]));
  }, [calls, connectorId, fields]);

  const addDraft = (projectId: string, base?: Draft[]) => {
    const d: Draft = {
      key: `new-${++seq}`,
      id: null,
      project_id: projectId,
      condition: withDefaults(fields, {}),
      env: DEFAULT_ENV_MAPPING.default,
      priority: DEFAULT_PRIORITY_MAPPING,
      dirty: true,
    };
    setDrafts([...(base ?? drafts ?? []), d]);
    setCur(d.key);
  };

  const draft = drafts?.find((d) => d.key === cur) ?? null;
  const projectId = draft?.project_id;
  useEffect(() => {
    if (!projectId || envs[projectId]) return;
    calls.environments(projectId).then(
      (es) => setEnvs((m) => ({ ...m, [projectId]: es })),
      () => setEnvs((m) => ({ ...m, [projectId]: [] })),
    );
  }, [calls, projectId, envs]);

  const patch = (q: Partial<Draft>) =>
    setDrafts((ds) => ds!.map((d) => (d.key === cur ? { ...d, ...q, dirty: true } : d)));
  const setCond = (key: string, v: unknown) =>
    patch({ condition: { ...draft!.condition, [key]: v } });
  const projectName = (id: string) => projects.find((x) => x.id === id)?.name ?? '';
  const pid = plugin?.id ?? '';
  const label = (f: TriggerField) => pluginText(t, pid, f.key);
  const hint = (f: TriggerField) => pluginText(t, pid, `${f.key}.hint`, '');
  const used = new Set((drafts ?? []).map((d) => d.project_id));
  const free = projects.filter((x) => !used.has(x.id));

  const removeDraft = () => {
    if (!draft) return;
    if (draft.id) setRemoved((r) => [...r, draft.id!]);
    const rest = drafts!.filter((d) => d.key !== draft.key);
    setDrafts(rest);
    setCur(rest[0]?.key ?? null);
    if (dry?.key === draft.key) setDry(null);
  };

  const preview = useCallback(async () => {
    if (!draft) return;
    const miss = missingField(fields, draft.condition);
    if (miss) {
      setError(
        t('ik.cd.incomplete', { project: projectName(draft.project_id), field: label(miss) }),
      );
      return;
    }
    setBusy('preview');
    setError(null);
    try {
      const r = await calls.previewTrigger(connectorId!, draft.condition);
      setDry({ key: draft.key, r });
      setDrafts((ds) =>
        ds!.map((d) =>
          d.key === draft.key
            ? { ...d, query: { text: r.query_text, of: JSON.stringify(draft.condition) } }
            : d,
        ),
      );
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  }, [draft, calls, connectorId, fields]);

  /** Saves what changed; throws (and shows why) when a rule is incomplete or a call fails. */
  const save = async () => {
    const ds = drafts ?? [];
    for (const d of ds) {
      const miss = missingField(fields, d.condition);
      if (miss && (d.dirty || pollDirty)) {
        setCur(d.key);
        const msg = t('ik.cd.incomplete', {
          project: projectName(d.project_id),
          field: label(miss),
        });
        setError(msg);
        throw new Error(msg);
      }
    }
    setBusy('save');
    setError(null);
    try {
      for (const id of removed) await calls.deleteTrigger(id);
      setRemoved([]);
      for (const d of ds)
        if (d.dirty || pollDirty) {
          const row = await calls.saveTrigger(connectorId!, {
            project_id: d.project_id,
            condition: d.condition,
            priority_mapping: d.priority,
            env_field_mapping: { default: d.env, values: {} },
            poll_interval_sec: pollSec,
            ...(d.rev !== undefined ? { rev: d.rev } : {}),
          });
          // saved rules keep their place, so a retry after a later failure sends the new rev
          setDrafts((xs) =>
            xs!.map((x) => (x.key === d.key ? { ...fromRow(row, fields), key: d.key } : x)),
          );
        }
      setPollDirty(false);
    } catch (e) {
      setError(errText(e));
      throw e;
    } finally {
      setBusy(null);
    }
  };

  const remoteName = (key: string) => remote?.find((x) => x.key === key)?.name;
  const textFields = fields.filter((f) => f.kind === 'text');
  const selectFields = fields.filter((f) => f.kind === 'select');
  const remoteFields = fields.filter((f) => f.kind === 'remote');
  const queryField = fields.find((f) => f.kind === 'query');
  const envList = projectId ? (envs[projectId] ?? []) : [];

  const select = (
    value: string,
    onChange: (v: string) => void,
    options: { value: string; label: string }[],
    lead?: ReactNode,
  ) => (
    <label className="ob-dinp is-md ob-dsel">
      {lead}
      <select className="cc-select" value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDownIcon />
    </label>
  );
  const fieldBox = (title: string, sub: string, body: ReactNode, key?: string) => (
    <div key={key} className="grow" style={{ minWidth: 0 }}>
      <div className="ik-flab">
        {title}
        {sub ? <span>{sub}</span> : null}
      </div>
      {body}
    </div>
  );

  const priorityText = (m: PriorityMapping) => {
    const es = Object.entries(m.values);
    if (!es.length) return t('ik.cd.priority.none', { p: m.default });
    const [raw, pr] = es[0]!;
    return es.length === 1
      ? t('ik.cd.priority.one', { raw, p: pr })
      : t('ik.cd.priority.sum', { raw, p: pr, n: es.length });
  };

  const fieldsGrid = draft
    ? [
        ...textFields.map((f, i) =>
          fieldBox(
            label(f),
            hint(f),
            <label className="ob-dinp is-md ob-dsel">
              {i === 0 ? <span className="ik-dot" style={{ background: 'var(--blue)' }} /> : null}
              <input
                value={String(draft.condition[f.key] ?? '')}
                onChange={(e) => setCond(f.key, e.target.value)}
              />
            </label>,
            f.key,
          ),
        ),
        fieldBox(
          t('ik.cd.env'),
          '',
          select(
            draft.env ?? '',
            (v) => patch({ env: v || null }),
            [
              { value: '', label: t('ik.cd.env.first') },
              ...envList.map((e) => ({ value: e.env_code, label: e.name })),
            ],
            <span className="ik-dot" style={{ background: 'var(--green)' }} />,
          ),
          'env',
        ),
        ...selectFields.map((f) =>
          fieldBox(
            label(f),
            hint(f),
            select(
              String(draft.condition[f.key] ?? ''),
              (v) => setCond(f.key, v),
              f.options.map((o) => ({ value: o, label: pluginText(t, pid, o) })),
            ),
            f.key,
          ),
        ),
        fieldBox(
          t('ik.cd.priority'),
          '',
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              className="ob-dinp is-md ob-dsel ik-selbtn"
              aria-expanded={pop === 'priority'}
              onClick={() => setPop(pop === 'priority' ? null : 'priority')}
            >
              <span className="ell grow">{priorityText(draft.priority)}</span>
              <ChevronDownIcon />
            </button>
            {pop === 'priority' ? (
              <PriorityEditor
                value={draft.priority}
                onChange={(priority) => patch({ priority })}
                onClose={() => setPop(null)}
              />
            ) : null}
          </div>,
          'priority',
        ),
      ]
    : [];

  const manualOn = !!(
    draft &&
    queryField &&
    (manual[draft.key] || draft.condition[queryField.key])
  );
  const queryKnown =
    draft?.query && draft.query.of === JSON.stringify(draft.condition) ? draft.query.text : null;
  const state = draft ? enteredState(fields, draft.condition) : null;

  const section = (
    <div className="ik-sec">
      <div className="ik-sec-h">
        <span>{t('ik.cd.s2')}</span>
        <span className="f11 t3" style={{ fontWeight: 400 }}>
          {t('ik.cd.s2.sub')}
        </span>
        <div
          className="cc-seg cc-seg-sm"
          style={{ marginLeft: 'auto', flex: 'none', position: 'relative' }}
        >
          <button
            type="button"
            className="on"
            onClick={() => setPop(pop === 'poll' ? null : 'poll')}
          >
            {t('ik.cd.poll', { min: Math.round(pollSec / 60) })}
          </button>
          <button type="button" disabled aria-disabled="true" title={t('ik.cd.webhook.soon')}>
            {t('ik.cd.webhook')}
          </button>
          {pop === 'poll' ? (
            <>
              <div className="ik-popscrim" onClick={() => setPop(null)} />
              <div className="cc-menu ik-pop" style={{ right: 0, minWidth: 160 }}>
                {POLL_MINUTES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`cc-menu-item${m * 60 === pollSec ? ' is-selected' : ''}`}
                    onClick={() => {
                      setPollSec(m * 60);
                      setPollDirty(true);
                      setPop(null);
                    }}
                  >
                    <span className="cc-mi-ck">
                      {m * 60 === pollSec ? <CheckIcon width={12} height={12} /> : null}
                    </span>
                    {t('ik.cd.poll.pick', { min: m })}
                  </button>
                ))}
              </div>
            </>
          ) : null}
        </div>
      </div>
      {drafts === null ? (
        error ? null : (
          <div className="f12 t3">{t('set.loading')}</div>
        )
      ) : !projects.length ? (
        <div className="f12 t3">{t('ik.cd.no_projects')}</div>
      ) : (
        <>
          <div className="row g8">
            {drafts.length ? (
              <div className="cc-tabs" style={{ height: 'var(--ctl-sm)' }}>
                {drafts.map((d) => (
                  <button
                    key={d.key}
                    type="button"
                    className={`cc-tab${d.key === cur ? ' is-active' : ''}`}
                    onClick={() => setCur(d.key)}
                  >
                    {projectName(d.project_id)}
                  </button>
                ))}
              </div>
            ) : null}
            {free.length ? (
              <button type="button" className="ob-lnk f11 w6" onClick={() => addDraft(free[0]!.id)}>
                {t('ik.cd.add_rule')}
              </button>
            ) : null}
            <span className="grow" />
            {draft ? (
              <button type="button" className="ob-lnk f11 t3 ik-mute" onClick={removeDraft}>
                {t('ik.cd.del_rule')}
              </button>
            ) : null}
          </div>
          {draft ? (
            <>
              <div className="row g10">
                <div style={{ width: 150, flex: 'none' }}>
                  <div className="ik-flab">{t('ik.cd.project')}</div>
                  {select(
                    draft.project_id,
                    (v) => patch({ project_id: v }),
                    projects
                      .filter((x) => x.id === draft.project_id || !used.has(x.id))
                      .map((x) => ({ value: x.id, label: x.name })),
                    <LayersIcon width={13} height={13} style={{ color: 'var(--ink-blue)' }} />,
                  )}
                </div>
                {remoteFields.map((f) => {
                  const keys = (draft.condition[f.key] as string[] | undefined) ?? [];
                  const left = (remote ?? []).filter((x) => !keys.includes(x.key));
                  return fieldBox(
                    label(f),
                    hint(f),
                    <div className="ik-mtags">
                      {keys.map((k) => (
                        <span key={k} className="ik-mchip">
                          {remoteName(k) ? `${k} · ${remoteName(k)}` : k}
                          <button
                            type="button"
                            aria-label={t('ob.close')}
                            onClick={() =>
                              setCond(
                                f.key,
                                keys.filter((x) => x !== k),
                              )
                            }
                          >
                            <CloseIcon width={10} height={10} />
                          </button>
                        </span>
                      ))}
                      <span className="grow" />
                      <span style={{ position: 'relative' }}>
                        <button
                          type="button"
                          className="ob-lnk f11 w6"
                          onClick={() => setPop(pop === 'remote' ? null : 'remote')}
                        >
                          {t('ik.cd.add')}
                        </button>
                        {pop === 'remote' ? (
                          <>
                            <div className="ik-popscrim" onClick={() => setPop(null)} />
                            <div className="cc-menu ik-pop" style={{ right: 0, minWidth: 220 }}>
                              {remote === null ? (
                                <div className="f12 t3 ik-pop-note">
                                  {t('ik.cd.remote.loading')}
                                </div>
                              ) : !left.length ? (
                                <div className="f12 t3 ik-pop-note">{t('ik.cd.remote.empty')}</div>
                              ) : (
                                left.map((x) => (
                                  <button
                                    key={x.key}
                                    type="button"
                                    className="cc-menu-item"
                                    onClick={() => {
                                      setCond(f.key, [...keys, x.key]);
                                      setPop(null);
                                    }}
                                  >
                                    <span className="mono f12 w6">{x.key}</span>
                                    <span className="t2">{x.name}</span>
                                  </button>
                                ))
                              )}
                            </div>
                          </>
                        ) : null}
                      </span>
                    </div>,
                    f.key,
                  );
                })}
              </div>
              <div className="ik-grid3">{fieldsGrid}</div>
              {queryField || queryKnown ? (
                <div className="ik-qbar">
                  <span className="cc-tag cc-tag-p">
                    {manualOn
                      ? pluginText(t, pid, queryField!.key, t('ik.cd.query.manual'))
                      : pluginText(
                          t,
                          pid,
                          `${queryField?.key ?? 'query'}.generated`,
                          t('ik.cd.query.generated'),
                        )}
                  </span>
                  {manualOn ? (
                    <input
                      className="mono grow ik-qinput"
                      value={String(draft.condition[queryField!.key] ?? '')}
                      placeholder={queryKnown ?? ''}
                      onChange={(e) => setCond(queryField!.key, e.target.value)}
                    />
                  ) : (
                    <span className={`mono ell grow ${queryKnown ? 't2' : 't3'}`}>
                      {queryKnown ?? t('ik.cd.query.unknown')}
                    </span>
                  )}
                  {queryField ? (
                    <button
                      type="button"
                      className="ob-lnk f11 w6"
                      style={{ whiteSpace: 'nowrap' }}
                      onClick={() => {
                        if (manualOn) setCond(queryField.key, '');
                        setManual((m) => ({ ...m, [draft.key]: !manualOn }));
                      }}
                    >
                      {manualOn
                        ? t('ik.cd.query.auto')
                        : pluginText(t, pid, `${queryField.key}.toggle`, t('ik.cd.query.toggle'))}
                    </button>
                  ) : null}
                </div>
              ) : null}
              <div className="f11 t3">
                {draft.collect_since
                  ? t('ik.cd.since.saved', { at: dayTime(draft.collect_since) })
                  : state
                    ? t('ik.cd.since.new', { state })
                    : t('ik.cd.since.new_plain')}
              </div>
            </>
          ) : null}
        </>
      )}
    </div>
  );

  const shown = dry && dry.key === cur ? dry.r : null;
  const dryBox =
    shown && draft ? (
      <div className="ik-dry">
        <div className="row g8">
          <span className="ob-okpill" style={{ fontSize: 12.5 }}>
            <CheckIcon width={13} height={13} strokeWidth={3} />
            {shown.total
              ? t('ik.dry.title', { project: projectName(draft.project_id), n: shown.total })
              : t('ik.dry.empty', { project: projectName(draft.project_id) })}
          </span>
          <span className="f11 t3">{t('ik.dry.preview_only')}</span>
          <button
            type="button"
            className="ob-lnk f11 w6"
            style={{ marginLeft: 'auto' }}
            disabled={!!busy}
            onClick={preview}
          >
            {t('ik.dry.again')}
          </button>
        </div>
        {shown.items.map((x) => (
          <div key={x.key} className="ik-dryit">
            <span className="wb-src is-outline">{x.key}</span>
            <span className="w6 grow ell">{x.title}</span>
            <span className="f11 t3" style={{ whiteSpace: 'nowrap' }}>
              {t('ik.dry.people', {
                fixers: x.fixers.join(t('ik.sep')) || t('ik.dry.nobody'),
                testers: x.testers.join(t('ik.sep')) || t('ik.dry.nobody'),
              })}
            </span>
          </div>
        ))}
        {shown.total > shown.items.length ? (
          <div className="f11 t3">{t('ik.dry.more', { n: shown.total - shown.items.length })}</div>
        ) : null}
        <div className="f11 t3" style={{ lineHeight: 1.5 }}>
          {t('ik.dry.note')}
        </div>
      </div>
    ) : null;

  return {
    section,
    dry: dryBox,
    error,
    busy,
    canPreview: !!draft,
    preview,
    save,
  };
}

function PriorityEditor(p: {
  value: PriorityMapping;
  onChange: (v: PriorityMapping) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [rows, setRows] = useState<[string, string][]>(() => Object.entries(p.value.values));
  const commit = (rs: [string, string][], def = p.value.default) => {
    setRows(rs);
    p.onChange({
      default: def,
      values: Object.fromEntries(rs.filter(([k]) => k.trim())) as PriorityMapping['values'],
    });
  };
  const pSel = (v: string, on: (v: string) => void) => (
    <label className="ob-dinp is-md ob-dsel" style={{ width: 84, flex: 'none' }}>
      <select className="cc-select" value={v} onChange={(e) => on(e.target.value)}>
        {PRIORITIES.map((x) => (
          <option key={x} value={x}>
            {x}
          </option>
        ))}
      </select>
      <ChevronDownIcon />
    </label>
  );
  return (
    <>
      <div className="ik-popscrim" onClick={p.onClose} />
      <div className="cc-menu ik-pop col g6" style={{ right: 0, width: 300, padding: 10 }}>
        <div className="ik-flab" style={{ margin: 0 }}>
          {t('ik.cd.priority.raw')}
        </div>
        {rows.map(([raw, pr], i) => (
          <div key={i} className="row g6">
            <label className="ob-dinp is-md grow">
              <input
                value={raw}
                onChange={(e) => commit(rows.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))}
              />
            </label>
            {pSel(pr, (v) => commit(rows.map((r, j) => (j === i ? [r[0], v] : r))))}
            <button
              type="button"
              className="cc-close"
              aria-label={t('ob.close')}
              onClick={() => commit(rows.filter((_, j) => j !== i))}
            >
              <CloseIcon width={12} height={12} />
            </button>
          </div>
        ))}
        <button
          type="button"
          className="ob-lnk f12 w6"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => setRows([...rows, ['', 'P2']])}
        >
          {t('ik.cd.priority.add')}
        </button>
        <div className="row g8" style={{ borderTop: '1px solid var(--hair)', paddingTop: 8 }}>
          <span className="f12 t2 grow">{t('ik.cd.priority.default')}</span>
          {pSel(p.value.default, (v) => commit(rows, v as PriorityMapping['default']))}
          <button type="button" className="cc-btn cc-btn-sm cc-btn-pri" onClick={p.onClose}>
            {t('ik.cd.priority.done')}
          </button>
        </div>
      </div>
    </>
  );
}
