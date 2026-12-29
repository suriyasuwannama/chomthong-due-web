import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { todayBkk } from '../utils/clinical';

const THAI_MONTHS = [
  'มกราคม',
  'กุมภาพันธ์',
  'มีนาคม',
  'เมษายน',
  'พฤษภาคม',
  'มิถุนายน',
  'กรกฎาคม',
  'สิงหาคม',
  'กันยายน',
  'ตุลาคม',
  'พฤศจิกายน',
  'ธันวาคม',
];

const THAI_WEEKDAYS = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];

function isoToThaiSlash(iso: string): string {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!m) return iso;
  const ceYear = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!ceYear || !month || !day) return iso;
  const dd = String(day).padStart(2, '0');
  const mm = String(month).padStart(2, '0');
  const beYear = ceYear + 543;
  return `${dd}/${mm}/${beYear}`;
}

function parseThaiSlashToIso(raw: string): string | null {
  const s = raw.trim();
  if (!s) return '';
  let d = 0;
  let m = 0;
  let y = 0;

  const sepMatch = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(s);
  if (sepMatch) {
    d = Number(sepMatch[1]);
    m = Number(sepMatch[2]);
    y = Number(sepMatch[3]);
  } else {
    const compactMatch = /^(\d{2})(\d{2})(\d{4})$/.exec(s);
    if (!compactMatch) return null;
    d = Number(compactMatch[1]);
    m = Number(compactMatch[2]);
    y = Number(compactMatch[3]);
  }

  const ceYear = y >= 2400 ? y - 543 : y;
  if (ceYear < 1900 || ceYear > 2200 || m < 1 || m > 12 || d < 1 || d > 31) {
    return null;
  }
  const dt = new Date(Date.UTC(ceYear, m - 1, d));
  if (
    dt.getUTCFullYear() !== ceYear ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return `${ceYear}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function parseIsoParts(iso: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec((iso || '').trim());
  if (!m) return null;
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

interface ThaiDateInputProps {
  id?: string;
  value: string;
  onChange: (isoDate: string) => void;
  disabled?: boolean;
  required?: boolean;
  min?: string;
  max?: string;
  className?: string;
  style?: React.CSSProperties;
  placeholder?: string;
}

export function ThaiDateInput({
  id,
  value,
  onChange,
  disabled,
  required,
  min,
  max,
  className = 'input',
  style,
  placeholder = 'วว/ดด/พ.ศ.',
}: ThaiDateInputProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const [focused, setFocused] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  const todayIso = todayBkk();
  const initialParts = parseIsoParts(value) || parseIsoParts(todayIso) || {
    year: 2026,
    month: 12,
    day: 29,
  };
  const [viewYear, setViewYear] = useState(initialParts.year);
  const [viewMonth, setViewMonth] = useState(initialParts.month); // 1..12

  const displayText = focused ? draftText : isoToThaiSlash(value);

  const openPicker = () => {
    if (disabled) return;
    const parts = parseIsoParts(value) || parseIsoParts(todayIso);
    if (parts) {
      setViewYear(parts.year);
      setViewMonth(parts.month);
    }
    if (wrapRef.current) {
      const rect = wrapRef.current.getBoundingClientRect();
      const popWidth = 286;
      const popHeight = 320;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const left = Math.max(8, Math.min(rect.left, vw - popWidth - 8));
      const spaceBelow = vh - rect.bottom;
      const top =
        spaceBelow >= popHeight || spaceBelow >= rect.top
          ? Math.min(rect.bottom + 4, vh - popHeight - 8)
          : Math.max(8, rect.top - popHeight - 4);
      setPos({ top, left });
    }
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      if (
        wrapRef.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onScrollOrResize = () => {
      if (!wrapRef.current) return;
      const rect = wrapRef.current.getBoundingClientRect();
      const popWidth = 286;
      const popHeight = 320;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const left = Math.max(8, Math.min(rect.left, vw - popWidth - 8));
      const spaceBelow = vh - rect.bottom;
      const top =
        spaceBelow >= popHeight || spaceBelow >= rect.top
          ? Math.min(rect.bottom + 4, vh - popHeight - 8)
          : Math.max(8, rect.top - popHeight - 4);
      setPos({ top, left });
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [open]);

  const isDateDisabled = (iso: string) => {
    if (min && iso < min) return true;
    if (max && iso > max) return true;
    return false;
  };

  const handleTextChange = (raw: string) => {
    setDraftText(raw);
    if (!raw.trim()) {
      onChange('');
      return;
    }
    const parsed = parseThaiSlashToIso(raw);
    if (parsed && !isDateDisabled(parsed)) {
      onChange(parsed);
    }
  };

  const handleBlur = () => {
    const parsed = parseThaiSlashToIso(draftText);
    if (parsed === '') {
      onChange('');
    } else if (parsed && !isDateDisabled(parsed)) {
      onChange(parsed);
    }
    setFocused(false);
  };

  const goPrevMonth = () => {
    if (viewMonth === 1) {
      setViewMonth(12);
      setViewYear((y) => y - 1);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const goNextMonth = () => {
    if (viewMonth === 12) {
      setViewMonth(1);
      setViewYear((y) => y + 1);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const firstDayOfWeek = new Date(Date.UTC(viewYear, viewMonth - 1, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(viewYear, viewMonth, 0)).getUTCDate();
  const cells: Array<number | null> = [];
  for (let i = 0; i < firstDayOfWeek; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);

  const todayDisabled = isDateDisabled(todayIso);

  return (
    <div
      ref={wrapRef}
      className="thai-date-wrap"
      style={style?.width ? { width: style.width } : undefined}
    >
      <input
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        className={className}
        style={{ ...style, paddingRight: 34 }}
        disabled={disabled}
        required={required}
        placeholder={placeholder}
        value={displayText}
        onFocus={() => {
          setDraftText(isoToThaiSlash(value));
          setFocused(true);
        }}
        onChange={(e) => handleTextChange(e.target.value)}
        onBlur={handleBlur}
      />
      <button
        type="button"
        className="thai-date-btn"
        disabled={disabled}
        aria-label="เลือกวันที่ (พ.ศ.)"
        onClick={() => (open ? setOpen(false) : openPicker())}
      >
        <Calendar size={15} />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            className="thai-date-popover"
            style={{ top: pos.top, left: pos.left }}
            role="dialog"
            aria-label="ปฏิทิน พ.ศ."
          >
            <div className="thai-date-head">
              <button
                type="button"
                className="thai-date-nav"
                onClick={goPrevMonth}
                aria-label="เดือนก่อนหน้า"
              >
                <ChevronLeft size={16} />
              </button>
              <div className="thai-date-title">
                {THAI_MONTHS[viewMonth - 1]} {viewYear + 543}
              </div>
              <button
                type="button"
                className="thai-date-nav"
                onClick={goNextMonth}
                aria-label="เดือนถัดไป"
              >
                <ChevronRight size={16} />
              </button>
            </div>

            <div className="thai-date-weekdays">
              {THAI_WEEKDAYS.map((w) => (
                <div key={w}>{w}</div>
              ))}
            </div>

            <div className="thai-date-grid">
              {cells.map((day, idx) => {
                if (day === null) return <div key={`e-${idx}`} />;
                const iso = `${viewYear}-${String(viewMonth).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                const isSelected = value === iso;
                const isToday = todayIso === iso;
                const cellDisabled = isDateDisabled(iso);
                return (
                  <button
                    key={iso}
                    type="button"
                    disabled={cellDisabled}
                    className={`thai-date-cell${isSelected ? ' selected' : ''}${isToday ? ' today' : ''}`}
                    onClick={() => {
                      onChange(iso);
                      setDraftText(isoToThaiSlash(iso));
                      setOpen(false);
                    }}
                  >
                    {day}
                  </button>
                );
              })}
            </div>

            <div className="thai-date-foot">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={todayDisabled}
                onClick={() => {
                  onChange(todayIso);
                  setDraftText(isoToThaiSlash(todayIso));
                  setOpen(false);
                }}
              >
                วันนี้ ({isoToThaiSlash(todayIso)})
              </button>
              {!required && value && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    onChange('');
                    setDraftText('');
                    setOpen(false);
                  }}
                >
                  ล้าง
                </button>
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
