// @vitest-environment jsdom

import { Profiler } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import * as exposureModel from '../../../components/BottomDock.exposure';
import { resetLiveQuotesForTests, setLiveQuote } from '../../../services/liveQuotes';
import { ExposureTab } from './ExposureTab';

vi.mock('../../../components/BottomDock.exposure', { spy: true });

afterEach(() => {
  cleanup();
  resetLiveQuotesForTests();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('renders and summarizes once per displayed quote frame', () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  const volume = vi.mocked(exposureModel.formatExposureVolume);
  const summarize = vi.mocked(Object.hasOwn(exposureModel, 'buildExposureSummaryForMetrics')
    ? exposureModel.buildExposureSummaryForMetrics : exposureModel.buildExposureSummary);
  const onRender = vi.fn();
  const { container } = render(
    <Profiler id="Exposure" onRender={onRender}>
      <ExposureTab
        positions={[{ symbol: 'EURUSD', side: 'BUY', volume: 1, contractSize: 100000, currentPrice: 1.1 }]}
        account={{ currency: 'USD', balance: 10000, equity: 10000, margin: 100, freeMargin: 9900 }}
        formatMoney={(value) => value?.toFixed(2) ?? '\u2014'}
      />
    </Profiler>,
  );
  const rate = container.querySelector<HTMLTableRowElement>('tbody tr:last-child')?.cells[2];
  expect(rate?.textContent).toBe('1.10000');
  volume.mockClear();
  summarize.mockClear();
  onRender.mockClear();

  for (let frame = 0; frame < 100; frame += 1) {
    const bid = frame % 2 === 0 ? 1.2 : 1.3;
    act(() => {
      setLiveQuote({ symbol: 'EURUSD', bid, ask: bid + 0.0001 });
      vi.advanceTimersToNextFrame();
    });
    expect(rate?.textContent).toBe(bid.toFixed(5));
  }

  // The Profiler counts commits. Formatting the EUR row also counts render-phase retries.
  expect(onRender).toHaveBeenCalledTimes(100);
  expect(summarize).toHaveBeenCalledTimes(100);
  expect(volume.mock.calls.filter(([asset]) => asset === 'EUR')).toHaveLength(100);
});
