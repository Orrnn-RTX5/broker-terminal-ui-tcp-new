import { ApiError, apiClient, type ApiRequestOptions } from '../api/client';
import { API_V2_BASE_URL } from '../config/api';

export interface MailMessage {
  id: number | string;
  subject: string;
  body: string;
  from: string;
  to: string;
  category: string;
  read: boolean;
  replyToId: number | string | null;
  createdAt: number;
  readAt: number | null;
}

export interface FetchMailQuery {
  limit?: number;
  offset?: number;
  unreadOnly?: boolean;
  signal?: AbortSignal;
}

export interface SendMailReplyInput {
  id: number | string;
  subject?: string;
  body: string;
}

export type MailErrorKind = 'unauthenticated' | 'forbidden' | 'unavailable' | 'validation' | 'failed';

export class MailServiceError extends Error {
  constructor(
    public readonly kind: MailErrorKind,
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'MailServiceError';
  }
}

const UNAUTHENTICATED_STATUSES = new Set([401]);
const UNAVAILABLE_STATUSES = new Set([404, 501, 502, 503]);

const mailV2Options = (options?: ApiRequestOptions): ApiRequestOptions => ({
  ...options,
  baseUrl: options?.baseUrl || API_V2_BASE_URL,
});

const toFiniteNumber = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

/** Converts unix seconds, unix milliseconds, or ISO timestamp into unix milliseconds. */
const toUnixMs = (value: unknown): number | null => {
  const num = toFiniteNumber(value);
  if (num !== null) {
    if (num <= 0) return null;
    return num < 100_000_000_000 ? Math.trunc(num * 1000) : Math.trunc(num);
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : null;
  }
  return null;
};

const toNormalizedId = (value: unknown): number | string | null => {
  if (typeof value === 'number') {
    const truncated = Math.trunc(value);
    return Number.isSafeInteger(truncated) && truncated > 0 ? truncated : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^[1-9]\d*$/.test(trimmed)) {
      const numeric = Number(trimmed);
      if (Number.isSafeInteger(numeric)) return numeric;
    }
    return trimmed;
  }
  return null;
};

const toReplyTargetId = (value: unknown): number | string | null => {
  if (typeof value === 'number') {
    const truncated = Math.trunc(value);
    return Number.isSafeInteger(truncated) && truncated > 0 ? truncated : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || null;
  }
  return null;
};

const toTrimmedString = (value: unknown): string => (
  typeof value === 'string' ? value.trim() : ''
);

const toBoolean = (value: unknown): boolean => {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1') return true;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === 'true' || normalized === 'read';
  }
  return false;
};

export const normalizeMailMessage = (raw: unknown): MailMessage | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;

  const id = toNormalizedId(record.id ?? record.mail_id ?? record.mailId ?? record.message_id ?? record.messageId);
  if (id === null) return null;

  const subject = toTrimmedString(record.subject ?? record.title);
  const body = toTrimmedString(record.body ?? record.content ?? record.message ?? record.text);
  if (!subject && !body) return null;

  const readAt = toUnixMs(record.read_at ?? record.readAt);
  const read = toBoolean(record.read ?? record.is_read ?? record.isRead) || readAt !== null;
  const senderLogin = toFiniteNumber(record.sender_login ?? record.senderLogin);
  const recipientLogin = toFiniteNumber(record.recipient_login ?? record.recipientLogin);

  return {
    id,
    subject: subject || '(No subject)',
    body,
    from:
      toTrimmedString(
        record.from
        ?? record.sender
        ?? record.from_name
        ?? record.fromName
        ?? record.sender_name
        ?? record.senderName
        ?? record.sender_user_id
        ?? record.senderUserId,
      )
      || (senderLogin !== null && senderLogin > 0 ? String(Math.trunc(senderLogin)) : 'Broker Desk'),
    to:
      toTrimmedString(
        record.to
        ?? record.recipient
        ?? record.to_name
        ?? record.toName
        ?? record.recipient_user_id
        ?? record.recipientUserId,
      )
      || (recipientLogin !== null && recipientLogin > 0 ? String(Math.trunc(recipientLogin)) : ''),
    category: toTrimmedString(record.category ?? record.type),
    read,
    replyToId: toNormalizedId(
      record.reply_to_id
      ?? record.replyToId
      ?? record.parent_id
      ?? record.parentId
      ?? record.parent_mail_id
      ?? record.parentMailId,
    ),
    createdAt: toUnixMs(record.created_at ?? record.createdAt ?? record.time ?? record.timestamp) ?? 0,
    readAt,
  };
};

export const normalizeMailMessageList = (payload: unknown): MailMessage[] => {
  const rows = Array.isArray(payload)
    ? payload
    : (payload && typeof payload === 'object')
      ? (
        (payload as { data?: unknown[]; messages?: unknown[]; mails?: unknown[]; items?: unknown[]; inbox?: unknown[] }).data
        ?? (payload as { messages?: unknown[] }).messages
        ?? (payload as { mails?: unknown[] }).mails
        ?? (payload as { items?: unknown[] }).items
        ?? (payload as { inbox?: unknown[] }).inbox
        ?? []
      )
      : [];

  if (!Array.isArray(rows)) return [];
  return rows
    .map(normalizeMailMessage)
    .filter((item): item is MailMessage => item !== null);
};

