import qrcode from 'qrcode-generator';
import { useEffect, useMemo, type ReactNode } from 'react';

const PATHS: Record<string, string> = {
  home: 'M3 11.5 12 4l9 7.5M5.5 10v9.5h13V10',
  map: 'M9 4 3.5 6.5v13L9 17l6 2.5 5.5-2.5V4L15 6.5 9 4Zm0 0v13m6-10.5v13',
  list: 'M8 6.5h12M8 12h12M8 17.5h12M4 6.5h.01M4 12h.01M4 17.5h.01',
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm-6.5 9a6.5 6.5 0 0 1 13 0M17 11a3 3 0 1 0-1.2-5.7M18 14.2a5.5 5.5 0 0 1 3.5 5.3',
  car: 'M4 16.5v2.5m16-2.5v2.5M3 16.5v-4l2-5.5h14l2 5.5v4H3Zm2.5-4.5h13M7 14.2h.01M17 14.2h.01',
  tree: 'M12 21v-6m0 0c-3.5 0-6-2.4-6-5.6C6 6 8.5 3 12 3s6 3 6 6.4c0 3.2-2.5 5.600-6 5.600Zm-3 6h6',
  swap: 'M7 4 3.500 7.500 7 11M3.500 7.500h13M17 13l3.500 3.500L17 20m3.500-3.500h-13',
  check: 'M4.500 12.500 10 18 19.500 6.500',
  phone: 'M5 4h4l1.500 4.500-2.200 1.600a11 11 0 0 0 5.600 5.600l1.600-2.200L20 15v4a1.500 1.500 0 0 1-1.600 1.500C10.300 20 4 13.700 3.500 5.600A1.500 1.500 0 0 1 5 4Z',
  plus: 'M12 5v14M5 12h14',
  x: 'M6 6l12 12M18 6 6 18',
  share: 'M12 15V4m0 0L8 8m4-4 4 4M5 13v6.500h14V13',
  pin: 'M12 21s7-6.200 7-11.500a7 7 0 1 0-14 0C5 14.800 12 21 12 21Zm0-9a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5Z',
  bell: 'M6 16.500V11a6 6 0 1 1 12 0v5.500l1.500 2h-15l1.500-2ZM10 20.500h4',
  chevron: 'M14.500 6 8.500 12l6 6',
  watch: 'M12 5.500c-5 0-8.500 6.500-8.500 6.500s3.500 6.500 8.500 6.500 8.500-6.500 8.500-6.500-3.500-6.500-8.500-6.500Zm0 9.500a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  locate: 'M12 3v3m0 12v3M3 12h3m12 0h3M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10Z',
};

export function Icon({ name, size = 22 }: { name: keyof typeof PATHS | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name] ?? ''} />
    </svg>
  );
}

export function Avatar({ emoji, color, size = 44, ring }: { emoji: string; color: string; size?: number; ring?: string }) {
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.5, background: `${color}22`, boxShadow: ring ? `0 0 0 3px ${ring}` : undefined }}>
      {emoji}
    </span>
  );
}

export function Initial({ name, color, size = 40 }: { name: string; color: string; size?: number }) {
  return <span className="avatar initial" style={{ width: size, height: size, fontSize: size * 0.42, background: color }}>{name.trim().slice(0, 1)}</span>;
}

export function Sheet({ title, onClose, children, wide }: { title: string; onClose(): void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', key);
    document.body.classList.add('locked');
    return () => { document.removeEventListener('keydown', key); document.body.classList.remove('locked'); };
  }, [onClose]);
  return (
    <div className="sheet-wrap" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <section className={`sheet${wide ? ' tall' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <header className="sheet-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="סגירה"><Icon name="x" /></button>
        </header>
        <div className="sheet-body">{children}</div>
      </section>
    </div>
  );
}

export function Chip({ on, onClick, children, tone }: { on?: boolean; onClick(): void; children: ReactNode; tone?: 'ok' }) {
  return (
    <button type="button" className={`chip${on ? ' on' : ''}${tone ? ` ${tone}` : ''}`} aria-pressed={!!on} onClick={onClick}>
      {children}
    </button>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function QR({ text }: { text: string }) {
  const svg = useMemo(() => {
    const q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  }, [text]);
  return <div className="qr" role="img" aria-label="קוד QR" dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** The mark of the app: a ring that closes around a check when everything is confirmed. */
export function Seal({ status }: { status: 'ok' | 'active' | 'ask' | 'alarm' }) {
  return (
    <svg className={`seal ${status}`} viewBox="0 0 120 120" aria-hidden="true">
      <circle className="seal-ring" cx="60" cy="60" r="50" />
      {status === 'ok' && <path className="seal-mark" d="M38 62 53 77 83 43" />}
      {status === 'active' && <><circle className="seal-dot" cx="60" cy="60" r="9" /><circle className="seal-pulse" cx="60" cy="60" r="22" /></>}
      {status === 'ask' && <path className="seal-mark" d="M47 47c0-8 6-13 13-13s13 5 13 12c0 9-13 10-13 20m0 12v.5" />}
      {status === 'alarm' && <path className="seal-mark" d="M60 33v34m0 15v.5" />}
    </svg>
  );
}
