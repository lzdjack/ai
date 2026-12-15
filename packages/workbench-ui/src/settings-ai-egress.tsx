// 设置 → 全局 AI → AI 同事出网（定稿图 PC-设置-全局AI-AI同事出网、-加一条出网规则、-出网记录；01 §10.5；
// 06 §16.2 D9、§16.13，AC4d-3c）：主栏四种电脑各放什么、出网规则表和上传上限，右栏这周 / 最近出网记录 / 密钥怎么用，
// 加规则弹窗和出网记录抽屉。规则整张表一起存，带密钥的不重填就沿用原来的值。
import {
  AI_EGRESS_KINDS,
  type AiEgressEvent,
  type AiEgressEventList,
  type AiEgressKind,
  type AiEgressRule,
  type AiEgressView,
  type UpdateAiEgressRequest,
} from '@cloudcraft/core-protocol';
import {
  AlertIcon,
  Card,
  CheckIcon,
  ChevronRightIcon,
  CloseIcon,
  CodeIcon,
  FileIcon,
  GlobeIcon,
  HelpIcon,
  KeyIcon,
  LockIcon,
  MonitorIcon,
  PencilIcon,
  PlusIcon,
  ScrollArea,
  ShieldIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { hm } from './intake-parts.tsx';
import { errText } from './onboarding-parts.tsx';
import type { PlatformCalls } from './settings-parts.tsx';
import { shortTime } from './ticket-map.ts';

const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$/;
const ENV = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MB = 1024 * 1024;

/** 今天 11:02、昨天 16:40、12-12 */
const when = (t: Translate, iso: string) => {
  const s = shortTime(iso, t);
  return s === hm(iso) ? t('aig.today', { hm: s }) : s;
};
const n = (v: number) => v.toLocaleString('en-US');

/** 加规则弹窗打开着：改哪一条，或从出网记录带过来的地址 */
type Editing = { rule: AiEgressRule | null; host?: string };

export function useAiEgress(platform: PlatformCalls) {
  const [view, setView] = useState<AiEgressView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const load = useCallback(
    () => platform.aiEgress().then(setView, (e) => setError(errText(e))),
    [platform],
  );
  useEffect(() => void load(), [load]);
  /** 整张表一起交；只改动的这条带 secret_value */
  const save = async (
    rules: UpdateAiEgressRequest['rules'],
    upload = view?.upload_limit_mb,
  ): Promise<string | null> => {
    if (!view || upload === undefined) return null;
    setBusy(true);
    setError(null);
    try {
      setView(await platform.saveAiEgress({ rev: view.rev, upload_limit_mb: upload, rules }));
      return null;
    } catch (e) {
      void load();
      return errText(e);
    } finally {
      setBusy(false);
    }
  };
  const asIs = (r: AiEgressRule): UpdateAiEgressRequest['rules'][number] => ({
    id: r.id,
    host: r.host,
    path_prefix: r.path_prefix,
    write: r.write,
    kinds: r.kinds,
    secret_env: r.secret?.env ?? null,
    note: r.note,
  });
  return {
    view,
    error,
    busy,
    editing,
    edit: setEditing,
    /** 存一条（新加的没有 id）；null 删掉 id 那条 */
    saveRule: (id: string | null, r: UpdateAiEgressRequest['rules'][number] | null) => {
      const rules = (view?.rules ?? []).map(asIs);
      const at = id ? rules.findIndex((x) => x.id === id) : -1;
      if (!r) rules.splice(at, 1);
      else if (at >= 0) rules[at] = r;
      else rules.push(r);
      return save(rules);
    },
    saveUpload: async (mb: number) => {
      const e = await save((view?.rules ?? []).map(asIs), mb);
      if (e) setError(e);
    },
  };
}
export type AiEgressState = ReturnType<typeof useAiEgress>;

const KIND_TILES: { k: 'verify' | AiEgressKind; icon: ReactNode; ink: string }[] = [
  { k: 'verify', icon: <LockIcon width={13} height={13} />, ink: 'var(--ink-red)' },
  { k: 'task', icon: <CodeIcon width={13} height={13} />, ink: 'var(--ink-blue)' },
  { k: 'scratch', icon: <FileIcon width={13} height={13} />, ink: 'var(--ink-blue)' },
  { k: 'personal', icon: <MonitorIcon width={13} height={13} />, ink: 'var(--ink-green)' },
];

/** 主栏：四种电脑各放什么、出网规则 */
export function AiEgressCards({ g }: { g: AiEgressState }) {
  const t = useT();
  const v = g.view;
  if (!v) return null;
  const edit = v.can_edit && !g.busy;
  return (
    <>
      {g.error ? <div className="ob-err">{g.error}</div> : null}
      <Card style={{ padding: '12px 16px 14px' }}>
        <div className="row g8 aeg-hd">
          <span className="wb-sec grow">{t('aeg.title')}</span>
          <span className="f12 t3">{t('aeg.sub')}</span>
        </div>
        <div className="aeg-kinds">
          {KIND_TILES.map(({ k, icon, ink }) => (
            <div key={k} className="col aeg-kind">
              <span className="row g6">
                <span className="aeg-ic" style={{ color: ink }}>
                  {icon}
                </span>
                <span className="f13 w6">{t(`aeg.kind.${k}`)}</span>
              </span>
              <span className="f12 w6" style={{ color: ink }}>
                {t(`aeg.kind.${k}.line`)}
              </span>
              <span className="f12 t3 aeg-lh">{t(`aeg.kind.${k}.sub`)}</span>
            </div>
          ))}
        </div>
        <div className="row g6 f12 t3 aeg-meta">
          <ShieldIcon width={12} height={12} />
          {t('aeg.metadata')}
        </div>
      </Card>
      <Card style={{ padding: '12px 16px 6px' }}>
        <div className="row g8 aeg-rules-hd">
          <span className="wb-sec grow">{t('aeg.rules')}</span>
          <span className="f12 t3">{t('aeg.rules.sub')}</span>
          {v.can_edit ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-sec"
              disabled={!edit}
              onClick={() => g.edit({ rule: null })}
            >
              <PlusIcon width={13} height={13} />
              {t('aeg.rules.add')}
            </button>
          ) : null}
        </div>
        <div className="aeg-grid f12 t3 aeg-th">
          <span>{t('aeg.col.where')}</span>
          <span>{t('aeg.col.method')}</span>
          <span>{t('aeg.col.kinds')}</span>
          <span>{t('aeg.col.secret')}</span>
          <span />
        </div>
        {v.rules.length ? null : <div className="f12 t3 aeg-none">{t('aeg.rules.none')}</div>}
        {v.rules.map((r) => (
          <div key={r.id} className="aeg-grid aeg-tr">
            <span className="col aeg-cell">
              <span className="mono f13 w6 ell">
                {r.host}
                <span className="t3 aeg-path">{r.path_prefix}</span>
              </span>
              {r.note ? <span className="f12 t3 ell">{r.note}</span> : null}
            </span>
            <span className={`cc-tag ${r.write ? 'cc-tag-o' : 'cc-tag-n'} aeg-tag`}>
              {t(r.write ? 'aeg.write' : 'aeg.read')}
            </span>
            <span className="row g4 aeg-cell aeg-wrap">
              {r.kinds.map((k) => (
                <span key={k} className="cc-tag cc-tag-n aeg-tag">
                  {t(`aeg.kind.${k}`)}
                </span>
              ))}
            </span>
            {r.secret ? (
              <span className="col aeg-cell">
                <span className="row g6">
                  <span className="aeg-ic aeg-key">
                    <KeyIcon width={12} height={12} />
                  </span>
                  <span className="mono f12 w6 ell">{r.secret.env}</span>
                </span>
                <span className="f12 t3 ell">
                  {r.secret.set_at
                    ? t('aeg.secret.by', {
                        who: r.secret.set_by_name ?? '',
                        day: r.secret.set_at.slice(5, 10),
                      }).trim()
                    : `…${r.secret.hint}`}
                </span>
              </span>
            ) : (
              <span className="f12 t3">{t('aeg.secret.none')}</span>
            )}
            {v.can_edit ? (
              <button
                type="button"
                className="rv-plain t3 aeg-edit"
                aria-label={t('aeg.rule.edit')}
                disabled={!edit}
                onClick={() => g.edit({ rule: r })}
              >
                <PencilIcon width={14} height={14} />
              </button>
            ) : (
              <span />
            )}
          </div>
        ))}
        <div className="row g12 aeg-upload">
          <div className="col grow aeg-cell">
            <span className="f13 w6">{t('aeg.upload')}</span>
            <span className="f12 t3">{t('aeg.upload.sub')}</span>
          </div>
          <span className="row g6 f13 aeg-nowrap">
            <UploadBox
              key={`${v.rev}:u`}
              label={t('aeg.upload')}
              value={v.upload_limit_mb}
              disabled={!edit}
              onSave={(x) => void g.saveUpload(x)}
            />
            MB
          </span>
        </div>
      </Card>
    </>
  );
}

