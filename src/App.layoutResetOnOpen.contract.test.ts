import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');

const bootStart = source.indexOf('// Every launch opens the shipped default arrangement');
const bootEnd = source.indexOf('// Broker config', bootStart);
const bootEffect = source.slice(bootStart, bootEnd);

describe('layout restoration and persistence on open', () => {
  it('restores a saved per-account or guest layout when present, and resets to the default arrangement when none is saved', () => {
    expect(bootStart).toBeGreaterThan(-1);
    expect(bootEnd).toBeGreaterThan(bootStart);
    expect(bootEffect).toContain('if (!guestChartLoginContinuity.preserveGuestLayout)');
    expect(bootEffect).toContain('const layoutScope = isAuthenticated && accountId ? accountId : undefined;');
    expect(bootEffect).toContain('const restoredSavedLayout = useDockLayoutStore.getState().loadLayout(layoutScope);');
    expect(bootEffect).toContain('if (restoredSavedLayout)');
    expect(bootEffect).toContain('useDockLayoutStore.getState().resetToDefaultLayout();');
    expect(bootEffect).toContain('setSelectedSymbol(DEFAULT_CHART_SYMBOL);');
    expect(bootEffect).toContain('const restoredTimeframe = readPersistedTimeframe() || DEFAULT_CHART_TIMEFRAME;');
    expect(bootEffect).toContain('setTimeframe(restoredTimeframe);');
    expect(bootEffect).toContain('setRestoredLayoutAccountId(accountId);');
    expect(bootEffect.indexOf('loadLayout(layoutScope)')).toBeLessThan(
      bootEffect.indexOf('setRestoredLayoutAccountId(accountId)'),
    );
    expect(bootEffect.indexOf('resetToDefaultLayout()')).toBeLessThan(
      bootEffect.indexOf('setRestoredLayoutAccountId(accountId)'),
    );
    expect(source).toContain('readPersistedTimeframe() || DEFAULT_CHART_TIMEFRAME');
  });

  it('guards scoped layout auto-save until boot and account layout restoration complete', () => {
    const saveEffectStart = bootEffect.indexOf('useDockLayoutStore.getState().saveLayout(');
    expect(saveEffectStart).toBeGreaterThan(-1);
    expect(bootEffect).toContain('hasBootedLayoutRef.current = true;');
    expect(bootEffect).toContain('if (!hasBootedLayoutRef.current) return;');
    expect(bootEffect).toContain('if (isAuthenticated && (!accountId || restoredLayoutAccountId !== accountId)) return;');
    expect(bootEffect).toContain(
      'useDockLayoutStore.getState().saveLayout(isAuthenticated && accountId ? accountId : undefined);',
    );
    expect(bootEffect).not.toContain('useDockLayoutStore.subscribe');
  });

  it('restores symbol and timeframe from saved chart layout or persisted defaults onto the default chart container', () => {
    expect(bootEffect).toContain('const persistedSymbol = readPersistedSelectedSymbol();');
    expect(bootEffect).toContain('const restoredTimeframe = readPersistedTimeframe() || DEFAULT_CHART_TIMEFRAME;');
    expect(bootEffect).toContain('const restoredChart = pickActiveOrFirstChart(useDockLayoutStore.getState().layout.root);');
    expect(bootEffect).toContain("if (node.component === 'Chart')");
    expect(bootEffect).toContain("const nextSymbol = (typeof restoredChart?.symbol === 'string' && restoredChart.symbol.trim())");
    expect(bootEffect).toContain('|| persistedSymbol');
    expect(bootEffect).toContain('|| DEFAULT_CHART_SYMBOL;');
    expect(bootEffect).toContain("const nextTimeframe = (typeof restoredChart?.timeframe === 'string' && restoredChart.timeframe.trim())");
    expect(bootEffect).toContain('|| restoredTimeframe;');
    expect(bootEffect).toContain('setSelectedSymbol(nextSymbol);');
    expect(bootEffect).toContain('setTimeframe(nextTimeframe as Timeframe);');
    expect(bootEffect).toContain("useDockLayoutStore.getState().updatePanelProps('chart-default-container'");
    expect(bootEffect).toContain('title: `${persistedSymbol},${restoredTimeframe}`');
    expect(bootEffect).toContain('props: { symbol: persistedSymbol, timeframe: restoredTimeframe }');
    expect(bootEffect).toContain('props: { timeframe: restoredTimeframe }');
    expect(bootEffect).toContain('setSelectedSymbol(persistedSymbol);');
    expect(bootEffect).toContain('setSelectedSymbol(DEFAULT_CHART_SYMBOL);');
    expect(bootEffect).toContain('setTimeframe(restoredTimeframe);');
    expect(source).toContain('readPersistedSelectedSymbol() || DEFAULT_CHART_SYMBOL');
    expect(source).toContain('readPersistedTimeframe() || DEFAULT_CHART_TIMEFRAME');
    expect(source).toContain('if (useDockLayoutStore.getState().layout !== dockLayout) return;');
  });
});
