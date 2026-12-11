// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchCalendarMock = vi.hoisted(() => vi.fn());
vi.mock('../../services/calendarService', async () => {
  const actual = await vi.importActual<typeof import('../../services/calendarService')>('../../services/calendarService');
  return { ...actual, fetchCalendarEvents: fetchCalendarMock };
});

import { CalendarTab } from './CalendarTab';
import {
  CALENDAR_REFRESH_INTERVAL_MS,
  CalendarServiceError,
  type CalendarEvent,
} from '../../services/calendarService';
import { emitSessionChange } from '../../services/brokerSession';

const mkEvent = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: '101',
  numericId: 101,
  title: 'German PPI m/m',
  country: 'Germany',
  currency: 'EUR',
  impact: 'medium',
  priority: 'Medium',
  forecast: '0.1%',
  previous: '-0.1%',
  actual: '0.2%',
  eventTime: Date.parse('2026-12-11T09:00:00Z'),
  period: 'Dec',
  source: 'fred',
  allDay: false,
  actualNum: 0.2,
  forecastNum: 0.1,
  previousNum: -0.1,
  surpriseDirection: 'higher',
  ...over,
});

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

describe('CalendarTab', () => {
  beforeEach(() => {
    fetchCalendarMock.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('fetches live broker events and renders date groups, impact marks, All Day, and surprise tones', async () => {
    fetchCalendarMock.mockResolvedValue([
      mkEvent({
        id: '1',
        title: 'German PPI m/m',
        currency: 'EUR',
        country: 'Germany',
        impact: 'medium',
        priority: 'Medium',
        actual: '0.2%',
        surpriseDirection: 'higher',
      }),
      mkEvent({
        id: '2',
        title: 'FOMC Press Release',
        currency: 'USD',
        country: 'United States',
        impact: 'high',
        priority: 'High',
        actual: '4.25%',
        forecast: '4.50%',
        previous: '4.75%',
        surpriseDirection: 'lower',
        eventTime: Date.parse('2026-12-11T14:30:00Z'),
      }),
      mkEvent({
        id: '3',
        title: 'US Market Holiday',
        currency: 'USD',
        country: 'United States',
        impact: 'holiday',
        priority: 'Holiday',
        allDay: true,
        actual: '',
        forecast: '',
        previous: '',
        surpriseDirection: null,
        eventTime: Date.parse('2026-12-12T00:00:00Z'),
      }),
    ]);

    const { container } = render(<CalendarTab />);
    await flush();

    expect(fetchCalendarMock).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.rtx-calendar-tab')).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Time' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Event' })).toBeInTheDocument();
    expect(screen.getByText('German PPI m/m')).toBeInTheDocument();
    expect(screen.getByText('FOMC Press Release')).toBeInTheDocument();
    expect(screen.getByText('US Market Holiday')).toBeInTheDocument();
    expect(screen.getByText('All Day')).toBeInTheDocument();
    expect(container.querySelector('.rtx-calendar-impact--high')).toBeTruthy();
    expect(container.querySelector('.rtx-calendar-value--up')).toHaveTextContent('0.2%');
    expect(container.querySelector('.rtx-calendar-value--down')).toHaveTextContent('4.25%');
    expect(container.querySelectorAll('.rtx-calendar-tab td.border-r')).toHaveLength(0);
  });

  it('filters live events from the context menu and can restore all of them', async () => {
    fetchCalendarMock.mockResolvedValue([
      mkEvent({ id: '1', title: 'German PPI m/m', priority: 'Medium', impact: 'medium' }),
      mkEvent({ id: '2', title: 'Retail Sales m/m', currency: 'GBP', country: 'United Kingdom', priority: 'High', impact: 'high' }),
    ]);

    render(<CalendarTab />);
    await flush();

    fireEvent.contextMenu(screen.getByText('German PPI m/m'));
    const menu = screen.getByRole('menu', { name: 'Calendar filters' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: /^Medium$/ }));

    expect(screen.queryByText('German PPI m/m')).not.toBeInTheDocument();
    expect(screen.getByText('Retail Sales m/m')).toBeInTheDocument();

    fireEvent.contextMenu(screen.getByText('Retail Sales m/m'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add All Events' }));
    expect(screen.getByText('German PPI m/m')).toBeInTheDocument();
  });

  it('renders an honest empty state when broker returns { count: 0, items: [] } without fabricating mock events', async () => {
    fetchCalendarMock.mockResolvedValue([]);
    render(<CalendarTab />);
    await flush();

    expect(screen.getByText('No upcoming economic events.')).toBeInTheDocument();
    expect(screen.queryByText('Martin Luther King, Jr. Day')).not.toBeInTheDocument();
    expect(screen.queryByText('German PPI m/m')).not.toBeInTheDocument();
  });

  it('shows unavailable and failed error states and preserves last good rows on refresh failure', async () => {
    fetchCalendarMock.mockRejectedValueOnce(new CalendarServiceError('unavailable', 404));
    render(<CalendarTab />);
    await flush();
    expect(screen.getByText('Economic calendar is not available on this server yet')).toBeInTheDocument();

    fetchCalendarMock.mockResolvedValueOnce([mkEvent({ id: '9', title: 'NFP Payrolls' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await flush();
    expect(screen.getByText('NFP Payrolls')).toBeInTheDocument();

    fetchCalendarMock.mockRejectedValueOnce(new CalendarServiceError('failed', 500));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await flush();
    expect(screen.getByText('NFP Payrolls')).toBeInTheDocument();
    expect(screen.getByText('Could not load economic calendar')).toBeInTheDocument();
  });

  it('polls only while active, aborts on hide, and clears stale events on logout/broker switch', async () => {
    vi.useFakeTimers();
    fetchCalendarMock.mockResolvedValueOnce([mkEvent({ id: '77', title: 'Broker A Event' })]);
    const { rerender } = render(<CalendarTab active={false} />);
    await act(async () => { vi.advanceTimersByTime(CALENDAR_REFRESH_INTERVAL_MS * 2); });
    expect(fetchCalendarMock).not.toHaveBeenCalled();

    rerender(<CalendarTab active />);
    await flush();
    expect(fetchCalendarMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Broker A Event')).toBeInTheDocument();

    // Logout must clear stale cached events immediately without fabricating fallback rows.
    act(() => {
      emitSessionChange('logout');
    });
    expect(screen.queryByText('Broker A Event')).not.toBeInTheDocument();

    fetchCalendarMock.mockImplementation(() => new Promise(() => undefined));
    await act(async () => { vi.advanceTimersByTime(CALENDAR_REFRESH_INTERVAL_MS); });
    expect(fetchCalendarMock).toHaveBeenCalledTimes(2);
    const inFlightSignal = fetchCalendarMock.mock.calls[1][0].signal as AbortSignal;
    rerender(<CalendarTab active={false} />);
    expect(inFlightSignal.aborted).toBe(true);
  });
});
