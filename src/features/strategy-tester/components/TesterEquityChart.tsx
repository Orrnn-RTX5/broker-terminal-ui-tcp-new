import React, { useMemo, useState } from 'react';
import { useTesterSessionStore } from '../../../store/useTesterSessionStore';
import { formatAccountAmount, resolveAccountCurrencyDigits } from '../../../utils/accountCurrency';

const SVG_WIDTH = 840;
const SVG_HEIGHT = 280;
const PAD_LEFT = 64;
const PAD_RIGHT = 18;
const PAD_TOP = 16;
const PAD_BOTTOM = 28;

export const TesterEquityChart: React.FC = () => {
  const equityCurve = useTesterSessionStore((s) => s.equityCurve);
  const config = useTesterSessionStore((s) => s.config);
  const report = useTesterSessionStore((s) => s.report);
  const [showDrawdown, setShowDrawdown] = useState(true);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const currency = report?.depositCurrency ?? config.depositCurrency;
  const digits = resolveAccountCurrencyDigits({ currency });

  const geometry = useMemo(() => {
    if (equityCurve.length === 0) return null;
    const plotW = SVG_WIDTH - PAD_LEFT - PAD_RIGHT;
    const ddH = showDrawdown ? 56 : 0;
    const gap = showDrawdown ? 16 : 0;
    const mainH = SVG_HEIGHT - PAD_TOP - PAD_BOTTOM - ddH - gap;

    let minVal = Infinity;
    let maxVal = -Infinity;
    let maxDd = 0;

    for (const pt of equityCurve) {
      if (Number.isFinite(pt.balance)) {
        minVal = Math.min(minVal, pt.balance);
        maxVal = Math.max(maxVal, pt.balance);
      }
      if (Number.isFinite(pt.equity)) {
        minVal = Math.min(minVal, pt.equity);
        maxVal = Math.max(maxVal, pt.equity);
      }
      if (Number.isFinite(pt.drawdownPct)) {
        maxDd = Math.max(maxDd, pt.drawdownPct);
      }
    }

    if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) return null;
    const span = Math.max(1e-6, maxVal - minVal);
    const ddSpan = Math.max(1, maxDd);

    const toX = (idx: number) =>
      equityCurve.length <= 1
        ? PAD_LEFT
        : PAD_LEFT + (idx / (equityCurve.length - 1)) * plotW;
    const toMainY = (val: number) => PAD_TOP + mainH - ((val - minVal) / span) * mainH;
    const ddTop = PAD_TOP + mainH + gap;
    const toDdY = (ddPct: number) => ddTop + (ddPct / ddSpan) * ddH;

    const balancePoints = equityCurve
      .map((pt, idx) => `${toX(idx).toFixed(1)},${toMainY(pt.balance).toFixed(1)}`)
      .join(' ');
    const equityPoints = equityCurve
      .map((pt, idx) => `${toX(idx).toFixed(1)},${toMainY(pt.equity).toFixed(1)}`)
      .join(' ');

    const ddLine = equityCurve
      .map((pt, idx) => `${toX(idx).toFixed(1)},${toDdY(pt.drawdownPct).toFixed(1)}`)
      .join(' ');
    const ddArea = [
      `${toX(0).toFixed(1)},${ddTop.toFixed(1)}`,
      ...equityCurve.map((pt, idx) => `${toX(idx).toFixed(1)},${toDdY(pt.drawdownPct).toFixed(1)}`),
      `${toX(equityCurve.length - 1).toFixed(1)},${ddTop.toFixed(1)}`,
    ].join(' ');

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
      const value = minVal + span * (1 - ratio);
      const y = PAD_TOP + mainH * ratio;
      return { value, y };
    });

    return {
      plotW,
      mainH,
      ddTop,
      ddH,
      minVal,
      maxVal,
      maxDd,
      balancePoints,
      equityPoints,
      ddLine,
      ddArea,
      yTicks,
      toX,
      toMainY,
    };
  }, [equityCurve, showDrawdown]);

  if (!geometry) {
    return (
      <div className="h-full flex items-center justify-center bg-[var(--bg-secondary)] p-4 text-[12px] text-[var(--text-tertiary)] italic">
        No equity curve data available. Run a backtest to plot Balance, Equity, and Drawdown.
      </div>
    );
  }

  const activePoint =
    hoverIdx !== null && equityCurve[hoverIdx]
      ? equityCurve[hoverIdx]
      : equityCurve[equityCurve.length - 1];

  return (
    <div className="h-full flex flex-col bg-[var(--bg-secondary)] text-[12px] text-[var(--text-primary)] overflow-hidden">
      {/* Legend & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-primary)] bg-[var(--bg-tertiary)] px-3 py-1.5 shrink-0">
        <div className="flex flex-wrap items-center gap-4 font-mono text-[11px]">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2 w-3 bg-[var(--color-profit)]" aria-hidden="true" />
            <span>
              Balance:{' '}
              <strong className="text-[var(--text-primary)]">
                {formatAccountAmount(activePoint.balance, digits)} {currency}
              </strong>
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2 w-3 bg-[var(--color-info)]" aria-hidden="true" />
            <span>
              Equity:{' '}
              <strong className="text-[var(--text-primary)]">
                {formatAccountAmount(activePoint.equity, digits)} {currency}
              </strong>
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2 w-3 bg-[var(--color-loss)]" aria-hidden="true" />
            <span>
              DD:{' '}
              <strong className="text-loss">{activePoint.drawdownPct.toFixed(2)}%</strong>
            </span>
          </span>
        </div>

        <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer select-none">
          <input
            type="checkbox"
            checked={showDrawdown}
            onChange={(e) => setShowDrawdown(e.target.checked)}
            className="h-3.5 w-3.5 accent-[var(--color-loss)]"
          />
          <span>Show Drawdown Strip</span>
        </label>
      </div>

      {/* SVG Plot */}
      <div className="flex-1 min-h-0 p-2 overflow-hidden">
        <svg
          viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
          className="h-full w-full select-none"
          role="img"
          aria-label="Strategy Tester Balance and Equity Chart"
          onMouseLeave={() => setHoverIdx(null)}
          onMouseMove={(e) => {
            if (equityCurve.length === 0) return;
            const rect = e.currentTarget.getBoundingClientRect();
            if (rect.width <= 0) return;
            const relX = ((e.clientX - rect.left) / rect.width) * SVG_WIDTH;
            const norm = Math.max(0, Math.min(1, (relX - PAD_LEFT) / geometry.plotW));
            const idx = Math.round(norm * (equityCurve.length - 1));
            setHoverIdx(idx);
          }}
        >
          <rect
            x={PAD_LEFT}
            y={PAD_TOP}
            width={geometry.plotW}
            height={geometry.mainH}
            fill="var(--bg-primary)"
            stroke="var(--border-primary)"
          />

          {geometry.yTicks.map((tick, idx) => (
            <g key={idx}>
              <line
                x1={PAD_LEFT}
                y1={tick.y}
                x2={PAD_LEFT + geometry.plotW}
                y2={tick.y}
                stroke="var(--border-primary)"
                strokeDasharray="2 3"
              />
              <text
                x={PAD_LEFT - 6}
                y={tick.y + 3}
                textAnchor="end"
                fill="var(--text-tertiary)"
                fontSize="10"
                fontFamily="var(--font-mono)"
              >
                {formatAccountAmount(tick.value, digits)}
              </text>
            </g>
          ))}

          <polyline
            data-testid="equity-curve-balance-line"
            fill="none"
            stroke="var(--color-profit)"
            strokeWidth="2"
            points={geometry.balancePoints}
          />
          <polyline
            data-testid="equity-curve-equity-line"
            fill="none"
            stroke="var(--color-info)"
            strokeWidth="1.5"
            strokeDasharray="4 2"
            points={geometry.equityPoints}
          />

          {showDrawdown && (
            <g>
              <rect
                x={PAD_LEFT}
                y={geometry.ddTop}
                width={geometry.plotW}
                height={geometry.ddH}
                fill="var(--bg-primary)"
                stroke="var(--border-primary)"
              />
              <polygon
                fill="var(--color-loss-dimmer)"
                points={geometry.ddArea}
              />
              <polyline
                data-testid="equity-curve-drawdown-line"
                fill="none"
                stroke="var(--color-loss)"
                strokeWidth="1.25"
                points={geometry.ddLine}
              />
              <text
                x={PAD_LEFT - 6}
                y={geometry.ddTop + 10}
                textAnchor="end"
                fill="var(--text-tertiary)"
                fontSize="9"
                fontFamily="var(--font-mono)"
              >
                0%
              </text>
              <text
                x={PAD_LEFT - 6}
                y={geometry.ddTop + geometry.ddH}
                textAnchor="end"
                fill="var(--color-loss)"
                fontSize="9"
                fontFamily="var(--font-mono)"
              >
                -{geometry.maxDd.toFixed(1)}%
              </text>
            </g>
          )}

          {hoverIdx !== null && equityCurve[hoverIdx] && (
            <g>
              <line
                x1={geometry.toX(hoverIdx)}
                y1={PAD_TOP}
                x2={geometry.toX(hoverIdx)}
                y2={PAD_TOP + geometry.mainH}
                stroke="var(--text-tertiary)"
                strokeDasharray="2 2"
              />
              <circle
                cx={geometry.toX(hoverIdx)}
                cy={geometry.toMainY(equityCurve[hoverIdx].balance)}
                r="3.5"
                fill="var(--color-profit)"
              />
              <circle
                cx={geometry.toX(hoverIdx)}
                cy={geometry.toMainY(equityCurve[hoverIdx].equity)}
                r="3"
                fill="var(--color-info)"
              />
            </g>
          )}
        </svg>
      </div>
    </div>
  );
};
