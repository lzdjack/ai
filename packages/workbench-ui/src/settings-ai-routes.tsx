// 设置 → 全局 AI → 按单选模型与跑分 (M2f-2; design PC-设置-全局AI-按单选模型 / -加一条按单选模型, 01 §10.5):
// which engine and model a project's tickets are fixed with, top to bottom the first that matches,
// and the eval runs that back them. A route is saved only with a recent score of its engine and
// model in its project; the score is run on the executor's machine and listed here when done.
import {
  ENGINE_ROUTE_CAUSES,
  ENGINE_THINKING,
  type AiSettingsView,
  type EngineRouteCause,
  type EngineRouteList,
  type EngineRouteView,
  type EngineScore,
  type EngineScoreCompare,
  type EngineThinking,
  type ProjectRow,
  type RepoRow,
} from '@cloudcraft/core-protocol';
import {
  BotIcon,
  Card,
  CheckBoldIcon,
  CloseIcon,
  CopyIcon,
  GitIcon,
  LayersIcon,
  PlusIcon,
  SparkleIcon,
  useT,
  WarnIcon,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useEffect, useState, type ReactNode } from 'react';
import { errText } from './onboarding-parts.tsx';
import { Pick, type PlatformCalls } from './settings-parts.tsx';

const ALL = '*';

const mmdd = (iso: string) => iso.slice(5, 10);
const copy = (text: string) => void navigator.clipboard?.writeText(text).catch(() => {});

function duration(t: Translate, ms: number | null) {
  if (ms === null) return '—';
  const s = Math.round(ms / 1000);
  return s >= 60 ? t('rt.min_sec', { m: Math.floor(s / 60), s: s % 60 }) : t('rt.sec', { s });
}

const usd = (v: number | null) => (v === null ? '—' : `$${v.toFixed(2)}`);

const engineName = (ai: AiSettingsView, id: string | null) =>
  id ? (ai.engines.find((e) => e.id === id)?.name ?? id) : null;

/** 修好 9 / 10, green while it counts, orange once older than the score days */
function ScoreMark(p: { s: EngineScore | null; plain?: boolean }) {
  const t = useT();
  if (!p.s) return <span className="f13 w6 rt-old">{t('rt.no_score')}</span>;
  return (
    <span className={`f13 w6${p.plain ? '' : p.s.stale ? ' rt-old' : ' rt-good'}`}>
      {t('rt.fixed', { n: p.s.fixed, of: p.s.of })}
    </span>
  );
}

