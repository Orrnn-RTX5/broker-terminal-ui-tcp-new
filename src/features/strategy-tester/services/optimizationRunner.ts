/* Copyright (c) 2026 Orrnn */

import { compileOrrnnSource } from '../../orrnn-editor/orrnnCompilerCore';
import type { BarInput } from '../../orrnn-editor/orrnnTypes';
import {
  computeComplexCriterion,
  type FitnessCriterion,
  type ForwardSplitMode,
  type OptimizationPassResult,
} from '../optimization/OptResultsTable';
import type {
  OptimizationConfigSummary,
  OptimizationParameterSpec,
  OptimizationProgress,
} from '../optimization/OptimizationPanel';
import type {
  TesterConfig,
  TesterInputDef,
  TesterInputEntry,
  TesterInputValue,
  TesterReport,
} from '../types';
import {
  buildDeterministicTesterBars,
  DEFAULT_TESTER_STRATEGY_SOURCE,
  runStrategyBacktest,
  splitMix64Next,
} from './strategyTesterRunner';

export interface StrategyOptimizationInput {
  testerConfig: TesterConfig;
  optConfig: OptimizationConfigSummary;
  inputs?: Record<string, TesterInputEntry>;
  rx5Bytes?: Uint8Array | null;
  source?: string;
  bars?: readonly BarInput[];
  marketWatchSymbols?: readonly string[];
  signal?: AbortSignal;
  isCancelled?: () => boolean;
  populationSize?: number;
  maxGenerations?: number;
  maxGridPasses?: number;
  seed?: number;
  onProgress?: (progress: OptimizationProgress, resultsSnapshot: OptimizationPassResult[]) => void;
}

export interface StrategyOptimizationResult {
  results: OptimizationPassResult[];
  progress: OptimizationProgress;
  cancelled: boolean;
}

export function enumerateParameterValues(param: OptimizationParameterSpec): TesterInputValue[] {
  if (!param.optimize || param.type === 'string') {
    return [param.value];
  }
  if (param.type === 'bool') {
    return [false, true];
  }
  if (param.type === 'enum' && param.options && param.options.length > 0) {
    const start = Math.max(0, Math.trunc(param.start));
    const step = Math.max(1, Math.trunc(param.step || 1));
    const stop = Math.min(param.options.length - 1, Math.trunc(param.stop));
    const vals: string[] = [];
    for (let idx = start; idx <= stop; idx += step) {
      vals.push(param.options[idx]);
    }
    return vals.length > 0 ? vals : [param.value];
  }
  if (param.step <= 0 || param.stop < param.start) {
    return [param.value];
  }
  const vals: number[] = [];
  const maxSteps = 10_000;
  for (let i = 0; i < maxSteps; i++) {
    const raw = param.start + i * param.step;
    if (raw > param.stop + 1e-9) break;
    const rounded = param.type === 'int' ? Math.round(raw) : Number(raw.toFixed(6));
    vals.push(rounded);
  }
  return vals.length > 0 ? vals : [param.value];
}

export function splitBarsForForward(
  bars: readonly BarInput[],
  forwardSplit: ForwardSplitMode,
  customForwardDate?: string,
): { inSampleBars: BarInput[]; outOfSampleBars: BarInput[] } {
  if (forwardSplit === 'no' || bars.length < 20) {
    return { inSampleBars: [...bars], outOfSampleBars: [] };
  }

  let splitIdx = bars.length;
  if (forwardSplit === '1/2') {
    splitIdx = Math.floor(bars.length * 0.5);
  } else if (forwardSplit === '1/3') {
    splitIdx = Math.floor(bars.length * (2 / 3));
  } else if (forwardSplit === '1/4') {
    splitIdx = Math.floor(bars.length * 0.75);
  } else if (forwardSplit === 'custom' && customForwardDate) {
    const splitSec = Math.floor((Date.parse(`${customForwardDate}T00:00:00Z`) || 0) / 1000);
    if (splitSec > 0) {
      const foundIdx = bars.findIndex((b) => b.time >= splitSec);
      if (foundIdx > 0 && foundIdx < bars.length) {
        splitIdx = foundIdx;
      }
    }
    if (splitIdx === bars.length) {
      splitIdx = Math.floor(bars.length * (2 / 3));
    }
  }

  const safeIdx = Math.max(10, Math.min(bars.length - 10, splitIdx));
  return {
    inSampleBars: bars.slice(0, safeIdx),
    outOfSampleBars: bars.slice(safeIdx),
  };
}

