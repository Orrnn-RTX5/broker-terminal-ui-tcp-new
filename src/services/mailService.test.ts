import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiClient } from '../api/client';
import { API_V2_BASE_URL } from '../config/api';
import {
  MailServiceError,
  deleteMailMessage,
  fetchMailMessages,
  markMailMessageRead,
  normalizeMailMessage,
  normalizeMailMessageList,
  replyToMailMessage,
} from './mailService';

describe('mailService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes flexible mail message payloads and filters invalid entries', () => {
    const messages = normalizeMailMessageList({
      messages: [
        {
          id: 42,
          subject: 'Margin notice',
          body: 'Please review your free margin.',
          from: 'Risk Desk',
          to: '10001',
          is_read: false,
          created_at: 1_763_860_000,
        },
        {
          mail_id: 'msg-9',
          title: 'Account update',
          content: 'Leverage updated',
          sender: 'Support',
          read_at: 1_763_860_500_000,
          createdAt: '2026-11-23T01:00:00Z',
        },
        { id: null, subject: 'Missing ID' },
        { id: 99 },
      ],
    });

    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({
      id: 42,
      subject: 'Margin notice',
      body: 'Please review your free margin.',
      from: 'Risk Desk',
      to: '10001',
      read: false,
      createdAt: 1_763_860_000_000,
      readAt: null,
    });
    expect(messages[1]).toMatchObject({
      id: 'msg-9',
      subject: 'Account update',
      body: 'Leverage updated',
      from: 'Support',
      read: true,
      readAt: 1_763_860_500_000,
    });
    expect(normalizeMailMessage(null)).toBeNull();
    expect(normalizeMailMessage({ id: '0042', subject: 'Leading zero', body: 'Keep string' })).toMatchObject({
      id: '0042',
    });
    expect(normalizeMailMessage({ id: '42', subject: 'Canonical int', body: 'Normalize int' })).toMatchObject({
      id: 42,
    });
    expect(normalizeMailMessage({ id: '9007199254740993', subject: 'Huge ID', body: 'Keep string' })).toMatchObject({
      id: '9007199254740993',
    });
  });

  it('fetches mailbox messages from GET /api/v2/mail', async () => {
    const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValueOnce({
      data: [
        {
          id: 7,
          subject: 'Welcome',
          body: 'Account ready',
          from: 'Broker Desk',
          read: false,
          created_at: 1_763_860_000,
        },
      ],
    });

    const result = await fetchMailMessages({ limit: 50, unreadOnly: true });
    expect(getSpy).toHaveBeenCalledWith('/mail?limit=50&unread=true', {
      baseUrl: API_V2_BASE_URL,
      cache: 'no-store',
      signal: undefined,
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.id).toBe(7);
  });

  it('marks messages read via POST /api/v2/mail/{id}/read', async () => {
    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValueOnce({
      id: 7,
      read: true,
      read_at: 1_763_860_100,
    });

    const result = await markMailMessageRead(7);
    expect(postSpy).toHaveBeenCalledWith('/mail/7/read', {}, {
      baseUrl: API_V2_BASE_URL,
      signal: undefined,
    });
    expect(result).toEqual({
      id: 7,
      read: true,
      readAt: 1_763_860_100_000,
    });
  });

  it('deletes messages via DELETE /api/v2/mail/{id}', async () => {
    const deleteSpy = vi.spyOn(apiClient, 'delete').mockResolvedValueOnce({
      id: 7,
      status: 'deleted',
    });

    const result = await deleteMailMessage(7);
    expect(deleteSpy).toHaveBeenCalledWith('/mail/7', {
      baseUrl: API_V2_BASE_URL,
      signal: undefined,
    });
    expect(result).toEqual({ id: 7, status: 'deleted' });
  });

  it('sends replies via POST /api/v2/mail/reply and validates input', async () => {
    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValueOnce({
      id: 12,
      subject: 'Re: Welcome',
      body: 'Thanks!',
      from: '10001',
      read: true,
      reply_to_id: 7,
      created_at: 1_763_860_200,
    });

    const reply = await replyToMailMessage({ id: 7, subject: 'Re: Welcome', body: '  Thanks!  ' });
    expect(postSpy).toHaveBeenCalledWith('/mail/reply', {
      mail_id: 7,
      id: 7,
      subject: 'Re: Welcome',
      body: 'Thanks!',
    }, {
      baseUrl: API_V2_BASE_URL,
      signal: undefined,
    });
    expect(reply).toMatchObject({ id: 12, replyToId: 7, body: 'Thanks!' });

    await expect(replyToMailMessage({ id: 7, body: '   ' })).rejects.toMatchObject({
      name: 'MailServiceError',
      kind: 'validation',
    });
  });

  it('preserves string reply target IDs such as "0042" and "42"', async () => {
    const postSpy = vi.spyOn(apiClient, 'post')
      .mockResolvedValueOnce({
        id: 21,
        subject: 'Re: Zero-padded',
        body: 'First reply',
        from: '10001',
        read: true,
        reply_to_id: '0042',
        created_at: 1_763_860_300,
      })
      .mockResolvedValueOnce({
        id: 22,
        subject: 'Re: Numeric string',
        body: 'Second reply',
        from: '10001',
        read: true,
        reply_to_id: '42',
        created_at: 1_763_860_400,
      });

    const first = await replyToMailMessage({ id: '0042', body: 'First reply' });
    expect(postSpy).toHaveBeenNthCalledWith(1, '/mail/reply', {
      mail_id: '0042',
      id: '0042',
      body: 'First reply',
    }, {
      baseUrl: API_V2_BASE_URL,
      signal: undefined,
    });
    expect(first).toMatchObject({ id: 21, replyToId: '0042' });

    await replyToMailMessage({ id: '42', body: 'Second reply' });
    expect(postSpy).toHaveBeenNthCalledWith(2, '/mail/reply', {
      mail_id: '42',
      id: '42',
      body: 'Second reply',
    }, {
      baseUrl: API_V2_BASE_URL,
      signal: undefined,
    });
  });

  it('maps 401 to unauthenticated, 403 to forbidden, and 404/503 to unavailable errors', async () => {
    vi.spyOn(apiClient, 'get')
      .mockRejectedValueOnce(new ApiError(401, 'Unauthorized'))
      .mockRejectedValueOnce(new ApiError(403, 'Forbidden'))
      .mockRejectedValueOnce(new ApiError(404, 'Not Found'))
      .mockRejectedValueOnce(new ApiError(503, 'Service Unavailable'));

    await expect(fetchMailMessages()).rejects.toMatchObject({
      name: 'MailServiceError',
      kind: 'unauthenticated',
      status: 401,
    } satisfies Partial<MailServiceError>);
    await expect(fetchMailMessages()).rejects.toMatchObject({
      name: 'MailServiceError',
      kind: 'forbidden',
      status: 403,
      message: 'Forbidden',
    } satisfies Partial<MailServiceError>);
    await expect(fetchMailMessages()).rejects.toMatchObject({
      name: 'MailServiceError',
      kind: 'unavailable',
      status: 404,
    } satisfies Partial<MailServiceError>);
    await expect(fetchMailMessages()).rejects.toMatchObject({
      name: 'MailServiceError',
      kind: 'unavailable',
      status: 503,
    } satisfies Partial<MailServiceError>);
  });
});
