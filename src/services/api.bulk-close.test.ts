import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BINARY_ORDER_ACTION_CLOSE_BULK,
  BINARY_ORDER_CODEC_VERSION,
  BinaryTcpOrderError,
  type BinaryTcpOrderParams,
  type DecodedBinaryOrderResp,
} from './binaryTcpOrderClient';
import { clearTradeOrderLatencySamples, getTradeOrderLatencySamples } from './orderLatencyTelemetry';
import { applyPositionStreamUpdate, decodePositionStreamMessage, positionStreamNeedsReconciliation } from './tradePositionStream';
import type { PositionRecord } from './positionStream';

const mocks = vi.hoisted(() => ({
  isBinaryTcpOrderEnabled: vi.fn<() => boolean>(),
  sendBinaryTcpOrder: vi.fn<(params: BinaryTcpOrderParams) => Promise<DecodedBinaryOrderResp>>(),
  apiGet: vi.fn<(endpoint: string, options?: unknown) => Promise<unknown>>(),
}));

vi.mock('./binaryTcpOrderClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./binaryTcpOrderClient')>();
  return {
    ...actual,
    isBinaryTcpOrderEnabled: mocks.isBinaryTcpOrderEnabled,
    sendBinaryTcpOrder: mocks.sendBinaryTcpOrder,
  };
});

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return {
    ...actual,
    apiClient: {
      ...actual.apiClient,
      get: mocks.apiGet,
    },
  };
});

import { api } from './api';

const LOGIN = 200002;

function bulkResp(overrides?: Partial<DecodedBinaryOrderResp>): DecodedBinaryOrderResp {
  return {
    version: BINARY_ORDER_CODEC_VERSION,
    action: BINARY_ORDER_ACTION_CLOSE_BULK,
    status: 200,
    ok: true,
    execMicros: 320,
    orderTicket: 3,
    positionTicket: 1572863,
    dealTicket: 2,
    fillPrice: 0,
    volume: 0.2,
    profit: 12.5,
    commission: 0,
    sl: 0,
    tp: 0,
    symbol: '',
    clientOrderId: 'bulk-coid-1',
    errorCode: '',
    message: '',
    ...overrides,
  };
}

