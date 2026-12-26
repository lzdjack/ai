// The two ways a workspace makes a plugin of its own (01 §12.7, §15.1; design PC-插件市场-导入YAML,
// PC-插件市场-接入MCP): a YAML file of commands and steps, or an MCP service that is already there. Both
// are checked by the server as they are filled in; what is saved is installed at once.
import {
  CUSTOM_PLACES,
  MCP_APP_PLACES,
  MCP_HOW,
  MCP_LOOKS,
  MCP_WHO,
  YAML_LIMIT,
  type CheckYamlRequest,
  type CheckYamlResult,
  type CustomPlace,
  type CustomPlugin,
  type McpHow,
  type McpLook,
  type HostScope,
  type McpAppChoice,
  type McpAppOffer,
  type McpOffer,
  type McpWho,
  type ProbeMcpRequest,
  type ProbeMcpResult,
  type SaveMcpRequest,
  type SaveYamlRequest,
} from '@cloudcraft/core-protocol';
import {
  WarnIcon,
  CheckBoldIcon,
  LockIcon,
  Seg,
  CheckIcon,
  FileIcon,
  LayersIcon,
  LinkIcon,
  MonitorIcon,
  MailIcon,
  RocketIcon,
  ServerIcon,
  ShieldIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import { Drawer } from './onboarding-drawers.tsx';
import { errText } from './onboarding-parts.tsx';
import { OthersFields, othersBody, othersOf, othersProblem } from './plugin-others.tsx';
import { Pick } from './settings-parts.tsx';

export interface OwnPluginCalls {
  one(id: string): Promise<CustomPlugin>;
  checkYaml(body: CheckYamlRequest): Promise<CheckYamlResult>;
  /** id null: a new one */
  saveYaml(id: string | null, body: SaveYamlRequest): Promise<CustomPlugin>;
  probeMcp(body: ProbeMcpRequest): Promise<ProbeMcpResult>;
  saveMcp(id: string | null, body: SaveMcpRequest): Promise<CustomPlugin>;
  remove(id: string): Promise<void>;
}

interface DrawerProps {
  calls: OwnPluginCalls;
  /** being changed; null: a new one */
  own: CustomPlugin | null;
  /** the list is read again and shows it */
  onSaved: (p: CustomPlugin) => void;
  onClose: () => void;
}

/** Opens the one being changed first. */
export function OwnPluginDrawer(p: {
  kind: 'yaml' | 'mcp';
  id: string | null;
  calls: OwnPluginCalls;
  onSaved: (x: CustomPlugin) => void;
  onClose: () => void;
}) {
  const t = useT();
  const { calls, id } = p;
  const [own, setOwn] = useState<CustomPlugin | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!id) return;
    let on = true;
    calls.one(id).then(
      (x) => on && setOwn(x),
      (e: unknown) => on && setError(errText(e)),
    );
    return () => {
      on = false;
    };
  }, [calls, id]);
  if (id && !own)
    return (
      <Drawer icon={<KindMark kind={p.kind} />} title="" sub="" onClose={p.onClose} footer={null}>
        <div className={error ? 'wb-err' : 'f12 t3'}>{error ?? t('set.loading')}</div>
      </Drawer>
    );
  const rest = { calls, own, onSaved: p.onSaved, onClose: p.onClose };
  return p.kind === 'yaml' ? <YamlDrawer {...rest} /> : <McpDrawer {...rest} />;
}

export function KindMark(p: { kind: 'yaml' | 'mcp'; size?: 'sm' }) {
  const Icon = p.kind === 'yaml' ? FileIcon : LinkIcon;
  const px = p.size ? 16 : 20;
  return (
    <span className={`ob-mark own-mark is-${p.kind}${p.size ? ' is-sm' : ' ob-ic3'}`}>
      <Icon width={px} height={px} />
    </span>
  );
}

const Title = (p: { text: string }) => (
  <div style={{ fontSize: 17, fontWeight: 800 }}>{p.text}</div>
);

