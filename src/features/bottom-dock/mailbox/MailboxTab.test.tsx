// @vitest-environment jsdom
import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../../store/useAppStore';

const { fetchMock, markReadMock, deleteMock, replyMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  markReadMock: vi.fn(),
  deleteMock: vi.fn(),
  replyMock: vi.fn(),
}));

vi.mock('../../../services/mailService', async () => {
  const actual = await vi.importActual<typeof import('../../../services/mailService')>('../../../services/mailService');
  return {
    ...actual,
    fetchMailMessages: fetchMock,
    markMailMessageRead: markReadMock,
    deleteMailMessage: deleteMock,
    replyToMailMessage: replyMock,
  };
});

import { MailServiceError } from '../../../services/mailService';
import { commitBrokerAccountSessionScope } from '../../../services/brokerSession';
import { MailboxTab } from './MailboxTab';

describe('MailboxTab', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    markReadMock.mockReset();
    deleteMock.mockReset();
    replyMock.mockReset();
    useAppStore.setState({ isAuthenticated: true });
    commitBrokerAccountSessionScope({ authenticated: true, accountId: '20001' });
  });

  afterEach(() => {
    cleanup();
    commitBrokerAccountSessionScope({ authenticated: false, accountId: null });
    useAppStore.setState({ isAuthenticated: false, isInvestorSession: false });
  });

  it('loads inbox messages, opens reader and marks unread read, replies, and deletes', async () => {
    fetchMock.mockResolvedValue([
      {
        id: 101,
        subject: 'Account Verification',
        body: 'Your account documents have been approved.',
        from: 'Compliance',
        to: '20001',
        category: 'account',
        read: false,
        replyToId: null,
        createdAt: 1_763_860_000_000,
        readAt: null,
      },
      {
        id: 102,
        subject: 'Weekly Statement',
        body: 'Statement attached in portal.',
        from: 'Billing',
        to: '20001',
        category: 'statement',
        read: true,
        replyToId: null,
        createdAt: 1_763_850_000_000,
        readAt: 1_763_851_000_000,
      },
    ]);
    markReadMock.mockResolvedValueOnce({ id: 101, read: true, readAt: 1_763_860_500_000 });
    replyMock.mockResolvedValueOnce({
      id: 103,
      subject: 'Re: Account Verification',
      body: 'Thank you!',
      from: '20001',
      to: 'Compliance',
      category: 'account',
      read: true,
      replyToId: 101,
      createdAt: 1_763_861_000_000,
      readAt: 1_763_861_000_000,
    });
    deleteMock.mockResolvedValueOnce({ id: 101, status: 'deleted' });

    render(<MailboxTab active />);

    expect(await screen.findByText('Account Verification')).toBeInTheDocument();
    expect(screen.getByTestId('mailbox-summary-bar')).toHaveTextContent('Total: 2');
    expect(screen.getByTestId('mailbox-summary-bar')).toHaveTextContent('Unread: 1');

    fireEvent.click(screen.getByText('Account Verification'));
    expect(await screen.findByText('Your account documents have been approved.')).toBeInTheDocument();
    await waitFor(() => {
      expect(markReadMock).toHaveBeenCalledWith(101);
    });
    await waitFor(() => {
      expect(screen.getByTestId('mailbox-summary-bar')).toHaveTextContent('Unread: 0');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
    fireEvent.change(screen.getByLabelText('Reply body'), { target: { value: 'Thank you!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send Reply' }));
    await waitFor(() => {
      expect(replyMock).toHaveBeenCalledWith({
        id: 101,
        subject: 'Re: Account Verification',
        body: 'Thank you!',
      });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Delete message Account Verification' }));
    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalledWith(101);
    });
    await waitFor(() => {
      expect(screen.queryByText('Account Verification')).not.toBeInTheDocument();
    });
  });

  it('renders an empty state with zero mock emails when inbox is empty', async () => {
    fetchMock.mockResolvedValueOnce([]);
    render(<MailboxTab active />);
    expect(await screen.findByRole('status')).toHaveTextContent('No mailbox messages');
  });

  it('renders an unauthenticated state without fetching /api/v2/mail', () => {
    commitBrokerAccountSessionScope({ authenticated: false, accountId: null });
    useAppStore.setState({ isAuthenticated: false });
    render(<MailboxTab active />);
    expect(screen.getByRole('status')).toHaveTextContent('Sign in to view mailbox messages');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('renders a 404/unavailable state cleanly without mock fallback', async () => {
    fetchMock.mockRejectedValueOnce(new MailServiceError('unavailable', 'Mailbox service is unavailable on this server', 404));
    render(<MailboxTab active />);
    expect(await screen.findByRole('status')).toHaveTextContent('Mailbox service is unavailable on this server');
  });

  it('never refetches /api/v2/mail on logout when MailboxTab is mounted', async () => {
    fetchMock.mockResolvedValueOnce([]);
    render(<MailboxTab active />);
    expect(await screen.findByRole('status')).toHaveTextContent('No mailbox messages');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockClear();
    act(() => {
      commitBrokerAccountSessionScope({ authenticated: false, accountId: null });
      useAppStore.setState({ isAuthenticated: false });
    });

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Sign in to view mailbox messages');
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('allows reading messages in read-only investor session while disabling mark-read, reply, and delete mutations', async () => {
    useAppStore.setState({ isAuthenticated: true, isInvestorSession: true });
    fetchMock.mockResolvedValueOnce([
      {
        id: 'mail-ro-1',
        subject: 'Read-Only Notice',
        body: 'Investor view only.',
        from: 'Compliance',
        to: '20001',
        category: 'account',
        read: false,
        replyToId: null,
        createdAt: 1_763_860_000_000,
        readAt: null,
      },
    ]);

    render(<MailboxTab active />);

    expect(await screen.findByText('Read-Only Notice')).toBeInTheDocument();
    expect(screen.getByText('Read-Only')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Read-Only Notice'));
    expect(await screen.findByText('Investor view only.')).toBeInTheDocument();
    expect(markReadMock).not.toHaveBeenCalled();

    expect(screen.getByRole('button', { name: 'Mark Read' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reply' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete message Read-Only Notice' })).toBeDisabled();
    expect(deleteMock).not.toHaveBeenCalled();
    expect(replyMock).not.toHaveBeenCalled();
  });

  it('renders error state on failed fetch and recovers on refresh', async () => {
    fetchMock
      .mockRejectedValueOnce(new MailServiceError('failed', 'Backend timeout', 500))
      .mockResolvedValueOnce([
        {
          id: 'mail-ok-1',
          subject: 'Recovered Notice',
          body: 'Back online.',
          from: 'Broker Desk',
          to: '20001',
          category: 'system',
          read: true,
          replyToId: null,
          createdAt: 1_763_860_000_000,
          readAt: 1_763_860_100_000,
        },
      ]);

    render(<MailboxTab active />);

    expect(await screen.findByRole('status')).toHaveTextContent('Backend timeout');

    fireEvent.click(screen.getByRole('button', { name: 'Refresh mailbox' }));
    expect(await screen.findByText('Recovered Notice')).toBeInTheDocument();
  });

  it('filters unread messages and clears stale messages when session scope changes while inactive', async () => {
    fetchMock.mockResolvedValueOnce([
      {
        id: 'mail-1',
        subject: 'Read Item',
        body: 'Already read.',
        from: 'Desk',
        to: '20001',
        category: 'general',
        read: true,
        replyToId: null,
        createdAt: 1_763_850_000_000,
        readAt: 1_763_851_000_000,
      },
    ]);

    const { rerender } = render(<MailboxTab active />);
    expect(await screen.findByText('Read Item')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Unread' }));
    expect(screen.getByRole('status')).toHaveTextContent('No unread messages');

    rerender(<MailboxTab active={false} />);
    fetchMock.mockClear();

    act(() => {
      commitBrokerAccountSessionScope({ authenticated: true, accountId: '20002' });
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByText('Read Item')).not.toBeInTheDocument();
  });

  it('shows permission error state on 403 and keeps loaded inbox visible with permission banner on 403 action', async () => {
    fetchMock.mockRejectedValueOnce(
      new MailServiceError('forbidden', 'You do not have permission to perform this mailbox action', 403),
    );
    const { rerender } = render(<MailboxTab active />);

    expect(await screen.findByRole('status')).toHaveTextContent(
      'You do not have permission to perform this mailbox action',
    );
    expect(screen.queryByText('Sign in to view mailbox messages')).not.toBeInTheDocument();

    fetchMock.mockResolvedValueOnce([
      {
        id: '0042',
        subject: 'Restricted Notice',
        body: 'Cannot delete this.',
        from: 'Compliance',
        to: '20001',
        category: 'account',
        read: true,
        replyToId: null,
        createdAt: 1_763_860_000_000,
        readAt: 1_763_860_100_000,
      },
    ]);
    deleteMock.mockRejectedValueOnce(new MailServiceError('forbidden', 'Delete forbidden for this account', 403));

    fireEvent.click(screen.getByRole('button', { name: 'Refresh mailbox' }));
    expect(await screen.findByText('Restricted Notice')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Delete message Restricted Notice' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Delete forbidden for this account');
    expect(screen.getByText('Restricted Notice')).toBeInTheDocument();
    expect(screen.queryByText('Sign in to view mailbox messages')).not.toBeInTheDocument();
    rerender(<MailboxTab active />);
  });

  it('prevents duplicate reply submissions on rapid consecutive submits', async () => {
    fetchMock.mockResolvedValue([
      {
        id: '0042',
        subject: 'Account Notice',
        body: 'Please reply.',
        from: 'Support',
        to: '20001',
        category: 'general',
        read: true,
        replyToId: null,
        createdAt: 1_763_860_000_000,
        readAt: 1_763_860_100_000,
      },
    ]);

    let resolveReply: ((value: unknown) => void) | undefined;
    replyMock.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveReply = resolve;
      }),
    );

    render(<MailboxTab active />);
    expect(await screen.findByText('Account Notice')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Account Notice'));
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
    fireEvent.change(screen.getByLabelText('Reply body'), { target: { value: 'Confirmed' } });

    const form = screen.getByRole('button', { name: 'Send Reply' }).closest('form');
    expect(form).not.toBeNull();
    fireEvent.submit(form!);
    fireEvent.submit(form!);

    expect(replyMock).toHaveBeenCalledTimes(1);
    expect(replyMock).toHaveBeenCalledWith({
      id: '0042',
      subject: 'Re: Account Notice',
      body: 'Confirmed',
    });

    await act(async () => {
      resolveReply?.(null);
    });
    await waitFor(() => {
      expect(screen.queryByLabelText('Reply body')).not.toBeInTheDocument();
    });
  });

  it('resets loading when deactivated mid-fetch so Refresh is not stuck disabled', async () => {
    let firstSignal: AbortSignal | undefined;
    fetchMock
      .mockImplementationOnce((query?: { signal?: AbortSignal }) => {
        firstSignal = query?.signal;
        return new Promise(() => {
          // Intentionally keep pending until aborted by deactivation.
        });
      })
      .mockResolvedValueOnce([
        {
          id: 'mail-reactivated',
          subject: 'Fresh Inbox',
          body: 'Loaded after reactivation.',
          from: 'Broker Desk',
          to: '20001',
          category: 'system',
          read: true,
          replyToId: null,
          createdAt: 1_763_860_000_000,
          readAt: 1_763_860_100_000,
        },
      ]);

    const { rerender } = render(<MailboxTab active />);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: 'Refresh mailbox' })).toBeDisabled();
    });

    rerender(<MailboxTab active={false} />);

    await waitFor(() => {
      expect(firstSignal?.aborted).toBe(true);
      expect(screen.getByRole('button', { name: 'Refresh mailbox' })).not.toBeDisabled();
    });

    rerender(<MailboxTab active />);
    expect(await screen.findByText('Fresh Inbox')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh mailbox' })).not.toBeDisabled();
  });
});
