// 设置 → 我的账号 → 登录钥匙（docs/10 §9.3、§6.7；图 PC-设置-我的账号-登录钥匙）：让本人的程序、本人在用的别的 AI、
// 外面的人经 SDK 找 AI 同事说话。能做的事从操作清单来；钥匙原文只在新建完那一次给看。
import {
  ACCESS_KEY_PER_DAY,
  ACCESS_KEY_PER_MINUTE,
  ACCESS_KEY_USES,
  type AccessKey,
  type AccessKeyChoice,
  type AccessKeyList,
  type AccessKeyUse,
  type CreateAccessKeyRequest,
  type CreatedAccessKey,
} from '@cloudcraft/core-protocol';
import {
  BotIcon,
  Card,
  CheckBoldIcon,
  CloseIcon,
  CopyIcon,
  GlobeIcon,
  HelpIcon,
  KeyIcon,
  PlusIcon,
  ScrollArea,
  UserIcon,
  WarnIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { DidDialog, type DidCalls } from './did-list.tsx';
import { ago } from './intake-parts.tsx';
import { errText } from './onboarding-parts.tsx';
import { Pick, SmallDialog } from './settings-parts.tsx';

export interface AccessKeyCalls extends DidCalls {
  accessKeys(): Promise<AccessKeyList>;
  createAccessKey(body: CreateAccessKeyRequest): Promise<CreatedAccessKey>;
  endAccessKey(id: string): Promise<unknown>;
}

const DAYS = ['30', '90', '180', '365'] as const;
const ICON = { me: UserIcon, my_ai: BotIcon, others: GlobeIcon };

function UseMark(p: { use: AccessKeyUse; size?: 'sm' }) {
  const Icon = ICON[p.use];
  return (
    <span className={`st-ic st-key-ic is-${p.use}${p.size ? ' is-sm' : ''}`}>
      <Icon width={14} height={14} />
    </span>
  );
}

/** 能做什么，一句话 */
function canOf(t: Translate, k: AccessKey, choices: AccessKeyChoice[]) {
  const names = (ids: string[]) =>
    ids.map((id) => choices.find((c) => c.id === id)?.title ?? id).join(t('ik.sep'));
  const what = k.allowed ? t('ac.key.can.only', { things: names(k.allowed) }) : t('ac.key.can.all');
  if (k.use === 'my_ai')
    return [
      what,
      k.no_ask.length
        ? t('ac.key.can.asks_but', { things: names(k.no_ask) })
        : t('ac.key.can.asks'),
    ];
  return k.can_confirm ? [what, t('ac.key.can.confirms')] : [what];
}

export function AccessKeysCard(p: { calls: AccessKeyCalls; space: string }) {
  const t = useT();
  const { calls } = p;
  const [list, setList] = useState<AccessKeyList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [made, setMade] = useState<CreatedAccessKey | null>(null);
  const [ending, setEnding] = useState<AccessKey | null>(null);
  const [seeing, setSeeing] = useState<AccessKey | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    () => calls.accessKeys().then(setList, (e) => setError(errText(e))),
    [calls],
  );
  useEffect(() => void load(), [load]);

  const end = (k: AccessKey) => {
    setBusy(true);
    setError(null);
    calls
      .endAccessKey(k.id)
      .then(
        () => {
          setEnding(null);
          return load();
        },
        (e) => setError(errText(e)),
      )
      .finally(() => setBusy(false));
  };

  const row = (k: AccessKey) => {
    const off = k.state !== 'active';
    const day = new Date(k.expires_at);
    return (
      <div key={k.id} className="row g10 st-key">
        <span className={off ? 'st-key-off' : undefined}>
          <UseMark use={k.use} />
        </span>
        <div className={`col grow st-key-txt${off ? ' st-key-off' : ''}`}>
          <div className="row g6">
            <span className="f13 w7 ell">{k.name}</span>
            <span className="cc-tag cc-tag-n cn-tag">{t(`ac.key.use.${k.use}`)}</span>
            <span className="mono f12 t3">…{k.tail}</span>
          </div>
          <span className="f12 t3 ell">
            {[
              ...canOf(t, k, list?.choices ?? []),
              k.last_used_at
                ? t('ac.key.used', { ago: ago(t, k.last_used_at) })
                : t('ac.key.unused'),
              t('ac.key.until', {
                day: `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`,
              }),
            ].join(' · ')}
          </span>
        </div>
        {off ? (
          <span className="f12 t3 st-key-state">
            {t(`ac.key.state.${k.state}`, { n: list?.idle_days ?? 0 })}
          </span>
        ) : null}
        <button
          type="button"
          className="cc-btn cc-btn-xs cc-btn-ghost"
          onClick={() => setSeeing(k)}
        >
          {t('did.title')}
        </button>
        {off ? (
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-ghost"
            disabled={busy}
            onClick={() => end(k)}
          >
            {t('ac.key.remove')}
          </button>
        ) : (
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-ghost st-key-end"
            onClick={() => {
              setError(null);
              setEnding(k);
            }}
          >
            {t('ac.key.end')}
          </button>
        )}
      </div>
    );
  };

  return (
    <>
      <Card style={{ padding: '10px 14px 6px' }}>
        <div className="row g8">
          <span className="wb-sec grow" style={{ fontSize: 14 }}>
            {t('ac.key')}
          </span>
          <span className="f12 t3">{t('ac.key.note')}</span>
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-pri"
            disabled={!list}
            onClick={() => setOpen(true)}
          >
            <PlusIcon width={12} height={12} />
            {t('ac.key.new')}
          </button>
        </div>
        {error && !ending ? <div className="ob-err">{error}</div> : null}
        <div className="st-key-list">
          {list?.items.map(row)}
          {list && !list.items.length ? (
            <div className="f13 t3 st-key">{t('ac.key.none')}</div>
          ) : null}
        </div>
        <div className="row g6 f12 t3 st-key-foot">
          <HelpIcon width={12} height={12} />
          <span>{t('ac.key.foot')}</span>
        </div>
      </Card>
      {open && list ? (
        <NewKey
          list={list}
          space={p.space}
          create={calls.createAccessKey}
          onClose={() => setOpen(false)}
          onMade={(k) => {
            setOpen(false);
            setMade(k);
            void load();
          }}
        />
      ) : null}
      {seeing ? (
        <DidDialog
          title={t('did.key', { name: seeing.name })}
          of={{ key_id: seeing.id }}
          calls={calls}
          onClose={() => setSeeing(null)}
        />
      ) : null}
      {made ? <ShownOnce made={made} onClose={() => setMade(null)} /> : null}
      {ending ? (
        <SmallDialog
          title={t('ac.key.end.title', { name: ending.name })}
          body={<div className="f13 t2 st-key-lead">{t('ac.key.end.d')}</div>}
          action={t('ac.key.end')}
          cancel={t('ob.cancel')}
          danger
          busy={busy}
          error={error}
          onClose={() => setEnding(null)}
          onSubmit={() => end(ending)}
        />
      ) : null}
    </>
  );
}

