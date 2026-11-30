import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Calendar, ChevronLeft, ChevronRight, Flag, X } from 'lucide-react';
import { useUiTranslation } from '../../../hooks/useUiTranslation';

export interface ReplayDatePickerModalProps {
  open: boolean;
  initialTimeSec: number | null;
  onSelectDate: (timeSec: number) => void;
  onSelectFirstAvailable: () => void;
  onClose: () => void;
}

interface ParsedDateYmd {
  year: number;
  month: number; // 0-indexed (0..11)
  day: number;
}

interface ParsedTimeHm {
  hours: number;
  minutes: number;
}

interface CalendarCell {
  isoDate: string;
  year: number;
  month: number;
  day: number;
  inCurrentMonth: boolean;
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

const pad2 = (value: number): string => String(value).padStart(2, '0');

const formatYmd = (year: number, monthIndex: number, day: number): string => (
  `${String(year).padStart(4, '0')}-${pad2(monthIndex + 1)}-${pad2(day)}`
);

const parseDateYmd = (value: string): ParsedDateYmd | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  if (year < 1970 || year > 2100 || month < 0 || month > 11 || day < 1 || day > 31) {
    return null;
  }
  const verify = new Date(Date.UTC(year, month, day));
  if (
    verify.getUTCFullYear() !== year
    || verify.getUTCMonth() !== month
    || verify.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
};

const parseTimeHm = (value: string): ParsedTimeHm | null => {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  return {
    hours: Number(match[1]),
    minutes: Number(match[2]),
  };
};

const deriveInitialFields = (initialTimeSec: number | null) => {
  const hasInitial = typeof initialTimeSec === 'number' && Number.isFinite(initialTimeSec) && initialTimeSec > 0;
  const date = hasInitial ? new Date(initialTimeSec * 1000) : new Date();
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const hours = hasInitial ? date.getUTCHours() : 0;
  const minutes = hasInitial ? date.getUTCMinutes() : 0;
  return {
    dateText: formatYmd(year, month, day),
    timeText: `${pad2(hours)}:${pad2(minutes)}`,
    viewYear: year,
    viewMonth: month,
  };
};

const buildCalendarCells = (viewYear: number, viewMonth: number): CalendarCell[] => {
  const firstOfMonth = new Date(Date.UTC(viewYear, viewMonth, 1));
  const startOffset = (firstOfMonth.getUTCDay() + 6) % 7; // Monday = 0
  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i += 1) {
    const cellDate = new Date(Date.UTC(viewYear, viewMonth, 1 - startOffset + i));
    const year = cellDate.getUTCFullYear();
    const month = cellDate.getUTCMonth();
    const day = cellDate.getUTCDate();
    cells.push({
      isoDate: formatYmd(year, month, day),
      year,
      month,
      day,
      inCurrentMonth: year === viewYear && month === viewMonth,
    });
  }
  return cells;
};