export function EngineRouteCards(p: {
  ai: AiSettingsView;
  platform: PlatformCalls;
  onError: (e: string | null) => void;
}) {
  const t = useT();
  const [list, setList] = useState<EngineRouteList | null>(null);
  const [editing, setEditing] = useState<EngineRouteView | 'new' | null>(null);
  const [copied, setCopied] = useState(false);
  const { platform, onError } = p;
  useEffect(() => {
    platform.engineRoutes().then(setList, (e) => onError(errText(e)));
  }, [platform, onError]);
  if (!list) return null;

  const days = list.score_days;
  const scoreSub = (s: EngineScore | null, run?: boolean) =>
    !s
      ? t('rt.no_score.sub')
      : s.stale
        ? t('rt.stale', { at: mmdd(s.finished_at), n: days })
        : run
          ? t('rt.score.sub.run', { at: mmdd(s.finished_at), name: s.name })
          : t('rt.score.sub', { at: mmdd(s.finished_at), time: duration(t, s.avg_ms) });
  const row = (
    key: string,
    no: number | null,
    who: string,
    sub: string,
    use: ReactNode,
    useSub: string,
    score: ReactNode,
    sub2: string,
    op: ReactNode,
  ) => (
    <div key={key} className="rt-row">
      <div className="row g8" style={{ minWidth: 0 }}>
        <span className={`rt-no${no ? '' : ' is-blank'}`}>{no ?? ''}</span>
        <div className="col" style={{ minWidth: 0 }}>
          <span className="f13 w6 ell">{who}</span>
          <span className="f11 t3 ell">{sub}</span>
        </div>
      </div>
      <div className="col" style={{ minWidth: 0 }}>
        {use}
        <span className="f11 t3 ell">{useSub}</span>
      </div>
      <div className="col">
        {score}
        <span className="f11 t3 ell">{sub2}</span>
      </div>
      <span style={{ textAlign: 'right' }}>{op}</span>
    </div>
  );

  return (
    <>
      <Card style={{ padding: '12px 16px 8px' }}>
        <div className="row g8" style={{ marginBottom: 2 }}>
          <span className="wb-sec grow">{t('rt.title')}</span>
          <span className="f12 t3">{t('rt.order')}</span>
          {list.can_edit ? (
            <button
              type="button"
              className="ob-lnk f12"
              style={{ marginLeft: 10 }}
              onClick={() => setEditing('new')}
            >
              <PlusIcon width={11} height={11} strokeWidth={2.6} /> {t('rt.add')}
            </button>
          ) : null}
        </div>
        <div className="rt-row is-head">
          <span>{t('rt.col.who')}</span>
          <span>{t('rt.col.use')}</span>
          <span>{t('rt.col.score')}</span>
          <span />
        </div>
        {list.items.map((r) =>
          row(
            r.id,
            r.position,
            `${r.project.name}${t('rt.dot')}${r.repo?.path ?? t('rt.all_repos')}`,
            t(`rt.cause.${r.cause}`),
            <span className="f13 mono ell">{r.model}</span>,
            `${engineName(p.ai, r.engine)}${t('rt.dot')}${t(`rt.think.${r.thinking}.long`)}`,
            <ScoreMark s={r.score} />,
            scoreSub(r.score),
            list.can_edit ? (
              <button type="button" className="ob-lnk f12" onClick={() => setEditing(r)}>
                {t('rt.edit')}
              </button>
            ) : null,
          ),
        )}
        {row(
          'rest',
          null,
          t('rt.rest'),
          t('rt.rest.sub'),
          <span className="f13 mono ell">{t('rt.main')}</span>,
          list.fallback.model
            ? t('rt.main.sub', { model: list.fallback.model })
            : t('rt.main.none'),
          <ScoreMark s={list.fallback.score} plain />,
          scoreSub(list.fallback.score, true),
          null,
        )}
      </Card>
      <Card style={{ padding: '12px 16px 8px' }}>
        <div className="row g8" style={{ marginBottom: 2 }}>
          <span className="wb-sec grow">{t('rt.runs')}</span>
          <span className="f12 t3">{t('rt.runs.sub')}</span>
          <button
            type="button"
            className="ob-lnk f12 row g6"
            style={{ marginLeft: 10 }}
            title={list.command}
            onClick={() => {
              copy(list.command);
              setCopied(true);
            }}
          >
            <CopyIcon width={12} height={12} strokeWidth={2.2} />
            {t(copied ? 'rt.copied' : 'rt.copy')}
          </button>
        </div>
        <div className="rt-run is-head">
          <span>{t('rt.run.name')}</span>
          <span>{t('rt.run.engine')}</span>
          <span>{t('rt.run.fixed')}</span>
          <span>{t('rt.run.time')}</span>
          <span>{t('rt.run.cost')}</span>
          <span style={{ textAlign: 'right' }}>{t('rt.run.at')}</span>
        </div>
        {list.runs.length ? (
          list.runs.map((r) => (
            <div key={r.id} className="rt-run">
              <span className="f13 w6 ell">{r.name}</span>
              <span className="f12 mono t2 ell">
                {[engineName(p.ai, r.engine), r.model ?? t('rt.main')]
                  .filter(Boolean)
                  .join(t('rt.dot'))}
              </span>
              <span className="f13 ell">
                {`${r.fixed} / ${r.of}`}
                <span className="f11 t3">{` · ${r.projects.join(t('ik.sep'))}`}</span>
              </span>
              <span className="f12 t2">{duration(t, r.avg_ms)}</span>
              <span className="f12 t2">{usd(r.cost_usd)}</span>
              <span className="f12 t3" style={{ textAlign: 'right' }}>
                {mmdd(r.finished_at)}
              </span>
            </div>
          ))
        ) : (
          <div className="f12 t3" style={{ padding: '8px 0', borderTop: '1px solid var(--hair)' }}>
            {t('rt.runs.none')}
          </div>
        )}
      </Card>
      {editing ? (
        <RouteDialog
          ai={p.ai}
          platform={platform}
          route={editing === 'new' ? null : editing}
          days={days}
          onClose={() => setEditing(null)}
          onDone={(v) => {
            setList(v);
            setEditing(null);
            onError(null);
          }}
        />
      ) : null}
    </>
  );
}