export function computeFitnessScore(report: TesterReport, criterion: FitnessCriterion): number {
  switch (criterion) {
    case 'balance_max':
      return report.totalNetProfit;
    case 'profit_factor_max':
      return report.profitFactor;
    case 'expected_payoff_max':
      return report.expectedPayoff;
    case 'drawdown_min':
      return report.equityDrawdownRelPct;
    case 'recovery_factor_max':
      return report.recoveryFactor;
    case 'sharpe_ratio_max':
      return report.sharpeRatio;
    case 'complex_criterion_max':
      return computeComplexCriterion({
        profit: report.totalNetProfit,
        totalTrades: report.totalTrades,
        profitFactor: report.profitFactor,
        expectedPayoff: report.expectedPayoff,
        drawdownPct: report.equityDrawdownRelPct,
        recoveryFactor: report.recoveryFactor,
      });
  }
}

export function compareFitness(
  a: Pick<OptimizationPassResult, 'result' | 'profit' | 'drawdownPct'>,
  b: Pick<OptimizationPassResult, 'result' | 'profit' | 'drawdownPct'>,
  criterion: FitnessCriterion,
): number {
  if (criterion === 'drawdown_min') {
    if (a.drawdownPct !== b.drawdownPct) return a.drawdownPct - b.drawdownPct;
    return b.profit - a.profit;
  }
  if (b.result !== a.result) return b.result - a.result;
  return b.profit - a.profit;
}

function buildInputEntriesForParams(
  baseInputs: Record<string, TesterInputEntry> | undefined,
  params: Record<string, TesterInputValue>,
  paramSpecs: readonly OptimizationParameterSpec[],
): Record<string, TesterInputEntry> {
  const next: Record<string, TesterInputEntry> = {};
  if (baseInputs) {
    for (const [key, entry] of Object.entries(baseInputs)) {
      next[key] = { ...entry };
    }
  }
  for (const spec of paramSpecs) {
    const val = Object.prototype.hasOwnProperty.call(params, spec.name) ? params[spec.name] : spec.value;
    const existing = next[spec.name];
    if (existing) {
      next[spec.name] = { ...existing, value: val };
    } else {
      const def: TesterInputDef = {
        id: spec.name,
        title: spec.label ?? spec.name,
        type: spec.type,
        defval: spec.defaultValue ?? spec.value,
        min: spec.min,
        max: spec.max,
        step: spec.step,
        options: spec.options,
        optimizable: spec.optimize,
      };
      next[spec.name] = {
        def,
        value: val,
        start: spec.start,
        step: spec.step,
        stop: spec.stop,
        optimize: spec.optimize,
      };
    }
  }
  return next;
}

function toPassResult(
  passId: number,
  params: Record<string, TesterInputValue>,
  report: TesterReport,
  criterion: FitnessCriterion,
  symbol?: string,
): OptimizationPassResult {
  const complexCriterion = computeComplexCriterion({
    profit: report.totalNetProfit,
    totalTrades: report.totalTrades,
    profitFactor: report.profitFactor,
    expectedPayoff: report.expectedPayoff,
    drawdownPct: report.equityDrawdownRelPct,
    recoveryFactor: report.recoveryFactor,
  });
  return {
    passId,
    symbol,
    params,
    result: computeFitnessScore(report, criterion),
    profit: report.totalNetProfit,
    totalTrades: report.totalTrades,
    profitFactor: report.profitFactor,
    expectedPayoff: report.expectedPayoff,
    drawdownPct: report.equityDrawdownRelPct,
    recoveryFactor: report.recoveryFactor,
    sharpeRatio: report.sharpeRatio,
    complexCriterion,
    verificationStage: 'cpu_exact',
  };
}

