import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Icon } from '../../../components/ui/Icon';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import { onCommittedBrokerAccountSessionScopeChange } from '../../../services/brokerSession';
import {
  MailServiceError,
  deleteMailMessage,
  fetchMailMessages,
  markMailMessageRead,
  replyToMailMessage,
  type MailErrorKind,
  type MailMessage,
} from '../../../services/mailService';
import { useAppStore } from '../../../store/useAppStore';
import './mailbox-tab.css';

const MAIL_DATE_TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  year: '2-digit',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const MAIL_FILTER_TABS = [
  { id: 'all', label: 'All' },
  { id: 'unread', label: 'Unread' },
] as const;

type MailFilter = (typeof MAIL_FILTER_TABS)[number]['id'];

const formatMailTimestamp = (timestampMs: number | null): string => (
  timestampMs && timestampMs > 0 ? MAIL_DATE_TIME_FORMATTER.format(new Date(timestampMs)) : '—'
);

interface MailboxTabProps {
  active?: boolean;
}

export function MailboxTab({ active = true }: MailboxTabProps) {
  const tr = useUiTranslation();
  const isAuthenticated = useAppStore((state) => state.isAuthenticated);

  const [messages, setMessages] = useState<MailMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [errorKind, setErrorKind] = useState<MailErrorKind | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [filter, setFilter] = useState<MailFilter>('all');
  const [selectedId, setSelectedId] = useState<number | string | null>(null);
  const [markingReadIds, setMarkingReadIds] = useState<Set<string>>(() => new Set());
  const [deletingIds, setDeletingIds] = useState<Set<string>>(() => new Set());

  const [replyOpen, setReplyOpen] = useState(false);
  const [replyBody, setReplyBody] = useState('');
  const [replyError, setReplyError] = useState<string | null>(null);
  const [replySubmitting, setReplySubmitting] = useState(false);

  const controllerRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    if (!isAuthenticated) {
      controllerRef.current?.abort();
      controllerRef.current = null;
      setMessages([]);
      setSelectedId(null);
      setLoaded(false);
      setLoading(false);
      setErrorKind('unauthenticated');
      setErrorMessage(null);
      return;
    }

    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(true);
    try {
      const next = await fetchMailMessages({ limit: 200, signal: controller.signal });
      if (controller.signal.aborted) return;
      const sorted = next.slice().sort((a, b) => b.createdAt - a.createdAt);
      setMessages(sorted);
      setSelectedId((current) => (
        current !== null && sorted.some((item) => item.id === current) ? current : null
      ));
      setErrorKind(null);
      setErrorMessage(null);
      setLoaded(true);
    } catch (error) {
      if (controller.signal.aborted) return;
      const mapped = error instanceof MailServiceError
        ? error
        : new MailServiceError('failed', error instanceof Error ? error.message : 'Mailbox request failed');
      setErrorKind(mapped.kind);
      setErrorMessage(mapped.message);
      setLoaded(true);
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (!active) return undefined;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- syncs mailbox list when tab mounts or session changes
    void load();
    return () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
      setLoading(false);
    };
  }, [active, load]);

  useEffect(() => {
    if (!active) return undefined;
    return onCommittedBrokerAccountSessionScopeChange(() => {
      setMessages([]);
      setSelectedId(null);
      setLoaded(false);
      setErrorKind(null);
      setErrorMessage(null);
      setReplyOpen(false);
      setReplyBody('');
      setReplyError(null);
      void load();
    });
  }, [active, load]);

  const visibleMessages = useMemo(() => (
    filter === 'unread' ? messages.filter((item) => !item.read) : messages
  ), [filter, messages]);

  const unreadCount = useMemo(
    () => messages.reduce((count, item) => count + (item.read ? 0 : 1), 0),
    [messages],
  );

  const selectedMessage = useMemo(
    () => (selectedId === null ? null : messages.find((item) => item.id === selectedId) ?? null),
    [messages, selectedId],
  );

  const handleMarkRead = useCallback(async (message: MailMessage) => {
    if (message.read) return;
    const key = String(message.id);
    setMarkingReadIds((prev) => new Set(prev).add(key));
    try {
      const result = await markMailMessageRead(message.id);
      setMessages((prev) => prev.map((item) => (
        item.id === message.id
          ? { ...item, read: result.read, readAt: result.readAt ?? item.readAt }
          : item
      )));
    } catch (error) {
      const mapped = error instanceof MailServiceError
        ? error
        : new MailServiceError('failed', error instanceof Error ? error.message : 'Failed to mark message as read');
      setErrorKind(mapped.kind);
      setErrorMessage(mapped.message);
    } finally {
      setMarkingReadIds((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  }, []);

  const handleSelectMessage = useCallback((message: MailMessage) => {
    setSelectedId(message.id);
    setReplyOpen(false);
    setReplyBody('');
    setReplyError(null);
    if (!message.read) {
      void handleMarkRead(message);
    }
  }, [handleMarkRead]);

  const handleDelete = useCallback(async (id: number | string) => {
    const key = String(id);
    setDeletingIds((prev) => new Set(prev).add(key));
    try {
      await deleteMailMessage(id);
      setMessages((prev) => prev.filter((item) => item.id !== id));
      setSelectedId((current) => (current === id ? null : current));
      setErrorKind(null);
      setErrorMessage(null);
    } catch (error) {
      const mapped = error instanceof MailServiceError
        ? error
        : new MailServiceError('failed', error instanceof Error ? error.message : 'Failed to delete message');
      setErrorKind(mapped.kind);
      setErrorMessage(mapped.message);
    } finally {
      setDeletingIds((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  }, []);

  const handleReplySubmit = useCallback(async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedMessage) return;
    const trimmed = replyBody.trim();
    if (!trimmed) {
      setReplyError(tr('Reply message cannot be empty'));
      return;
    }

    setReplySubmitting(true);
    setReplyError(null);
    try {
      const subject = selectedMessage.subject.startsWith('Re:')
        ? selectedMessage.subject
        : `Re: ${selectedMessage.subject}`;
      await replyToMailMessage({
        id: selectedMessage.id,
        subject,
        body: trimmed,
      });
      setReplyBody('');
      setReplyOpen(false);
      await load();
    } catch (error) {
      setReplyError(error instanceof Error ? error.message : tr('Failed to send reply'));
    } finally {
      setReplySubmitting(false);
    }
  }, [load, replyBody, selectedMessage, tr]);

  if (!isAuthenticated || errorKind === 'unauthenticated') {
    return (
      <div className="rtx-mailbox-tab" data-testid="mailbox-tab">
        <div className="rtx-mailbox-toolbar rtx-trade-view-bar" data-dock-inner-header="true">
          <span className="rtx-trade-subtab-btn" aria-selected="true" style={{ cursor: 'default' }}>
            {tr('Mailbox')}
          </span>
        </div>
        <div className="rtx-mailbox-state rtx-mailbox-state--centered" role="status">
          {tr('Sign in to view mailbox messages')}
        </div>
      </div>
    );
  }

  let stateMessage: string | null = null;
  if (!loaded && loading) stateMessage = tr('Loading mailbox…');
  else if (loaded && errorKind === 'unavailable' && messages.length === 0) stateMessage = tr('Mailbox service is unavailable on this server');
  else if (loaded && errorKind === 'failed' && messages.length === 0) stateMessage = errorMessage || tr('Could not load mailbox messages');
  else if (loaded && visibleMessages.length === 0) stateMessage = filter === 'unread' ? tr('No unread messages') : tr('No mailbox messages');

  const banner = errorKind && messages.length > 0
    ? (errorKind === 'unavailable' ? tr('Mailbox service is unavailable on this server') : (errorMessage || tr('Could not load mailbox messages')))
    : null;

  return (
    <div className="rtx-mailbox-tab" data-testid="mailbox-tab">
      <div className="rtx-mailbox-toolbar rtx-trade-view-bar" role="tablist" aria-label={tr('Mailbox filters')} data-dock-inner-header="true">
        <div className="rtx-mailbox-toolbar__tabs">
          {MAIL_FILTER_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={filter === tab.id}
              onClick={() => setFilter(tab.id)}
              className="rtx-trade-subtab-btn"
            >
              {tr(tab.label)}
            </button>
          ))}
        </div>
        <div className="rtx-mailbox-toolbar__meta">
          {banner ? <span className="rtx-mailbox-banner" role="status">{banner}</span> : null}
          <span className="rtx-mailbox-toolbar__count">
            {visibleMessages.length} {tr('messages')}
          </span>
          <button
            type="button"
            className="rtx-mailbox-btn"
            onClick={() => void load()}
            disabled={loading}
            aria-label={tr('Refresh mailbox')}
            title={tr('Refresh mailbox')}
          >
            <Icon name="refresh" size="xs" />
            <span>{tr('Refresh')}</span>
          </button>
        </div>
      </div>

      <div className="rtx-mailbox-body">
        {stateMessage ? (
          <div className="rtx-mailbox-state rtx-mailbox-state--centered" role="status">
            {stateMessage}
          </div>
        ) : (
          <>
            <div className="rtx-mailbox-list-pane">
              <table className="rtx-mailbox-table" aria-label={tr('Mailbox inbox')}>
                <thead className="rtx-mailbox-head">
                  <tr>
                    <th className="rtx-mailbox-col--time">{tr('Time')}</th>
                    <th className="rtx-mailbox-col--from">{tr('From')}</th>
                    <th className="rtx-mailbox-col--subject">{tr('Subject')}</th>
                    <th className="rtx-mailbox-col--actions">{tr('Actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleMessages.map((message, index) => {
                    const rowKey = String(message.id);
                    const isDeleting = deletingIds.has(rowKey);
                    const isSelected = selectedMessage?.id === message.id;
                    return (
                      <tr
                        key={rowKey}
                        className="rtx-mailbox-row"
                        data-row-parity={index % 2 === 0 ? 'even' : 'odd'}
                        data-unread={message.read ? 'false' : 'true'}
                        data-selected={isSelected ? 'true' : 'false'}
                        onClick={() => handleSelectMessage(message)}
                      >
                        <td className="rtx-mailbox-col--time">{formatMailTimestamp(message.createdAt)}</td>
                        <td className="rtx-mailbox-col--from">{message.from}</td>
                        <td className="rtx-mailbox-col--subject">{message.subject}</td>
                        <td className="rtx-mailbox-col--actions">
                          <button
                            type="button"
                            className="rtx-mailbox-btn rtx-mailbox-btn--danger"
                            disabled={isDeleting}
                            aria-label={`${tr('Delete message')} ${message.subject}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              void handleDelete(message.id);
                            }}
                          >
                            {tr('Delete')}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {selectedMessage ? (
              <section className="rtx-mailbox-reader" aria-label={tr('Message reader')}>
                <div className="rtx-mailbox-reader__header">
                  <div className="rtx-mailbox-reader__title-row">
                    <div className="rtx-mailbox-reader__subject">{selectedMessage.subject}</div>
                    <div className="rtx-mailbox-reader__actions">
                      {!selectedMessage.read ? (
                        <button
                          type="button"
                          className="rtx-mailbox-btn"
                          disabled={markingReadIds.has(String(selectedMessage.id))}
                          onClick={() => void handleMarkRead(selectedMessage)}
                        >
                          {tr('Mark Read')}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="rtx-mailbox-btn"
                        onClick={() => {
                          setReplyOpen((open) => !open);
                          setReplyError(null);
                        }}
                      >
                        {tr('Reply')}
                      </button>
                      <button
                        type="button"
                        className="rtx-mailbox-btn rtx-mailbox-btn--danger"
                        disabled={deletingIds.has(String(selectedMessage.id))}
                        onClick={() => void handleDelete(selectedMessage.id)}
                      >
                        {tr('Delete')}
                      </button>
                      <button
                        type="button"
                        className="rtx-mailbox-btn"
                        aria-label={tr('Close message reader')}
                        onClick={() => setSelectedId(null)}
                      >
                        {tr('Close')}
                      </button>
                    </div>
                  </div>
                  <div className="rtx-mailbox-reader__meta">
                    <span>{tr('From')}: {selectedMessage.from}</span>
                    {selectedMessage.to ? <span>{tr('To')}: {selectedMessage.to}</span> : null}
                    <span>{tr('Time')}: {formatMailTimestamp(selectedMessage.createdAt)}</span>
                  </div>
                </div>
                <div className="rtx-mailbox-reader__content">
                  {selectedMessage.body || tr('(Empty message)')}
                </div>
                {replyOpen ? (
                  <form className="rtx-mailbox-reply-form" onSubmit={(event) => void handleReplySubmit(event)}>
                    <textarea
                      className="rtx-mailbox-reply-textarea"
                      aria-label={tr('Reply body')}
                      placeholder={tr('Write your reply…')}
                      value={replyBody}
                      onChange={(event) => setReplyBody(event.target.value)}
                      disabled={replySubmitting}
                    />
                    <div className="rtx-mailbox-reply-actions">
                      {replyError ? <span className="rtx-mailbox-reply-error" role="alert">{replyError}</span> : null}
                      <button
                        type="button"
                        className="rtx-mailbox-btn"
                        onClick={() => {
                          setReplyOpen(false);
                          setReplyError(null);
                        }}
                        disabled={replySubmitting}
                      >
                        {tr('Cancel')}
                      </button>
                      <button
                        type="submit"
                        className="rtx-mailbox-btn rtx-mailbox-btn--primary"
                        disabled={replySubmitting}
                      >
                        {replySubmitting ? tr('Sending…') : tr('Send Reply')}
                      </button>
                    </div>
                  </form>
                ) : null}
              </section>
            ) : null}
          </>
        )}
      </div>

      <div className="rtx-mailbox-summary-bar" data-testid="mailbox-summary-bar">
        <div className="rtx-mailbox-summary-bar__metrics">
          <span className="rtx-mailbox-summary-bar__metric">{tr('Total')}: {messages.length}</span>
          <span className="rtx-mailbox-summary-bar__metric">{tr('Unread')}: {unreadCount}</span>
        </div>
      </div>
    </div>
  );
}