/** 上传上限：离开输入框时存，不是 1～2048 的整数就退回原值 */
function UploadBox(p: {
  label: string;
  value: number;
  disabled: boolean;
  onSave: (v: number) => void;
}) {
  const [text, setText] = useState(String(p.value));
  return (
    <input
      className="cc-input cc-input-sm aeg-num"
      inputMode="numeric"
      aria-label={p.label}
      disabled={p.disabled}
      value={text}
      onChange={(e) => setText(e.target.value.replace(/\D/g, '').slice(0, 4))}
      onBlur={() => {
        const x = Number(text);
        if (Number.isInteger(x) && x >= 1 && x <= 2048 && x !== p.value) p.onSave(x);
        else setText(String(p.value));
      }}
    />
  );
}

/** 记录落在哪台电脑：TK-20833 的任务工作区、林某的草稿沙箱 */
const computerOf = (t: Translate, e: AiEgressEvent) => {
  const kind = t(`aeg.kind.${e.computer_kind}`);
  if (e.computer_ticket) return t('aeg.on.ticket', { ticket: e.computer_ticket, kind });
  if (e.computer_owner) return t('aeg.on.owner', { owner: e.computer_owner, kind });
  return kind;
};
const why = (e: AiEgressEvent) => (e.reason ?? '').replace(/^egress\./, '');
const target = (e: AiEgressEvent) =>
  e.method === 'CONNECT' ? e.host : `${e.method} ${e.host}${e.path}`;

