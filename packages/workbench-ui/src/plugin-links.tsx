// 「和谁配合」 of a plugin (design PC-插件之间配合-各种状态, docs/10 §7.4): what it needs done or reads,
// which plugin does it, and what to agree to right after it is installed. A plugin only says what it
// needs; whose does it is chosen here.
import type {
  LinkArgs,
  LinkOption,
  LinkPlaces,
  LinkSuggestions,
  ModuleRow,
  PluginBreak,
  PluginLink,
  PluginLinks,
  PluginNeedRow,
  SetPluginLinkRequest,
} from '@cloudcraft/core-protocol';
import { CheckBoldIcon, useT, type Translate } from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errText } from './onboarding-parts.tsx';
import { SmallDialog } from './settings-parts.tsx';
import { Pick, type Choice } from './workflow-panel.tsx';

export interface LinkCalls {
  /** what it needs, who does it, who uses it, and what a waiting upgrade would break */
  links(id: string): Promise<PluginLinks>;
  /** what could do one of its needs */
  linkOptions(id: string, need: string): Promise<LinkOption[]>;
  /** what the AI would choose for each need nobody was chosen for */
  suggestLinks(id: string): Promise<LinkSuggestions['items']>;
  setLink(id: string, need: string, body: SetPluginLinkRequest): Promise<PluginLinks>;
}

const dayOf = (iso: string) => {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

const mayAt = (p: LinkPlaces, project: string | null) =>
  p.everywhere || p.projects.some((x) => x.id === project);

const subOf = (n: PluginNeedRow, l: PluginLink, t: Translate) =>
  [
    l.agreed_by ? t('mk.lk.agreed', { who: l.agreed_by }) : '',
    dayOf(l.agreed_at),
    l.project_name ? t('mk.lk.only', { project: l.project_name }) : '',
    l.state === 'broken' && l.names.length
      ? t('mk.lk.misfit', { names: l.names.join(t('ob.list_sep')) })
      : n.kind === 'data'
        ? n.on_change
          ? t('mk.lk.told')
          : ''
        : l.failures
          ? t('mk.lk.failures', { n: l.failures })
          : t('mk.lk.no_failures'),
  ]
    .filter(Boolean)
    .join(' · ');

export function LinksCard(p: {
  m: ModuleRow;
  calls: LinkCalls;
  follow: (read: () => Promise<unknown>) => () => void;
}) {
  const t = useT();
  const { m, calls, follow } = p;
  const [v, setV] = useState<PluginLinks | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<{ need: PluginNeedRow; link: PluginLink | null } | null>(
    null,
  );
  const id = m.id;
  const here = m.state === 'enabled' || m.state === 'disabled';
  useEffect(() => {
    if (!here) return setV(null);
    return follow(() =>
      calls.links(id).then(
        (x) => {
          setV(x);
          setError(null);
        },
        // not theirs to choose: the card is not for them
        (e: unknown) =>
          (e as { status?: number }).status === 403 ? setV(null) : setError(t('mk.lk.failed')),
      ),
    );
  }, [calls, follow, id, here, t]);
  if (!here || (!v && !error) || (v && !v.needs.length && !v.used_by.length)) return null;
  const cut = (n: PluginNeedRow, l: PluginLink) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    calls
      .setLink(id, n.key, { project_id: l.project_id, to: null })
      .then(setV, (e: unknown) => setError(errText(e)))
      .finally(() => setBusy(false));
  };
  return (
    <div className="card mk-card">
      <div className="row" style={{ marginBottom: 4 }}>
        <span className="mk-sec grow">{t('mk.lk')}</span>
        <span className="f12 t3">{t('mk.lk.sub')}</span>
      </div>
      {v?.needs.map((n) =>
        n.links.length ? (
          n.links.map((l) => (
            <div key={l.id} className="row g12 mk-lk">
              <span className="col grow mk-lk-txt">
                <span className="row g8">
                  <span className="f13 w7 ell">
                    {t('mk.lk.to', {
                      name: m.name,
                      what: n.what,
                      plugin: l.module_name,
                      target: l.target_title,
                    })}
                  </span>
                  {l.state === 'ok' ? null : (
                    <span className={`cc-tag cc-tag-${l.state === 'broken' ? 'o' : 'n'}`}>
                      {t(`mk.lk.${l.state}`)}
                    </span>
                  )}
                </span>
                <span className="f12 t2">{subOf(n, l, t)}</span>
              </span>
              <span className="row g8">
                <button
                  type="button"
                  className="cc-btn cc-btn-sm cc-btn-sec"
                  onClick={() => setAsking({ need: n, link: l })}
                >
                  {t('mk.lk.change')}
                </button>
                {mayAt(v.places, l.project_id) ? (
                  <button
                    type="button"
                    className="cc-btn cc-btn-sm cc-btn-sec"
                    disabled={busy}
                    onClick={() => cut(n, l)}
                  >
                    {t('mk.lk.cut')}
                  </button>
                ) : null}
              </span>
            </div>
          ))
        ) : (
          <div key={n.key} className="row g12 mk-lk">
            <span className="col grow mk-lk-txt">
              <span className="row g8">
                <span className="f13 w7 ell">
                  {t('mk.lk.need', { name: m.name, what: n.what })}
                </span>
                <span className="cc-tag cc-tag-o">{t('mk.lk.unset')}</span>
              </span>
              <span className="f12 t2">
                {t(n.kind === 'data' ? 'mk.lk.none_data' : 'mk.lk.none')}
              </span>
            </span>
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-pri"
              onClick={() => setAsking({ need: n, link: null })}
            >
              {t('mk.lk.pick')}
            </button>
          </div>
        ),
      )}
      {v?.used_by.length ? (
        <div className="f12 t3 mk-lk-by">
          {t('mk.lk.used_by', {
            list: v.used_by.map((u) => `${u.module_name} · ${u.what}`).join(t('ob.list_sep')),
          })}
        </div>
      ) : null}
      {error ? <div className="wb-err">{error}</div> : null}
      {asking && v ? (
        <LinkDialog
          id={id}
          places={v.places}
          calls={calls}
          {...asking}
          onClose={() => setAsking(null)}
          onDone={(x) => {
            setV(x);
            setAsking(null);
          }}
        />
      ) : null}
    </div>
  );
}