function RouteDialog(p: {
  ai: AiSettingsView;
  platform: PlatformCalls;
  route: EngineRouteView | null;
  days: number;
  onClose: () => void;
  onDone: (v: EngineRouteList) => void;
}) {
  const t = useT();
  const r = p.route;
  const engines = p.ai.engines;
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [repos, setRepos] = useState<RepoRow[]>([]);
  const [project, setProject] = useState(r?.project.id ?? '');
  const [repo, setRepo] = useState(r?.repo?.id ?? ALL);
  const [cause, setCause] = useState<EngineRouteCause>(r?.cause ?? 'any');
  const [engine, setEngine] = useState(r?.engine ?? engines[0]?.id ?? '');
  const [model, setModel] = useState(r?.model ?? '');
  const [thinking, setThinking] = useState<EngineThinking>(r?.thinking ?? 'default');
  const [cmp, setCmp] = useState<EngineScoreCompare | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const { platform } = p;

  useEffect(() => {
    void Promise.all([platform.projects(), platform.repos()]).then(([ps, rs]) => {
      setProjects(ps);
      setRepos(rs);
      setProject((v) => v || ps[0]?.id || '');
    });
  }, [platform]);
  // the two scores side by side, read again a moment after the choice stops changing
  useEffect(() => {
    setCmp(null);
    const m = model.trim();
    if (!project || !engine || !m) return;
    const h = setTimeout(() => {
      platform.engineScore({ project_id: project, engine, model: m }).then(setCmp, () => {});
    }, 300);
    return () => clearTimeout(h);
  }, [platform, project, engine, model]);

  const projectName = projects.find((x) => x.id === project)?.name ?? '';
  const chosen = cmp?.chosen ?? null;
  const ok = !!chosen && !chosen.stale;
  const ready = !!project && !!engine && !!model.trim() && ok;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      p.onDone(
        await platform.saveEngineRoute(r?.id ?? null, {
          rev: r?.rev ?? 0,
          project_id: project,
          repo_id: repo === ALL ? null : repo,
          cause,
          engine,
          model: model.trim(),
          thinking,
        }),
      );
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!r) return;
    setBusy(true);
    try {
      p.onDone(await platform.deleteEngineRoute(r.id, r.rev));
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };

  const field = (label: string, body: ReactNode, hint?: string) => (
    <div className="row g12 rt-dlg-field">
      <span className="f13 t2 rt-dlg-label">{label}</span>
      <div className="grow" style={{ minWidth: 0 }}>
        {body}
      </div>
      {hint !== undefined ? <span className="f11 t3 rt-dlg-hint">{hint}</span> : null}
    </div>
  );
  /** the closed select as the design draws it: an icon before the chosen name */
  const face = (icon: ReactNode, text: ReactNode) => (
    <>
      {icon}
      <span className="cc-sel-val">{text}</span>
    </>
  );
  function seg<K extends string>(keys: readonly K[], v: K, set: (k: K) => void, key: string) {
    return (
      <div className="cc-seg cc-seg-sm" role="tablist">
        {keys.map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={v === k}
            className={v === k ? 'on' : undefined}
            onClick={() => set(k)}
          >
            {t(`${key}.${k}`)}
          </button>
        ))}
      </div>
    );
  }
  const scoreRow = (name: string, use: string, s: EngineScore | null, current: boolean) => (
    <div className="rt-score-row">
      <span className="f12 t3">{name}</span>
      <span className="f12 mono t2 ell">{use}</span>
      <span className="col" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
        {s ? (
          <span className={`f13 w6${current ? '' : s.stale ? ' rt-old' : ' rt-good'}`}>
            {t('rt.fixed', { n: s.fixed, of: s.of })}
          </span>
        ) : (
          <span className="f13 w6 rt-old">{t('rt.no_score')}</span>
        )}
        <span className="f11 t3">
          {s
            ? s.stale
              ? t('rt.stale', { at: mmdd(s.finished_at), n: p.days })
              : t('rt.score.sub', { at: mmdd(s.finished_at), time: duration(t, s.avg_ms) })
            : current
              ? t('rt.no_score.sub')
              : t('rt.run_first')}
        </span>
      </span>
    </div>
  );
  const sep = t('rt.dot');
  const cur = cmp?.current;
  const curUse = cur
    ? [
        engineName(p.ai, cur.engine) ?? engineName(p.ai, engines[0]?.id ?? null),
        cur.engine ? cur.model : t('rt.main.of', { model: cur.model ?? '—' }),
      ]
        .filter(Boolean)
        .join(sep)
    : '';
  const chosenUse = [
    engineName(p.ai, engine),
    model.trim(),
    ...(thinking === 'default' ? [] : [t(`rt.think.${thinking}`)]),
  ]
    .filter(Boolean)
    .join(sep);
  const projectRepos = repos.filter((x) => x.project_id === project);

  return (
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <div className="cc-dialog wb-dlg" role="dialog" aria-modal="true" style={{ width: 650 }}>
        <div className="row g10">
          <span className="wb-icbox is-purple" style={{ width: 32, height: 32, borderRadius: 9 }}>
            <SparkleIcon width={16} height={16} />
          </span>
          <div className="col grow">
            <span className="f18 w7">{t(r ? 'rt.dlg.edit' : 'rt.dlg.title')}</span>
            <span className="f12 t3">{t('rt.dlg.sub', { n: p.days })}</span>
          </div>
          <button
            type="button"
            className="cc-close"
            aria-label={t('ob.cancel')}
            onClick={p.onClose}
          >
            <CloseIcon width={16} height={16} strokeWidth={2.2} />
          </button>
        </div>
        <div className="f12 t3 w6" style={{ marginTop: 14 }}>
          {t('rt.col.who')}
        </div>
        {field(
          t('rt.f.project'),
          <Pick
            value={project}
            label={t('rt.f.project')}
            face={face(<LayersIcon width={13} height={13} />, projectName)}
            options={projects.map((x) => [x.id, x.name] as const)}
            onChange={(v) => {
              setProject(v);
              setRepo(ALL);
            }}
          />,
        )}
        {field(
          t('rt.f.repo'),
          <Pick
            value={repo}
            label={t('rt.f.repo')}
            face={face(
              <GitIcon width={13} height={13} />,
              repo === ALL ? t('rt.all_repos') : projectRepos.find((x) => x.id === repo)?.path,
            )}
            options={[
              [ALL, t('rt.all_repos')] as const,
              ...projectRepos.map((x) => [x.id, x.path] as const),
            ]}
            onChange={setRepo}
          />,
        )}
        {field(
          t('rt.f.cause'),
          seg(ENGINE_ROUTE_CAUSES, cause, setCause, 'rt.cause_seg'),
          t(`rt.cause.${cause}.hint`),
        )}
        <div className="f12 t3 w6" style={{ marginTop: 10 }}>
          {t('rt.col.use')}
        </div>
        {field(
          t('rt.f.engine'),
          engines.length ? (
            <Pick
              value={engine}
              label={t('rt.f.engine')}
              face={face(<BotIcon width={13} height={13} />, engineName(p.ai, engine))}
              options={engines.map((e) => [e.id, e.name] as const)}
              onChange={setEngine}
            />
          ) : (
            <span className="f12 t3">{t('ai.engine.none')}</span>
          ),
          t('rt.f.engine.hint'),
        )}
        {field(
          t('rt.f.model'),
          <label className="cc-input cc-input-sm f13 mono" style={{ width: '100%' }}>
            <input
              value={model}
              placeholder={t('ai.f.model.ph')}
              onChange={(e) => setModel(e.target.value)}
            />
          </label>,
          t('rt.f.model.hint'),
        )}
        {field(t('rt.f.think'), seg(ENGINE_THINKING, thinking, setThinking, 'rt.think'))}
        {model.trim() ? (
          <div className="rt-score">
            <div className="row g8">
              <span className="wb-sec grow">{t('rt.dlg.scores', { project: projectName })}</span>
              <span className="f12 t3">{t('rt.dlg.days', { n: p.days })}</span>
            </div>
            {cur ? scoreRow(t('rt.dlg.now'), curUse, cur.score, true) : null}
            {scoreRow(t('rt.dlg.new'), chosenUse, chosen, false)}
          </div>
        ) : null}
        {cmp && !ok && model.trim() ? (
          <div className="row g8 rt-callout">
            <WarnIcon
              width={14}
              height={14}
              strokeWidth={2.2}
              style={{ color: 'var(--ink-orange)', flex: 'none' }}
            />
            <span className="f12 t2 grow" style={{ lineHeight: 1.55 }}>
              {t(chosen ? 'rt.dlg.stale' : 'rt.dlg.missing', { project: projectName, n: p.days })}
            </span>
            <button
              type="button"
              className="ob-lnk f12 row g6"
              style={{ flex: 'none' }}
              title={cmp.command}
              onClick={() => {
                copy(cmp.command);
                setCopied(true);
              }}
            >
              <CopyIcon width={12} height={12} strokeWidth={2.2} />
              {t(copied ? 'rt.copied' : 'rt.copy')}
            </button>
          </div>
        ) : null}
        {error ? <div className="wb-err">{error}</div> : null}
        <div className="row g10 wb-dlg-ft">
          {r ? (
            <button
              type="button"
              className="cc-btn cc-btn-md cc-btn-sec"
              disabled={busy}
              onClick={() => void remove()}
            >
              {t('rt.delete')}
            </button>
          ) : null}
          <span className="f12 t3 grow">{t('rt.dlg.running')}</span>
          <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={p.onClose}>
            {t('ob.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-pri"
            disabled={busy || !ready}
            onClick={() => void save()}
          >
            <CheckBoldIcon width={14} height={14} />
            {t('rt.save')}
          </button>
        </div>
      </div>
    </>
  );
}