const ReplayDatePickerDialogContent: React.FC<Omit<ReplayDatePickerModalProps, 'open'>> = ({
  initialTimeSec,
  onSelectDate,
  onSelectFirstAvailable,
  onClose,
}) => {
  const tr = useUiTranslation();
  const titleId = useId();
  const dateInputId = useId();
  const timeInputId = useId();
  const dateInputRef = useRef<HTMLInputElement>(null);

  const initial = useMemo(() => deriveInitialFields(initialTimeSec), [initialTimeSec]);
  const [dateText, setDateText] = useState<string>(initial.dateText);
  const [timeText, setTimeText] = useState<string>(initial.timeText);
  const [viewYear, setViewYear] = useState<number>(initial.viewYear);
  const [viewMonth, setViewMonth] = useState<number>(initial.viewMonth);

  const todayIso = useMemo(() => {
    const now = new Date();
    return formatYmd(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  }, []);

  useEffect(() => {
    dateInputRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [onClose]);

  const parsedDate = useMemo(() => parseDateYmd(dateText), [dateText]);
  const parsedTime = useMemo(() => parseTimeHm(timeText), [timeText]);
  const isValid = parsedDate !== null && parsedTime !== null;
  const selectedIso = parsedDate ? formatYmd(parsedDate.year, parsedDate.month, parsedDate.day) : null;

  const calendarCells = useMemo(
    () => buildCalendarCells(viewYear, viewMonth),
    [viewYear, viewMonth],
  );

  const handleDateChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const next = event.target.value;
    setDateText(next);
    const parsed = parseDateYmd(next);
    if (parsed) {
      setViewYear(parsed.year);
      setViewMonth(parsed.month);
    }
  }, []);

  const handleTimeChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    setTimeText(event.target.value);
  }, []);

  const handlePrevMonth = useCallback(() => {
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  }, [viewMonth]);

  const handleNextMonth = useCallback(() => {
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  }, [viewMonth]);

  const handleDaySelect = useCallback((cell: CalendarCell) => {
    setDateText(cell.isoDate);
    if (!cell.inCurrentMonth) {
      setViewYear(cell.year);
      setViewMonth(cell.month);
    }
  }, []);

  const handleSubmit = useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      if (!parsedDate || !parsedTime) return;
      const utcMs = Date.UTC(
        parsedDate.year,
        parsedDate.month,
        parsedDate.day,
        parsedTime.hours,
        parsedTime.minutes,
        0,
      );
      onSelectDate(Math.floor(utcMs / 1000));
    },
    [onSelectDate, parsedDate, parsedTime],
  );

  const stopPropagation = useCallback((event: React.SyntheticEvent) => {
    event.stopPropagation();
  }, []);

  const dialog = (
    <div
      className="fixed inset-0 z-[1050] flex items-center justify-center p-3"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.48)' }}
      onPointerDown={stopPropagation}
      onMouseDown={stopPropagation}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="bar-replay-date-picker-modal"
        className="w-[340px] max-w-[calc(100vw-24px)] rounded-xl border p-4 select-none"
        style={{
          backgroundColor: 'var(--bg-secondary)',
          borderColor: 'var(--border-secondary)',
          color: 'var(--text-primary)',
          boxShadow: 'var(--shadow-xl)',
        }}
        onClick={stopPropagation}
        onPointerDown={stopPropagation}
        onMouseDown={stopPropagation}
      >
        {/* Header */}
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Calendar
              size={16}
              strokeWidth={1.9}
              aria-hidden="true"
              style={{ color: 'var(--drawing-tool-accent)' }}
            />
            <h2
              id={titleId}
              className="text-sm font-semibold"
              style={{ color: 'var(--text-primary)' }}
            >
              {tr('Select date')}
            </h2>
          </div>
          <button
            type="button"
            aria-label={tr('Close')}
            title={tr('Close')}
            onClick={onClose}
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded transition-colors hover:bg-[var(--bg-elevated)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--drawing-tool-accent)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X size={15} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate>
          {/* Date & Time inputs */}
          <div className="mb-3 grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <label
                htmlFor={dateInputId}
                className="text-[11px] font-medium"
                style={{ color: 'var(--text-secondary)' }}
              >
                {tr('Date')}
              </label>
              <input
                ref={dateInputRef}
                id={dateInputId}
                type="text"
                inputMode="numeric"
                data-testid="bar-replay-date-input"
                aria-label={tr('Date')}
                aria-invalid={parsedDate === null}
                placeholder="YYYY-MM-DD"
                value={dateText}
                onChange={handleDateChange}
                className="h-8 w-full rounded-md border px-2.5 text-xs focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--drawing-tool-accent)]"
                style={{
                  backgroundColor: 'var(--bg-primary)',
                  borderColor: parsedDate === null ? 'var(--color-loss)' : 'var(--border-secondary)',
                  color: 'var(--text-primary)',
                  fontFamily: 'var(--font-mono)',
                }}
              />
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor={timeInputId}
                className="text-[11px] font-medium"
                style={{ color: 'var(--text-secondary)' }}
              >
                {tr('Time (UTC)')}
              </label>
              <input
                id={timeInputId}
                type="text"
                inputMode="numeric"
                data-testid="bar-replay-time-input"
                aria-label={tr('Time')}
                aria-invalid={parsedTime === null}
                placeholder="HH:MM"
                value={timeText}
                onChange={handleTimeChange}
                className="h-8 w-full rounded-md border px-2.5 text-xs focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--drawing-tool-accent)]"
                style={{
                  backgroundColor: 'var(--bg-primary)',
                  borderColor: parsedTime === null ? 'var(--color-loss)' : 'var(--border-secondary)',
                  color: 'var(--text-primary)',
                  fontFamily: 'var(--font-mono)',
                }}
              />
            </div>
          </div>

          {/* Interactive Month Calendar */}
          <div
            className="mb-3 rounded-lg border p-2.5"
            style={{
              backgroundColor: 'var(--bg-tertiary)',
              borderColor: 'var(--border-primary)',
            }}
          >
            {/* Month navigation */}
            <div className="mb-2 flex items-center justify-between">
              <button
                type="button"
                data-testid="bar-replay-cal-prev"
                aria-label={tr('Previous month')}
                title={tr('Previous month')}
                onClick={handlePrevMonth}
                className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded transition-colors hover:bg-[var(--bg-elevated)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--drawing-tool-accent)]"
                style={{ color: 'var(--text-secondary)' }}
              >
                <ChevronLeft size={15} strokeWidth={2} aria-hidden="true" />
              </button>
              <span
                data-testid="bar-replay-cal-month-label"
                className="text-xs font-semibold"
                style={{ color: 'var(--text-primary)' }}
              >
                {`${tr(MONTH_NAMES[viewMonth])} ${viewYear}`}
              </span>
              <button
                type="button"
                data-testid="bar-replay-cal-next"
                aria-label={tr('Next month')}
                title={tr('Next month')}
                onClick={handleNextMonth}
                className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded transition-colors hover:bg-[var(--bg-elevated)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--drawing-tool-accent)]"
                style={{ color: 'var(--text-secondary)' }}
              >
                <ChevronRight size={15} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>

            {/* Weekday header (Mon–Sun) */}
            <div className="mb-1 grid grid-cols-7 gap-0.5 text-center">
              {WEEKDAY_LABELS.map((dayLabel) => (
                <div
                  key={dayLabel}
                  className="py-1 text-[10px] font-semibold uppercase"
                  style={{ color: 'var(--text-tertiary)' }}
                >
                  {tr(dayLabel)}
                </div>
              ))}
            </div>

            {/* Day grid */}
            <div className="grid grid-cols-7 gap-0.5" role="grid" aria-label={tr('Calendar')}>
              {calendarCells.map((cell) => {
                const isSelected = selectedIso === cell.isoDate;
                const isToday = todayIso === cell.isoDate;
                return (
                  <button
                    key={cell.isoDate}
                    type="button"
                    data-date={cell.isoDate}
                    aria-label={cell.isoDate}
                    aria-pressed={isSelected}
                    onClick={() => handleDaySelect(cell)}
                    className={[
                      'flex h-8 w-full cursor-pointer items-center justify-center rounded text-xs transition-colors',
                      'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--drawing-tool-accent)]',
                      isSelected ? 'font-semibold' : 'hover:bg-[var(--bg-elevated)]',
                    ].join(' ')}
                    style={
                      isSelected
                        ? {
                            backgroundColor: 'var(--drawing-tool-accent)',
                            color: '#ffffff',
                          }
                        : {
                            color: cell.inCurrentMonth
                              ? 'var(--text-primary)'
                              : 'var(--text-tertiary)',
                            opacity: cell.inCurrentMonth ? 1 : 0.45,
                            boxShadow: isToday
                              ? 'inset 0 0 0 1px var(--drawing-tool-accent)'
                              : undefined,
                          }
                    }
                  >
                    {cell.day}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Select the first available day button */}
          <button
            type="button"
            data-testid="bar-replay-first-available-day"
            onClick={onSelectFirstAvailable}
            className="mb-3 flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border text-xs font-medium transition-colors hover:bg-[var(--bg-elevated)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--drawing-tool-accent)]"
            style={{
              backgroundColor: 'var(--bg-tertiary)',
              borderColor: 'var(--border-secondary)',
              color: 'var(--text-primary)',
            }}
          >
            <Flag size={13} strokeWidth={1.9} aria-hidden="true" style={{ color: 'var(--drawing-tool-accent)' }} />
            <span>{tr('Select the first available day')}</span>
          </button>

          {/* Footer actions */}
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              data-testid="bar-replay-date-cancel"
              onClick={onClose}
              className="h-8 cursor-pointer rounded-md border px-3 text-xs font-medium transition-colors hover:bg-[var(--bg-elevated)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--drawing-tool-accent)]"
              style={{
                backgroundColor: 'transparent',
                borderColor: 'var(--border-secondary)',
                color: 'var(--text-secondary)',
              }}
            >
              {tr('Cancel')}
            </button>
            <button
              type="submit"
              data-testid="bar-replay-date-confirm"
              disabled={!isValid}
              className={[
                'h-8 rounded-md px-4 text-xs font-semibold transition-opacity',
                'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--drawing-tool-accent)]',
                isValid ? 'cursor-pointer hover:opacity-90' : 'cursor-not-allowed opacity-45',
              ].join(' ')}
              style={{
                backgroundColor: 'var(--drawing-tool-accent)',
                color: '#ffffff',
              }}
            >
              {tr('Select')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(dialog, document.body);
  }
  return dialog;
};

export const ReplayDatePickerModal: React.FC<ReplayDatePickerModalProps> = ({
  open,
  initialTimeSec,
  onSelectDate,
  onSelectFirstAvailable,
  onClose,
}) => {
  if (!open) return null;
  return (
    <ReplayDatePickerDialogContent
      key={initialTimeSec !== null ? String(initialTimeSec) : 'default'}
      initialTimeSec={initialTimeSec}
      onSelectDate={onSelectDate}
      onSelectFirstAvailable={onSelectFirstAvailable}
      onClose={onClose}
    />
  );
};
