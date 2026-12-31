// A cross-repo bundle (06 §7.4 item 3; design PC-大包明细): its units laid out by what links to what,
// each with where it stands, plus the failure, the units still open and the whole-package notice.
// The ticket's release tab shows the graph; the Dock's detail shows the whole page.
import {
  BoxIcon,
  Button,
  CheckIcon,
  CopyIcon,
  LayersIcon,
  RefreshIcon,
  ScrollArea,
  useT,
} from '@cloudcraft/ui-kit';
import { useId, useState, type ReactNode } from 'react';
import { WaitBanner } from './release-view.tsx';
import type { BundleUnitVM, BundleVM, ReleaseVM } from './release-map.ts';
import type { ReleaseActions } from './release-view.tsx';

const W = 260;
const H = 136;
const GAP_X = 84;
const GAP_Y = 22;

const Tag = (p: { tone: string; children: ReactNode }) => (
  <span className={`wb-tag is-${p.tone}`}>{p.children}</span>
);

function Line({ l }: { l: BundleUnitVM['lines'][number] }) {
  return (
    <div className="row g6 f12 wb-bu-line">
      <span className={`wb-bu-ck is-${l.tone}`}>
        {l.tone === 'ok' ? <CheckIcon width={10} height={10} /> : l.tone === 'err' ? '!' : null}
      </span>
      <span className={l.tone === 'off' ? 't3' : 't2'}>{l.text}</span>
    </div>
  );
}

function Unit({ u, x, y }: { u: BundleUnitVM; x: number; y: number }) {
  return (
    <div
      className={`wb-bu is-${u.tone}`}
      style={{ left: x, top: y, width: W, minHeight: H }}
      data-repo={u.repo}
    >
      <div className="row g8">
        <span className={`wb-bu-ic ${u.after.length ? 'is-app' : 'is-lib'}`}>
          {u.after.length ? (
            <LayersIcon width={15} height={15} />
          ) : (
            <BoxIcon width={15} height={15} />
          )}
        </span>
        <div className="col grow" style={{ minWidth: 0, lineHeight: 1.25 }}>
          <span className="f13 w7 ell">{u.name}</span>
          <span className="f11 t3 ell" title={u.kind}>
            {u.kind}
          </span>
        </div>
        <Tag tone={u.tag.tone}>{u.tag.text}</Tag>
      </div>
      <div className="mono f12 ell" style={{ marginTop: 8 }}>
        {'text' in u.ver ? (
          u.ver.text
        ) : (
          <>
            {u.ver.pre ? `${u.ver.pre} · ` : ''}
            {u.ver.from} → {u.ver.strong ? <b>{u.ver.to}</b> : u.ver.to}
          </>
        )}
      </div>
      {u.lines.map((l, i) => (
        <Line key={i} l={l} />
      ))}
    </div>
  );
}

/** The units by dependency depth, left to right, with an arrow from each to what links to it. */
export function BundleGraph({ b }: { b: BundleVM }) {
  const id = useId().replace(/:/g, '');
  const cols = Math.max(...b.units.map((u) => u.col)) + 1;
  const perCol = Array.from({ length: cols }, (_, c) => b.units.filter((u) => u.col === c).length);
  const tallest = Math.max(...perCol);
  const height = tallest * H + (tallest - 1) * GAP_Y;
  const width = cols * W + (cols - 1) * GAP_X;
  const pos = new Map(
    b.units.map((u) => {
      const n = perCol[u.col]!;
      const top = (height - (n * H + (n - 1) * GAP_Y)) / 2;
      return [u.id, { x: u.col * (W + GAP_X), y: top + u.row * (H + GAP_Y) }] as const;
    }),
  );
  const edges = b.units.flatMap((u) =>
    u.after.map((from) => {
      const a = pos.get(from)!;
      const z = pos.get(u.id)!;
      const src = b.units.find((x) => x.id === from)!;
      const x1 = a.x + W;
      const y1 = a.y + H / 2;
      const x2 = z.x - 2;
      const y2 = z.y + H / 2;
      const mx = (x1 + x2) / 2;
      return {
        key: `${from}-${u.id}`,
        d: `M${x1} ${y1} C ${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`,
        tone: src.tone === 'ok' ? 'ok' : src.tone === 'err' ? 'err' : 'wait',
      };
    }),
  );
  return (
    <div className="wb-bgraph-wrap">
      <div className="wb-bgraph" style={{ width, height }}>
        <svg className="wb-bgraph-svg" width={width} height={height} aria-hidden>
          <defs>
            {(['ok', 'err', 'wait'] as const).map((k) => (
              <marker
                key={k}
                id={`${id}-${k}`}
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto"
              >
                <path d="M0 0L10 5L0 10z" className={`wb-bedge-head is-${k}`} />
              </marker>
            ))}
          </defs>
          {edges.map((e) => (
            <path
              key={e.key}
              d={e.d}
              className={`wb-bedge is-${e.tone}`}
              markerEnd={`url(#${id}-${e.tone})`}
            />
          ))}
        </svg>
        {b.units.map((u) => (
          <Unit key={u.id} u={u} x={pos.get(u.id)!.x} y={pos.get(u.id)!.y} />
        ))}
      </div>
    </div>
  );
}

