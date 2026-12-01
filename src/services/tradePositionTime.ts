type PositionTimeRecord = Record<string, unknown>;

const parseMt5UtcTimestampMs = (value: string): number | null => {
  const match = value.trim().match(/^(\d{4})\.(\d{1,2})\.(\d{1,2})(?:[ T](\d{1,2})(?::(\d{1,2})(?::(\d{1,2}))?)?)?$/);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4] ?? 0);
  const minute = Number(match[5] ?? 0);
  const second = Number(match[6] ?? 0);

  if (
    !Number.isInteger(year)
    || !Number.isInteger(month)
    || !Number.isInteger(day)
    || month < 1
    || month > 12
    || day < 1
    || day > 31
    || hour < 0
    || hour > 23
    || minute < 0
    || minute > 59
    || second < 0
    || second > 59
  ) {
    return null;
  }

  const timestampMs = Date.UTC(year, month - 1, day, hour, minute, second);
  return Number.isFinite(timestampMs) ? timestampMs : null;
};

const toIsoFromTradeTimestamp = (value: unknown): string | null => {
  if (value == null || value === '') return null;

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;

    const numeric = Number(trimmed);
    if (Number.isFinite(numeric)) {
      return toIsoFromTradeTimestamp(numeric);
    }

    const mt5UtcMs = parseMt5UtcTimestampMs(trimmed);
    if (mt5UtcMs !== null) {
      return new Date(mt5UtcMs).toISOString();
    }

    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
  }

  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;

  const milliseconds = numeric > 10_000_000_000_000
    ? Math.floor(numeric / 1000)
    : numeric > 1_000_000_000_000
      ? numeric
      : numeric * 1000;

  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

export const resolvePositionOpenTime = (
  record: PositionTimeRecord,
  fallbackIso?: string,
): string => {
  // Prefer authoritative broker execution timestamps over client click-time
  // admission metadata (chartEntryTime), which is kept only as a fallback until
  // the broker snapshot/event arrives.
  const candidates = [
    record.opened_at,
    record.openedAt,
    record.openTime,
    record.open_time,
    record.time_open,
    record.timeOpen,
    record.time_create_msc,
    record.time_create_ms,
    record.time_msc,
    record.time_create,
    record.timeCreate,
    record.time_ms,
    record.time,
    record.open_time_captured,
    record.time_setup_msc,
    record.time_setup,
    record.chartEntryTime,
    record.chart_entry_time,
  ];

  for (const candidate of candidates) {
    const iso = toIsoFromTradeTimestamp(candidate);
    if (iso) return iso;
  }

  const fallback = toIsoFromTradeTimestamp(fallbackIso);
  return fallback ?? new Date().toISOString();
};

export const resolveOptionalPositionTime = (value: unknown): string | undefined =>
  toIsoFromTradeTimestamp(value) ?? undefined;
