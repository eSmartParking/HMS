import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const OPTION_LABELS: Record<string, string> = { upi: 'UPI' };

/** Turns a stored value such as `bank_transfer` into the text shown to staff: `Bank transfer`. */
export function optionLabel(value: string) {
  return OPTION_LABELS[value] || value.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
}

type Props = {
  /** Field name; when set, the chosen value is submitted with the surrounding form. */
  name?: string;
  /** Either plain values, or [value, text] pairs. */
  options: any[];
  value?: string;
  defaultValue?: any;
  onChange?: (value: string) => void;
  required?: boolean;
  /** Shows a "None" row to clear the choice. Defaults to on for optional fields. */
  clearable?: boolean;
  placeholder?: string;
  /** Spoken name, for dropdowns that have no visible label. */
  label?: string;
  compact?: boolean;
};

/** The one dropdown used on every page. Lists longer than seven rows get a search box. */
export function Dropdown({ name, options, value, defaultValue, onChange, required = false, clearable, placeholder = 'Select…', label, compact = false }: Props) {
  const opts: string[][] = options.map(o => Array.isArray(o) ? [String(o[0]), String(o[1])] : [String(o), optionLabel(String(o))]);
  const [inner, setInner] = useState(String(defaultValue ?? ''));
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState<React.CSSProperties>({});
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  const current = value !== undefined ? value : inner;
  const selected = opts.find(o => o[0] === current);
  const all = (clearable ?? !required) ? [['', 'None'], ...opts] : opts;
  const term = query.trim().toLowerCase();
  const shown = term ? opts.filter(o => o[1].toLowerCase().includes(term)) : all;

  function show() {
    // The list is drawn over the page at the button's position, so tables and dialogs cannot cut it off.
    const r = button.current!.getBoundingClientRect();
    const below = window.innerHeight - r.bottom;
    const up = below < 240 && r.top > below;
    const width = Math.max(r.width, 200);
    setPlace({
      left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)), width,
      maxHeight: Math.max(120, Math.min(320, (up ? r.top : below) - 12)),
      ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }),
    });
    setQuery('');
    setActive(Math.max(0, all.findIndex(o => o[0] === current)));
    setOpen(true);
  }

  function pick(next: string) {
    if (value === undefined) setInner(next);
    onChange?.(next);
    setOpen(false);
    button.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    const width = window.innerWidth;
    const away = (e: MouseEvent) => { const t = e.target as Node; if (!button.current?.contains(t) && !menu.current?.contains(t)) setOpen(false); };
    const moved = (e: Event) => { if (!menu.current?.contains(e.target as Node)) setOpen(false); };
    // An on-screen keyboard changes only the height; that must not close the list.
    const resized = () => { if (window.innerWidth !== width) setOpen(false); };
    document.addEventListener('mousedown', away);
    window.addEventListener('scroll', moved, true);
    window.addEventListener('resize', resized);
    return () => {
      document.removeEventListener('mousedown', away);
      window.removeEventListener('scroll', moved, true);
      window.removeEventListener('resize', resized);
    };
  }, [open]);

  useEffect(() => {
    if (open) menu.current?.querySelector('[data-active="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active]);

  function onKey(e: React.KeyboardEvent) {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); show(); }
      return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(i => Math.min(shown.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(i => Math.max(0, i - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (shown[active]) pick(shown[active][0]); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); button.current?.focus(); }
    else if (e.key === 'Tab') setOpen(false);
  }

  const text = selected ? selected[1] : placeholder;
  return <span className={compact ? 'dropdown compact' : 'dropdown'}>
    <button type="button" ref={button} className="dropdown-button" aria-haspopup="listbox" aria-expanded={open}
      aria-label={label ? `${label}: ${text}` : undefined} onClick={() => open ? setOpen(false) : show()} onKeyDown={onKey}>
      <span className={selected ? undefined : 'placeholder'}>{text}</span><i className="dropdown-chevron" aria-hidden="true" />
    </button>
    {name && <input className="dropdown-value" name={name} value={current} required={required} tabIndex={-1} aria-hidden="true" autoComplete="off" onChange={() => {}} />}
    {open && createPortal(<div ref={menu} className="dropdown-menu" style={place}>
      {opts.length > 7 && <input className="dropdown-search" placeholder="Search…" aria-label="Search options" value={query}
        autoFocus={!window.matchMedia?.('(pointer: coarse)').matches}
        onChange={e => { setQuery(e.target.value); setActive(0); }} onKeyDown={onKey} />}
      <div className="dropdown-options" role="listbox">
        {shown.map((o, i) => <div key={o[0]} role="option" aria-selected={!!o[0] && o[0] === current} data-active={i === active}
          className={o[0] ? 'dropdown-option' : 'dropdown-option muted'} onMouseEnter={() => setActive(i)}
          onMouseDown={e => e.preventDefault()} onClick={() => pick(o[0])}>
          <span>{o[1]}</span>{!!o[0] && o[0] === current && <b aria-hidden="true">✓</b>}
        </div>)}
        {!shown.length && <div className="dropdown-empty">No matches</div>}
      </div>
    </div>, document.body)}
  </span>;
}