function Footer(p: {
  note: string;
  action: string;
  disabled: boolean;
  onClose: () => void;
  onSubmit: () => void;
}) {
  const t = useT();
  return (
    <>
      <span className="f12 t3 grow">{p.note}</span>
      <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={p.onClose}>
        {t('own.cancel')}
      </button>
      <button
        type="button"
        className="cc-btn cc-btn-md cc-btn-pri"
        disabled={p.disabled}
        onClick={p.onSubmit}
      >
        <CheckIcon width={14} height={14} strokeWidth={2.6} />
        {p.action}
      </button>
    </>
  );
}

function Place(p: { value: CustomPlace; onChange: (v: CustomPlace) => void }) {
  const t = useT();
  return (
    <div className="row g10 own-place">
      <span className="f13 grow">{t('own.place')}</span>
      <Pick
        value={p.value}
        options={CUSTOM_PLACES.map((x) => [x, t(`own.place.${x}`)] as const)}
        label={t('own.place')}
        style={{ width: 260 }}
        onChange={p.onChange}
      />
    </div>
  );
}

// ---------- L1: YAML ----------

/** How long a line stays as typed before the file is read again. */
const CHECK_AFTER_MS = 350;

function YamlDrawer(p: DrawerProps) {
  const t = useT();
  const { calls, own } = p;
  const [source, setSource] = useState(
    () =>
      own?.source ??
      t('own.yaml.example', { app: '{{app}}', env: '{{env}}', role: t('ik.role.proj_lead') }),
  );
  const [file, setFile] = useState<string | null>(null);
  const [place, setPlace] = useState<CustomPlace>(own?.place ?? 'both');
  /** what the server said, and of which text */
  const [read, setRead] = useState<{ of: string; r: CheckYamlResult } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const id = own?.id;

  useEffect(() => {
    if (!source.trim()) return;
    let on = true;
    const timer = setTimeout(() => {
      calls.checkYaml({ source, ...(id ? { id } : {}) }).then(
        (r) => {
          if (!on) return;
          setRead({ of: source, r });
          setError(null);
        },
        (e: unknown) => on && setError(errText(e)),
      );
    }, CHECK_AFTER_MS);
    return () => {
      on = false;
      clearTimeout(timer);
    };
  }, [calls, id, source]);

  const take = async (f: File | undefined) => {
    if (!f) return;
    const text = await f.text();
    if (text.length > YAML_LIMIT) return setError(t('own.yaml.file_big', { n: YAML_LIMIT }));
    setFile(f.name);
    setError(null);
    setSource(text.replace(/\r\n?/g, '\n'));
  };
  const save = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    calls
      .saveYaml(own?.id ?? null, { source, place, ...(own ? { rev: own.rev } : {}) })
      .then(p.onSaved, (e: unknown) => {
        setError(errText(e));
        setBusy(false);
      });
  };
  const goTo = (line: number) => {
    const at = source
      .split('\n')
      .slice(0, line - 1)
      .join('\n').length;
    const pos = line > 1 ? at + 1 : 0;
    area.current?.focus();
    area.current?.setSelectionRange(pos, pos);
  };

  const issues = read?.r.issues ?? [];
  const bad = new Set(issues.map((x) => x.line));
  const steps = read?.r.steps ?? [];
  const waits = steps.filter((x) => x.kind === 'wait').length;
  const lines = source.split('\n');
  const ready = read?.of === source && !issues.length;
  return (
    <Drawer
      icon={<KindMark kind="yaml" />}
      title={
        <Title text={own ? t('own.yaml.title_edit', { name: own.name }) : t('own.yaml.title')} />
      }
      sub={t('own.yaml.sub')}
      onClose={p.onClose}
      gap={12}
      footer={
        <Footer
          note={t('own.yaml.foot')}
          action={t(own ? 'own.close_edit' : 'own.yaml.submit')}
          disabled={busy || !ready}
          onClose={p.onClose}
          onSubmit={save}
        />
      }
    >
      <div
        className="row g10 own-drop"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void take(e.dataTransfer.files[0]);
        }}
      >
        <KindMark kind="yaml" size="sm" />
        <div className="col grow" style={{ minWidth: 0 }}>
          <span className="f13 w6 ell">{file ?? own?.name ?? t('own.yaml.file_new')}</span>
          <span className="f12 t3">{t('own.yaml.file_hint')}</span>
        </div>
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-glass"
          onClick={() => input.current?.click()}
        >
          {t(file || own ? 'own.yaml.file_other' : 'own.yaml.file_pick')}
        </button>
        <input
          ref={input}
          type="file"
          accept=".yaml,.yml,.txt,text/yaml,text/plain"
          hidden
          onChange={(e) => {
            void take(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
      <div className="own-code">
        <div className="own-code-scroll">
          <div className="own-code-nums" aria-hidden>
            {lines.map((_, i) => (
              <div key={i} className={bad.has(i + 1) ? 'is-bad' : undefined}>
                {i + 1}
              </div>
            ))}
          </div>
          <textarea
            ref={area}
            value={source}
            rows={lines.length}
            wrap="off"
            spellCheck={false}
            aria-label={t('own.yaml.source')}
            onChange={(e) => setSource(e.target.value)}
          />
          {[...bad].map((n) => (
            <i
              key={n}
              className="own-code-bad"
              style={{ top: `calc(${n - 1} * var(--own-line))` }}
            />
          ))}
        </div>
        {issues.map((x, i) => (
          <button key={i} type="button" className="own-issue" onClick={() => goTo(x.line)}>
            <WarnIcon width={13} height={13} strokeWidth={2.2} />
            {t('own.yaml.line', { line: x.line, text: t(`yp.err.${x.code}`, x.params) })}
          </button>
        ))}
      </div>
      <div className="row">
        <span className="mk-sec grow">
          {t(issues.length ? 'own.yaml.check' : 'own.yaml.preview')}
        </span>
        {steps.length ? (
          <span className="f12 t3">
            {t('own.yaml.count', { runs: steps.length - waits, waits })}
          </span>
        ) : null}
      </div>
      {issues.length ? (
        <div className="card own-left">
          <div className="f13 w7">{t('own.yaml.left', { n: issues.length })}</div>
          <div className="f12 t2">{t('own.yaml.left_sub')}</div>
        </div>
      ) : (
        <div className="col g8">
          {steps.map((x, i) => (
            <div key={i} className="row g10 own-step">
              <span className={`own-step-n is-${x.kind}`}>{i + 1}</span>
              <div className="col grow" style={{ minWidth: 0 }}>
                <span className="f13 w6 ell">{x.title}</span>
                <span className={`f12 t3 ell${x.kind === 'run' ? ' mono' : ''}`} title={x.detail}>
                  {x.kind === 'run' ? x.detail : t('own.yaml.wait_sub', { role: x.detail })}
                </span>
              </div>
              <span className={`cc-tag cc-tag-${x.kind === 'run' ? 'b' : 'o'}`}>
                {t(x.kind === 'run' ? 'own.yaml.auto' : 'own.yaml.wait')}
              </span>
            </div>
          ))}
        </div>
      )}
      <Place value={place} onChange={setPlace} />
      {error ? <div className="wb-err">{error}</div> : null}
    </Drawer>
  );
}

// ---------- L2: MCP ----------

const LOOK_ICON: Record<McpLook, ComponentType<{ width?: number; height?: number }>> = {
  approval: CheckIcon,
  data: LayersIcon,
  deploy: RocketIcon,
  message: MailIcon,
  service: ServerIcon,
};

function McpDrawer(p: DrawerProps) {
  const t = useT();
  const { calls } = p;
  /** saved once more in here when the service has to be given its key */
  const [own, setOwn] = useState(p.own);
  const was = own?.mcp ?? null;
  const [name, setName] = useState(own?.name ?? '');
  const [look, setLook] = useState<McpLook>(was?.look ?? 'approval');
  const [url, setUrl] = useState(was?.url ?? '');
  const [who, setWho] = useState<McpWho>(was?.who ?? 'person');
  const [how, setHow] = useState<McpHow>(was?.how ?? 'token');
  const [token, setToken] = useState('');
  const [place, setPlace] = useState<CustomPlace>(own?.place ?? 'both');
  const [offers, setOffers] = useState<McpOffer[] | null>(null);
  const [appOffers, setAppOffers] = useState<McpAppOffer[]>([]);
  /** what the service declares (06 §12.7 第 1 条), or the draft made of its tools; null: not asked yet */
  const [found, setFound] = useState<{ declared: boolean; manifest: Manifest } | null>(null);
  const [tab, setTab] = useState<'form' | 'raw'>('form');
  /** where each interface goes, by its address at the service */
  const [apps, setApps] = useState<ReadonlyMap<string, McpAppChoice>>(
    new Map((was?.apps ?? []).map((a) => [a.uri, a])),
  );
  /** whose service other workspaces use, and the notes to run their own */
  const [others, setOthers] = useState(() => othersOf(was));
  const [probing, setProbing] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const declared = found ? found.declared : !!was?.declared;
  const draft = found ? !found.declared : !!was && !was.declared;
  const signed = who === 'person' && how === 'signed';
  const asks = who !== 'none' && !signed;
  const kept =
    !!was && was.url === url.trim() && (was.declared || (was.who === who && was.how === how));
  const reach = {
    url: url.trim(),
    who,
    how: who === 'person' ? how : ('token' as const),
    hosted: others.hosted,
    ...(asks && token.trim() ? { token: token.trim() } : {}),
  };
  const filled = /^https?:\/\/\S+$/.test(reach.url) && (!asks || !!token.trim() || kept);
  const manifest = found?.manifest ?? null;
  // a declared plugin is named and drawn by its manifest
  const shownName = declared && manifest?.name ? manifest.name : name;

  /** anything about the service changed: what it offers has to be asked again */
  const change = <T,>(put: (v: T) => void) => {
    return (v: T) => {
      put(v);
      setOffers(null);
      setFound(null);
      setFailed(null);
    };
  };
  const probe = useCallback(
    (body: ProbeMcpRequest) => {
      setProbing(true);
      setFailed(null);
      return calls
        .probeMcp(body)
        .then(
          (r) => {
            setOffers(r.tools);
            setAppOffers(r.apps);
            setFound({ declared: r.declared, manifest: r.manifest as Manifest });
          },
          (e: unknown) => setFailed(errText(e)),
        )
        .finally(() => setProbing(false));
    },
    [calls],
  );
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !p.own?.mcp) return;
    opened.current = true;
    const { url, who, how, hosted } = p.own.mcp;
    void probe({ url, who, how, hosted, id: p.own.id, name: p.own.name, place: p.own.place });
  }, [p.own, probe]);

  const save = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    calls
      .saveMcp(own?.id ?? null, {
        ...reach,
        ...othersBody(others),
        name: shownName.trim(),
        look,
        place,
        ...(declared ? {} : { apps: appOffers.map((a) => apps.get(a.uri) ?? choiceOf(a)) }),
        ...(own ? { rev: own.rev } : {}),
      })
      .then(
        (x) => {
          const key = x.mcp?.signing_key;
          if (!key || key === was?.signing_key) return p.onSaved(x);
          // a new key: it is of no use until the service has it
          setOwn(x);
          setBusy(false);
        },
        (e: unknown) => {
          setError(errText(e));
          setBusy(false);
        },
      );
  };
  const key = (signed || declared) && kept ? (was?.signing_key ?? null) : null;
  const gotKey = !!own && own !== p.own;
  const note =
    who === 'person' ? (signed ? 'own.mcp.note' : 'own.mcp.note_token') : `own.mcp.note_${who}`;
  const scopes = declared ? (manifest?.host_scopes ?? was?.host_scopes ?? []) : [];
  return (
    <Drawer
      icon={<KindMark kind="mcp" />}
      title={
        <div className="row g8">
          <Title
            text={p.own ? t('own.yaml.title_edit', { name: p.own.name }) : t('own.mcp.title')}
          />
          {draft ? <span className="cc-tag cc-tag-o">{t('mk.badge.undeclared')}</span> : null}
        </div>
      }
      sub={t('own.mcp.sub')}
      onClose={gotKey ? () => p.onSaved(own) : p.onClose}
      gap={14}
      footer={
        <Footer
          note={t(draft ? 'own.mcp.foot_draft' : 'own.mcp.foot')}
          action={t(gotKey ? 'own.mcp.done' : own ? 'own.close_edit' : 'own.mcp.submit')}
          disabled={
            !gotKey && (busy || !offers?.length || !shownName.trim() || !!othersProblem(others, t))
          }
          onClose={gotKey ? () => p.onSaved(own) : p.onClose}
          onSubmit={gotKey ? () => p.onSaved(own) : save}
        />
      }
    >
      <div className="row g10">
        <Seg
          size="sm"
          value={tab}
          onChange={setTab}
          items={[
            { key: 'form', label: t('own.mf.form') },
            { key: 'raw', label: t('own.mf.raw') },
          ]}
        />
        <span className="grow" />
        <span className="f12 t3">{t('own.mf.hint')}</span>
      </div>
      {tab === 'raw' ? (
        manifest ? (
          <textarea
            className="mono own-raw"
            readOnly
            spellCheck={false}
            aria-label={t('own.mf.raw')}
            value={JSON.stringify(manifest, null, 2)}
          />
        ) : (
          <div className="f12 t3">{t('own.mf.raw_none')}</div>
        )
      ) : (
        <>
          <div>
            <div className="ob-flab">{t('own.mcp.url')}</div>
            <label className="ob-dinp">
              <input
                className="mono"
                value={url}
                maxLength={500}
                placeholder="https://"
                spellCheck={false}
                aria-label={t('own.mcp.url')}
                onChange={(e) => change(setUrl)(e.target.value)}
              />
            </label>
          </div>
          {offers && draft && !failed && !probing ? (
            <div className="cc-banner cc-banner-warn">
              <WarnIcon width={15} height={15} style={{ flex: 'none', marginTop: 2 }} />
              <span className="grow col" style={{ gap: 2 }}>
                <b>{t('own.mf.draft')}</b>
                <span>{t('own.mf.draft_sub', { n: offers.length })}</span>
              </span>
              <button
                type="button"
                className="ob-lnk f12 w6"
                style={{ flex: 'none' }}
                disabled={!filled}
                onClick={() => void probe({ ...reach, ...(own ? { id: own.id } : {}) })}
              >
                {t('own.mcp.again')}
              </button>
            </div>
          ) : (
            <div
              className={`row g8 f12 own-conn${failed ? ' is-bad' : offers ? ' is-ok' : ''}`}
              role="status"
            >
              {failed ? (
                <WarnIcon width={14} height={14} strokeWidth={2.2} />
              ) : offers ? (
                <span className="own-tick">
                  <CheckBoldIcon width={10} height={10} />
                </span>
              ) : null}
              <span className="grow">
                {probing
                  ? t('own.mcp.connecting')
                  : (failed ??
                    (offers
                      ? t('own.mf.declared', {
                          name: manifest?.name ?? '',
                          v: manifest?.version ?? '',
                          n: offers.length,
                        })
                      : t('own.mcp.connect_hint')))}
              </span>
              <button
                type="button"
                className="ob-lnk f12 w6"
                disabled={probing || !filled}
                onClick={() => void probe({ ...reach, ...(own ? { id: own.id } : {}) })}
              >
                {t(offers || failed ? 'own.mcp.again' : 'own.mcp.connect')}
              </button>
            </div>
          )}
          <div className="row g12 own-2">
            <div>
              <div className="ob-flab">{t('own.mcp.name')}</div>
              <label className="ob-dinp">
                <input
                  value={shownName}
                  maxLength={40}
                  disabled={declared}
                  placeholder={t('own.mcp.name_ph')}
                  aria-label={t('own.mcp.name')}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
            </div>
            <div>
              <div className="ob-flab">{t('own.mcp.look')}</div>
              <Pick
                value={look}
                options={MCP_LOOKS.map((x) => [x, <Look key={x} look={x} />] as const)}
                className="cc-select-lg"
                label={t('own.mcp.look')}
                disabled={declared}
                style={{ display: 'block' }}
                onChange={setLook}
              />
            </div>
          </div>
          <div className="row g12 own-2">
            <div>
              <div className="ob-flab">{t('own.mcp.who')}</div>
              <Pick
                value={who}
                options={MCP_WHO.map((x) => [x, t(`own.mcp.who.${x}`)] as const)}
                className="cc-select-lg"
                label={t('own.mcp.who')}
                style={{ display: 'block' }}
                onChange={change(setWho)}
              />
            </div>
            {who === 'none' ? null : (
              <div>
                <div className="ob-flab">{t('own.mcp.how')}</div>
                <Pick
                  value={reach.how}
                  options={MCP_HOW.filter((x) => who === 'person' || x === 'token').map(
                    (x) => [x, t(`own.mcp.how.${x}`)] as const,
                  )}
                  className="cc-select-lg"
                  label={t('own.mcp.how')}
                  style={{ display: 'block' }}
                  onChange={change(setHow)}
                />
              </div>
            )}
            <div>
              <div className="ob-flab">{t('own.place')}</div>
              <Pick
                value={place}
                options={CUSTOM_PLACES.map((x) => [x, t(`own.place.${x}`)] as const)}
                className="cc-select-lg"
                label={t('own.place')}
                style={{ display: 'block' }}
                onChange={setPlace}
              />
            </div>
          </div>
          {asks ? (
            <div>
              <div className="ob-flab">
                {t(`own.mcp.token.${who}`)}
                <span>{t(`own.mcp.token_hint.${who}`)}</span>
              </div>
              <label className="ob-dinp">
                <input
                  className="mono"
                  type="password"
                  autoComplete="off"
                  value={token}
                  maxLength={4000}
                  placeholder={t(kept ? 'own.mcp.token_kept' : 'own.mcp.token_ph')}
                  aria-label={t(`own.mcp.token.${who}`)}
                  onChange={(e) => change(setToken)(e.target.value)}
                />
              </label>
            </div>
          ) : null}
          {signed || declared ? (
            key ? (
              <div>
                <div className="ob-flab">
                  {t('own.mcp.signing_key')}
                  <span>{t('own.mcp.signing_hint')}</span>
                </div>
                <div className="ob-dinp">
                  <input
                    className="mono"
                    readOnly
                    value={key}
                    aria-label={t('own.mcp.signing_key')}
                  />
                  <button
                    type="button"
                    className="ob-lnk f12 w6"
                    onClick={() =>
                      void navigator.clipboard.writeText(key).then(
                        () => setCopied(true),
                        () => undefined,
                      )
                    }
                  >
                    {t(copied ? 'own.mcp.copied' : 'own.mcp.copy')}
                  </button>
                </div>
              </div>
            ) : (
              <div className="f12 t3">
                {t(declared ? 'own.mf.signed_hint' : 'own.mcp.signed_hint')}
              </div>
            )
          ) : null}
          {offers && appOffers.length && !declared ? (
            <div>
              <div className="row" style={{ paddingBottom: 6 }}>
                <span className="mk-sec grow">{t('own.mcp.apps')}</span>
                <span className="f12 t3">
                  {t('own.mcp.apps_placed', {
                    n: appOffers.filter((a) => (apps.get(a.uri)?.place ?? 'none') !== 'none')
                      .length,
                    all: appOffers.length,
                  })}
                </span>
              </div>
              {appOffers.map((a) => {
                const c = apps.get(a.uri) ?? choiceOf(a);
                const set = (v: Partial<McpAppChoice>) =>
                  setApps(new Map(apps).set(a.uri, { ...c, ...v }));
                const sub = offers.find((x) => x.ui === a.uri)?.description;
                const Icon = c.place === 'none' ? MonitorIcon : LOOK_ICON[look];
                return (
                  <div key={a.uri} className="row g10 own-tool">
                    <span
                      className={`own-look is-${look} own-app${c.place === 'none' ? ' is-off' : ''}`}
                    >
                      <Icon width={16} height={16} />
                    </span>
                    <div className="col grow" style={{ minWidth: 0, gap: 1 }}>
                      <span className="f13 w6 ell">{a.title}</span>
                      {sub ? (
                        <span className="f12 t3 ell" title={sub}>
                          {sub}
                        </span>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      className="cc-tag cc-tag-n own-app-flip"
                      aria-pressed={c.mobile}
                      title={t('own.mcp.app_mobile_flip')}
                      onClick={() => set({ mobile: !c.mobile })}
                    >
                      {t(c.mobile ? 'own.mcp.app_mobile' : 'own.mcp.app_pc')}
                    </button>
                    <Pick
                      value={c.place}
                      options={MCP_APP_PLACES.map((x) => [x, t(`own.mcp.app_place.${x}`)] as const)}
                      label={a.title}
                      style={{ width: 168 }}
                      onChange={(v) => set({ place: v })}
                    />
                  </div>
                );
              })}
            </div>
          ) : null}
          {offers?.length ? (
            <div>
              <div className="row" style={{ paddingBottom: 6 }}>
                <span className="mk-sec grow">{t('own.mf.tools')}</span>
                <span className="f12 t3">
                  {draft ? t('own.mf.tools_draft') : t('own.mcp.tools_all', { n: offers.length })}
                </span>
              </div>
              {offers.map((x) => (
                <div key={x.name} className="row g10 own-tool own-tool-sub">
                  <div className="col grow" style={{ minWidth: 0, gap: 1 }}>
                    <span className="f13 w6 ell">{x.title}</span>
                    <span className="f12 t3 ell" title={x.description}>
                      {draft && x.read_only
                        ? [x.description, t('own.mf.said_read')].filter(Boolean).join(' · ')
                        : x.description}
                    </span>
                  </div>
                  {x.app_only ? (
                    <span className="cc-tag cc-tag-n">{t('own.mcp.app_only')}</span>
                  ) : draft ? (
                    <span className="cc-tag cc-tag-o">{t('own.mf.write_confirm')}</span>
                  ) : (
                    <span className={`cc-tag cc-tag-${x.read_only ? 'g' : 'o'}`}>
                      {t(x.read_only ? 'own.mcp.read' : 'own.mcp.write')}
                    </span>
                  )}
                </div>
              ))}
            </div>
          ) : null}
          {offers ? (
            <div>
              <div className="row" style={{ paddingBottom: 6 }}>
                <span className="mk-sec grow">{t('own.mcp.scopes')}</span>
                {declared ? <span className="f12 t3">{t('own.mf.scopes_sub')}</span> : null}
              </div>
              {draft ? (
                <div className="row g10 f13 own-none">
                  <LockIcon width={15} height={15} />
                  <span>{t('own.mf.scopes_none')}</span>
                </div>
              ) : scopes.length ? (
                scopes.map((k) => (
                  <div key={k} className="row g10 own-tool">
                    <span className="f13 w6 grow ell">{t(`mk.scope.${k}`)}</span>
                  </div>
                ))
              ) : (
                <div className="f12 t3">{t('own.mf.scopes_empty')}</div>
              )}
            </div>
          ) : null}
          <OthersFields value={others} onChange={setOthers} />
          <div className="row g8 f12 t2 own-note">
            <ShieldIcon width={14} height={14} />
            <span>{t(declared ? 'own.mf.note' : note)}</span>
          </div>
        </>
      )}
      {error ? <div className="wb-err">{error}</div> : null}
    </Drawer>
  );
}

/** the parts of a manifest the drawer reads */
interface Manifest {
  id?: string;
  name?: string;
  version?: string;
  host_scopes?: HostScope[];
}

/** an interface not placed yet: nowhere, on the computer and the phone */
const choiceOf = (a: McpAppOffer): McpAppChoice => ({
  uri: a.uri,
  place: 'none',
  title: [...a.title].slice(0, 20).join(''),
  mobile: true,
});

function Look(p: { look: McpLook }) {
  const t = useT();
  const Icon = LOOK_ICON[p.look];
  return (
    <span className="row g8">
      <span className={`own-look is-${p.look}`}>
        <Icon width={12} height={12} />
      </span>
      {t(`own.mcp.look.${p.look}`)}
    </span>
  );
}
