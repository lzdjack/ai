// The AI's looks into the server logs, one line each (docs/06 §16.23.1; design PC-工单-查了服务器日志): in
// the ticket's conversation and in the AI colleague's. What the log says is read when 看原文 is opened,
// and only by who may.
import type { LogLookup, LogLookupEntries, LogSettings } from '@cloudcraft/core-protocol';
import { Card, CodeIcon, ScrollArea, TerminalIcon, useT } from '@cloudcraft/ui-kit';
import { createContext, useContext, useState } from 'react';
import { entryParts, lookupVM } from './log-map.ts';
import { errText } from './onboarding-parts.tsx';
import type { TicketDetailVM } from './types.ts';

/** how 看原文 is read, and who else may, where that is known; without it the button is not there */
export const LogRawContext = createContext<{
  entries: (lookupId: string) => Promise<LogLookupEntries>;
  viewers?: LogSettings['raw_viewers'] | undefined;
} | null>(null);

export function LogLookupCard({ x }: { x: LogLookup }) {
  const t = useT();
  const raw = useContext(LogRawContext);
  const [open, setOpen] = useState(false);
  const [got, setGot] = useState<LogLookupEntries | null>(null);
  const [error, setError] = useState<string | null>(null);
  const vm = lookupVM(x, t);
  const read = () => {
    setOpen(!open);
    if (open || got || !raw) return;
    setError(null);
    raw.entries(x.id).then(setGot, (e: unknown) => setError(errText(e)));
  };
  return (
    <div className="card lg-card">
      <div className="row g8">
        <TerminalIcon width={15} height={15} strokeWidth={2.2} className="lg-ic" />
        <span className="f13 w6 grow ell" title={vm.title}>
          {vm.title}
        </span>
        {vm.raw && raw ? (
          <button
            type="button"
            className="f12 w6 ob-lnk lg-lnk"
            aria-expanded={open}
            onClick={read}
          >
            {t(open ? 'logs.raw.close' : 'logs.raw.open')}
          </button>
        ) : null}
      </div>
      <div className="f12 t3 lg-meta">{vm.meta}</div>
      {open && vm.raw ? (
        <>
          <ScrollArea className="lg-raw" viewportStyle={{ maxHeight: 300 }}>
            {error ? (
              <span className="f12 lg-red">{error}</span>
            ) : got ? (
              got.items.map((e, i) => <Entry key={i} e={e} />)
            ) : (
              <span className="cc-spinner cc-spinner-sm" />
            )}
          </ScrollArea>
          <div className="f12 t3 lg-foot">
            {[
              t('logs.raw.masked'),
              ...(raw?.viewers ? [t(`logs.raw.only.${raw.viewers}`)] : []),
            ].join(t('rt.dot'))}
          </div>
        </>
      ) : null}
    </div>
  );
}

function Entry({ e }: { e: LogLookupEntries['items'][number] }) {
  const p = entryParts(e);
  return (
    <>
      <div className="mono f12 lg-line">
        {p.at ? <span className="t3">{p.at} </span> : null}
        {p.level ? <b className={p.tone ? `lg-${p.tone}` : 't3'}>{p.level} </b> : null}
        {p.text}
      </div>
      {p.more.length ? (
        <div className="mono f12 t3 lg-line is-more">{p.more.join('\n')}</div>
      ) : null}
    </>
  );
}

/** 为什么出错 with the log it was seen in, and 这张单查过的日志 */
export function LogRailCards({ logs }: { logs: NonNullable<TicketDetailVM['rail']['logs']> }) {
  const t = useT();
  return (
    <>
      {logs.cause && logs.from ? (
        <Card style={{ padding: '12px 14px' }}>
          <div className="wb-mini">{t('logs.rail.cause')}</div>
          <div className="f13" style={{ lineHeight: 1.6 }}>
            {logs.cause}
          </div>
          <div className="col g6" style={{ marginTop: 8 }}>
            <span className="row g6 f12 t2">
              <TerminalIcon width={13} height={13} style={{ flex: 'none' }} />
              <span className="grow ell">{logs.from}</span>
            </span>
            {logs.code ? (
              <span className="row g6 f12 t2">
                <CodeIcon width={13} height={13} style={{ flex: 'none' }} />
                <span className="mono grow ell">{logs.code}</span>
              </span>
            ) : null}
          </div>
        </Card>
      ) : null}
      <Card style={{ padding: '12px 14px' }}>
        <div className="wb-mini">{t('logs.rail.words')}</div>
        {logs.words.map((w) => (
          <div key={w.query} className="row g8 f12 lg-word">
            <span className="grow ell" title={w.query}>
              {w.query}
            </span>
            <span className="t3" style={{ flex: 'none' }}>
              {w.result}
            </span>
          </div>
        ))}
      </Card>
    </>
  );
}