export const mapMailServiceError = (error: unknown): MailServiceError => {
  if (error instanceof MailServiceError) return error;
  if (error instanceof ApiError) {
    if (UNAUTHENTICATED_STATUSES.has(error.status)) {
      return new MailServiceError('unauthenticated', 'Authentication is required to access mailbox messages', error.status);
    }
    if (error.status === 403) {
      return new MailServiceError('forbidden', error.message || 'You do not have permission to perform this mailbox action', 403);
    }
    if (UNAVAILABLE_STATUSES.has(error.status)) {
      return new MailServiceError('unavailable', 'Mailbox service is unavailable on this server', error.status);
    }
    if (error.status === 400 || error.status === 422) {
      return new MailServiceError('validation', error.message || 'Invalid mailbox request', error.status);
    }
    return new MailServiceError('failed', error.message || 'Mailbox request failed', error.status);
  }
  return new MailServiceError('failed', error instanceof Error ? error.message : 'Mailbox request failed');
};

export async function fetchMailMessages(query?: FetchMailQuery): Promise<MailMessage[]> {
  const params = new URLSearchParams();
  if (typeof query?.limit === 'number' && Number.isFinite(query.limit) && query.limit > 0) {
    params.set('limit', String(Math.floor(query.limit)));
  }
  if (typeof query?.offset === 'number' && Number.isFinite(query.offset) && query.offset >= 0) {
    params.set('offset', String(Math.floor(query.offset)));
  }
  if (query?.unreadOnly) {
    params.set('unread', 'true');
  }
  const qs = params.toString();
  const path = qs ? `/mail?${qs}` : '/mail';

  try {
    const payload = await apiClient.get<unknown>(path, mailV2Options({
      cache: 'no-store',
      signal: query?.signal,
    }));
    return normalizeMailMessageList(payload);
  } catch (error) {
    throw mapMailServiceError(error);
  }
}

export async function markMailMessageRead(
  id: number | string,
  options?: { signal?: AbortSignal },
): Promise<{ id: number | string; read: boolean; readAt: number | null }> {
  const normalizedId = toNormalizedId(id);
  if (normalizedId === null) {
    throw new MailServiceError('validation', 'Valid message ID is required', 400);
  }

  try {
    const payload = await apiClient.post<{ id?: unknown; mail_id?: unknown; mailId?: unknown; read?: unknown; read_at?: unknown; readAt?: unknown }>(
      `/mail/${encodeURIComponent(String(normalizedId))}/read`,
      {},
      mailV2Options({ signal: options?.signal }),
    );
    const parsedId = toNormalizedId(payload?.id ?? payload?.mail_id ?? payload?.mailId) ?? normalizedId;
    const readAt = toUnixMs(payload?.read_at ?? payload?.readAt) ?? Date.now();
    return {
      id: parsedId,
      read: payload?.read !== undefined ? toBoolean(payload.read) : true,
      readAt,
    };
  } catch (error) {
    throw mapMailServiceError(error);
  }
}

export async function deleteMailMessage(
  id: number | string,
  options?: { signal?: AbortSignal },
): Promise<{ id: number | string; status: string }> {
  const normalizedId = toNormalizedId(id);
  if (normalizedId === null) {
    throw new MailServiceError('validation', 'Valid message ID is required', 400);
  }

  try {
    const payload = await apiClient.delete<{ id?: unknown; deleted_mail_id?: unknown; mail_id?: unknown; mailId?: unknown; status?: unknown }>(
      `/mail/${encodeURIComponent(String(normalizedId))}`,
      mailV2Options({ signal: options?.signal }),
    );
    return {
      id: toNormalizedId(payload?.id ?? payload?.deleted_mail_id ?? payload?.mail_id ?? payload?.mailId) ?? normalizedId,
      status: toTrimmedString(payload?.status) || 'deleted',
    };
  } catch (error) {
    throw mapMailServiceError(error);
  }
}

export async function replyToMailMessage(
  input: SendMailReplyInput,
  options?: { signal?: AbortSignal },
): Promise<MailMessage | null> {
  const replyTargetId = toReplyTargetId(input.id);
  const body = input.body.trim();
  const subject = input.subject?.trim() ?? '';

  if (replyTargetId === null || !body) {
    throw new MailServiceError('validation', 'Valid message ID and non-empty reply body are required', 400);
  }

  try {
    const payload = await apiClient.post<unknown>(
      '/mail/reply',
      {
        mail_id: replyTargetId,
        id: replyTargetId,
        ...(subject ? { subject } : {}),
        body,
      },
      mailV2Options({ signal: options?.signal }),
    );
    const candidate = payload && typeof payload === 'object' && 'data' in payload
      ? (payload as { data?: unknown }).data
      : payload;
    return normalizeMailMessage(candidate);
  } catch (error) {
    throw mapMailServiceError(error);
  }
}
