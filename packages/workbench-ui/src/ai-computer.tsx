// AI 同事 · 我的电脑和看画面（docs/06 §16.8，AC5-4；定稿图 PC-AI同事-我的电脑、PC-AI同事-看画面-你在操作 / -AI在操作）。
// 右栏一张「我的电脑」卡：服务器上的电脑休眠、唤醒、排队、开着，或者用的是成员登记过的本机。画面窗盖在主对话上：
// 一直取新的一帧；接手后键盘鼠标给你，AI 的电脑工具停在当前一步，接手要一直续着，交还时可以跟 AI 说一句（照常发消息）。
import type { AiItem, ComputerSummary, ComputerView, ViewInput } from '@cloudcraft/core-protocol';
import {
  CloseIcon,
  CopyIcon,
  EyeIcon,
  ExpandIcon,
  GlobeIcon,
  HelpIcon,
  LoaderIcon,
  MonitorIcon,
  SparkleIcon,
  UserIcon,
  WarnIcon,
  CheckIcon,
  Pill,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import type { AiCalls } from './ai-data.ts';
import { tOr } from './ai-cards.tsx';
import { hm } from './intake-parts.tsx';
import { shortTime } from './ticket-map.ts';

/** 接手隔多久续一次（服务端 60 秒不续就自动交还） */
const RENEW_MS = 25_000;
/** 卡片隔多久重读一次电脑的状态 */
const LIST_MS = 10_000;

/** 我的电脑：登记过的本机优先，其余取最近用过的那台服务器电脑 */
export function useMyComputer(calls: AiCalls): ComputerSummary | null {
  const [pc, setPc] = useState<ComputerSummary | null>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      calls.computers().then(
        (r) => {
          if (!live) return;
          const device = r.items.find((x) => x.kind === 'device');
          const server = [...r.items]
            .filter((x) => x.kind !== 'device')
            .sort((a, b) => (b.last_active_at ?? '').localeCompare(a.last_active_at ?? ''))[0];
          setPc(device ?? server ?? null);
        },
        () => {},
      );
    void load();
    const timer = setInterval(() => void load(), LIST_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [calls]);
  return pc;
}

type Look = {
  tone: 'gray' | 'teal' | 'queue' | 'green';
  title: string;
  sub: string;
  spin?: boolean;
};

function lookOf(pc: ComputerSummary, aiUsing: boolean, t: Translate): Look {
  if (pc.kind === 'device') {
    const on = pc.state === 'online';
    return {
      tone: on ? 'green' : 'gray',
      title: t(on ? 'aic.pc.local_on' : 'aic.pc.local_off'),
      sub: on
        ? t(pc.isolation === 'host' ? 'aic.pc.local_host' : 'aic.pc.local_sandbox')
        : t('aic.pc.local_off_sub'),
    };
  }
  if (pc.state === 'online')
    return {
      tone: 'teal',
      title: t(aiUsing ? 'aic.pc.on_ai' : 'aic.pc.on'),
      sub: t('aic.pc.on_sub'),
    };
  if (pc.state === 'starting')
    return { tone: 'teal', title: t('aic.pc.waking'), sub: t('aic.pc.waking_sub'), spin: true };
  if (pc.state === 'queued')
    return { tone: 'queue', title: t('aic.pc.queued'), sub: t('aic.pc.queued_sub') };
  return { tone: 'gray', title: t('aic.pc.asleep'), sub: t('aic.pc.asleep_sub') };
}

/** 右栏「我的电脑」 */
export function MyComputerCard(p: {
  pc: ComputerSummary;
  /** 这个话题正在跑一个回合（AI 可能在用电脑） */
  aiUsing: boolean;
  onView: (takeOver: boolean) => void;
}) {
  const t = useT();
  const x = lookOf(p.pc, p.aiUsing, t);
  const on = p.pc.state === 'online';
  const device = p.pc.kind === 'device';
  return (
    <div className="card aic-mini">
      <div className="wb-mini">{t('aic.pc.title')}</div>
      <div className="row g10">
        <span className={`ic-box aic-pc-ic is-${x.tone}`}>
          {x.spin ? (
            <LoaderIcon width={16} height={16} strokeWidth={2.4} />
          ) : (
            <MonitorIcon width={16} height={16} />
          )}
        </span>
        <span className="col grow aic-row-txt">
          <span className="f13 w6">{x.title}</span>
          <span className="f12 t3">{x.sub}</span>
        </span>
      </div>
      {device ? (
        <div className="wb-kv aic-pc-kv">
          <span className="t2">{t('aic.pc.browser')}</span>
          <span className="f12 t3">{t('aic.pc.browser_own')}</span>
        </div>
      ) : p.pc.last_active_at ? (
        <div className="wb-kv aic-pc-kv">
          <span className="t2">{t('aic.pc.last_used')}</span>
          <span className="f12 t3">{shortTime(p.pc.last_active_at, t)}</span>
        </div>
      ) : null}
      {p.pc.state === 'queued' ? (
        <div className="f12 t3 aic-pc-foot">{t('aic.pc.queued_foot')}</div>
      ) : on ? (
        <div className="row g8 aic-pc-btns">
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-sec"
            onClick={() => p.onView(false)}
          >
            <EyeIcon width={13} height={13} />
            {t('aic.pc.view')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-sec"
            onClick={() => p.onView(true)}
          >
            <UserIcon width={13} height={13} />
            {t('aic.pc.take')}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** 一步的样子：做完 / 在做 / 停在这里 / 没成功 */
function Step(p: { label: string; state: 'ok' | 'run' | 'ask' | 'failed' }) {
  return (
    <span className={`row g6 f12 w6 aic-step is-${p.state}`}>
      <span className="aic-step-ck">
        {p.state === 'ok' ? (
          <CheckIcon width={10} height={10} strokeWidth={3} />
        ) : p.state === 'run' ? (
          <LoaderIcon width={11} height={11} strokeWidth={2.6} />
        ) : p.state === 'ask' ? (
          <HelpIcon width={11} height={11} strokeWidth={2.4} />
        ) : (
          <WarnIcon width={11} height={11} strokeWidth={2.4} />
        )}
      </span>
      {p.label}
    </span>
  );
}

const toolLabel = (t: Translate, item: AiItem) =>
  tOr(t, `aic.tool.${item.tool?.name ?? ''}`, 'aic.tool.other');

/** 画面窗 */
export function ComputerViewDialog(p: {
  calls: AiCalls;
  pc: ComputerSummary;
  /** 一打开就接手 */
  takeOver: boolean;
  /** 这个话题的条目（「AI 最近几步」「AI 停在这里」） */
  items: AiItem[];
  /** 这个话题正在跑一个回合 */
  running: boolean;
  /** 交还时跟 AI 说的一句：照常发消息（回合还在跑就是插话） */
  onSay: (text: string) => Promise<void>;
  onStop: () => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const { calls } = p;
  const id = p.pc.id;
  const [view, setView] = useState<ComputerView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const screen = useRef<HTMLDivElement>(null);
  /** 接手时键盘落在这里：输入法、粘贴打出的字从 input 事件来，不是一个个按键 */
  const keys = useRef<HTMLTextAreaElement>(null);
  const mine = !!view?.takeover?.mine;

  // 一直取新的一帧：拿上次那帧的序号去问，有新的才回
  useEffect(() => {
    let live = true;
    let after: number | undefined;
    void (async () => {
      while (live) {
        try {
          const v = await calls.computerView(id, after);
          if (!live) return;
          setView(v);
          after = v.seq;
          if (v.state !== 'online' || !v.seq) await new Promise((r) => setTimeout(r, 2_000));
        } catch {
          await new Promise((r) => setTimeout(r, 2_000));
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [calls, id]);

  const take = useCallback(async () => {
    setError(null);
    try {
      setView(await calls.takeOver(id));
      keys.current?.focus();
    } catch (e) {
      setError((e as Error).message);
    }
  }, [calls, id]);
  const opened = useRef(false);
  useEffect(() => {
    if (p.takeOver && !opened.current) {
      opened.current = true;
      void take();
    }
  }, [p.takeOver, take]);

  // 接手着就一直续上；关窗口时交还
  useEffect(() => {
    if (!mine) return;
    const timer = setInterval(() => void calls.takeOver(id).catch(() => {}), RENEW_MS);
    return () => clearInterval(timer);
  }, [mine, calls, id]);
  const mineRef = useRef(false);
  mineRef.current = mine;
  useEffect(
    () => () => {
      if (mineRef.current) void calls.handBack(id).catch(() => {});
    },
    [calls, id],
  );

  const send = (input: ViewInput) => {
    if (mine) void calls.computerInput(id, input).catch(() => {});
  };
  const at = (e: { clientX: number; clientY: number; currentTarget: HTMLElement }) => {
    const r = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    };
  };
  // 打字的按键交给 input 事件（输入法拼完、粘贴也走那里）；这里只转回车、删除、方向这类不出字的键
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!mine || e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return;
    if (e.key.length === 1 || e.key === 'Process' || e.key === 'Unidentified') return;
    e.preventDefault();
    send({ kind: 'key', key: e.key });
  };
  const typed = (e: FormEvent<HTMLTextAreaElement>) => {
    if ((e.nativeEvent as InputEvent).isComposing) return;
    const text = e.currentTarget.value;
    e.currentTarget.value = '';
    if (text) send({ kind: 'text', text: text.slice(0, 2000) });
  };

  const handBack = async () => {
    setBusy(true);
    try {
      await calls.handBack(id);
      const said = note.trim();
      if (said) await p.onSay(said);
      setNote('');
      setView(await calls.computerView(id));
    } finally {
      setBusy(false);
    }
  };

  const tools = p.items.filter((x) => x.kind === 'tool');
  const last = tools.at(-1);
  const recent = tools.slice(-4);
  const since = view?.takeover ? new Date(view.takeover.since) : null;
  const holder = view?.holder ?? 'none';
  const device = p.pc.kind === 'device';
  const title = t(
    device
      ? 'aic.view.title_local'
      : p.pc.kind === 'task'
        ? 'aic.view.title_task'
        : 'aic.view.title',
  );

  return (
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <div className="cc-dialog wb-dlg col aic-view" role="dialog" aria-modal="true">
        <div className="row g10 aic-view-hd">
          <span className="ic-box aic-pc-ic is-teal aic-view-ic">
            <MonitorIcon width={17} height={17} />
          </span>
          <div className="col grow aic-row-txt">
            <span className="row g8">
              <span className="f16 w7 ell">{title}</span>
              {holder === 'none' ? null : (
                <Pill tone={holder === 'human' ? 'blue' : 'teal'}>
                  {t(holder === 'human' ? 'aic.view.tag_me' : 'aic.view.tag_ai')}
                </Pill>
              )}
            </span>
            <span className="f12 t3 ell">
              {t(device ? 'aic.view.sub_local' : 'aic.view.sub_server')}
            </span>
          </div>
          <button
            type="button"
            className="cc-close"
            aria-label={t('ob.cancel')}
            onClick={p.onClose}
          >
            <CloseIcon width={15} height={15} strokeWidth={2.2} />
          </button>
        </div>

        <div className="row g16 grow aic-view-body">
          <div className="col grow g10 aic-view-main">
            {mine ? (
              <div className="row g10 aic-view-bar is-me">
                <span className="ic-box aic-view-bar-ic is-me">
                  <UserIcon width={14} height={14} />
                </span>
                <div className="col grow aic-row-txt">
                  <span className="f13 w6">
                    {last
                      ? t('aic.view.bar_me_at', { step: toolLabel(t, last) })
                      : t('aic.view.bar_me')}
                  </span>
                  <span className="f12 t3">{t('aic.view.bar_me_sub')}</span>
                </div>
              </div>
            ) : (
              <div className="row g10 aic-view-bar is-ai">
                <span className="aic-aid aic-view-bar-ic">
                  <SparkleIcon width={14} height={14} />
                </span>
                <div className="col grow aic-row-txt">
                  <span className="f13 w6">
                    {t(holder === 'ai' ? 'aic.view.bar_ai' : 'aic.view.bar_idle')}
                  </span>
                  <span className="f12 t3">{t('aic.view.bar_ai_sub')}</span>
                </div>
                <button
                  type="button"
                  className="cc-btn cc-btn-pri"
                  disabled={view?.state !== 'online' || !!view?.takeover}
                  onClick={() => void take()}
                >
                  <UserIcon width={14} height={14} />
                  {t('aic.view.take')}
                </button>
              </div>
            )}
            {error ? <div className="f12 aic-view-err">{error}</div> : null}
            <div className={`col grow aic-view-screen${mine ? ' is-me' : ''}`}>
              <div className="row g8 aic-view-url">
                <div className="row g6 grow aic-view-addr">
                  <GlobeIcon width={12} height={12} />
                  <span className="f12 t2 ell mono">{view?.url || ' '}</span>
                </div>
              </div>
              <div
                ref={screen}
                className="grow aic-view-frame"
                onClick={() => keys.current?.focus()}
              >
                {mine ? (
                  <textarea
                    ref={keys}
                    className="aic-view-keys"
                    aria-label={t('aic.view.tag_me')}
                    autoComplete="off"
                    spellCheck={false}
                    onKeyDown={onKey}
                    onInput={typed}
                    onCompositionEnd={typed}
                  />
                ) : null}
                {view?.image ? (
                  <div className="aic-view-shot">
                    <img
                      src={`data:image/jpeg;base64,${view.image}`}
                      alt={view.title}
                      draggable={false}
                      onClick={(e) => send({ kind: 'click', ...at(e) })}
                      onWheel={(e) =>
                        send({ kind: 'wheel', ...at(e), delta_y: Math.round(e.deltaY) })
                      }
                    />
                    {view.ai_point && !mine ? (
                      <span
                        className="aic-view-ring"
                        style={{
                          left: `${(view.ai_point.x + view.ai_point.w / 2) * 100}%`,
                          top: `${(view.ai_point.y + view.ai_point.h / 2) * 100}%`,
                        }}
                      />
                    ) : null}
                  </div>
                ) : (
                  <div className="col aic-view-empty">
                    <span className="f13 w6">
                      {t(view && view.state !== 'online' ? 'aic.view.off' : 'aic.view.no_page')}
                    </span>
                    <span className="f12 t3">
                      {t(
                        view && view.state !== 'online'
                          ? 'aic.view.off_sub'
                          : 'aic.view.no_page_sub',
                      )}
                    </span>
                  </div>
                )}
              </div>
            </div>
            <div className="row g8 f12 t3">
              <span className="row g6">
                <span className={`aic-view-dot${view?.seq ? ' is-on' : ''}`} />
                {t('aic.view.live')}
              </span>
              <span className="grow" />
              <button
                type="button"
                className="row g4 f12 t3 rv-plain"
                disabled={!view?.url}
                onClick={() => void navigator.clipboard?.writeText(view?.url ?? '')}
              >
                <CopyIcon width={12} height={12} />
                {t('aic.view.copy_url')}
              </button>
              <button
                type="button"
                className="row g4 f12 t3 rv-plain"
                onClick={() => void screen.current?.requestFullscreen?.().catch(() => {})}
              >
                <ExpandIcon width={12} height={12} />
                {t('aic.view.full')}
              </button>
            </div>
          </div>

          <div className="col g12 aic-view-side">
            {mine ? (
              <>
                <div className="card aic-mini">
                  <div className="wb-mini">{t('aic.view.paused')}</div>
                  {last ? (
                    <Step label={toolLabel(t, last)} state="ask" />
                  ) : (
                    <span className="f12 t3">{t('aic.view.no_steps')}</span>
                  )}
                  {since ? (
                    <div className="wb-kv aic-pc-kv">
                      <span className="t2">{t('aic.view.took')}</span>
                      <span className="f12 t3">
                        {t('aic.view.took_at', {
                          hm: hm(since.toISOString()),
                          n: Math.max(0, Math.floor((Date.now() - since.getTime()) / 60_000)),
                        })}
                      </span>
                    </div>
                  ) : null}
                </div>
                <div className="card col g10 aic-mini">
                  <div className="wb-mini aic-view-mini0">{t('aic.view.hand')}</div>
                  <textarea
                    className="aic-view-note"
                    value={note}
                    placeholder={t('aic.view.note_ph')}
                    maxLength={2000}
                    onChange={(e) => setNote(e.target.value)}
                  />
                  <button
                    type="button"
                    className="cc-btn cc-btn-pri aic-view-wide"
                    disabled={busy}
                    onClick={() => void handBack()}
                  >
                    <SparkleIcon width={14} height={14} />
                    {t('aic.view.hand_go')}
                  </button>
                  <span className="f12 t3 aic-view-hint">{t('aic.view.hand_hint')}</span>
                </div>
              </>
            ) : (
              <>
                <div className="card aic-mini">
                  <div className="wb-mini">{t('aic.view.steps')}</div>
                  {recent.length ? (
                    recent.map((x, i) => (
                      <div key={x.id} className="row g10 aic-view-act">
                        <span className="f12 t3 mono aic-view-time">{x.at ? hm(x.at) : ''}</span>
                        <Step
                          label={toolLabel(t, x)}
                          state={
                            x.tool?.failed
                              ? 'failed'
                              : p.running && i === recent.length - 1
                                ? 'run'
                                : 'ok'
                          }
                        />
                      </div>
                    ))
                  ) : (
                    <span className="f12 t3">{t('aic.view.no_steps')}</span>
                  )}
                </div>
                <div className="card aic-mini">
                  <div className="wb-mini">{t('aic.view.pc')}</div>
                  <div className="wb-kv aic-pc-kv">
                    <span className="t2">{t('aic.view.state')}</span>
                    <span className="f12 t3">{lookOf(p.pc, holder === 'ai', t).title}</span>
                  </div>
                  {p.pc.last_active_at ? (
                    <div className="wb-kv">
                      <span className="t2">{t('aic.pc.last_used')}</span>
                      <span className="f12 t3">{shortTime(p.pc.last_active_at, t)}</span>
                    </div>
                  ) : null}
                </div>
              </>
            )}
            <span className="grow" />
            <div className="row g8">
              <span className="f12 t3 grow">
                {t(mine ? 'aic.view.stop_q' : 'aic.view.take_hint')}
              </span>
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-red"
                disabled={!p.running}
                onClick={() => void p.onStop()}
              >
                {t('aic.view.stop')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