describe('api.positions.closeBulk partial-reject and 202 polling (BUG-0076)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearTradeOrderLatencySamples();
    localStorage.setItem('account_login', String(LOGIN));
    mocks.isBinaryTcpOrderEnabled.mockReturnValue(true);
  });

  it('preserves B-Book fast-path when message is not JSON and no partial/202 flag is present', async () => {
    mocks.sendBinaryTcpOrder.mockResolvedValue(bulkResp({
      orderTicket: 3,
      positionTicket: 1572863,
      volume: 0.3,
      profit: 25,
      message: '',
      errorCode: '',
    }));

    const result = await api.positions.closeBulk(LOGIN, 'ALL', undefined, { expectedCount: 3 });
    expect(result).toMatchObject({
      closed: 3,
      partial: false,
      inFlightCount: 0,
    });
    expect(result.closedTickets).toBeUndefined();
    expect(mocks.apiGet).not.toHaveBeenCalled();

    const samples = getTradeOrderLatencySamples();
    expect(samples.at(-1)).toMatchObject({
      operationLabel: 'Bulk positions closed',
      journalMessage: 'Bulk positions closed (3 all)',
      terminalStatus: 'filled',
    });
  });

  it('parses Gateway JSON BULK_CLOSE_PARTIAL without falling back to orderTicket or expectedCount', async () => {
    mocks.sendBinaryTcpOrder.mockResolvedValue(bulkResp({
      orderTicket: 3, // total_count on wire; must NOT become closedCount
      status: 200,
      errorCode: 'BULK_CLOSE_PARTIAL',
      message: JSON.stringify({
        status: 'partial',
        parent_id: 'parent-bulk-1',
        total_count: 3,
        closed_count: 2,
        failed_count: 1,
        in_flight_count: 0,
        closed_volume: 0.2,
        total_profit: 10.4,
        members: [
          { ticket: 1572863, symbol: 'EURUSD', status: 'closed' },
          { position_ticket: 1572864, symbol: 'GBPUSD', status: 'closed' },
          { position_ticket: 1572865, symbol: 'XAUUSD', status: 'rejected', error_code: 'LP_REJECTED', message: 'No LP fill' },
        ],
      }),
    }));

    const result = await api.positions.closeBulk(LOGIN, 'ALL', undefined, { expectedCount: 3 });
    expect(result).toMatchObject({
      closed: 2,
      total: 3,
      closedTickets: [1572863, 1572864],
      failedMembers: [
        { position_ticket: 1572865, symbol: 'XAUUSD', error_code: 'LP_REJECTED', message: 'No LP fill' },
      ],
      inFlightCount: 0,
      partial: true,
    });

    const samples = getTradeOrderLatencySamples();
    expect(samples.at(-1)).toMatchObject({
      operationLabel: 'Bulk close partial',
      journalMessage: 'Bulk close partial: 2/3 closed, 1 failed (#1572865 XAUUSD LP_REJECTED)',
      terminalStatus: 'filled',
      errorCode: 'LP_REJECTED',
    });
  });

  it('logs terminalStatus rejected when closed_count is 0 on partial/all-rejected summary', async () => {
    mocks.sendBinaryTcpOrder.mockRejectedValue(new BinaryTcpOrderError('rejected', {
      status: 409,
      code: 'BULK_CLOSE_PARTIAL',
      clientOrderId: 'bulk-coid-0',
      backendMessage: JSON.stringify({
        status: 'rejected',
        parent_id: 'parent-bulk-0',
        total_count: 2,
        closed_count: 0,
        failed_count: 2,
        in_flight_count: 0,
        members: [
          { position_ticket: 1572865, symbol: 'XAUUSD', status: 'rejected', error_code: 'LP_REJECTED' },
          { position_ticket: 1572866, symbol: 'US500', status: 'rejected', error_code: 'LP_REJECTED' },
        ],
      }),
    }));

    const result = await api.positions.closeBulk(LOGIN, 'ALL', undefined, { expectedCount: 2 });
    expect(result).toMatchObject({
      closed: 0,
      total: 2,
      closedTickets: [],
      partial: true,
    });
    expect(result.failedMembers).toHaveLength(2);

    const samples = getTradeOrderLatencySamples();
    expect(samples.at(-1)).toMatchObject({
      operationLabel: 'Bulk close rejected',
      terminalStatus: 'rejected',
      errorCode: 'LP_REJECTED',
    });
  });

  it('polls /api/v2/accounts/{login}/close-all/{parent_id}/members on 202 / truncated / in-flight summary', async () => {
    mocks.sendBinaryTcpOrder.mockResolvedValue(bulkResp({
      status: 202,
      orderTicket: 3,
      errorCode: 'LP_EXECUTION_PENDING',
      message: JSON.stringify({
        status: 'in_flight',
        parent_id: 'parent-202',
        total_count: 3,
        closed_count: 1,
        failed_count: 0,
        in_flight_count: 2,
        members_truncated: true,
        members: [],
      }),
    }));

    mocks.apiGet
      .mockResolvedValueOnce({
        parent_id: 'parent-202',
        status: 'in_flight',
        closed_count: 1,
        failed_count: 0,
        total_count: 3,
        members: [
          { ticket: 101, symbol: 'EURUSD', status: 'closed' },
          { ticket: 102, symbol: 'GBPUSD', status: 'in_flight' },
          { ticket: 103, symbol: 'XAUUSD', status: 'in_flight' },
        ],
      })
      .mockResolvedValueOnce({
        parent_id: 'parent-202',
        status: 'partial',
        closed_count: 2,
        failed_count: 1,
        total_count: 3,
        members: [
          { ticket: 101, symbol: 'EURUSD', status: 'closed' },
          { ticket: 102, symbol: 'GBPUSD', status: 'closed' },
          { ticket: 103, symbol: 'XAUUSD', status: 'rejected', error_code: 'LP_REJECTED' },
        ],
      });

    const result = await api.positions.closeBulk(LOGIN, 'ALL', undefined, { expectedCount: 3 });
    expect(mocks.apiGet).toHaveBeenCalledWith(
      `/api/v2/accounts/${LOGIN}/close-all/parent-202/members`,
      undefined,
    );
    expect(result).toMatchObject({
      closed: 2,
      total: 3,
      closedTickets: [101, 102],
      failedMembers: [{ position_ticket: 103, symbol: 'XAUUSD', error_code: 'LP_REJECTED' }],
      inFlightCount: 0,
      partial: true,
    });
  });

  it('falls back cleanly to partial with closedTickets undefined if /members poll fails', async () => {
    mocks.sendBinaryTcpOrder.mockResolvedValue(bulkResp({
      status: 202,
      orderTicket: 3,
      errorCode: 'LP_EXECUTION_PENDING',
      message: JSON.stringify({
        status: 'in_flight',
        parent_id: 'parent-fail-poll',
        total_count: 3,
        closed_count: 0,
        failed_count: 0,
        in_flight_count: 3,
        members_truncated: true,
        members: [],
      }),
    }));
    mocks.apiGet.mockRejectedValue(new Error('network down'));

    const result = await api.positions.closeBulk(LOGIN, 'ALL', undefined, { expectedCount: 3 });
    expect(result.closedTickets).toBeUndefined();
    expect(result.partial).toBe(true);
    expect(result.closed).toBe(0);
    expect(result.inFlightCount).toBe(3);
  });

  it('suppresses initial 202 / LP_EXECUTION_PENDING partial flags when /members poll settles as succeeded with 0 failures (BUG-0092)', async () => {
    mocks.sendBinaryTcpOrder.mockResolvedValue(bulkResp({
      status: 202,
      orderTicket: 2,
      errorCode: 'LP_EXECUTION_PENDING',
      message: JSON.stringify({
        status: 'in_flight',
        parent_id: 'parent-202-full',
        total_count: 2,
        closed_count: 0,
        failed_count: 0,
        in_flight_count: 2,
        members_truncated: true,
        members: [],
      }),
    }));

    mocks.apiGet.mockResolvedValueOnce({
      parent_id: 'parent-202-full',
      status: 'succeeded',
      closed_count: 2,
      failed_count: 0,
      in_flight_count: 0,
      total_count: 2,
      members_truncated: false,
      members: [
        { ticket: 101, symbol: 'EURUSD', status: 'closed' },
        { ticket: 102, symbol: 'GBPUSD', status: 'closed' },
      ],
    });

    const result = await api.positions.closeBulk(LOGIN, 'ALL', undefined, { expectedCount: 2 });
    expect(result).toMatchObject({
      closed: 2,
      total: 2,
      closedTickets: [101, 102],
      failedMembers: [],
      inFlightCount: 0,
      partial: false,
      message: 'Closed 2 positions',
    });

    const sample = getTradeOrderLatencySamples().at(-1);
    expect(sample).toMatchObject({
      operationLabel: 'Bulk positions closed',
      journalMessage: 'Bulk positions closed (2 all)',
      terminalStatus: 'filled',
    });
    expect(sample?.journalMessage).not.toContain('Bulk close partial');
    expect(sample?.errorCode).toBeUndefined();
  });
});

describe('WS bulk_closed without explicit closed_tickets', () => {
  it('preserves existing open positions and requests snapshot revalidation', () => {
    const decoded = decodePositionStreamMessage({
      channel: 'positions.200002',
      data: { type: 'bulk_closed', filter_type: 'ALL' },
    });
    expect(decoded).not.toBeNull();
    const current = [{ id: 101 }, { id: 102 }];
    const normalize = (row: PositionRecord) => ({ id: Number(row.ticket ?? 0) });

    expect(positionStreamNeedsReconciliation(current, decoded!)).toBe(true);
    expect(applyPositionStreamUpdate(current, decoded!, normalize)).toEqual(current);
  });
});
