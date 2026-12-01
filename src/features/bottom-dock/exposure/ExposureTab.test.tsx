import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ExposureTab } from './ExposureTab';

describe('ExposureTab', () => {
  it('uses the full tab width and reports an empty exposure honestly', () => {
    const { container } = render(
      <ExposureTab positions={[]} account={null} formatMoney={(value) => String(value ?? '—')} />,
    );

    expect(screen.getByText('No active asset exposure')).toBeInTheDocument();
    expect(screen.getByText('Assets')).toBeInTheDocument();
    expect(container.querySelector('.rtx-exposure-tab > .flex.min-w-0.flex-1.flex-col')).toBeInTheDocument();
    expect(container).not.toHaveTextContent('Long Positions');
  });

  it('renders the extracted exposure model without changing asset semantics', () => {
    render(
      <ExposureTab
        positions={[{
          symbol: 'XAUUSD',
          side: 'BUY',
          volume: 0.01,
          currentPrice: 2000,
          contractSize: 100,
        }]}
        account={{
          balance: 10000,
          equity: 10000,
          margin: 20,
          freeMargin: 9980,
          currency: 'USD',
        }}
        formatMoney={(value) => Number(value ?? 0).toFixed(2)}
      />,
    );

    expect(screen.getByText('XAU')).toBeInTheDocument();
    expect(screen.getAllByText('USD')).toHaveLength(2);
    expect(screen.getByText('1.00')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'USD · Margin allocation' })).toBeInTheDocument();
  });

  it.each([
    {},
    { margin: 100, hasBackendMargin: false },
  ])('shows an unavailable position margin when the server reports no value (%o)', (marginFields) => {
    render(
      <ExposureTab
        positions={[{ symbol: 'EURUSD', side: 'BUY', volume: 1, currentPrice: 1.1, contractSize: 100000 }]}
        account={{ currency: 'USD', balance: 5000, equity: 5000, freeMargin: 5000, leverage: 100, ...marginFields }}
        formatMoney={(value) => Number(value ?? 0).toFixed(2)}
      />,
    );

    const positionRow = screen.getByRole('row', { name: /EUR/ });
    const [, , , marginCell, graphCell] = positionRow.querySelectorAll('td');
    expect(marginCell).toHaveTextContent(/^—$/);
    expect(marginCell).toHaveClass('text-zinc-500');
    expect(graphCell).toBeEmptyDOMElement();
    expect(screen.queryByText('1100.00')).not.toBeInTheDocument();
  });

  it.each([0, -20])('displays server zero used margin and signed cash for free margin %s', (freeMargin) => {
    const { container } = render(<ExposureTab
      positions={[{ symbol: 'EURUSD', side: 'BUY', volume: 1, currentPrice: 1.1, contractSize: 100000 }]}
      account={{ balance: 1000, equity: 1000, margin: 0, freeMargin, currency: 'USD' }}
      formatMoney={(value) => value?.toFixed(2) ?? '—'}
    />);
    expect(screen.getByRole('row', { name: /EUR/ }).querySelectorAll('td')[3]).toHaveTextContent(/^—$/);
    expect(screen.getByText('Margin:').nextElementSibling).toHaveTextContent(/^0\.00$/);
    const cash = container.querySelector<HTMLTableRowElement>('tbody tr')!;
    expect(cash.cells[3].textContent).toBe(freeMargin.toFixed(2));
    expect(cash.cells[4]).toBeEmptyDOMElement();
  });

  it('shows the account-currency cash leg as the unavailable placeholder when the account is not valued', () => {
    render(
      <ExposureTab
        positions={[{ symbol: 'EURUSD', side: 'BUY', volume: 1, currentPrice: 1.1, contractSize: 100000 }]}
        account={{
          balance: 5000,
          equity: 5000,
          margin: 0,
          freeMargin: 0,
          currency: 'USD',
          leverage: 100,
          hasBackendFreeMargin: false,
          metricsMarginUnavailable: true,
        }}
        formatMoney={(value) => Number(value ?? 0).toFixed(2)}
      />,
    );

    const cashLeg = screen.getByTestId('exposure-cash-leg-unavailable');
    expect(cashLeg).toHaveTextContent('USD');
    expect(cashLeg.textContent).toContain('—');
    expect(cashLeg.textContent).not.toContain('0.00');
  });
});