/**
 * The Dock's bundle page: the graph, then the failure with its retry (or the step's action card), the
 * units still open, and on the right the whole-package notice and what a retry does.
 */
export function BundlePanel(p: { vm: ReleaseVM; a: ReleaseActions; side: ReactNode }) {
  const t = useT();
  const { vm, a } = p;
  const b = vm.bundle!;
  const [copied, setCopied] = useState(false);
  const fail = vm.pkg.kind === 'failure' ? vm.pkg : null;
  return (
    <ScrollArea className="grow wb-rel-scroll" style={{ minHeight: 0 }}>
      <div className="col g14 wb-rel">
        {a.error ? <div className="wb-err">{a.error}</div> : null}
        <WaitBanner vm={vm} a={a} />
        <BundleGraph b={b} />
        <div className="row g14" style={{ alignItems: 'flex-start' }}>
          <div className="col g10 grow" style={{ minWidth: 0 }}>
            {fail && b.failed ? (
              <>
                <div className="row g8">
                  <span className="wb-sec grow" style={{ color: 'var(--ink-red)' }}>
                    {b.failed.title}
                  </span>
                  <Button
                    size="sm"
                    onClick={() => {
                      void navigator.clipboard?.writeText(fail.copy).then(() => setCopied(true));
                    }}
                  >
                    <CopyIcon width={13} height={13} />
                    {t(copied ? 'rel.fail.copied' : 'rel.fail.copy')}
                  </Button>
                </div>
                <div className="wb-term" style={{ marginTop: 0 }}>
                  {fail.lines.map((l, i) => (
                    <div key={i} className={l.err ? 'is-err' : undefined}>
                      {l.text}
                    </div>
                  ))}
                </div>
                {vm.retryKey ? (
                  <div className="row" style={{ justifyContent: 'flex-end' }}>
                    <Button variant="pri" disabled={a.busy} onClick={a.onRetry}>
                      <RefreshIcon width={14} height={14} />
                      {b.failed.retry}
                    </Button>
                  </div>
                ) : null}
              </>
            ) : null}
            {b.relay && !b.failed ? (
              <div className="card col g8" style={{ padding: '12px 14px' }}>
                <span className="wb-sec" style={{ color: 'var(--ink-orange)' }}>
                  {b.relay.title}
                </span>
                <div className="f12 t2" style={{ lineHeight: 1.7 }}>
                  {b.relay.note}
                </div>
                {vm.retryKey ? (
                  <div className="row" style={{ justifyContent: 'flex-end' }}>
                    <Button variant="pri" disabled={a.busy} onClick={a.onRetry}>
                      <RefreshIcon width={14} height={14} />
                      {b.relay.action}
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}
            {b.open.length ? (
              <div className="card" style={{ padding: '8px 14px 2px' }}>
                <table className="wb-tbl">
                  <thead>
                    <tr>
                      <th style={{ width: '22%' }}>{t('bundle.open.title')}</th>
                      <th>{t('bundle.open.repo')}</th>
                      <th style={{ width: '18%' }}>{t('bundle.open.from')}</th>
                      <th style={{ width: '22%' }}>{t('bundle.open.to')}</th>
                      <th style={{ width: '15%' }}>{t('bundle.open.status')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {b.open.map((r) => (
                      <tr key={r.repo}>
                        <td className="w6 ell">{r.name}</td>
                        <td className="mono f12 t2 ell">{r.repo}</td>
                        <td className="mono f12 ell">{r.from}</td>
                        <td className="mono f12 w6 ell">{r.to}</td>
                        <td>
                          <Tag tone={r.tag.tone}>{r.tag.text}</Tag>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>
          <div className="col g10" style={{ width: 330, flex: 'none' }}>
            {fail ? null : p.side}
            <div className="card" style={{ padding: '12px 14px' }}>
              <div className="wb-mini">{t('bundle.notify.title')}</div>
              <div className="row g8">
                <Tag tone={b.notify.sent ? 'green' : 'gray'}>
                  {t(b.notify.sent ? 'bundle.notify.sent_tag' : 'bundle.notify.unsent')}
                </Tag>
                <span className="f12 t2">{b.notify.text}</span>
              </div>
              <div className="f12 t3" style={{ marginTop: 6 }}>
                {b.notify.versions}
              </div>
            </div>
            {b.failed ? (
              <div className="card" style={{ padding: '12px 14px' }}>
                <div className="wb-mini">{t('bundle.retry_title')}</div>
                <div className="f12 t2" style={{ lineHeight: 1.7 }}>
                  {b.failed.note}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </ScrollArea>
  );
}
