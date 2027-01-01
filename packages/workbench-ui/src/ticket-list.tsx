// Ticket list (01 §3.3): grouped by what waits on you, reporter avatar with a status dot, selected row
// in the blue gradient.
import { placedEntries, type ItemPage } from '@cloudcraft/core-protocol';
import {
  Avatar,
  CheckIcon,
  PlusIcon,
  ScrollArea,
  Seg,
  SparkleOutlineIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { Fragment, useState, type ReactNode } from 'react';
import type { TicketGroupVM, TicketRowVM } from './types.ts';

const DOT: Record<string, string> = {
  blue: 'var(--blue)',
  orange: 'var(--orange)',
  teal: 'var(--teal)',
  green: 'var(--green)',
  red: 'var(--red)',
  gray: 'var(--text-3)',
};

/** 每行第二排能放的字段（docs/10 §8.1） */
const FIELDS: Record<string, (r: TicketRowVM) => ReactNode> = {
  source: (r) =>
    r.source ? (
      <span className={`wb-src${r.sourceOutline ? ' is-outline' : ''}`}>{r.source}</span>
    ) : null,
  note: (r) => (
    <span className={`wb-row-note ell${r.noteTone ? ` is-${r.noteTone}` : ''}`}>{r.note}</span>
  ),
};

/** 只有数字、日期的，单看不知道说的是什么 */
const BARE = /^[-\d.]+$/;
const isItemField = (id: string) => id.startsWith('f_');
/** 第二排：自带的照原样；这一种自己的字段写成字，前面带单号 */
function RowFields({ r, page }: { r: TicketRowVM; page: ItemPage }) {
  const placed = placedEntries(page.list.fields);
  // 备注里有单号；没放备注的，前面补上
  const no = placed.some((f) => isItemField(f.id)) && !placed.some((f) => f.id === 'note');
  return (
    <>
      {no ? <span className="wb-row-note">{r.no}</span> : null}
      {placed.map((f, i) => {
        if (!isItemField(f.id)) return <Fragment key={f.id}>{FIELDS[f.id]?.(r)}</Fragment>;
        const mine = r.item_fields?.find((x) => x.key === f.id);
        if (!mine) return null;
        const text = BARE.test(mine.text) ? `${mine.name} ${mine.text}` : mine.text;
        return (
          <span key={f.id} className="wb-row-note ell" title={`${mine.name} ${mine.text}`}>
            {no || i ? `· ${text}` : text}
          </span>
        );
      })}
    </>
  );
}

/** 一次最多指几张 */
const PICK_MAX = 20;

export function TicketList(p: {
  /** 这一种的页面配置：每行放哪两样 */
  pageOf: (kind: string | undefined) => ItemPage;
  board?: React.ReactNode;
  groups: TicketGroupVM[];
  total: number;
  scope: 'mine' | 'all';
  onScope: (s: 'mine' | 'all') => void;
  selected?: string;
  onSelect: (id: string) => void;
  onNew: () => void;
  /** the filter under the head (TicketFilter) */
  filter?: React.ReactNode;
  /** 指着选中的几张问 AI（docs/10 §4.2） */
  onAsk?: (ids: string[]) => void;
  /** 能选的；还没变成工单的不能 */
  mayPick?: (id: string) => boolean;
}) {
  const t = useT();
  const [marked, setMarked] = useState<string[]>([]);
  // 换了筛选、不在列表里的就不算
  const rows = p.groups.flatMap((g) => g.items.map((x) => x.id));
  const picked = marked.filter((id) => rows.includes(id));
  return (
    <section className={`glass panel col wb-list${picked.length ? ' is-picking' : ''}`}>
      <div className="row g8" style={{ padding: '0 8px 2px' }}>
        <span className="f18 w7">{t('wb.list.title')}</span>
        <span className="f13 t3">{p.total}</span>
        <button
          type="button"
          className="wb-list-add"
          title={t('wb.list.new')}
          aria-label={t('wb.list.new')}
          onClick={p.onNew}
        >
          <PlusIcon />
        </button>
        <span className="grow" />
        <Seg
          size="xs"
          value={p.scope}
          onChange={p.onScope}
          items={[
            { key: 'mine', label: t('wb.list.mine') },
            { key: 'all', label: t('wb.list.all') },
          ]}
        />
      </div>
      {p.filter}
      {p.board}
      <ScrollArea className="grow">
        {p.groups
          .filter((g) => g.items.length)
          .map((g) => (
            <div key={g.key}>
              <div className={`wb-group${g.key === 'need_action' ? ' is-red' : ''}`}>
                {t(`wb.group.${g.key}`)}
                <span>{g.items.length}</span>
              </div>
              {g.items.map((r) => (
                <div
                  key={r.id}
                  className={`wb-row${p.selected === r.id ? ' is-on' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-current={p.selected === r.id ? 'true' : undefined}
                  onClick={() => p.onSelect(r.id)}
                  onKeyDown={(e) =>
                    e.key === 'Enter' && e.target === e.currentTarget && p.onSelect(r.id)
                  }
                >
                  <span className="wb-row-av">
                    <Avatar
                      name={r.reporter.name}
                      label={r.reporter.label}
                      tone={r.reporter.system ? 'sys' : r.reporter.tone}
                      size={34}
                    />
                    <span className="wb-row-dot" style={{ background: DOT[r.status] }} />
                    {p.onAsk && (p.mayPick?.(r.id) ?? true) ? (
                      <button
                        type="button"
                        role="checkbox"
                        className="wb-row-pick"
                        aria-checked={picked.includes(r.id)}
                        aria-label={t('ip.pick', { name: r.title })}
                        disabled={picked.length >= PICK_MAX && !picked.includes(r.id)}
                        onClick={(e) => {
                          e.stopPropagation();
                          setMarked(
                            picked.includes(r.id)
                              ? picked.filter((x) => x !== r.id)
                              : [...picked, r.id],
                          );
                        }}
                      >
                        <span
                          className={`cc-checkbox${picked.includes(r.id) ? ' is-checked' : ''}`}
                        >
                          {picked.includes(r.id) ? <CheckIcon width={12} height={12} /> : null}
                        </span>
                      </button>
                    ) : null}
                  </span>
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="row g6">
                      <span className="wb-row-title ell grow">{r.title}</span>
                      {r.time ? <span className="wb-row-time">{r.time}</span> : null}
                      {r.unread ? (
                        <span className="wb-unread" style={{ background: DOT[r.unread] }} />
                      ) : null}
                    </div>
                    <div className="row g6" style={{ marginTop: 3 }}>
                      <RowFields r={r} page={p.pageOf(r.kind)} />
                    </div>
                    {r.progress !== undefined ? (
                      <span className="wb-progress">
                        <i style={{ width: `${r.progress}%` }} />
                      </span>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          ))}
      </ScrollArea>
      {picked.length ? (
        <div className="row g8 wb-pick-foot">
          <span className="f12 t3 grow">{t('ip.picked', { n: picked.length })}</span>
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-sec"
            onClick={() => setMarked([])}
          >
            {t('ob.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-pri"
            onClick={() => {
              p.onAsk?.(picked);
              setMarked([]);
            }}
          >
            <SparkleOutlineIcon width={12} height={12} />
            {t('ip.point')}
          </button>
        </div>
      ) : null}
    </section>
  );
}
