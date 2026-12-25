// Shared pieces of the Foxrain window: icons, logo, money and date formatting,
// colors, charts and the dialog wrapper. Matches design/approved (Krowsingre Publishing).
import { useEffect, useRef, type ReactNode } from 'react';
import type { DayTotals } from '../../../../shared/ledger';
import { ICON_PATHS, LOGO_PATHS, sparkPoints, type IconName } from '../../../../shared/format';
export * from '../../../../shared/format';


export function Icon({ name }: { name: IconName }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}

/** The Foxrain mark and name. With onToggle, the fox folds the menu away and back (Ctrl+\\). */
export function Logo({ collapsed, onToggle }: { collapsed?: boolean; onToggle?: () => void } = {}) {
  const mark = (
    <svg viewBox="0 0 40 40" role="img" aria-label={onToggle ? undefined : 'Foxrain logo'} aria-hidden={onToggle ? true : undefined}>
      {LOGO_PATHS.map((p) => <path key={p.d} fill={p.fill} d={p.d} />)}
    </svg>
  );
  return (
    <div className="brand">
      {onToggle ? (
        <button
          type="button"
          className="brand-toggle"
          onClick={onToggle}
          aria-label={collapsed ? 'Expand menu' : 'Collapse menu'}
          aria-expanded={!collapsed}
          title={`${collapsed ? 'Expand' : 'Collapse'} menu (Ctrl+\\)`}
        >
          {mark}
        </button>
      ) : mark}
      {!collapsed && 'Foxrain'}
    </div>
  );
}

/** Running total across the period, drawn as a small area chart. */
export function Spark({ days, from, to, pick, color, id, label }: {
  days: DayTotals[];
  from: string;
  to: string;
  pick: (d: DayTotals) => number;
  color: string;
  id: string;
  label: string;
}) {
  const pts = sparkPoints(days, from, to, pick);
  if (!pts) return null;
  return (
    <svg className="spark" viewBox="0 0 120 44" preserveAspectRatio="none" role="img" aria-label={label}>
      <defs>
        <linearGradient id={`g${id}`} x2="0" y2="1">
          <stop stopColor={color} stopOpacity=".19" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={`0,44 ${pts} 120,44`} fill={`url(#g${id})`} />
      <polyline points={pts} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}

/** A modal dialog: Escape and the close button dismiss it, focus returns to what opened it. */
export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    const opener = document.activeElement as HTMLElement | null;
    d.showModal();
    return () => {
      if (d.open) d.close();
      opener?.focus?.();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={wide ? 'wide-dialog' : ''}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="dialog-head">
        <h2>{title}</h2>
        <button className="icon" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      {children}
    </dialog>
  );
}

