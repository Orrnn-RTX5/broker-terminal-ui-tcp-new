import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  commitBrokerAccountSessionScope,
  emitSessionChange,
  getCommittedBrokerAccountSessionScopeKey,
} from '../services/brokerSession';
import {
  areTemplateConfigsEqual,
  DEFAULT_TEMPLATE_COLORS,
  useTemplateStore,
  type ChartTemplate,
} from './useTemplateStore';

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

const GUEST = {
  authenticated: false,
  accountId: null,
  brokerId: 'orrnn',
  serverUrl: 'https://orrnn.example',
} as const;

const baseTemplateInput = {
  chartType: 'candlestick' as const,
  timeframe: 'M1' as const,
  showGrid: true,
  gridType: 'mt5' as const,
  gridLineStyle: 'dashed' as const,
  showVolumes: false,
  indicators: [],
  drawingTools: [],
  colors: DEFAULT_TEMPLATE_COLORS,
};

const customTemplates = (): ChartTemplate[] =>
  useTemplateStore.getState().templates.filter((t) => !t.isDefault);

const resetStore = () => {
  localStorage.removeItem('rtx5-chart-templates');
  commitBrokerAccountSessionScope(GUEST);
  emitSessionChange('logout');
  useTemplateStore.setState({
    sessionScope: getCommittedBrokerAccountSessionScopeKey(),
    scopedTemplates: {},
    templates: useTemplateStore.getState().templates.filter((t) => t.isDefault),
  });
};

describe('useTemplateStore', () => {
  beforeEach(resetStore);
  afterEach(resetStore);

  it('refuses to save custom templates while logged out and only shows Default', () => {
    const saved = useTemplateStore.getState().saveTemplate({
      ...baseTemplateInput,
      name: 'raj',
    });
    expect(saved).toBeNull();
    expect(useTemplateStore.getState().templates.map((t) => t.name)).toEqual(['Default']);
  });

  it('persists custom templates per authenticated account across switch, logout, and re-login', () => {
    commitBrokerAccountSessionScope(ACCOUNT_A);
    const raj = useTemplateStore.getState().saveTemplate({
      ...baseTemplateInput,
      name: 'raj',
    });
    expect(raj?.name).toBe('raj');
    expect(customTemplates().map((t) => t.name)).toEqual(['raj']);

    // Switch to Account B -> clean slate
    commitBrokerAccountSessionScope(ACCOUNT_B);
    emitSessionChange('account_change');
    expect(useTemplateStore.getState().templates.map((t) => t.name)).toEqual(['Default']);

    // Account B saves its own template
    useTemplateStore.getState().saveTemplate({
      ...baseTemplateInput,
      timeframe: 'H4',
      name: 'swing',
    });
    expect(customTemplates().map((t) => t.name)).toEqual(['swing']);

    // Logout -> hides all custom templates regardless of event order
    emitSessionChange('logout');
    commitBrokerAccountSessionScope(GUEST);
    expect(useTemplateStore.getState().templates.map((t) => t.name)).toEqual(['Default']);

    // Re-login Account A -> restores Account A's template
    commitBrokerAccountSessionScope(ACCOUNT_A);
    emitSessionChange('login');
    expect(customTemplates().map((t) => t.name)).toEqual(['raj']);

    // Deleting a template persists removal for Account A
    useTemplateStore.getState().deleteTemplate(raj!.id);
    expect(customTemplates()).toEqual([]);

    commitBrokerAccountSessionScope(GUEST);
    emitSessionChange('logout');
    commitBrokerAccountSessionScope(ACCOUNT_A);
    emitSessionChange('login');
    expect(customTemplates()).toEqual([]);
  });

  it('renames the existing template instead of creating a duplicate when saving the same configuration under another name', () => {
    commitBrokerAccountSessionScope(ACCOUNT_A);
    const first = useTemplateStore.getState().saveTemplate({
      ...baseTemplateInput,
      name: 'raj',
      indicators: [
        { id: 'ind-1', name: 'SMA', type: 'sma', parameters: { period: 20 }, visible: true, color: '#4597FF' },
      ],
    });
    expect(first).not.toBeNull();

    // Same config (even with different transient indicator id & hex casing) under new name -> renames raj to jasur
    const renamed = useTemplateStore.getState().saveTemplate({
      ...baseTemplateInput,
      name: 'jasur',
      indicators: [
        { id: 'ind-999', name: 'SMA', type: 'sma', parameters: { period: 20 }, visible: true, color: '#4597ff' },
      ],
    });

    expect(renamed?.id).toBe(first?.id);
    expect(renamed?.name).toBe('jasur');
    expect(customTemplates()).toHaveLength(1);
    expect(customTemplates()[0].name).toBe('jasur');
  });

  it('keeps distinct templates when configurations differ and deduplicates when overwriting another name with an existing config', () => {
    commitBrokerAccountSessionScope(ACCOUNT_A);
    const configA = { ...baseTemplateInput, timeframe: 'M1' as const };
    const configB = { ...baseTemplateInput, timeframe: 'H1' as const };

    const tplA = useTemplateStore.getState().saveTemplate({ ...configA, name: 'raj' });
    const tplB = useTemplateStore.getState().saveTemplate({ ...configB, name: 'trend' });
    expect(customTemplates().map((t) => t.name)).toEqual(['raj', 'trend']);
    expect(areTemplateConfigsEqual(tplA!, tplB!)).toBe(false);

    // Overwriting 'trend' with configA removes duplicate configA ('raj') so two names never share identical config
    const updatedTrend = useTemplateStore.getState().saveTemplate({ ...configA, name: 'trend' });
    expect(updatedTrend?.id).toBe(tplB?.id);
    expect(customTemplates().map((t) => t.name)).toEqual(['trend']);
    expect(customTemplates()[0].timeframe).toBe('M1');
  });
});