const optionKey = (o: { module_id: string; target: string }) => `${o.module_id}|${o.target}`;
/** what one input is given, as the key of a choice: left empty, handed over, one of its values, typed */
const SKIP = 'skip';
const FIXED = 'fixed';
type Input = LinkOption['inputs'][number];

const valuesOf = (i: Input, t: Translate): { value: string | boolean; label: string }[] =>
  i.type === 'boolean'
    ? [
        { value: true, label: t('mk.lk.yes') },
        { value: false, label: t('mk.lk.no') },
      ]
    : i.type === 'string'
      ? i.choices.map((c) => ({ value: c, label: c }))
      : [];

function LinkDialog(p: {
  id: string;
  /** where the caller may choose */
  places: LinkPlaces;
  need: PluginNeedRow;
  link: PluginLink | null;
  calls: LinkCalls;
  onClose: () => void;
  onDone: (v: PluginLinks) => void;
}) {
  const t = useT();
  const { calls, need, link, id, places } = p;
  const [options, setOptions] = useState<LinkOption[] | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [args, setArgs] = useState<LinkArgs>({});
  const [project, setProject] = useState<string | null>(() => {
    const at = link?.project_id ?? null;
    return mayAt(places, at) ? at : (places.projects[0]?.id ?? null);
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    calls.linkOptions(id, need.key).then(
      (all) => {
        if (!on) return;
        setOptions(all);
        const now = link && all.find((o) => optionKey(o) === optionKey(link));
        const first = now ?? all[0];
        setPicked(first ? optionKey(first) : null);
        setArgs(now ? link.args : (first?.args ?? {}));
      },
      (e: unknown) => on && setError(errText(e)),
    );
    return () => {
      on = false;
    };
  }, [calls, id, need, link]);
  const option = options?.find((o) => optionKey(o) === picked);
  const set = (key: string, k: string | null, i: Input) => {
    const next = { ...args };
    if (!k || k === SKIP) delete next[key];
    else if (k.startsWith('from:')) next[key] = { from: k.slice(5) };
    else if (k.startsWith('is:')) next[key] = { value: valuesOf(i, t)[Number(k.slice(3))]!.value };
    else next[key] = { value: '' };
    setArgs(next);
  };
  const keyOf = (i: Input) => {
    const a = args[i.key];
    if (!a) return SKIP;
    if ('from' in a) return `from:${a.from}`;
    const at = valuesOf(i, t).findIndex((x) => x.value === a.value);
    return at < 0 ? FIXED : `is:${at}`;
  };
  const choicesOf = (i: Input): Choice[] => {
    const values = valuesOf(i, t);
    return [
      { key: SKIP, label: t('mk.lk.skip') },
      ...need.gives.map((g) => ({ key: `from:${g.key}`, label: g.means })),
      ...values.map((x, n) => ({ key: `is:${n}`, label: x.label })),
      ...(i.type === 'other' || values.length ? [] : [{ key: FIXED, label: t('mk.lk.fixed') }]),
    ];
  };
  const empty = (i: Input) => {
    const a = args[i.key];
    return a && 'value' in a && a.value === '';
  };
  const ready = !!option && option.inputs.every((i) => !empty(i) && (!i.required || !!args[i.key]));
  const save = () => {
    if (!option || busy) return;
    setBusy(true);
    setError(null);
    calls
      .setLink(id, need.key, {
        project_id: project,
        to: { module_id: option.module_id, target: option.target, args },
      })
      .then(p.onDone, (e: unknown) => {
        setError(errText(e));
        setBusy(false);
      });
  };
  return (
    <SmallDialog
      title={t('mk.lk.ask', { what: need.what })}
      body={
        options && !options.length ? (
          <div className="f13 t2 mk-dlg-body">{t('mk.lk.no_option')}</div>
        ) : (
          <div className="col g10 mk-dlg-body">
            <div className="mk-map f13">
              <span className="t2">{t('mk.lk.who')}</span>
              <Pick
                value={picked}
                menuMax={260}
                choices={(options ?? []).map((o) => ({
                  key: optionKey(o),
                  label: `${o.module_name} · ${o.target_title}`,
                }))}
                onChange={(k) => {
                  setPicked(k);
                  setArgs(
                    link && k === optionKey(link)
                      ? link.args
                      : (options?.find((o) => optionKey(o) === k)?.args ?? {}),
                  );
                }}
              />
              <span className="t2">{t('mk.lk.where')}</span>
              <Pick
                value={project}
                menuMax={260}
                choices={[
                  ...(places.everywhere ? [{ key: null, label: t('mk.lk.everywhere') }] : []),
                  ...places.projects.map((x) => ({ key: x.id, label: x.name })),
                ]}
                onChange={setProject}
              />
            </div>
            {option?.about ? <span className="f12 t3">{option.about}</span> : null}
            {option?.inputs.length ? (
              <>
                <span className="f13 w7">{t('mk.lk.map')}</span>
                <div className="mk-map f13">
                  {option.inputs.map((i) => {
                    const a = args[i.key];
                    return [
                      <span key={`${i.key}/name`}>
                        {i.title}
                        {i.required ? ' *' : ''}
                      </span>,
                      <span key={i.key} className="col g6">
                        <Pick
                          value={keyOf(i)}
                          menuMax={260}
                          choices={choicesOf(i)}
                          onChange={(k) => set(i.key, k, i)}
                        />
                        {a && 'value' in a && keyOf(i) === FIXED ? (
                          <input
                            className="wb-input wb-acct-input"
                            aria-label={i.title}
                            type={i.type === 'number' ? 'number' : 'text'}
                            placeholder={t('mk.lk.fixed_ph')}
                            maxLength={500}
                            value={String(a.value)}
                            onChange={(e) => {
                              const s = e.target.value;
                              const value = i.type === 'number' && s !== '' ? Number(s) : s;
                              setArgs({ ...args, [i.key]: { value } });
                            }}
                          />
                        ) : null}
                      </span>,
                    ];
                  })}
                </div>
              </>
            ) : null}
            {need.kind === 'action' ? <span className="f12 t3">{t('mk.lk.perm_note')}</span> : null}
          </div>
        )
      }
      action={t('mk.lk.agree')}
      cancel={t('mk.cancel')}
      busy={busy}
      disabled={!ready}
      error={error}
      onClose={p.onClose}
      onSubmit={save}
    />
  );
}