const yieldMacroTask = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

export async function runStrategyOptimization(
  req: StrategyOptimizationInput,
): Promise<StrategyOptimizationResult> {
  const startMs = performance.now();
  const { testerConfig, optConfig } = req;

  let rx5Bytes = req.rx5Bytes ?? null;
  let rx5Sha256 = testerConfig.rx5Sha256 || '';
  let scriptTitle = testerConfig.scriptTitle || 'Orrnn Strategy';

  if (!rx5Bytes || rx5Bytes.length === 0) {
    const compiled = compileOrrnnSource(req.source ?? DEFAULT_TESTER_STRATEGY_SOURCE);
    if (!compiled.ok || !compiled.rx5Bytes || !compiled.manifest) {
      const diag = compiled.diagnostics[0];
      throw new Error(diag ? `${diag.code}: ${diag.message}` : 'Failed to compile strategy for optimization');
    }
    rx5Bytes = compiled.rx5Bytes;
    rx5Sha256 = compiled.rx5Sha256 ?? '';
    scriptTitle = compiled.manifest.title;
  }

  const baseConfig: TesterConfig = {
    ...testerConfig,
    scriptTitle,
    rx5Sha256,
    visualMode: false,
  };

  const fullBars = req.bars && req.bars.length > 0 ? [...req.bars] : buildDeterministicTesterBars(baseConfig);
  const { inSampleBars, outOfSampleBars } = splitBarsForForward(
    fullBars,
    optConfig.forwardSplit,
    optConfig.customForwardDate,
  );

  const paramSpecs = optConfig.parameters;
  const axes = paramSpecs.map((spec) => enumerateParameterValues(spec));
  const optimizedAxisIndices: number[] = [];
  for (let i = 0; i < paramSpecs.length; i++) {
    if (paramSpecs[i].optimize && axes[i].length > 1) {
      optimizedAxisIndices.push(i);
    }
  }

  const results: OptimizationPassResult[] = [];
  const cache = new Map<string, OptimizationPassResult>();
  let dedupCacheHits = 0;
  let nextPassId = 1;
  let totalPlannedPasses = 1;
  let currentGeneration = 0;
  let aborted = false;
  let cancelStartPerf: number | null = null;

  const isStopRequested = (): boolean => {
    if (req.signal?.aborted || req.isCancelled?.()) {
      if (cancelStartPerf === null) cancelStartPerf = performance.now();
      aborted = true;
      return true;
    }
    return false;
  };

  const emitProgress = (phase: OptimizationProgress['phase'], completedPasses: number, totalPasses: number) => {
    const elapsedMs = Math.max(1, Math.round(performance.now() - startMs));
    const passesPerSec = elapsedMs > 0 ? Number(((completedPasses / elapsedMs) * 1000).toFixed(1)) : 0;
    req.onProgress?.(
      {
        phase,
        completedPasses,
        totalPasses,
        elapsedMs,
        passesPerSec,
        dedupCacheHits,
        generation: optConfig.optimizationMode === 'genetic' ? currentGeneration : undefined,
        cancelLatencyMs: cancelStartPerf !== null ? Number((performance.now() - cancelStartPerf).toFixed(2)) : null,
      },
      [...results],
    );
  };

  const evaluateChromosome = async (
    indices: readonly number[],
    symbolOverride?: string,
  ): Promise<OptimizationPassResult | null> => {
    if (isStopRequested()) return null;

    const key = `${symbolOverride ?? baseConfig.symbol}|${indices.join(',')}`;
    const cached = cache.get(key);
    if (cached) {
      dedupCacheHits++;
      return cached;
    }

    const params: Record<string, TesterInputValue> = {};
    for (let i = 0; i < paramSpecs.length; i++) {
      const axis = axes[i];
      const idx = Math.max(0, Math.min(axis.length - 1, indices[i] ?? 0));
      params[paramSpecs[i].name] = axis[idx];
    }

    const passConfig = symbolOverride ? { ...baseConfig, symbol: symbolOverride } : baseConfig;
    const passBars = symbolOverride && symbolOverride !== baseConfig.symbol && !req.bars
      ? splitBarsForForward(buildDeterministicTesterBars(passConfig), optConfig.forwardSplit, optConfig.customForwardDate).inSampleBars
      : inSampleBars;

    const runRes = await runStrategyBacktest({
      config: passConfig,
      inputs: buildInputEntriesForParams(req.inputs, params, paramSpecs),
      rx5Bytes,
      bars: passBars,
      isCancelled: isStopRequested,
    });

    if (isStopRequested()) return null;

    const passResult = toPassResult(
      nextPassId++,
      params,
      runRes.report,
      optConfig.fitnessCriterion,
      symbolOverride,
    );
    cache.set(key, passResult);
    results.push(passResult);
    return passResult;
  };

  const baseChromosome = axes.map((axis, idx) => {
    const specVal = paramSpecs[idx]?.value;
    const matchIdx = axis.findIndex((v) => v === specVal);
    return matchIdx >= 0 ? matchIdx : 0;
  });

  if (optConfig.optimizationMode === 'disabled') {
    totalPlannedPasses = 1;
    emitProgress('running_cpu', 0, 1);
    await evaluateChromosome(baseChromosome);
  } else if (optConfig.optimizationMode === 'all_symbols') {
    const rawSymbols = req.marketWatchSymbols && req.marketWatchSymbols.length > 0
      ? req.marketWatchSymbols
      : [baseConfig.symbol];
    const symbols = Array.from(new Set(rawSymbols.map((s) => s.trim()).filter(Boolean)));
    totalPlannedPasses = Math.max(1, symbols.length);
    emitProgress('running_cpu', 0, totalPlannedPasses);
    for (let sIdx = 0; sIdx < symbols.length; sIdx++) {
      if (isStopRequested()) break;
      await evaluateChromosome(baseChromosome, symbols[sIdx]);
      emitProgress('running_cpu', results.length, totalPlannedPasses);
      if ((sIdx + 1) % 4 === 0) await yieldMacroTask();
    }
  } else if (optConfig.optimizationMode === 'grid') {
    const maxGrid = req.maxGridPasses ?? 5_000;
    let totalCombos = 1;
    for (const axisIdx of optimizedAxisIndices) {
      totalCombos = Math.min(maxGrid, totalCombos * axes[axisIdx].length);
    }
    totalPlannedPasses = Math.max(1, totalCombos);
    emitProgress('running_cpu', 0, totalPlannedPasses);

    // Enumerate Cartesian combinations without allocating huge intermediate arrays
    const current = [...baseChromosome];
    const visitGrid = async (depth: number): Promise<void> => {
      if (isStopRequested() || results.length >= maxGrid) return;
      if (depth >= optimizedAxisIndices.length) {
        await evaluateChromosome(current);
        if (results.length % 4 === 0 || results.length === totalPlannedPasses) {
          emitProgress('running_cpu', results.length, totalPlannedPasses);
          await yieldMacroTask();
        }
        return;
      }
      const axisPos = optimizedAxisIndices[depth];
      const len = axes[axisPos].length;
      for (let k = 0; k < len; k++) {
        if (isStopRequested() || results.length >= maxGrid) break;
        current[axisPos] = k;
        await visitGrid(depth + 1);
      }
    };
    await visitGrid(0);
  } else {
    // Genetic Algorithm: step-index chromosomes + O(1) dedup + 10% elitism + convergence stop
    let totalUniqueSpace = 1;
    for (const axisIdx of optimizedAxisIndices) {
      totalUniqueSpace = Math.min(100_000, totalUniqueSpace * axes[axisIdx].length);
    }
    const popSize = Math.max(
      4,
      Math.min(
        req.populationSize ?? 24,
        totalUniqueSpace,
      ),
    );
    const maxGenerations = Math.max(1, Math.min(req.maxGenerations ?? 25, 100));
    const maxBudget = Math.min(totalUniqueSpace, popSize * maxGenerations);
    totalPlannedPasses = Math.max(1, maxBudget);

    let rngState = BigInt(req.seed ?? 0x4f52524e);
    const nextUnit = (): number => {
      const r = splitMix64Next(rngState);
      rngState = r.state;
      return r.unit;
    };
    const nextInt = (bound: number): number => Math.min(bound - 1, Math.floor(nextUnit() * bound));

    const randomChromosome = (): number[] => {
      const chrom = [...baseChromosome];
      for (const axisPos of optimizedAxisIndices) {
        chrom[axisPos] = nextInt(axes[axisPos].length);
      }
      return chrom;
    };

    const mutateChromosome = (chrom: readonly number[]): number[] => {
      const copy = [...chrom];
      if (optimizedAxisIndices.length === 0) return copy;
      const numMutations = optimizedAxisIndices.length > 2 && nextUnit() < 0.35 ? 2 : 1;
      for (let m = 0; m < numMutations; m++) {
        const axisPos = optimizedAxisIndices[nextInt(optimizedAxisIndices.length)];
        copy[axisPos] = nextInt(axes[axisPos].length);
      }
      return copy;
    };

    const crossover = (a: readonly number[], b: readonly number[]): number[] => {
      const child = [...a];
      for (const axisPos of optimizedAxisIndices) {
        if (nextUnit() < 0.5) child[axisPos] = b[axisPos];
      }
      return child;
    };

    let population: number[][] = [baseChromosome];
    while (population.length < popSize) {
      population.push(randomChromosome());
    }

    let bestScore: OptimizationPassResult | null = null;
    let staleGens = 0;

    emitProgress('running_cpu', 0, totalPlannedPasses);

    for (let gen = 0; gen < maxGenerations; gen++) {
      if (isStopRequested()) break;
      currentGeneration = gen + 1;

      const evaluated: Array<{ chrom: number[]; pass: OptimizationPassResult }> = [];
      for (let p = 0; p < population.length; p++) {
        if (isStopRequested()) break;
        const chrom = population[p];
        const pass = await evaluateChromosome(chrom);
        if (!pass) break;
        evaluated.push({ chrom, pass });
        if (results.length % 4 === 0) {
          emitProgress('running_cpu', results.length, totalPlannedPasses);
          await yieldMacroTask();
        }
      }

      if (isStopRequested() || evaluated.length === 0) break;

      evaluated.sort((lhs, rhs) => compareFitness(lhs.pass, rhs.pass, optConfig.fitnessCriterion));
      const genBest = evaluated[0].pass;
      if (!bestScore || compareFitness(genBest, bestScore, optConfig.fitnessCriterion) < 0) {
        bestScore = genBest;
        staleGens = 0;
      } else {
        staleGens++;
      }

      if (results.length >= totalUniqueSpace || staleGens >= 6 || gen === maxGenerations - 1) {
        break;
      }

      // 10% elitism + tournament selection + crossover + mutation
      const eliteCount = Math.max(1, Math.floor(popSize * 0.1));
      const nextPop: number[][] = [];
      for (let e = 0; e < eliteCount && e < evaluated.length; e++) {
        nextPop.push(evaluated[e].chrom);
      }
      const tournamentPick = (): number[] => {
        const k = Math.min(3, evaluated.length);
        let bestIdx = nextInt(evaluated.length);
        for (let t = 1; t < k; t++) {
          const cand = nextInt(evaluated.length);
          if (compareFitness(evaluated[cand].pass, evaluated[bestIdx].pass, optConfig.fitnessCriterion) < 0) {
            bestIdx = cand;
          }
        }
        return evaluated[bestIdx].chrom;
      };
      let attempts = 0;
      while (nextPop.length < popSize && attempts < popSize * 4) {
        attempts++;
        const p1 = tournamentPick();
        const p2 = tournamentPick();
        const child = nextUnit() < 0.75 ? crossover(p1, p2) : [...p1];
        const finalChild = nextUnit() < 0.45 ? mutateChromosome(child) : child;
        nextPop.push(finalChild);
      }
      while (nextPop.length < popSize) {
        nextPop.push(randomChromosome());
      }
      population = nextPop;
    }
  }

  // Zero-leakage Out-Of-Sample forward split verification of Top winners
  if (!aborted && outOfSampleBars.length >= 10 && results.length > 0) {
    const sorted = [...results].sort((a, b) => compareFitness(a, b, optConfig.fitnessCriterion));
    const topTarget = results.length <= 24
      ? results.length
      : Math.max(10, Math.min(100, Math.ceil(results.length * 0.25)));
    const topCandidates = sorted.slice(0, topTarget);

    for (let i = 0; i < topCandidates.length; i++) {
      if (isStopRequested()) break;
      const cand = topCandidates[i];
      const oosConfig = cand.symbol ? { ...baseConfig, symbol: cand.symbol } : baseConfig;
      const oosBars = cand.symbol && cand.symbol !== baseConfig.symbol && !req.bars
        ? splitBarsForForward(buildDeterministicTesterBars(oosConfig), optConfig.forwardSplit, optConfig.customForwardDate).outOfSampleBars
        : outOfSampleBars;

      const oosRes = await runStrategyBacktest({
        config: oosConfig,
        inputs: buildInputEntriesForParams(req.inputs, cand.params, paramSpecs),
        rx5Bytes,
        bars: oosBars,
        isCancelled: isStopRequested,
      });
      if (isStopRequested()) break;

      const fwdScore = computeFitnessScore(oosRes.report, optConfig.fitnessCriterion);
      const targetIdx = results.findIndex((r) => r.passId === cand.passId);
      if (targetIdx >= 0) {
        results[targetIdx] = {
          ...results[targetIdx],
          forwardResult: fwdScore,
          forwardProfit: oosRes.report.totalNetProfit,
        };
      }
      if ((i + 1) % 4 === 0 || i === topCandidates.length - 1) {
        emitProgress('forward_oos', i + 1, topCandidates.length);
        await yieldMacroTask();
      }
    }
  }

  const finalPhase: OptimizationProgress['phase'] = aborted ? 'cancelled' : 'completed';
  const totalElapsedMs = Math.max(1, Math.round(performance.now() - startMs));
  const finalProgress: OptimizationProgress = {
    phase: finalPhase,
    completedPasses: results.length,
    totalPasses: aborted ? Math.max(results.length, totalPlannedPasses) : Math.max(1, results.length),
    elapsedMs: totalElapsedMs,
    passesPerSec: totalElapsedMs > 0 ? Number(((results.length / totalElapsedMs) * 1000).toFixed(1)) : 0,
    dedupCacheHits,
    generation: optConfig.optimizationMode === 'genetic' ? currentGeneration : undefined,
    cancelLatencyMs: cancelStartPerf !== null ? Number((performance.now() - cancelStartPerf).toFixed(2)) : null,
  };
  req.onProgress?.(finalProgress, [...results]);

  return {
    results,
    progress: finalProgress,
    cancelled: aborted,
  };
}
