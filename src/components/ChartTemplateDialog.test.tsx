import { lazy, useState } from 'react';
import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  commitBrokerAccountSessionScope,
  emitSessionChange,
  getCommittedBrokerAccountSessionScopeKey,
} from '../services/brokerSession';
import { TRADING_AUTH_REQUEST_EVENT, type TradingAuthIntent } from '../services/tradingAuthGate';
import { RetainedLazyFeature } from '../startup/RetainedLazyFeature';
import { useAppStore } from '../store/useAppStore';
import { DEFAULT_TEMPLATE_COLORS, useTemplateStore, type ChartTemplate } from '../store/useTemplateStore';

vi.mock('../hooks/useUiTranslation', () => ({ useUiTranslation: () => (text: string) => text }));

const ChartTemplateDialog = lazy(() => import('./ChartTemplateDialog')
  .then(module => ({ default: module.ChartTemplateDialog })));

const ACCOUNT_A = {
  authenticated: true,
  accountId: '200034',
  brokerId: 'orrnn',
  serverUrl: 'https://orrnn.example',
} as const;

const ACCOUNT_B = {
  authenticated: true,
  accountId: '200018',
  brokerId: 'orrnn',
  serverUrl: 'https://orrnn.example',
} as const;

const GUEST_SCOPE = {
  authenticated: false,
  accountId: null,
  brokerId: 'orrnn',
  serverUrl: 'https://orrnn.example',
} as const;

const currentConfig = {
  chartType: 'candlestick' as const,
  timeframe: 'M1' as const,
  showGrid: true,
  gridType: 'scale' as const,
  gridLineStyle: 'solid' as const,
  showVolumes: false,
  indicators: [],
  drawingTools: [],
  colors: {
    background: '#000000',
    grid: '#2b2b2b',
    candle: { up: '#26a69a', down: '#ef5350', border: '#378658' },
    volume: { up: '#26a69a', down: '#ef5350' },
  },
};
const initialTemplates = useTemplateStore.getState().templates;

type TemplateConfig = NonNullable<ComponentProps<typeof ChartTemplateDialog>['currentConfig']>;

function TemplateHost({ config = currentConfig, onLoadTemplate, onTemplateSaved }: {
  config?: TemplateConfig;
  onLoadTemplate?: (template: ChartTemplate) => void;
  onTemplateSaved?: (template: ChartTemplate) => void;
} = {}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'save' | 'load'>('save');
  return <>
    <button onClick={() => { setMode('load'); setOpen(true); }}>Open Load</button>
    <button onClick={() => { setMode('save'); setOpen(true); }}>Open Save</button>
    <RetainedLazyFeature active={open}>
      <ChartTemplateDialog
        isOpen={open}
        mode={mode}
        onClose={() => setOpen(false)}
        currentConfig={config}
        onLoadTemplate={onLoadTemplate}
        onTemplateSaved={onTemplateSaved}
      />
    </RetainedLazyFeature>
  </>;
}

async function openFirstDialog(name: 'Open Load' | 'Open Save') {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
    await vi.dynamicImportSettled();
  });
}

function loginAccount(scope: typeof ACCOUNT_A | typeof ACCOUNT_B) {
  useAppStore.setState({
    isAuthenticated: true,
    accountId: scope.accountId,
    authToken: `token-${scope.accountId}`,
    tokenExpiresAt: Date.now() + 60_000,
  });
  commitBrokerAccountSessionScope(scope);
}

function logoutAccount() {
  useAppStore.setState({
    isAuthenticated: false,
    accountId: null,
    authToken: null,
    tokenExpiresAt: null,
  });
  commitBrokerAccountSessionScope(GUEST_SCOPE);
  emitSessionChange('logout');
}

const getCustomTemplates = () => useTemplateStore.getState().templates.filter((t) => !t.isDefault);

beforeEach(() => {
  localStorage.removeItem('rtx5-chart-templates');
  logoutAccount();
  loginAccount(ACCOUNT_A);
  useTemplateStore.setState({
    sessionScope: getCommittedBrokerAccountSessionScopeKey(),
    scopedTemplates: {},
    templates: initialTemplates.filter((t) => t.isDefault),
  });
});

