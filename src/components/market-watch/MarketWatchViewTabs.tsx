import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

import { MARKET_WATCH_VIEWS, type MarketWatchViewId } from './marketWatchPanelModel';

interface MarketWatchViewTabsProps {
  activeView: MarketWatchViewId;
  onSelectView: (view: MarketWatchViewId) => void;
  translate: (text: string) => string;
}

const SCROLL_STEP_PX = 88;
const OVERFLOW_EPSILON_PX = 2;

export const MarketWatchViewTabs: React.FC<MarketWatchViewTabsProps> = ({
  activeView,
  onSelectView,
  translate,
}) => {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [overflowState, setOverflowState] = useState({ left: false, right: false });

  const syncOverflow = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const left = el.scrollLeft > OVERFLOW_EPSILON_PX;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - OVERFLOW_EPSILON_PX;
    setOverflowState((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return undefined;
    syncOverflow();
    el.addEventListener('scroll', syncOverflow, { passive: true });
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(syncOverflow);
      observer.observe(el);
    }
    window.addEventListener('resize', syncOverflow);
    return () => {
      el.removeEventListener('scroll', syncOverflow);
      observer?.disconnect();
      window.removeEventListener('resize', syncOverflow);
    };
  }, [syncOverflow]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const activeTab = el.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    activeTab?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
    syncOverflow();
  }, [activeView, syncOverflow]);

  const scrollTabsBy = (delta: number) => {
    const el = scrollerRef.current;
    if (!el) return;
    if (typeof el.scrollBy === 'function') {
      el.scrollBy({ left: delta, behavior: 'smooth' });
    } else {
      el.scrollLeft += delta;
    }
  };

  return (
    <div
      className="rtx-market-watch__view-tabs"
      data-overflow-left={overflowState.left ? 'true' : undefined}
      data-overflow-right={overflowState.right ? 'true' : undefined}
      style={{
        display: 'flex',
        alignItems: 'stretch',
        minWidth: 0,
        minHeight: 22,
        borderTop: '1px solid var(--border-primary)',
        background: 'var(--bg-secondary)',
      }}
    >
      {overflowState.left && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={translate('Scroll views left')}
          className="rtx-market-watch__view-tabs-nav rtx-market-watch__view-tabs-nav--left"
          onClick={() => scrollTabsBy(-SCROLL_STEP_PX)}
        >
          <ChevronLeft className="w-3 h-3" aria-hidden="true" />
        </button>
      )}
      <div
        ref={scrollerRef}
        className="rtx-market-watch__view-tabs-scroller"
        role="tablist"
        aria-label={translate('Market Watch views')}
        onWheel={(event) => {
          const el = scrollerRef.current;
          if (!el || el.scrollWidth <= el.clientWidth + OVERFLOW_EPSILON_PX) return;
          if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
            el.scrollLeft += event.deltaY;
            syncOverflow();
          }
        }}
        style={{
          display: 'flex',
          alignItems: 'stretch',
          flex: '1 1 auto',
          minWidth: 0,
          height: '100%',
          overflowX: 'auto',
          overflowY: 'hidden',
        }}
      >
        {MARKET_WATCH_VIEWS.map((view) => (
          <button
            key={view}
            type="button"
            role="tab"
            aria-selected={activeView === view}
            onClick={(event) => {
              onSelectView(view);
              event.currentTarget.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
            }}
            style={{
              flexShrink: 0,
              whiteSpace: 'nowrap',
              minWidth: 0,
              padding: '0 10px',
              borderTop: `1px solid ${activeView === view ? 'var(--bg-secondary)' : 'transparent'}`,
              borderInline: `1px solid ${activeView === view ? 'var(--border-primary)' : 'transparent'}`,
              borderBottom: 0,
              background: activeView === view ? 'var(--bg-secondary)' : 'transparent',
              color: activeView === view ? 'var(--text-primary)' : 'var(--text-secondary)',
              fontFamily: 'inherit',
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            {translate(view === 'symbols' ? 'Symbols' : view === 'details' ? 'Details' : view === 'trading' ? 'Trading' : 'Ticks')}
          </button>
        ))}
      </div>
      {overflowState.right && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={translate('Scroll views right')}
          className="rtx-market-watch__view-tabs-nav rtx-market-watch__view-tabs-nav--right"
          onClick={() => scrollTabsBy(SCROLL_STEP_PX)}
        >
          <ChevronRight className="w-3 h-3" aria-hidden="true" />
        </button>
      )}
    </div>
  );
};
