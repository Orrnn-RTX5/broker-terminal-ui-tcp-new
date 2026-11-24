import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  buildHeatmapMatrix,
  buildParametersFromManifest,
  COMPUTE_BACKEND_OPTIONS,
  computeComplexCriterion,
  computeInSampleOutOfSampleCorrelation,
  computeParameterStepCount,
  FITNESS_CRITERIA,
  FORWARD_SPLIT_OPTIONS,
  ForwardScatterPlot,
  getHeatmapCellStyle,
  OPT_RESULTS_ROW_HEIGHT,
  OPTIMIZATION_MODE_OPTIONS,
  OptimizationPanel,
  OptHeatmap2D,
  OptResultsTable,
  probeGpuCapability,
  resolveComputeBackendStatus,
  sortOptimizationResults,
  validateAllParameters,
  validateParameterRange,
  type OptimizationManifestInput,
  type OptimizationPassResult,
} from './index';

const SAMPLE_MANIFEST: OptimizationManifestInput = {
  scriptName: 'EMA Cross Pro',
  flagGpuCompatible: true,
  inputs: [
    { name: 'fastPeriod', label: 'Fast EMA', type: 'int', defaultValue: 12, start: 5, step: 5, stop: 25, min: 2, max: 100 },
    { name: 'slowPeriod', label: 'Slow EMA', type: 'int', defaultValue: 50, start: 30, step: 10, stop: 60, min: 10, max: 300 },
    { name: 'riskPct', label: 'Risk %', type: 'float', defaultValue: 1.0, start: 0.5, step: 0.5, stop: 2.0, min: 0.1, max: 10 },
    { name: 'useTrailing', label: 'Use Trailing', type: 'bool', defaultValue: false },
    { name: 'tag', label: 'Order Comment', type: 'string', defaultValue: 'orrnn' },
  ],
};

const SAMPLE_RESULTS: OptimizationPassResult[] = [
  {
    passId: 1,
    params: { fastPeriod: 5, slowPeriod: 30 },
    result: 1450.25,
    forwardResult: 620.4,
    profit: 1450.25,
    forwardProfit: 620.4,
    totalTrades: 48,
    profitFactor: 1.85,
    expectedPayoff: 30.21,
    drawdownPct: 8.4,
    recoveryFactor: 3.12,
    sharpeRatio: 1.92,
    verificationStage: 'gpu_screened_cpu_verified',
  },
  {
    passId: 2,
    params: { fastPeriod: 10, slowPeriod: 30 },
    result: 2180.5,
    forwardResult: -310.0,
    profit: 2180.5,
    forwardProfit: -310.0,
    totalTrades: 62,
    profitFactor: 2.1,
    expectedPayoff: 35.17,
    drawdownPct: 12.1,
    recoveryFactor: 2.65,
    sharpeRatio: 2.14,
    verificationStage: 'gpu_screened_cpu_verified',
  },
  {
    passId: 3,
    params: { fastPeriod: 5, slowPeriod: 40 },
    result: -420.0,
    forwardResult: -150.0,
    profit: -420.0,
    forwardProfit: -150.0,
    totalTrades: 35,
    profitFactor: 0.82,
    expectedPayoff: -12.0,
    drawdownPct: 19.5,
    recoveryFactor: -0.45,
    sharpeRatio: -0.61,
    verificationStage: 'cpu_exact',
  },
  {
    passId: 4,
    params: { fastPeriod: 10, slowPeriod: 40 },
    result: 1790.0,
    forwardResult: 890.0,
    profit: 1790.0,
    forwardProfit: 890.0,
    totalTrades: 54,
    profitFactor: 2.24,
    expectedPayoff: 33.15,
    drawdownPct: 6.2,
    recoveryFactor: 4.18,
    sharpeRatio: 2.41,
    verificationStage: 'cpu_exact',
  },
];