/** 一条记录的图标和标题 */
function headOf(t: Translate, e: AiEgressEvent, short: boolean) {
  if (e.outcome === 'secret')
    return {
      icon: <KeyIcon width={short ? 13 : 14} height={short ? 13 : 14} />,
      ink: 'var(--ink-purple)',
      // 规则删了就不知道变量名，只说换上了密钥
      title: e.secret_env ? t('aeg.ev.secret', { env: e.secret_env }) : t('aeg.week.secret'),
    };
  if (e.outcome === 'code_host_write')
    return {
      icon: <PencilIcon width={short ? 13 : 14} height={short ? 13 : 14} />,
      ink: 'var(--ink-orange)',
      title: short ? `${e.method} ${e.host}` : t('aeg.ev.code_host_write'),
    };
  const x = <CloseIcon width={short ? 13 : 14} height={short ? 13 : 14} strokeWidth={2.4} />;
  if (!short) return { icon: x, ink: 'var(--ink-red)', title: e.reason_text ?? '' };
  const title =
    why(e) === 'secret_elsewhere' && e.secret_env
      ? t('aeg.ev.sent_elsewhere', { env: e.secret_env, host: e.host })
      : e.method === 'GET' || e.method === 'CONNECT'
        ? e.host
        : `${e.method} ${e.host}`;
  return { icon: x, ink: 'var(--ink-red)', title };
}

