import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  downloadMarketWatchCsv,
  escapeCsvCell,
  escapeTsvCell,
  neutralizeSpreadsheetFormula,
} from './marketWatchExport';

describe('downloadMarketWatchCsv', () => {
  const originalCreateObjectUrl = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const originalRevokeObjectUrl = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalCreateObjectUrl) Object.defineProperty(URL, 'createObjectURL', originalCreateObjectUrl);
    else Reflect.deleteProperty(URL, 'createObjectURL');
    if (originalRevokeObjectUrl) Object.defineProperty(URL, 'revokeObjectURL', originalRevokeObjectUrl);
    else Reflect.deleteProperty(URL, 'revokeObjectURL');
    vi.useRealTimers();
  });

  it('downloads the supplied snapshot and revokes its object URL after the click', () => {
    const csv = 'Symbol,Bid\nEURUSD,1.10000';
    const fileName = 'market-watch-2026-09-26T16-30-00.csv';
    const createObjectURL = vi.fn().mockReturnValue('blob:market-watch-export');
    const revokeObjectURL = vi.fn();
    let clickedDownload = '';
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clickedDownload = this.download;
    });

    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });

    downloadMarketWatchCsv(csv, fileName);

    expect(anchorClick).toHaveBeenCalledTimes(1);
    expect(clickedDownload).toBe(fileName);
    expect(document.querySelector(`a[download="${fileName}"]`)).not.toBeInTheDocument();
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(blob.type).toBe('text/csv;charset=utf-8');
    expect(blob.size).toBe(new Blob([csv]).size);
    expect(revokeObjectURL).not.toHaveBeenCalled();

    vi.runOnlyPendingTimers();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:market-watch-export');
  });

  it('removes the temporary anchor and revokes immediately when the click throws', () => {
    const createObjectURL = vi.fn().mockReturnValue('blob:failed-market-watch-export');
    const revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      throw new Error('download blocked');
    });
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });

    expect(() => downloadMarketWatchCsv('Symbol\nEURUSD', 'market-watch.csv')).toThrow('download blocked');
    expect(document.querySelector('a[download="market-watch.csv"]')).not.toBeInTheDocument();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:failed-market-watch-export');
  });
});

describe('CSV / TSV formula injection neutralization', () => {
  it('neutralizes formula prefixes including leading whitespace, tabs, and CR while preserving negative numbers and dashes', () => {
    expect(neutralizeSpreadsheetFormula('=CMD|/C calc!A0')).toBe("'=CMD|/C calc!A0");
    expect(neutralizeSpreadsheetFormula('+2+3')).toBe("'+2+3");
    expect(neutralizeSpreadsheetFormula('-1+1')).toBe("'-1+1");
    expect(neutralizeSpreadsheetFormula('@SUM(1,2)')).toBe("'@SUM(1,2)");
    expect(neutralizeSpreadsheetFormula('  =1+1')).toBe("'  =1+1");
    expect(neutralizeSpreadsheetFormula('\t=1+1')).toBe("'\t=1+1");
    expect(neutralizeSpreadsheetFormula('\r=1+1')).toBe("'\r=1+1");
    expect(neutralizeSpreadsheetFormula('\tfoo')).toBe("'\tfoo");

    expect(neutralizeSpreadsheetFormula(-12.34)).toBe('-12.34');
    expect(neutralizeSpreadsheetFormula(-0.42)).toBe('-0.42');
    expect(neutralizeSpreadsheetFormula('-0.42')).toBe('-0.42');
    expect(neutralizeSpreadsheetFormula('-')).toBe('-');
    expect(neutralizeSpreadsheetFormula(null)).toBe('');
    expect(neutralizeSpreadsheetFormula(undefined)).toBe('');
  });

  it('applies formula neutralization before RFC-4180 CSV quoting', () => {
    expect(escapeCsvCell('Bid,Ask')).toBe('"Bid,Ask"');
    expect(escapeCsvCell('He said "buy"')).toBe('"He said ""buy"""');
    expect(escapeCsvCell(' =1,2')).toBe("\"' =1,2\"");
    expect(escapeCsvCell('\r=1+1')).toBe("\"'\r=1+1\"");
    expect(escapeCsvCell('-0.42')).toBe('-0.42');
    expect(escapeCsvCell(-12.34)).toBe('-12.34');
  });

  it('neutralizes leading-whitespace formulas in TSV clipboard cells while collapsing delimiters', () => {
    expect(escapeTsvCell('  =1+1')).toBe("'=1+1");
    expect(escapeTsvCell('\t+SUM(A1:A2)')).toBe("'+SUM(A1:A2)");
    expect(escapeTsvCell('\r-1+1')).toBe("'-1+1");
    expect(escapeTsvCell('  @cmd')).toBe("'@cmd");
    expect(escapeTsvCell('Broker\tFeed\r\nPrimary')).toBe('Broker Feed Primary');
    expect(escapeTsvCell('-0.42')).toBe('-0.42');
    expect(escapeTsvCell('-')).toBe('-');
  });
});