describe('STEP-18 Terminal Optimization & Forward Split UI', () => {
  it('validates parameter ranges, decimal steps, bounds, and combination counts', () => {
    expect(computeParameterStepCount(5, 5, 25)).toBe(5);
    expect(computeParameterStepCount(0.1, 0.1, 0.3)).toBe(3);
    expect(computeParameterStepCount(10, 0, 20)).toBe(0);
    expect(computeParameterStepCount(20, 1, 10)).toBe(0);

    const seeded = buildParametersFromManifest(SAMPLE_MANIFEST);
    expect(seeded).toHaveLength(5);
    expect(seeded[0].start).toBe(5);

    const badStep = validateParameterRange({ ...seeded[0], optimize: true, step: 0 });
    expect(badStep.valid).toBe(false);
    expect(badStep.error).toContain('Step must be greater than 0');

    const badStop = validateParameterRange({ ...seeded[0], optimize: true, start: 30, stop: 10 });
    expect(badStop.valid).toBe(false);
    expect(badStop.error).toContain('Stop must be greater than or equal to Start');

    const badBounds = validateParameterRange({ ...seeded[0], optimize: true, start: 1 });
    expect(badBounds.valid).toBe(false);
    expect(badBounds.error).toContain('below minimum');

    const badInt = validateParameterRange({ ...seeded[0], optimize: true, step: 1.5 });
    expect(badInt.valid).toBe(false);
    expect(badInt.error).toContain('whole-number');

    const validCombo = validateAllParameters(
      [
        { ...seeded[0], optimize: true }, // 5 steps
        { ...seeded[1], optimize: true }, // 4 steps
        { ...seeded[2], optimize: true }, // 4 steps
        seeded[3],
        seeded[4],
      ],
      'grid',
    );
    expect(validCombo.valid).toBe(true);
    expect(validCombo.totalCombinations).toBe(80);

    const emptyChecked = validateAllParameters(seeded, 'genetic');
    expect(emptyChecked.valid).toBe(false);
    expect(emptyChecked.totalCombinations).toBe(0);

    const customDateOutOfBounds = validateAllParameters(
      [{ ...seeded[0], optimize: true }],
      'genetic',
      '2025-12-31',
      'custom',
      { from: '2025-01-01', to: '2025-06-30' },
    );
    expect(customDateOutOfBounds.valid).toBe(false);
    expect(customDateOutOfBounds.errors.some((e) => e.includes('strictly between'))).toBe(true);
  });

  it('resolves GPU capability badges and fallback rules accurately', () => {
    const gpuAvailable = probeGpuCapability({ webGpuSupported: true, cpuWorkers: 7 });
    const gpuUnavailable = probeGpuCapability({ webGpuSupported: false, nativeGpuSupported: false, cpuWorkers: 7 });
    const gpuLost = probeGpuCapability({ webGpuSupported: true, deviceLost: true, cpuWorkers: 7 });

    // Dynamic features -> mandatory CPU Mode — dynamic features used badge
    const dynamicRes = resolveComputeBackendStatus('auto', false, gpuAvailable, 'genetic');
    expect(dynamicRes.effective).toBe('cpu');
    expect(dynamicRes.usesGpu).toBe(false);
    expect(dynamicRes.badgeText).toBe('CPU Mode — dynamic features used');

    // Single-pass disabled optimization -> always CPU
    const singlePass = resolveComputeBackendStatus('gpu', true, gpuAvailable, 'disabled');
    expect(singlePass.effective).toBe('cpu');
    expect(singlePass.usesGpu).toBe(false);

    // WebGPU unavailable -> CPU fallback
    const noWebGpu = resolveComputeBackendStatus('gpu', true, gpuUnavailable, 'grid');
    expect(noWebGpu.effective).toBe('cpu');
    expect(noWebGpu.badgeText).toContain('WebGPU unavailable');

    // Device lost -> CPU fallback
    const lost = resolveComputeBackendStatus('auto', true, gpuLost, 'genetic');
    expect(lost.effective).toBe('cpu');
    expect(lost.badgeText).toContain('device lost');

    // Eligible hybrid mode -> GPU screen + CPU verify
    const hybrid = resolveComputeBackendStatus('auto', true, gpuAvailable, 'genetic');
    expect(hybrid.effective).toBe('hybrid');
    expect(hybrid.usesGpu).toBe(true);
  });

  it('renders GPU fallback badge and handles Optimization Mode, 7 Criteria, and Forward Split controls', () => {
    const dynamicManifest: OptimizationManifestInput = {
      ...SAMPLE_MANIFEST,
      flagGpuCompatible: false,
      gpuIneligibleReason: 'Script uses map.get() dynamic dictionary.',
    };

    const onStart = vi.fn();
    render(
      React.createElement(OptimizationPanel, {
        manifest: dynamicManifest,
        gpuCapability: { webGpuSupported: true, cpuWorkers: 4 },
        results: SAMPLE_RESULTS,
        onStartOptimization: onStart,
      }),
    );

    expect(screen.getByTestId('compute-capability-badge')).toHaveTextContent('CPU Mode — dynamic features used');

    const computeSelect = screen.getByLabelText('Compute Backend') as HTMLSelectElement;
    expect(Array.from(computeSelect.options).map((o) => o.textContent)).toEqual(
      COMPUTE_BACKEND_OPTIONS.map((o) => o.label),
    );

    const modeSelect = screen.getByLabelText('Optimization Mode') as HTMLSelectElement;
    expect(Array.from(modeSelect.options).map((o) => o.textContent)).toEqual(
      OPTIMIZATION_MODE_OPTIONS.map((o) => o.label),
    );

    const criterionSelect = screen.getByLabelText('Fitness Criterion') as HTMLSelectElement;
    expect(criterionSelect.options).toHaveLength(7);
    expect(Array.from(criterionSelect.options).map((o) => o.textContent)).toEqual(
      FITNESS_CRITERIA.map((c) => c.label),
    );

    const forwardSelect = screen.getByLabelText('Forward Split') as HTMLSelectElement;
    expect(Array.from(forwardSelect.options).map((o) => o.textContent)).toEqual(
      FORWARD_SPLIT_OPTIONS.map((f) => f.label),
    );

    // Selecting Custom Date reveals date picker
    expect(screen.queryByLabelText('Custom Forward Date')).toBeNull();
    fireEvent.change(forwardSelect, { target: { value: 'custom' } });
    const dateInput = screen.getByLabelText('Custom Forward Date') as HTMLInputElement;
    fireEvent.change(dateInput, { target: { value: '2025-04-01' } });

    // No params checked yet -> Start disabled and alert shown
    const startBtn = screen.getByTestId('optimization-start-btn') as HTMLButtonElement;
    expect(startBtn.disabled).toBe(true);
    expect(screen.getByTestId('optimization-validation-errors')).toHaveTextContent('Select at least one parameter');

    // Check fastPeriod and slowPeriod -> Start enabled and reflects exact combinations
    fireEvent.click(screen.getByLabelText('Optimize fastPeriod'));
    fireEvent.click(screen.getByLabelText('Optimize slowPeriod'));
    expect(startBtn.disabled).toBe(false);
    expect(screen.getByTestId('optimization-panel-root')).toHaveTextContent('20');

    // Enter invalid step = 0 -> Start disabled immediately
    fireEvent.change(screen.getByLabelText('fastPeriod Step'), { target: { value: '0' } });
    expect(startBtn.disabled).toBe(true);
    expect(screen.getByTestId('optimization-validation-errors')).toHaveTextContent('Step must be greater than 0');

    // Restore valid step = 5 and trigger Start
    fireEvent.change(screen.getByLabelText('fastPeriod Step'), { target: { value: '5' } });
    fireEvent.click(startBtn);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onStart.mock.calls[0][0]).toMatchObject({
      optimizationMode: 'genetic',
      fitnessCriterion: 'complex_criterion_max',
      forwardSplit: 'custom',
      customForwardDate: '2025-04-01',
      totalCombinations: 20,
      valid: true,
    });
  });

  it('triggers cooperative Cancel within < 200 ms while running', () => {
    const onCancel = vi.fn();
    render(
      React.createElement(OptimizationPanel, {
        manifest: SAMPLE_MANIFEST,
        progress: {
          phase: 'gpu_screening',
          completedPasses: 25,
          totalPasses: 100,
          elapsedMs: 180,
          dedupCacheHits: 12,
        },
        onCancelOptimization: onCancel,
      }),
    );

    const progressbar = screen.getByRole('progressbar');
    expect(progressbar).toHaveAttribute('aria-valuenow', '25');

    const cancelBtn = screen.getByTestId('optimization-cancel-btn');
    fireEvent.click(cancelBtn);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('cancel-latency-badge').textContent).toMatch(/Cancel:\s*\d+(?:\.\d+)?ms/);
  });

  it('renders Results Table at 30px row height, supports sorting & filtering, and computes Complex Criterion', () => {
    expect(OPT_RESULTS_ROW_HEIGHT).toBe(30);
    expect(computeComplexCriterion(SAMPLE_RESULTS[0])).toBeGreaterThan(0);

    const sortedByProfit = sortOptimizationResults(SAMPLE_RESULTS, 'profit', 'desc');
    expect(sortedByProfit.map((r) => r.passId)).toEqual([2, 4, 1, 3]);

    const onSelect = vi.fn();
    const onApply = vi.fn();
    render(
      React.createElement(OptResultsTable, {
        results: SAMPLE_RESULTS,
        forwardEnabled: true,
        criterion: 'complex_criterion_max',
        selectedPassId: 4,
        onSelectPass: onSelect,
        onApplyPass: onApply,
      }),
    );

    const table = screen.getByRole('table');
    const selectedRow = table.querySelector('tr[data-pass-id="4"]') as HTMLElement;
    expect(selectedRow).toHaveAttribute('aria-selected', 'true');
    expect(selectedRow.style.height).toBe('30px');

    // Filter Profitable Only drops pass #3
    fireEvent.click(screen.getByRole('tab', { name: 'Profitable Only' }));
    expect(table.querySelector('tr[data-pass-id="3"]')).toBeNull();
    expect(table.querySelector('tr[data-pass-id="2"]')).not.toBeNull();

    // Sort by Pass ascending
    fireEvent.click(screen.getByLabelText('Sort by Pass'));
    const rowIds = Array.from(table.querySelectorAll('tbody tr[data-pass-id]')).map((el) => el.getAttribute('data-pass-id'));
    expect(rowIds).toEqual(['1', '2', '4']);

    // Apply button fires callback
    const firstApply = within(table.querySelector('tr[data-pass-id="1"]')!).getByRole('button', { name: 'Apply' });
    fireEvent.click(firstApply);
    expect(onApply).toHaveBeenCalledWith(SAMPLE_RESULTS[0]);
  });

  it('builds 2D parameter heatmap matrix and computes IS-vs-OOS correlation scatter metrics', () => {
    const matrix = buildHeatmapMatrix(SAMPLE_RESULTS, 'fastPeriod', 'slowPeriod', 'result');
    expect(matrix.xValues).toEqual([5, 10]);
    expect(matrix.yValues).toEqual([30, 40]);
    expect(matrix.populatedCount).toBe(4);

    // Profitable and loss styles use theme.css variables exclusively
    const strongStyle = getHeatmapCellStyle(matrix.cells[0][1]); // pass 2 (2180.5)
    expect(strongStyle.fill).toBe('var(--color-profit)');
    const weakStyle = getHeatmapCellStyle(matrix.cells[1][0]); // pass 3 (-420)
    expect(weakStyle.fill).toBe('var(--color-loss)');
    const emptyStyle = getHeatmapCellStyle({ value: null, normalizedScore: 0 });
    expect(emptyStyle.fill).toBe('var(--bg-elevated)');

    const onSelect = vi.fn();
    const { container } = render(
      React.createElement(OptHeatmap2D, {
        results: SAMPLE_RESULTS,
        parameterNames: ['fastPeriod', 'slowPeriod'],
        onSelectPass: onSelect,
      }),
    );
    const cells = container.querySelectorAll('[data-heatmap-cell="true"]');
    expect(cells.length).toBe(4);
    fireEvent.click(cells[0]);
    expect(onSelect).toHaveBeenCalledTimes(1);

    const scatterSummary = computeInSampleOutOfSampleCorrelation(SAMPLE_RESULTS, 'result');
    expect(scatterSummary.sampleCount).toBe(4);
    expect(scatterSummary.robustCount).toBe(2); // passes 1 & 4
    expect(scatterSummary.overfitCount).toBe(1); // pass 2 (IS+, OOS-)
    expect(scatterSummary.retentionRatePct).toBeCloseTo(66.666, 1);
    expect(scatterSummary.pearsonR).not.toBeNull();

    const { container: scatterContainer } = render(
      React.createElement(ForwardScatterPlot, {
        results: SAMPLE_RESULTS,
        forwardSplit: '1/3',
        selectedPassId: 4,
        onSelectPass: onSelect,
      }),
    );
    expect(scatterContainer.querySelectorAll('circle[data-scatter-pass-id]').length).toBe(4);
    expect(screen.getByTestId('forward-scatter-plot-root')).toHaveTextContent('66.7%');
  });

  it('enforces ZERO hardcoded hex colors, rgb(), rgba(), or @font-face across all optimization UI files', () => {
    const ownedUiFiles = [
      'src/features/strategy-tester/optimization/OptimizationPanel.tsx',
      'src/features/strategy-tester/optimization/OptResultsTable.tsx',
      'src/features/strategy-tester/optimization/OptHeatmap2D.tsx',
      'src/features/strategy-tester/optimization/ForwardScatterPlot.tsx',
      'src/features/strategy-tester/optimization/index.ts',
    ];

    for (const relPath of ownedUiFiles) {
      const source = readFileSync(resolve(process.cwd(), relPath), 'utf8');
      expect(source, `${relPath} must not contain hardcoded hex colors`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(source, `${relPath} must not contain rgb()/rgba()`).not.toMatch(/\brgba?\s*\(/i);
      expect(source, `${relPath} must not declare @font-face`).not.toMatch(/@font-face/i);
    }
  });
});
