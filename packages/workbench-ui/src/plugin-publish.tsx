// 发布 (06 §12.6 第 2 条; design PC-插件市场-发布可见范围): who sees one of the workspace's own plugins in
// the market. A level the caller lacks the key for is shown but cannot be picked; moving takes both keys.
import {
  PLUGIN_VISIBILITIES,
  type CustomPlugin,
  type PluginVisibility,
  type SetVisibilityRequest,
} from '@cloudcraft/core-protocol';
import {
  CloseIcon,
  GlobeIcon,
  LayersIcon,
  LockIcon,
  PlusIcon,
  RocketIcon,
  UserIcon,
  UsersIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useEffect, useState } from 'react';
import type { Person } from './intake-parts.tsx';
import { Drawer } from './onboarding-drawers.tsx';
import { errText } from './onboarding-parts.tsx';
import { KindMark } from './own-plugin-drawers.tsx';
import type { Audience } from './plugin-install.tsx';

export interface PublishCalls {
  one(id: string): Promise<CustomPlugin>;
  setVisibility(id: string, body: SetVisibilityRequest): Promise<CustomPlugin>;
  /** the workspace's active members; empty when the caller may not list them */
  people(): Promise<Person[]>;
}

/** the permission a level takes, as 成员与身份 names it */
const PERM = { self: 'create', people: 'share', workspace: 'publish', public: 'publish_public' };
const ICONS = { self: UserIcon, people: UsersIcon, workspace: LayersIcon, public: GlobeIcon };
export function PublishDrawer(p: {
  id: string;
  calls: PublishCalls;
  audience: Audience | null;
  onDone: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const { calls, id } = p;
  const [own, setOwn] = useState<CustomPlugin | null>(null);
  const [people, setPeople] = useState<Person[] | null>(null);
  const [level, setLevel] = useState<PluginVisibility>('self');
  const [users, setUsers] = useState<string[]>([]);
  const [units, setUnits] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let on = true;
    calls.one(id).then(
      (x) => {
        if (!on) return;
        setOwn(x);
        setLevel(x.visibility);
        setUsers(x.share_user_ids);
        setUnits(x.share_department_ids);
      },
      (e: unknown) => on && setError(errText(e)),
    );
    calls.people().then(
      (xs) => on && setPeople(xs),
      () => on && setPeople([]),
    );
    return () => {
      on = false;
    };
  }, [calls, id]);

  if (!own)
    return (
      <Drawer icon={null} title="" sub="" onClose={p.onClose} footer={null}>
        <div className={error ? 'wb-err' : 'f12 t3'}>{error ?? t('set.loading')}</div>
      </Drawer>
    );

  /** leaving where it is takes that level's key too */
  const stuck = !own.levels[own.visibility];
  const same =
    level === own.visibility &&
    (level !== 'people' ||
      (sameSet(users, own.share_user_ids) && sameSet(units, own.share_department_ids)));
  const flip = (xs: string[], x: string) =>
    xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x];
  const nameOf = (uid: string) => people?.find((x) => x.id === uid)?.name ?? t('pub.someone');
  const unitOf = (did: string) =>
    p.audience?.departments.find((x) => x.id === did)?.name ?? t('pub.someone');

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await calls.setVisibility(own.id, {
        visibility: level,
        ...(level === 'people' ? { user_ids: users, department_ids: units } : {}),
        rev: own.rev,
      });
      p.onDone();
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };

  return (
    <Drawer
      icon={<KindMark kind={own.kind} />}
      title={
        <span className="row g8">
          {t('pub.title', { name: own.name })}
          <span className="cc-tag cc-tag-n mono">{own.version}</span>
        </span>
      }
      sub={t('pub.sub')}
      onClose={p.onClose}
      footer={
        <>
          <span className="f12 t3 grow">{t('pub.logged')}</span>
          <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={p.onClose}>
            {t('own.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-pri"
            disabled={busy || same || stuck}
            onClick={() => void submit()}
          >
            <RocketIcon width={14} height={14} />
            {t('pub.go')}
          </button>
        </>
      }
    >
      <div className="row">
        <span className="f13 w7 grow">{t('pub.who')}</span>
        <span className="f12 t3">{t('pub.who_tip')}</span>
      </div>
      {stuck ? (
        <div className="cc-banner cc-banner-warn f12">
          {t('pub.stuck', { key: t(`pub.level.${own.visibility}`) })}
        </div>
      ) : null}
      <div className="col g10" role="radiogroup" aria-label={t('pub.who')}>
        {PLUGIN_VISIBILITIES.map((v) => {
          const Icon = ICONS[v];
          const allowed = own.levels[v] && !stuck;
          const on = level === v;
          const pick = () => allowed && setLevel(v);
          return (
            <div
              key={v}
              role="radio"
              tabIndex={allowed ? 0 : -1}
              aria-checked={on}
              aria-disabled={!allowed}
              className={`row g10 mk-opt mk-svc pub-opt${on ? ' is-on' : ''}${allowed ? '' : ' is-off'}`}
              onClick={pick}
              onKeyDown={(e) => {
                if (e.key === ' ' || e.key === 'Enter') pick();
              }}
            >
              <span className={`cc-radio${on ? ' is-checked' : ''}`} aria-hidden />
              <span className="mk-svc-ic" aria-hidden>
                <Icon width={15} height={15} />
              </span>
              <span className="col grow" style={{ gap: 3, minWidth: 0 }}>
                <span className="row g8">
                  <span className="f13 w7">{t(`pub.level.${v}`)}</span>
                  {own.levels[v] ? null : (
                    <span className="cc-tag cc-tag-n">
                      <LockIcon width={11} height={11} />
                      {t('pub.needs', { key: t(`org.perm.plugins.${PERM[v]}`) })}
                    </span>
                  )}
                </span>
                <span className="f12 t2" style={{ lineHeight: 1.6 }}>
                  {t(`pub.level.${v}_sub`)}
                </span>
                {v === 'people' && on ? (
                  <span className="row g6 wrap pub-chips" onClick={(e) => e.stopPropagation()}>
                    {users.map((x) => (
                      <Chip key={x} label={nameOf(x)} onOff={() => setUsers(flip(users, x))} />
                    ))}
                    {units.map((x) => (
                      <Chip key={x} label={unitOf(x)} onOff={() => setUnits(flip(units, x))} />
                    ))}
                    <button
                      type="button"
                      className="cc-chip"
                      aria-expanded={adding}
                      onClick={() => setAdding(!adding)}
                    >
                      <PlusIcon width={12} height={12} />
                      {t('pub.add')}
                    </button>
                  </span>
                ) : null}
                {v === 'people' && on && adding ? (
                  <span className="col g8 pub-pick" onClick={(e) => e.stopPropagation()}>
                    <span className="f12 t3">{t('pub.departments')}</span>
                    <span className="row g6 wrap">
                      {p.audience?.departments.length ? (
                        p.audience.departments.map((d) => (
                          <Toggle
                            key={d.id}
                            label={d.name}
                            on={units.includes(d.id)}
                            onClick={() => setUnits(flip(units, d.id))}
                          />
                        ))
                      ) : (
                        <span className="f12 t3">{t('pub.none')}</span>
                      )}
                    </span>
                    <span className="f12 t3">{t('pub.people')}</span>
                    <span className="row g6 wrap">
                      {people?.length ? (
                        people.map((u) => (
                          <Toggle
                            key={u.id}
                            label={u.name}
                            on={users.includes(u.id)}
                            onClick={() => setUsers(flip(users, u.id))}
                          />
                        ))
                      ) : (
                        <span className="f12 t3">{people ? t('pub.none') : t('set.loading')}</span>
                      )}
                    </span>
                  </span>
                ) : null}
              </span>
            </div>
          );
        })}
      </div>
      <div className="f13 w7">{t('pub.version')}</div>
      <div className="row g10 pub-ver">
        <span className="ob-dinp mono pub-ver-v">{own.version}</span>
        <span className="f12 t3">{t('pub.version_tip')}</span>
      </div>
      {error ? <div className="wb-err">{error}</div> : null}
    </Drawer>
  );
}

const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && a.every((x) => b.includes(x));

function Chip(p: { label: string; onOff: () => void }) {
  const t = useT();
  return (
    <span className="cc-chip is-selected">
      {p.label}
      <button
        type="button"
        className="pub-x"
        aria-label={t('pub.remove', { name: p.label })}
        onClick={p.onOff}
      >
        <CloseIcon width={11} height={11} />
      </button>
    </span>
  );
}

function Toggle(p: { label: string; on: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={p.on}
      className={`cc-chip${p.on ? ' is-selected' : ''}`}
      onClick={p.onClick}
    >
      {p.label}
    </button>
  );
}