afterEach(() => {
  cleanup();
  localStorage.removeItem('rtx5-chart-templates');
  logoutAccount();
  useTemplateStore.setState({
    sessionScope: null,
    scopedTemplates: {},
    templates: initialTemplates,
  });
});

describe('retained lazy chart templates', () => {
  it('saves, rehydrates and loads MT5 with its independently chosen line style', async () => {
    const onLoadTemplate = vi.fn();
    render(<TemplateHost config={{ ...currentConfig, gridType: 'mt5', gridLineStyle: 'solid' }} onLoadTemplate={onLoadTemplate} />);
    await openFirstDialog('Open Save');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'MT5 saved grid' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const options = useTemplateStore.persist.getOptions();
    const persisted = await options.storage!.getItem(options.name);
    await act(async () => {
      useTemplateStore.setState({ templates: [], scopedTemplates: {} });
      await options.storage!.setItem(options.name, persisted!);
      await useTemplateStore.persist.rehydrate();
    });
    expect(getCustomTemplates()[0]).toMatchObject({ gridType: 'mt5', gridLineStyle: 'solid' });
    fireEvent.click(screen.getByRole('button', { name: 'Open Load' }));
    const loadButtons = screen.getAllByRole('button', { name: 'Load template' });
    fireEvent.click(loadButtons[loadButtons.length - 1]);
    expect(onLoadTemplate).toHaveBeenCalledWith(expect.objectContaining({ gridType: 'mt5', gridLineStyle: 'solid' }));
  });

  it('allows saving when the first mounted dialog was Load', async () => {
    render(<TemplateHost />);
    expect(screen.queryByRole('heading')).toBeNull();
    await openFirstDialog('Open Load');
    expect(screen.getByRole('heading', { name: 'Load Chart Template' })).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open Save' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'After loading' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(getCustomTemplates()).toEqual([
      expect.objectContaining({ ...currentConfig, name: 'After loading' }),
    ]);
    expect(screen.queryByRole('heading', { name: 'Save Chart Template' })).toBeNull();
  });

  it('retains an unsaved name through close and load-mode visits', async () => {
    render(<TemplateHost />);
    await openFirstDialog('Open Save');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Unfinished draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open Load' }));
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open Save' }));

    expect(screen.getByRole('textbox')).toHaveValue('Unfinished draft');
    expect(getCustomTemplates()).toHaveLength(0);
  });

  it('shows an empty save form again after a successful save and creates a second template when config differs', async () => {
    const { rerender } = render(<TemplateHost config={currentConfig} />);
    await openFirstDialog('Open Save');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'First template' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    rerender(<TemplateHost config={{ ...currentConfig, timeframe: 'H1' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open Save' }));
    expect(screen.getByRole('textbox')).toHaveValue('');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Second template' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });

    expect(getCustomTemplates().map(template => template.name)).toEqual([
      'First template', 'Second template',
    ]);
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('renames and updates the existing template instead of creating a duplicate when saving the same configuration with another name', async () => {
    const onTemplateSaved = vi.fn();
    render(<TemplateHost config={currentConfig} onTemplateSaved={onTemplateSaved} />);

    await openFirstDialog('Open Save');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'raj' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    const firstSaved = getCustomTemplates()[0];
    expect(firstSaved?.name).toBe('raj');
    expect(getCustomTemplates()).toHaveLength(1);

    // Save the exact same chart configuration under another name -> renames raj to jasur
    fireEvent.click(screen.getByRole('button', { name: 'Open Save' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'jasur' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(getCustomTemplates()).toHaveLength(1);
    expect(getCustomTemplates()[0]).toMatchObject({
      id: firstSaved.id,
      name: 'jasur',
      chartType: currentConfig.chartType,
      timeframe: currentConfig.timeframe,
    });
    expect(onTemplateSaved).toHaveBeenLastCalledWith(expect.objectContaining({
      id: firstSaved.id,
      name: 'jasur',
    }));
  });

  it('updates an existing template in place when saving a changed configuration with the same name', async () => {
    const { rerender } = render(<TemplateHost config={currentConfig} />);

    await openFirstDialog('Open Save');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'raj' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const firstId = getCustomTemplates()[0].id;

    rerender(<TemplateHost config={{ ...currentConfig, chartType: 'line', timeframe: 'M15' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open Save' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'RAJ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(getCustomTemplates()).toHaveLength(1);
    expect(getCustomTemplates()[0]).toMatchObject({
      id: firstId,
      name: 'RAJ',
      chartType: 'line',
      timeframe: 'M15',
    });
  });

  it('pre-fills the template name when selecting a custom template card in save mode', async () => {
    render(<TemplateHost config={currentConfig} />);
    await openFirstDialog('Open Save');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'raj' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    fireEvent.click(screen.getByRole('button', { name: 'Open Save' }));
    fireEvent.click(screen.getByRole('button', { name: 'raj' }));
    expect(screen.getByRole('textbox')).toHaveValue('raj');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'jasur' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(getCustomTemplates().map((t) => t.name)).toEqual(['jasur']);
  });

  it('isolates custom templates per account and hides them when logged out', async () => {
    render(<TemplateHost config={currentConfig} />);
    await openFirstDialog('Open Save');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'raj' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(getCustomTemplates().map((t) => t.name)).toEqual(['raj']);

    // Logout -> custom templates disappear, only Default remains
    act(() => { logoutAccount(); });
    expect(useTemplateStore.getState().templates.map((t) => t.name)).toEqual(['Default']);
    expect(getCustomTemplates()).toEqual([]);

    // Log into Account B -> Account B does not see Account A's templates
    act(() => { loginAccount(ACCOUNT_B); });
    expect(useTemplateStore.getState().templates.map((t) => t.name)).toEqual(['Default']);

    // Account B saves its own template
    fireEvent.click(screen.getByRole('button', { name: 'Open Save' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'dipanwita-setup' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(getCustomTemplates().map((t) => t.name)).toEqual(['dipanwita-setup']);

    // Switch back to Account A -> Account A restores its own template
    act(() => { loginAccount(ACCOUNT_A); });
    expect(getCustomTemplates().map((t) => t.name)).toEqual(['raj']);

    // Logout again -> only Default remains
    act(() => { logoutAccount(); });
    expect(useTemplateStore.getState().templates.map((t) => t.name)).toEqual(['Default']);
  });

  it('blocks saving a template when logged out and dispatches the login auth event', async () => {
    const authEvents: TradingAuthIntent[] = [];
    const listener = (event: Event) => {
      authEvents.push((event as CustomEvent<TradingAuthIntent>).detail);
    };
    window.addEventListener(TRADING_AUTH_REQUEST_EVENT, listener);

    act(() => { logoutAccount(); });
    render(<TemplateHost config={currentConfig} />);
    await openFirstDialog('Open Save');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'guest-template' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(getCustomTemplates()).toEqual([]);
    expect(authEvents).toEqual([
      {
        kind: 'mutation',
        source: 'chart-template',
        actionLabel: 'Save Template',
        symbol: undefined,
      },
    ]);

    window.removeEventListener(TRADING_AUTH_REQUEST_EVENT, listener);
  });

  it('ships built-in default template with volume off, removes retired built-ins on merge, and never exposes custom templates while logged out', () => {
    expect(initialTemplates.map((template) => template.name)).toEqual(['Default']);
    expect(initialTemplates.filter((template) => template.isDefault).every((template) => template.showVolumes === false)).toBe(true);

    const merge = useTemplateStore.persist.getOptions().merge!;
    const authScopeKey = getCommittedBrokerAccountSessionScopeKey();

    // Authenticated account merge preserves its scoped custom templates and strips retired built-ins
    const mergedAuthenticated = merge(
      {
        sessionScope: authScopeKey,
        templates: [
          { ...initialTemplates[0], id: 'default', isDefault: true, showVolumes: true },
          { ...initialTemplates[0], id: 'clean-chart', name: 'Clean Chart', isDefault: true, showVolumes: false },
          { ...initialTemplates[0], id: 'technical-analysis', name: 'Technical Analysis', isDefault: true, showVolumes: true },
          { ...initialTemplates[0], id: 'custom-volume-on', name: 'Custom Volume', isDefault: false, showVolumes: true },
        ],
      },
      useTemplateStore.getState(),
    );

    expect(mergedAuthenticated.templates.find((t) => t.id === 'default')?.showVolumes).toBe(false);
    expect(mergedAuthenticated.templates.find((t) => t.id === 'clean-chart')).toBeUndefined();
    expect(mergedAuthenticated.templates.find((t) => t.id === 'technical-analysis')).toBeUndefined();
    expect(mergedAuthenticated.templates.find((t) => t.id === 'custom-volume-on')?.showVolumes).toBe(true);
    expect(mergedAuthenticated.templates.find((t) => t.id === 'default')?.colors).toEqual(DEFAULT_TEMPLATE_COLORS);
    expect(mergedAuthenticated.templates.find((t) => t.id === 'custom-volume-on')?.colors).toEqual(DEFAULT_TEMPLATE_COLORS);

    // Logged-out merge NEVER exposes either scoped or legacy unscoped custom templates
    logoutAccount();
    const mergedGuest = merge(
      {
        scopedTemplates: {
          [authScopeKey]: [
            { ...initialTemplates[0], id: 'custom-raj', name: 'raj', isDefault: false },
          ],
        },
        templates: [
          { ...initialTemplates[0], id: 'default', isDefault: true },
          { ...initialTemplates[0], id: 'legacy-jasur', name: 'jasur', isDefault: false },
        ],
      },
      useTemplateStore.getState(),
    );
    expect(mergedGuest.templates.map((t) => t.name)).toEqual(['Default']);
    expect(mergedGuest.scopedTemplates[authScopeKey]?.map((t) => t.name)).toEqual(['raj']);
  });

  it('defaults built-in chart templates and omitted save colors to blue and red candles', async () => {
    expect(initialTemplates.filter((template) => template.isDefault).every((template) => (
      template.colors.candle.up === '#4597ff'
      && template.colors.candle.down === '#ff5858'
      && template.colors.candle.border === '#4597ff'
      && template.colors.volume.up === '#4597ff'
      && template.colors.volume.down === '#ff5858'
    ))).toBe(true);

    const merge = useTemplateStore.persist.getOptions().merge!;
    const authScopeKey = getCommittedBrokerAccountSessionScopeKey();
    const legacyGreenColors = {
      background: '#000000',
      grid: '#2b2b2b',
      candle: { up: '#26a69a', down: '#ef5350', border: '#378658' },
      volume: { up: '#26a69a', down: '#ef5350' },
    };
    const merged = merge(
      {
        sessionScope: authScopeKey,
        templates: [
          { ...initialTemplates[0], id: 'default', isDefault: true, colors: legacyGreenColors },
          { ...initialTemplates[0], id: 'custom-green', name: 'Custom Green', isDefault: false, colors: legacyGreenColors },
        ],
      },
      useTemplateStore.getState(),
    );

    expect(merged.templates.find((t) => t.id === 'default')?.colors).toEqual(DEFAULT_TEMPLATE_COLORS);
    expect(merged.templates.find((t) => t.id === 'custom-green')?.colors).toEqual(legacyGreenColors);

    render(<TemplateHost config={{ ...currentConfig, colors: undefined }} />);
    await openFirstDialog('Open Save');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Blue Red fallback' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(getCustomTemplates()[0]?.colors).toEqual(DEFAULT_TEMPLATE_COLORS);
  });

  it('saves and rehydrates colorScheme and chartColors on custom templates', async () => {
    const customChartColors = {
      background: '#111827',
      foreground: '#f8fafc',
      grid: '#334155',
      barUp: '#10b981',
      barDown: '#f43f5e',
      bullCandle: '#10b981',
      bearCandle: '#f43f5e',
      lineChart: '#10b981',
      volumes: 'rgba(16, 185, 129, 0.32)',
      bidPriceLine: '#94a3b8',
      askPriceLine: '#f43f5e',
      lastPriceLine: '#10b981',
      stopLevels: '#f43f5e',
    };

    render(
      <TemplateHost
        config={{
          ...currentConfig,
          colorScheme: 'Green and Red',
          chartColors: customChartColors,
        }}
      />,
    );
    await openFirstDialog('Open Save');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Green Setup' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    const options = useTemplateStore.persist.getOptions();
    const persisted = await options.storage!.getItem(options.name);
    await act(async () => {
      useTemplateStore.setState({ templates: [], scopedTemplates: {} });
      await options.storage!.setItem(options.name, persisted!);
      await useTemplateStore.persist.rehydrate();
    });

    expect(getCustomTemplates()[0]).toMatchObject({
      name: 'Green Setup',
      colorScheme: 'Green and Red',
      chartColors: customChartColors,
    });
  });
});
