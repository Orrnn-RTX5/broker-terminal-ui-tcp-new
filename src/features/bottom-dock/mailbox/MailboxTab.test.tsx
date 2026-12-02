// @vitest-environment jsdom
import '@testing-library/jest-dom';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
import { MailboxTab } from './MailboxTab';

describe('MailboxTab', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    markReadMock.mockReset();
    deleteMock.mockReset();
    replyMock.mockReset();
    useAppStore.setState({ isAuthenticated: true });
  });

  afterEach(() => {
    cleanup();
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
});
