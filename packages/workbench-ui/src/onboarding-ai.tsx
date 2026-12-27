// 开工向导的「向导 AI 帮手」（图 PC-步骤器-1-向导AI帮手，06 §16.1）：右侧 440px 非模态浮层，底下的表单照常能填。
// 问的话进这个人的「开工向导」话题，每句带着当前这一步的引用；AI 自己读这一步的进度。
// 还没接上模型（回合以 no_model 结束）时不再请求模型，就地给一张内置的填写引导。
import { AI_SETUP_STEPS, type AiRef } from '@cloudcraft/core-protocol';
import { ArrowUpIcon, CloseIcon, LayersIcon, ScrollArea, useT } from '@cloudcraft/ui-kit';
import { useEffect, useRef, useState } from 'react';
import { AiOrb } from './ai-colleague.tsx';
import { useAboutTopic, type AiCalls, type AiLive } from './ai-data.ts';
import { askedAbout, failedText } from './ai-refs.tsx';
import { AiText } from './ai-text.tsx';
import { errText } from './onboarding-parts.tsx';

export interface SetupAi {
  calls: AiCalls;
  live: AiLive;
}

/** 每一步点一下就问的常见疑问条数（词条 ob.ai.q.s{n}.{i}） */
const QUESTIONS = [3, 2, 2, 2];

export function SetupAiDrawer(p: {
  ai: SetupAi;
  /** 当前在第几步（0–3） */
  step: number;
  /** 这一步已经接通的东西，显示在上下文条里 */
  context: string;
  onClose: () => void;
}) {
  const t = useT();
  const topic = useAboutTopic(p.ai.calls, p.ai.live, { setup: true });
  const m = topic.model;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asked = askedAbout(m.detail, m.streaming?.text ?? null, (r) => r.kind === 'setup');
  const sent = m.sent.at(-1);
  const running = !!m.detail?.turn || busy;
  const s = p.step + 1;
  const end = useRef<HTMLDivElement>(null);
  const tail = `${asked.length}:${asked.at(-1)?.answer.length ?? 0}:${busy}`;
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [tail]);
  const close = p.onClose;
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [close]);

  const ask = async (q: string) => {
    const v = q.trim();
    if (!v || running) return;
    const ref: AiRef = { kind: 'setup', setup_step: AI_SETUP_STEPS[p.step]! };
    setBusy(true);
    setError(null);
    try {
      await topic.ask(v, [ref]);
      setText('');
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="cc-scrim-light" />
      <div className="cc-drawer cc-drawer-sm ob-ai" role="dialog" aria-label={t('ob.ai.title')}>
        <div className="cc-drawer-hd">
          <AiOrb size={46} />
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="row g8">
              <span className="f16 w7">{t('ob.ai.title')}</span>
              <span className="cc-tag cc-tag-p">{t('ob.ai.tag')}</span>
            </div>
            <div className="f12 t3" style={{ marginTop: 3 }}>
              {t('ob.ai.sub')}
            </div>
          </div>
          <button type="button" className="cc-close" aria-label={t('ob.close')} onClick={p.onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="row g8 f13 t2 ob-ai-ctx">
          <LayersIcon width={15} height={15} />
          <span className="grow" style={{ minWidth: 0 }}>
            {t('ob.ai.context')}
            <b className="t1">{t('ob.ai.step', { n: s, name: t(`ob.s${s}.name`) })}</b>
            {p.context ? t('ob.ai.connected', { what: p.context }) : ''}
          </span>
        </div>
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="cc-drawer-bd ob-ai-bd">
            <div className="f12 t2 w6">{t('ob.ai.common')}</div>
            <div className="row g8 ob-ai-qs">
              {Array.from({ length: QUESTIONS[p.step] ?? 0 }, (_, i) => {
                const q = t(`ob.ai.q.s${s}.${i + 1}`);
                return (
                  <button
                    key={q}
                    type="button"
                    className={`ob-ai-q${asked.at(-1)?.q.text === q ? ' is-on' : ''}`}
                    disabled={running}
                    onClick={() => void ask(q)}
                  >
                    {q}
                  </button>
                );
              })}
            </div>
            {asked.map((a) => (
              <div key={a.q.id} className="col g10">
                <div className="wb-me">{a.q.text}</div>
                {a.q.masked ? (
                  <span className="f12 t3" style={{ alignSelf: 'flex-end' }}>
                    {t('request.masked')}
                  </span>
                ) : null}
                {a.failed?.reason === 'no_model' ? (
                  <OfflineGuide />
                ) : a.failed ? (
                  <div className="f13 ai-warn">{failedText(a.failed, t)}</div>
                ) : a.answer ? (
                  <div className="f14 ob-ai-say">
                    <AiText text={a.answer} />
                  </div>
                ) : a.pending ? (
                  <div className="row g6 f12 t2">
                    <span className="cc-spinner cc-spinner-sm" />
                    {t('ob.ai.thinking')}
                  </div>
                ) : null}
              </div>
            ))}
            {busy && sent && !asked.some((a) => a.q.text === sent.text) ? (
              <div className="col g10">
                <div className="wb-me">{sent.text}</div>
                <div className="row g6 f12 t2">
                  <span className="cc-spinner cc-spinner-sm" />
                  {t('ob.ai.thinking')}
                </div>
              </div>
            ) : null}
            <div ref={end} />
          </div>
        </ScrollArea>
        <div className="f13 ob-ai-note">
          <b>{t('ob.ai.note_h')}</b>
          {t('ob.ai.note')}
        </div>
        <div className="cc-drawer-ft col ob-ai-ft">
          <div className="row g10 aic-box">
            <input
              className="f14 grow aic-input"
              value={text}
              maxLength={2000}
              aria-label={t('ob.ai.ph')}
              placeholder={t('ob.ai.ph')}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                e.preventDefault();
                void ask(text);
              }}
            />
            <button
              type="button"
              className="aic-send"
              aria-label={t('aic.send')}
              disabled={running || !text.trim()}
              onClick={() => void ask(text)}
            >
              <ArrowUpIcon width={17} height={17} strokeWidth={2.4} />
            </button>
          </div>
          {error ? (
            <div className="f12 ai-warn" role="alert">
              {error}
            </div>
          ) : null}
        </div>
      </div>
    </>
  );
}

/** 还没接上 AI 模型时的内置填写引导 */
function OfflineGuide() {
  const t = useT();
  return (
    <div className="ob-ai-off">
      <div className="f13 w7">{t('ob.ai.off.title')}</div>
      <div className="f12 t2">{t('ob.ai.off.lead')}</div>
      {(['gateway', 'openai', 'anthropic', 'ollama'] as const).map((k) => (
        <div key={k} className="f12 ob-ai-off-row">
          <b>{t(`ob.ai.off.${k}.name`)}</b>
          <span className="t2">{t(`ob.ai.off.${k}.how`)}</span>
        </div>
      ))}
      <div className="f12 t3">{t('ob.ai.off.errors')}</div>
    </div>
  );
}