/**
 * Right after a plugin is installed: what it needs from others, filled in by the AI, agreed to once.
 * Nothing shows when it needs nobody.
 */
export function NewLinks(p: { m: ModuleRow; calls: LinkCalls; onClose: () => void }) {
  const t = useT();
  const { m, calls } = p;
  const [needs, setNeeds] = useState<PluginNeedRow[] | null>(null);
  const [found, setFound] = useState<LinkSuggestions['items'] | null>(null);
  const [on, setOn] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = useRef(p.onClose);
  close.current = p.onClose;
  const id = m.id;
  const read = useCallback(async () => {
    const open = (await calls.links(id)).needs.filter((n) => !n.links.length);
    if (!open.length) return close.current();
    setNeeds(open);
    const items = await calls.suggestLinks(id);
    setFound(items);
    setOn(new Set(items.filter((x) => x.option).map((x) => x.need)));
  }, [calls, id]);
  useEffect(() => {
    read().catch((e: unknown) => {
      setError(errText(e));
      setFound([]);
    });
  }, [read]);
  if (!needs) return null;
  const line = (n: PluginNeedRow) => {
    const x = found?.find((f) => f.need === n.key);
    const o = x?.option;
    const title = o ? `${n.what} → ${o.module_name} · ${o.target_title}` : n.what;
    const pairs = o
      ? Object.entries(o.args).map(([k, a]) =>
          t('mk.lk.pair', {
            to: o.inputs.find((i) => i.key === k)?.title ?? k,
            from:
              'from' in a
                ? (n.gives.find((g) => g.key === a.from)?.means ?? a.from)
                : String(a.value),
          }),
        )
      : [];
    const sub = o
      ? n.kind === 'data'
        ? [t('mk.lk.sees'), n.on_change ? t('mk.lk.told') : ''].filter(Boolean).join(' · ')
        : pairs.join(t('rv.log.sep'))
      : x?.choices
        ? t('mk.lk.unsure', { n: x.choices })
        : x
          ? t('mk.lk.nobody')
          : '';
    return { o, title, sub };
  };
  const agree = async () => {
    setBusy(true);
    setError(null);
    try {
      for (const n of on) {
        const o = found!.find((f) => f.need === n)!.option!;
        await calls.setLink(id, n, {
          project_id: null,
          to: { module_id: o.module_id, target: o.target, args: o.args },
        });
        // agreed already: a second try after one that failed does only what is left
        setOn((s) => new Set([...s].filter((k) => k !== n)));
      }
      p.onClose();
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <SmallDialog
      title={t('mk.lk.new', { name: m.name })}
      body={
        <div className="col mk-dlg-body">
          <span className="f12 t2" style={{ marginBottom: 6 }}>
            {t(found ? 'mk.lk.new_sub' : 'mk.lk.new_reading')}
          </span>
          {needs.map((n) => {
            const { o, title, sub } = line(n);
            const ticked = on.has(n.key);
            return (
              <div key={n.key} className="row g12 mk-lk">
                <span className="col grow mk-lk-txt">
                  <span className="row g8">
                    <span className="f13 w7 ell">{title}</span>
                    {found ? (
                      <span className={`cc-tag cc-tag-${o ? 'b' : 'o'}`}>
                        {t(o ? 'mk.lk.ai' : 'mk.lk.unset')}
                      </span>
                    ) : null}
                  </span>
                  {sub ? <span className="f12 t2">{sub}</span> : null}
                </span>
                {o ? (
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={ticked}
                    aria-label={title}
                    className={`cc-checkbox${ticked ? ' is-checked' : ''}`}
                    onClick={() => {
                      const next = new Set(on);
                      if (!next.delete(n.key)) next.add(n.key);
                      setOn(next);
                    }}
                  >
                    {ticked ? <CheckBoldIcon width={11} height={11} /> : null}
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      }
      action={t('mk.lk.agree_n', { n: on.size })}
      cancel={t('mk.lk.later')}
      busy={busy}
      disabled={!on.size}
      error={error}
      onClose={p.onClose}
      onSubmit={() => void agree()}
    />
  );
}

/** What the version on offer would disconnect; null while it is read. */
export function useBreaks(calls: LinkCalls, id: string) {
  const [breaks, setBreaks] = useState<PluginBreak[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    calls.links(id).then(
      (x) => on && setBreaks(x.breaks),
      (e: unknown) => on && setError(errText(e)),
    );
    return () => {
      on = false;
    };
  }, [calls, id]);
  return { breaks, error };
}

export function Breaks(p: { breaks: PluginBreak[] | null; old: string }) {
  const t = useT();
  if (!p.breaks) return <div className="f12 t3">{t('mk.rv.reading')}</div>;
  if (!p.breaks.length) return null;
  return (
    <div className="cc-banner cc-banner-warn col g6 mk-waits">
      <span className="f12 w6">{t('mk.rv.breaks', { n: p.breaks.length })}</span>
      {p.breaks.map((b) => (
        <span key={b.link_id} className="f12">
          {t(b.names.length ? 'mk.rv.breaks_args' : 'mk.rv.breaks_gone', {
            plugin: b.module_name,
            what: b.what,
            names: b.names.join(t('ob.list_sep')),
          })}
          {b.project_name ? ` · ${t('mk.lk.only', { project: b.project_name })}` : ''}
        </span>
      ))}
      <span className="f12 t2">{t('mk.rv.breaks_sub', { old: p.old })}</span>
    </div>
  );
}
