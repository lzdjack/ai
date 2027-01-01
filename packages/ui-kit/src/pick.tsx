// The design's select (cc-select) with its own menu, used where a native <select> cannot show the
// option rows of the designs (a name with a sub line, an avatar).
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { CheckIcon, ChevronDownIcon } from './icons.tsx';

/** Where a menu hanging under its button fits: below, else above, else on the roomier side with
 *  its height capped to that room (it scrolls). Clipping ancestors (a dialog body) count as edges. */
function place(menu: HTMLElement): { up: boolean; max?: number } {
  const m = menu.getBoundingClientRect();
  let top = 0;
  let bottom = window.innerHeight;
  for (let e = menu.parentElement; e; e = e.parentElement) {
    if (getComputedStyle(e).overflowY === 'visible') continue;
    const r = e.getBoundingClientRect();
    top = Math.max(top, r.top);
    bottom = Math.min(bottom, r.bottom);
  }
  const anchor = menu.parentElement!.getBoundingClientRect();
  const below = bottom - anchor.bottom - 6 - 8;
  const above = anchor.top - top - 6 - 8;
  if (m.height <= below) return { up: false };
  if (m.height <= above) return { up: true };
  return above > below ? { up: true, max: above } : { up: false, max: below };
}

/** A select of the design (cc-select) with its menu. */
export function Pick<K extends string>(p: {
  value: K;
  /** what the closed select shows instead of the chosen option's label (an avatar and a sub line) */
  face?: ReactNode;
  options: readonly (readonly [K, ReactNode])[];
  /** 能选几个：选着的都打勾，点一下选上或者去掉，菜单留着 */
  many?: readonly K[];
  /** shown before the chosen option */
  prefix?: string;
  disabled?: boolean;
  label?: string;
  className?: string;
  style?: CSSProperties;
  onChange: (v: K) => void;
}) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<{ up: boolean; max?: number }>({ up: false });
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => setAt(open && menu.current ? place(menu.current) : { up: false }), [open]);
  const shown = p.options.find(([k]) => k === p.value)?.[1] ?? p.value;
  return (
    <span
      style={{ position: 'relative', ...p.style }}
      onKeyDown={(e) => {
        // only the menu closes, not the dialog it is in
        if (!open || e.key !== 'Escape') return;
        e.stopPropagation();
        setOpen(false);
      }}
    >
      <button
        type="button"
        className={`cc-select ${p.className ?? 'cc-select-sm'}`}
        style={{ width: '100%' }}
        aria-expanded={open}
        aria-label={p.label}
        disabled={p.disabled}
        onClick={() => setOpen(!open)}
      >
        {p.face ?? (
          <span className="cc-sel-val">
            {p.prefix}
            {shown}
          </span>
        )}
        <span className="cc-sel-sp" />
        <span className="cc-sel-caret">
          <ChevronDownIcon width={13} height={13} />
        </span>
      </button>
      {open ? (
        <>
          <div className="ik-popscrim" onClick={() => setOpen(false)} />
          <div
            ref={menu}
            className={`cc-menu ik-pop${at.up ? ' is-up' : ''}`}
            style={{
              right: 0,
              minWidth: '100%',
              ...(at.max ? { maxHeight: at.max, overflowY: 'auto', flexWrap: 'nowrap' } : {}),
            }}
          >
            {p.options.map(([k, label]) => {
              const on = p.many ? p.many.includes(k) : k === p.value;
              return (
                <button
                  key={k}
                  type="button"
                  className={`cc-menu-item${on ? ' is-selected' : ''}`}
                  {...(p.many ? { role: 'checkbox', 'aria-checked': on } : {})}
                  onClick={() => {
                    if (p.many) return p.onChange(k);
                    setOpen(false);
                    if (!on) p.onChange(k);
                  }}
                >
                  {p.many ? (
                    <span className="cc-mi-ck">
                      {on ? <CheckIcon width={12} height={12} /> : null}
                    </span>
                  ) : null}
                  {label}
                </button>
              );
            })}
          </div>
        </>
      ) : null}
    </span>
  );
}
