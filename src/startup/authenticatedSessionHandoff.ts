export const AUTHENTICATED_SESSION_HANDOFF_MAX_AGE_MS = 30_000;
const MAX_DATE_TIMESTAMP_MS = 8_640_000_000_000_000;

export interface AuthenticatedSessionHandoff {
  accountId: string;
  token: string;
  expiresAt: number | null;
  committedAt: number;
}

export const parseSessionExpiryMs = (value: unknown): number | null => {
  if (value === undefined || value === null || value === '') return null;

  const raw = String(value).trim();
  let expiresAt: number;
  if (typeof value === 'number' || /^\d+$/.test(raw)) {
    const numeric = typeof value === 'number' ? value : Number(raw);
    expiresAt = numeric < 100_000_000_000 ? numeric * 1_000 : numeric;
  } else {
    expiresAt = Date.parse(raw);
  }
  return Math.abs(expiresAt) <= MAX_DATE_TIMESTAMP_MS ? expiresAt : null;
};

export const createAuthenticatedSessionHandoff = ({
  accountId,
  token,
  expiresAt,
  now = Date.now(),
}: {
  accountId: unknown;
  token: unknown;
  expiresAt?: unknown;
  now?: number;
}): AuthenticatedSessionHandoff | null => {
  const normalizedAccountId = String(accountId ?? '').trim();
  const normalizedToken = String(token ?? '').trim();
  const normalizedExpiry = parseSessionExpiryMs(expiresAt);

  if (!normalizedAccountId || !normalizedToken) return null;
  if (normalizedExpiry !== null && normalizedExpiry <= now) return null;

  return {
    accountId: normalizedAccountId,
    token: normalizedToken,
    expiresAt: normalizedExpiry,
    committedAt: now,
  };
};

export const isAuthenticatedSessionHandoffValid = (
  handoff: AuthenticatedSessionHandoff | null | undefined,
  {
    storedToken,
    now = Date.now(),
  }: {
    storedToken: string | null | undefined;
    now?: number;
  },
): handoff is AuthenticatedSessionHandoff => Boolean(
  handoff
  && handoff.accountId
  && handoff.token
  && handoff.token === storedToken
  && now >= handoff.committedAt
  && now - handoff.committedAt <= AUTHENTICATED_SESSION_HANDOFF_MAX_AGE_MS
  && (handoff.expiresAt === null || handoff.expiresAt > now)
);