function Tick(p: { on: boolean; label: string; sub?: string; onChange: (on: boolean) => void }) {
  return (
    <label className="row g8 f13 st-key-tick">
      <button
        type="button"
        role="checkbox"
        aria-checked={p.on}
        aria-label={p.label}
        className={`cc-checkbox${p.on ? ' is-checked' : ''}`}
        onClick={() => p.onChange(!p.on)}
      >
        {p.on ? <CheckBoldIcon width={11} height={11} /> : null}
      </button>
      <span className="st-key-tick-t">{p.label}</span>
      {p.sub ? <span className="f12 t3 ell">{p.sub}</span> : null}
    </label>
  );
}

function Rule(p: { title: string; sub: string; children?: ReactNode }) {
  return (
    <div className="row g12 st-key-rule">
      <div className="col grow st-key-rule-t">
        <span className="f13 w6">{p.title}</span>
        <span className="f12 t3">{p.sub}</span>
      </div>
      {p.children}
    </div>
  );
}

const whole = (s: string, max: number) => {
  const n = Number(s);
  return Number.isInteger(n) && n >= 1 && n <= max ? n : null;
};

/** 三种用途各有各的规则（10 §6.7）；换一种就把前一种勾的放掉 */
function NewKey(p: {
  list: AccessKeyList;
  space: string;
  create: (body: CreateAccessKeyRequest) => Promise<CreatedAccessKey>;
  onClose: () => void;
  onMade: (k: CreatedAccessKey) => void;
}) {
  const t = useT();
  const { choices } = p.list;
  const [name, setName] = useState('');
  const [use, setUse] = useState<AccessKeyUse>('me');
  const [limited, setLimited] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [noAsk, setNoAsk] = useState<string[]>([]);
  const [memory, setMemory] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [days, setDays] = useState<(typeof DAYS)[number]>('90');
  const [minute, setMinute] = useState(String(ACCESS_KEY_PER_MINUTE.default));
  const [day, setDay] = useState(String(ACCESS_KEY_PER_DAY.default));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !busy && p.onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [busy, p.onClose]);

  const others = use === 'others';
  const narrow = others || limited;
  const things = choices.filter((c) => others || !c.reads);
  const quiet = choices.filter(
    (c) => !c.reads && !c.confirms && (!narrow || picked.includes(c.id)),
  );
  const toggle = (set: typeof setPicked) => (id: string, on: boolean) =>
    set((xs) => (on ? [...xs, id] : xs.filter((x) => x !== id)));
  const choose = (u: AccessKeyUse) => {
    setUse(u);
    setLimited(false);
    // 给别人用的默认只有清单里的第一件：提一个问题
    setPicked(u === 'others' ? choices.slice(0, 1).map((c) => c.id) : []);
    setNoAsk([]);
    setMemory(false);
    setConfirm(false);
  };
  const perMinute = whole(minute, ACCESS_KEY_PER_MINUTE.max);
  const perDay = whole(day, ACCESS_KEY_PER_DAY.max);
  const ready = !!name.trim() && !!perMinute && !!perDay && (!narrow || picked.length > 0);

  const submit = () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    p.create({
      name: name.trim(),
      use,
      allowed: narrow ? picked : null,
      ...(use === 'my_ai'
        ? { no_ask: quiet.filter((c) => noAsk.includes(c.id)).map((c) => c.id), use_memory: memory }
        : {}),
      ...(use === 'me' ? { can_confirm: confirm } : {}),
      expires_in_days: Number(days),
      per_minute: perMinute,
      per_day: perDay,
    })
      .then(p.onMade, (e) => setError(errText(e)))
      .finally(() => setBusy(false));
  };
  const flip = (on: boolean, set: (v: boolean) => void, label: string) => (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={`cc-switch${on ? ' on' : ''}`}
      onClick={() => set(!on)}
    />
  );
  const ticks = (
    <div className={`st-key-ticks${others ? '' : ' is-row'}`}>
      {things.map((c) => (
        <Tick
          key={c.id}
          on={picked.includes(c.id)}
          label={c.title}
          sub={
            others && c.reads
              ? t('ac.key.thing.reads.d')
              : others && c.confirms
                ? t('ac.key.thing.confirms.d')
                : undefined
          }
          onChange={(on) => toggle(setPicked)(c.id, on)}
        />
      ))}
    </div>
  );
  const count = (v: string, set: (v: string) => void, max: number, label: string, cls: string) => (
    <span className={`cc-input cc-input-sm ${cls}`} aria-invalid={!whole(v, max)}>
      <input
        inputMode="numeric"
        value={v}
        aria-label={label}
        onChange={(e) => set(e.target.value)}
      />
    </span>
  );

  return (
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <div
        className="cc-dialog st-key-dlg"
        role="dialog"
        aria-modal="true"
        aria-label={t('ac.key.dlg')}
      >
        <div className="row g10">
          <span className="st-ic st-key-ic is-key">
            <KeyIcon width={16} height={16} />
          </span>
          <div className="col grow" style={{ minWidth: 0 }}>
            <span className="f18 w7">{t('ac.key.dlg')}</span>
            <span className="f12 t3">{t('ac.key.dlg.sub', { space: p.space })}</span>
          </div>
          <button type="button" className="cc-close" aria-label={t('ob.close')} onClick={p.onClose}>
            <CloseIcon />
          </button>
        </div>
        <ScrollArea className="st-key-body">
          <label className="col st-key-f">
            <span className="f12 t2 w6">{t('ac.key.name')}</span>
            <span className="cc-input">
              <input
                autoFocus
                value={name}
                maxLength={40}
                placeholder={t('ac.key.name.ph')}
                onChange={(e) => setName(e.target.value)}
              />
            </span>
          </label>
          <div className="col st-key-f">
            <span className="f12 t2 w6">{t('ac.key.for')}</span>
            <div className="row g8 st-key-uses" role="radiogroup" aria-label={t('ac.key.for')}>
              {ACCESS_KEY_USES.map((u) => (
                <button
                  key={u}
                  type="button"
                  role="radio"
                  aria-checked={use === u}
                  className={`col g6 st-key-use${use === u ? ' is-on' : ''}`}
                  onClick={() => choose(u)}
                >
                  <span className="row g8">
                    <UseMark use={u} size="sm" />
                    <span className="f13 w7">{t(`ac.key.use.${u}`)}</span>
                  </span>
                  <span className="f12 t3">{t(`ac.key.use.${u}.eg`)}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="row g6 f12 t2 st-key-say">
            <HelpIcon width={12} height={12} />
            <span>{t(`ac.key.use.${use}.d`)}</span>
          </div>
          <div className="st-key-rules">
            {others ? (
              <div className="st-key-rule">
                <span className="f13 w6">{t('ac.key.scope.things')}</span>
                {ticks}
              </div>
            ) : (
              <>
                <Rule title={t('ac.key.scope')} sub={t('ac.key.scope.d')}>
                  <div className="cc-seg cc-seg-xs">
                    {[false, true].map((only) => (
                      <button
                        key={String(only)}
                        type="button"
                        aria-pressed={limited === only}
                        className={limited === only ? 'on' : undefined}
                        onClick={() => setLimited(only)}
                      >
                        {t(only ? 'ac.key.scope.only' : 'ac.key.scope.all')}
                      </button>
                    ))}
                  </div>
                </Rule>
                {limited ? ticks : null}
              </>
            )}
            {use === 'my_ai' ? (
              <>
                {quiet.length ? (
                  <div className="st-key-rule">
                    <div className="col st-key-rule-t">
                      <span className="f13 w6">{t('ac.key.no_ask')}</span>
                      <span className="f12 t3">{t('ac.key.no_ask.d')}</span>
                    </div>
                    <div className="st-key-ticks is-row">
                      {quiet.map((c) => (
                        <Tick
                          key={c.id}
                          on={noAsk.includes(c.id)}
                          label={c.title}
                          onChange={(on) => toggle(setNoAsk)(c.id, on)}
                        />
                      ))}
                    </div>
                  </div>
                ) : null}
                <Rule title={t('ac.key.memory')} sub={t('ac.key.memory.d')}>
                  {flip(memory, setMemory, t('ac.key.memory'))}
                </Rule>
              </>
            ) : null}
            {use === 'me' ? (
              <Rule title={t('ac.key.confirm')} sub={t('ac.key.confirm.d')}>
                {flip(confirm, setConfirm, t('ac.key.confirm'))}
              </Rule>
            ) : null}
            <Rule title={t('ac.key.expires')} sub={t('ac.key.expires.d', { n: p.list.idle_days })}>
              <Pick
                value={days}
                options={DAYS.map((d) => [d, t('ac.key.expires.in', { n: d })] as const)}
                className="cc-select-sm"
                label={t('ac.key.expires')}
                style={{ width: 120, flex: 'none' }}
                onChange={setDays}
              />
            </Rule>
            <Rule title={t('ac.key.limit')} sub={t('ac.key.limit.d')}>
              <div className="row g6 f12 t2 st-key-limit">
                {t('ac.key.limit.minute')}
                {count(minute, setMinute, ACCESS_KEY_PER_MINUTE.max, t('ac.key.limit.minute'), '')}
                {t('ac.key.limit.day')}
                {count(day, setDay, ACCESS_KEY_PER_DAY.max, t('ac.key.limit.day'), 'is-wide')}
                {t('ac.key.limit.end')}
              </div>
            </Rule>
          </div>
        </ScrollArea>
        {error ? (
          <div className="ob-err" role="alert">
            {error}
          </div>
        ) : null}
        <div className="row g10 st-key-ft">
          <span className="grow" />
          <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={p.onClose}>
            {t('ob.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-pri"
            disabled={!ready || busy}
            onClick={submit}
          >
            {t('ac.key.create')}
          </button>
        </div>
      </div>
    </>
  );
}

/** 只显示这一次；点旁边不关，免得没存就没了 */
function ShownOnce(p: { made: CreatedAccessKey; onClose: () => void }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const { key, item } = p.made;
  return (
    <>
      <div className="cc-scrim" />
      <div
        className="cc-dialog st-key-dlg is-once"
        role="dialog"
        aria-modal="true"
        aria-label={t('ac.key.once', { name: item.name })}
      >
        <div className="row g10">
          <span className="st-ic st-key-ic is-key">
            <KeyIcon width={16} height={16} />
          </span>
          <div className="col grow" style={{ minWidth: 0 }}>
            <span className="f18 w7 ell">{t('ac.key.once', { name: item.name })}</span>
            <span className="f12 t3">{t('ac.key.once.d')}</span>
          </div>
        </div>
        <div className="row g8 st-key-once">
          <span className="cc-input grow">
            <input
              className="mono f13"
              readOnly
              value={key}
              aria-label={t('ac.key.once.label')}
              onFocus={(e) => e.target.select()}
            />
          </span>
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-pri"
            onClick={() =>
              void navigator.clipboard.writeText(key).then(
                () => setCopied(true),
                () => undefined,
              )
            }
          >
            <CopyIcon width={13} height={13} />
            {t(copied ? 'ac.key.once.copied' : 'ac.key.once.copy')}
          </button>
        </div>
        <div className="row g8 f13 st-key-warn">
          <WarnIcon width={14} height={14} />
          <span>{t('ac.key.once.warn')}</span>
        </div>
        <div className="row g10 st-key-ft">
          <span className="grow" />
          <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={p.onClose}>
            {t('ac.key.once.close')}
          </button>
        </div>
      </div>
    </>
  );
}