/** 右栏：这周、最近出网记录、密钥怎么用 */
export function AiEgressRail(p: { g: AiEgressState; onLog: () => void }) {
  const t = useT();
  const v = p.g.view;
  if (!v) return null;
  return (
    <>
      <Card style={{ padding: '12px 14px' }}>
        <div className="wb-mini">{t('aig.week')}</div>
        <div className="wb-kv">
          <span className="t2">{t('aeg.week.secret')}</span>
          <span className="f13 w6">{t('aig.times', { n: n(v.week.secret) })}</span>
        </div>
        <div className="wb-kv">
          <span className="t2">{t('aeg.week.blocked')}</span>
          <span className={`f13 w6${v.week.blocked ? ' cn-bad' : ''}`}>
            {t('aig.times', { n: n(v.week.blocked) })}
          </span>
        </div>
      </Card>
      <Card style={{ padding: '12px 14px 6px' }}>
        <div className="wb-mini row">
          <span className="grow">{t('aeg.recent')}</span>
          <button type="button" className="row g4 wb-link rv-plain aig-all" onClick={p.onLog}>
            {t('aig.recent.all')}
            <ChevronRightIcon width={11} height={11} />
          </button>
        </div>
        {v.recent.length ? (
          v.recent.slice(0, 4).map((e) => {
            const h = headOf(t, e, true);
            return (
              <div key={e.id} className="row g8 aeg-ev">
                <span className="aeg-ic aeg-ev-ic" style={{ color: h.ink }}>
                  {h.icon}
                </span>
                <span className="col grow aeg-cell">
                  <span className="f13 ell">{h.title}</span>
                  <span className="f12 t3 ell">
                    {e.outcome === 'secret' ? `${e.host}${e.path}` : (e.reason_text ?? '')}
                  </span>
                  <span className="f12 t3 ell">
                    {computerOf(t, e)}
                    {t('rt.dot')}
                    {when(t, e.at)}
                  </span>
                </span>
              </div>
            );
          })
        ) : (
          <div className="f12 t3 aig-none">{t('aeg.recent.none')}</div>
        )}
      </Card>
      <Card style={{ padding: '12px 14px' }}>
        <div className="wb-mini">{t('aeg.howto')}</div>
        <div className="f12 t2 aeg-lh6">
          {t('aeg.howto.a', { env: v.rules.find((r) => r.secret)?.secret?.env ?? 'API_TOKEN' })}
        </div>
        <div className="f12 t3 aeg-lh6 aeg-howto-b">{t('aeg.howto.b')}</div>
      </Card>
    </>
  );
}

const PICKABLE = AI_EGRESS_KINDS;

/** 加一条 / 改一条出网规则 */
export function AiEgressRuleDialog(p: { g: AiEgressState }) {
  const t = useT();
  const e = p.g.editing;
  const r = e?.rule ?? null;
  const [host, setHost] = useState(r?.host ?? e?.host ?? '');
  const [path, setPath] = useState(r?.path_prefix ?? '/');
  const [write, setWrite] = useState(r?.write ?? false);
  const [kinds, setKinds] = useState<AiEgressKind[]>(r?.kinds ?? ['task']);
  const [env, setEnv] = useState(r?.secret?.env ?? '');
  const [value, setValue] = useState('');
  const [note, setNote] = useState(r?.note ?? '');
  const [error, setError] = useState<string | null>(null);
  if (!e) return null;
  const h = host.trim().toLowerCase();
  const envName = env.trim();
  const keep = !!r?.secret && r.secret.env === envName && !value;
  const ready =
    HOST.test(h) &&
    path.startsWith('/') &&
    kinds.length > 0 &&
    (!envName || (ENV.test(envName) && (keep || value.length > 0)));
  const close = () => p.g.edit(null);
  // 先于下面的出网记录抽屉接到 Esc：只关弹窗，抽屉留着
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      p.g.edit(null);
    };
    window.addEventListener('keydown', esc, true);
    return () => window.removeEventListener('keydown', esc, true);
  }, [p.g]);
  const submit = async (remove = false) => {
    const err = await p.g.saveRule(
      r?.id ?? null,
      remove
        ? null
        : {
            ...(r ? { id: r.id } : {}),
            host: h,
            path_prefix: path.trim(),
            write,
            kinds,
            secret_env: envName || null,
            ...(envName && value ? { secret_value: value } : {}),
            note: note.trim(),
          },
    );
    if (err) setError(err);
    else close();
  };
  const field = (label: string, body: ReactNode, sub?: string) => (
    <div className="row g12 aeg-f">
      <span className="f13 t2 aeg-f-label">{label}</span>
      <div className="grow aeg-cell">{body}</div>
      {sub ? <span className="f11 t3 aeg-f-sub">{sub}</span> : null}
    </div>
  );
  return (
    <>
      <div className="cc-scrim" onClick={close} />
      <div className="cc-dialog aeg-dlg" role="dialog" aria-modal="true">
        <div className="row g10">
          <span className="aeg-dlg-ic">
            <GlobeIcon width={16} height={16} />
          </span>
          <div className="col grow aeg-cell">
            <span className="f18 w7">{t(r ? 'aeg.rule.edit' : 'aeg.rule.add')}</span>
            <span className="f12 t3">{t('aeg.rule.sub')}</span>
          </div>
          <button type="button" className="cc-close" aria-label={t('ob.close')} onClick={close}>
            <CloseIcon />
          </button>
        </div>
        <div className="f12 t3 w6 aeg-grp">{t('aeg.rule.what')}</div>
        {field(
          t('aeg.rule.host'),
          <input
            className="cc-input cc-input-sm mono aeg-full"
            aria-label={t('aeg.rule.host')}
            value={host}
            maxLength={260}
            placeholder="api.example.com"
            onChange={(x) => setHost(x.target.value)}
          />,
          t('aeg.rule.host.sub'),
        )}
        {field(
          t('aeg.rule.path'),
          <input
            className="cc-input cc-input-sm mono aeg-full"
            aria-label={t('aeg.rule.path')}
            value={path}
            maxLength={500}
            onChange={(x) => setPath(x.target.value)}
          />,
          t('aeg.rule.path.sub'),
        )}
        {field(
          t('aeg.rule.method'),
          <div className="cc-seg cc-seg-sm" role="radiogroup">
            {[false, true].map((w) => (
              <button
                key={String(w)}
                type="button"
                role="radio"
                aria-checked={write === w}
                className={write === w ? 'on' : undefined}
                onClick={() => setWrite(w)}
              >
                {t(w ? 'aeg.write' : 'aeg.read')}
              </button>
            ))}
          </div>,
          t('aeg.rule.method.sub'),
        )}
        {field(
          t('aeg.rule.kinds'),
          <div className="row g6 aeg-wrap">
            {PICKABLE.map((k) => {
              const on = kinds.includes(k);
              return (
                <button
                  key={k}
                  type="button"
                  aria-pressed={on}
                  className={`cc-chip${on ? ' is-selected' : ''}`}
                  onClick={() => setKinds(on ? kinds.filter((x) => x !== k) : [...kinds, k])}
                >
                  {on ? <CheckIcon width={12} height={12} /> : null}
                  {t(`aeg.kind.${k}`)}
                </button>
              );
            })}
          </div>,
          t('aeg.rule.kinds.sub'),
        )}
        <div className="f12 t3 w6 aeg-grp">{t('aeg.rule.secret')}</div>
        {field(
          t('aeg.rule.env'),
          <input
            className="cc-input cc-input-sm mono aeg-full"
            aria-label={t('aeg.rule.env')}
            value={env}
            maxLength={64}
            placeholder={t('aeg.rule.env.ph')}
            onChange={(x) => setEnv(x.target.value)}
          />,
          envName ? t('aeg.rule.env.sub', { env: envName }) : t('aeg.rule.env.none'),
        )}
        {envName
          ? field(
              t('aeg.rule.value'),
              <label className="cc-input cc-input-sm aeg-full">
                <input
                  type="password"
                  className="mono grow aeg-bare"
                  aria-label={t('aeg.rule.value')}
                  autoComplete="off"
                  value={value}
                  placeholder={
                    r?.secret && r.secret.env === envName
                      ? t('aeg.rule.value.keep', { hint: r.secret.hint })
                      : ''
                  }
                  onChange={(x) => setValue(x.target.value)}
                />
                <span className="row g4 f11 t3 aeg-nowrap">
                  <LockIcon width={11} height={11} />
                  {t('aeg.rule.value.sealed')}
                </span>
              </label>,
              t('aeg.rule.value.sub'),
            )
          : null}
        {field(
          t('aeg.rule.note'),
          <input
            className="cc-input cc-input-sm aeg-full"
            aria-label={t('aeg.rule.note')}
            value={note}
            maxLength={200}
            onChange={(x) => setNote(x.target.value)}
          />,
        )}
        {write ? (
          <div className="row g8 aeg-callout">
            <AlertIcon width={14} height={14} />
            <span className="f12 t2">{t('aeg.rule.write_warn')}</span>
          </div>
        ) : null}
        {error ? <div className="wb-err">{error}</div> : null}
        <div className="row g10 aeg-dlg-ft">
          <span className="f12 t3 grow">{t('aeg.rule.foot')}</span>
          {r ? (
            <button
              type="button"
              className="cc-btn cc-btn-md cc-btn-red"
              disabled={p.g.busy}
              onClick={() => void submit(true)}
            >
              {t('aeg.rule.remove')}
            </button>
          ) : null}
          <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={close}>
            {t('ob.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-pri"
            disabled={!ready || p.g.busy}
            onClick={() => void submit()}
          >
            <CheckIcon width={14} height={14} />
            {t('rel.acct.save')}
          </button>
        </div>
      </div>
    </>
  );
}

type Tab = 'all' | 'secret' | 'blocked';

/** 出网记录抽屉：最近 30 天 */
export function AiEgressDrawer(p: {
  platform: PlatformCalls;
  g: AiEgressState;
  onClose: () => void;
}) {
  const t = useT();
  const [tab, setTab] = useState<Tab>('all');
  const [list, setList] = useState<AiEgressEventList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const q = useCallback(
    (cursor?: string) => ({
      ...(tab === 'all' ? {} : { outcome: tab }),
      ...(cursor ? { cursor } : {}),
    }),
    [tab],
  );
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && p.onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [p.onClose]);
  useEffect(() => {
    let live = true;
    setList(null);
    p.platform.aiEgressEvents(q()).then(
      (l) => live && setList(l),
      (e) => live && setError(errText(e)),
    );
    return () => {
      live = false;
    };
  }, [p.platform, q]);
  const more = async () => {
    if (!list?.next_cursor) return;
    try {
      const next = await p.platform.aiEgressEvents(q(list.next_cursor));
      setList({ ...next, items: [...list.items, ...next.items] });
    } catch (e) {
      setError(errText(e));
    }
  };
  const limit = p.g.view?.upload_limit_mb ?? 0;
  const detail = (e: AiEgressEvent) => {
    if (e.outcome === 'secret') return t('aeg.why.secret');
    if (e.outcome === 'code_host_write') return t('aeg.why.code_host_write');
    const k = why(e);
    if (k === 'upload_too_large' && e.upload_bytes)
      return t('aeg.why.upload', { mb: Math.ceil(e.upload_bytes / MB), max: limit });
    return ['not_allowed', 'read_only', 'secret_elsewhere', 'metadata_address'].includes(k)
      ? t(`aeg.why.${k}`)
      : null;
  };
  const canAdd = (e: AiEgressEvent) =>
    !!p.g.view?.can_edit &&
    e.outcome === 'blocked' &&
    ['not_allowed', 'private_address'].includes(why(e));
  const c = list?.counts;
  const chip = (k: Tab, count: number | undefined) => (
    <button
      key={k}
      type="button"
      className={`cc-tag ${tab === k ? 'cc-tag-b' : 'cc-tag-n'} aig-tab`}
      aria-pressed={tab === k}
      onClick={() => setTab(k)}
    >
      {t(`aeg.log.${k}`)}
      {count === undefined ? null : ` ${count}`}
    </button>
  );
  return (
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <div className="cc-drawer" role="dialog" aria-modal="true" style={{ width: 600 }}>
        <div className="cc-drawer-hd">
          <span className="aeg-dlg-ic aeg-drw-ic">
            <GlobeIcon width={17} height={17} />
          </span>
          <div className="grow aeg-cell">
            <div className="row g8">
              <span className="aig-drw-title">{t('aeg.log')}</span>
              <span className="cc-tag cc-tag-n">{t('aig.blocked.days')}</span>
            </div>
            <div className="f12 t3 ell aeg-log-sub">{t('aeg.log.sub')}</div>
          </div>
          <button type="button" className="cc-close" aria-label={t('ob.close')} onClick={p.onClose}>
            <CloseIcon />
          </button>
        </div>
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="cc-drawer-bd" style={{ gap: 10, overflow: 'visible' }}>
            <div className="row g8">
              {chip('all', c?.all)}
              {chip('secret', c?.secret)}
              {chip('blocked', c?.blocked)}
            </div>
            {error ? <div className="ob-err">{error}</div> : null}
            {list && !list.items.length ? (
              <div className="f13 t3 aig-none">{t('aeg.log.none')}</div>
            ) : null}
            {list?.items.map((e) => {
              const h = headOf(t, e, false);
              const d = detail(e);
              return (
                <div key={e.id} className="col g6 aig-brow">
                  <div className="row g8">
                    <span className="aeg-ic" style={{ color: h.ink }}>
                      {h.icon}
                    </span>
                    <span className="f14 w7 grow ell">{h.title}</span>
                    <span className="f12 t3 aig-when">{when(t, e.at)}</span>
                  </div>
                  <div className="mono f12 t2 ell aig-in">
                    {target(e)}
                    {why(e) === 'secret_elsewhere' && e.secret_env
                      ? `${t('rt.dot')}${t('aeg.ev.carrying', { env: e.secret_env })}`
                      : null}
                  </div>
                  <div className="row g8 aig-in">
                    <span className="f12 t3 grow ell aeg-cell">
                      {[d, computerOf(t, e)].filter(Boolean).join(t('rt.dot'))}
                    </span>
                    {canAdd(e) ? (
                      <button
                        type="button"
                        className="cc-btn cc-btn-sm cc-btn-sec aig-when"
                        onClick={() => p.g.edit({ rule: null, host: e.host })}
                      >
                        {t('aeg.log.add_rule')}
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
            {list?.has_more ? (
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-sec"
                style={{ alignSelf: 'center' }}
                onClick={() => void more()}
              >
                {t('aeg.log.more')}
              </button>
            ) : null}
            <div className="row g6 f12 t3 aig-help">
              <HelpIcon width={13} height={13} />
              <span>{t('aeg.log.note')}</span>
            </div>
          </div>
        </ScrollArea>
      </div>
    </>
  );
}
