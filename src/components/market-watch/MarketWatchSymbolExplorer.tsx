import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent,
  type RefObject,
  type SetStateAction,
} from 'react';
import type { MarketWatchSymbolGroup } from '../../utils/marketWatchGroups';
import { getMarketWatchSymbolLabel } from '../../utils/marketWatchSource';
import { getFallbackSymbolDescription } from '../../utils/symbolDescription';
import { Icon } from '../ui/Icon';
import {
  SYMBOL_EXPLORER_FALLBACK_HEIGHT,
  SYMBOL_EXPLORER_OVERSCAN,
  SYMBOL_EXPLORER_ROW_HEIGHT,
  SYMBOL_GROUP_ROW_HEIGHT,
  normalizeSymbol,
} from './marketWatchPanelModel';

type Translate = (source: string, values?: Record<string, unknown>) => string;

interface MarketWatchSymbolExplorerProps {
  filteredSymbols: readonly string[];
  highlightIndex: number;
  inputRef: RefObject<HTMLInputElement | null>;
  isSymbolListLoading: boolean;
  marketWatchSymbolSet: ReadonlySet<string>;
  symbolCount?: number;
  onClose: () => void;
  onSearchChange: (value: string) => void;
  onSearchKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onSelectSymbol: (symbol: string) => void;
  search: string;
  searchListboxId: string;
  searchUniverse: readonly string[];
  selectedSymbolGroup: MarketWatchSymbolGroup | null;
  setHighlightIndex: Dispatch<SetStateAction<number>>;
  setSelectedSymbolGroupKey: Dispatch<SetStateAction<string | null>>;
  setShowSymbolsPanel: Dispatch<SetStateAction<boolean>>;
  showSymbolsPanel: boolean;
  showingSymbolGroups: boolean;
  symbolDescriptionByName: ReadonlyMap<string, string>;
  symbolGroups: readonly MarketWatchSymbolGroup[];
  translate: Translate;
}

/** Search bar and virtualized symbol/group explorer for Market Watch. */
export const MarketWatchSymbolExplorer = memo(({
  filteredSymbols,
  highlightIndex,
  inputRef,
  isSymbolListLoading,
  marketWatchSymbolSet,
  symbolCount = marketWatchSymbolSet.size,
  onClose,
  onSearchChange,
  onSearchKeyDown,
  onSelectSymbol,
  search,
  searchListboxId,
  searchUniverse,
  selectedSymbolGroup,
  setHighlightIndex,
  setSelectedSymbolGroupKey,
  setShowSymbolsPanel,
  showSymbolsPanel,
  showingSymbolGroups,
  symbolDescriptionByName,
  symbolGroups,
  translate,
}: MarketWatchSymbolExplorerProps) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({
    scrollTop: 0,
    height: SYMBOL_EXPLORER_FALLBACK_HEIGHT,
  });
  const optionCount = showingSymbolGroups ? symbolGroups.length : filteredSymbols.length;
  const activeOptionId = highlightIndex >= 0 && highlightIndex < optionCount
    ? `${searchListboxId}-option-${highlightIndex}`
    : undefined;
  const explorerWindow = useMemo(() => {
    const maxScrollTop = Math.max(
      0,
      filteredSymbols.length * SYMBOL_EXPLORER_ROW_HEIGHT - viewport.height,
    );
    const effectiveScrollTop = Math.min(viewport.scrollTop, maxScrollTop);
    const startIndex = Math.max(
      0,
      Math.floor(effectiveScrollTop / SYMBOL_EXPLORER_ROW_HEIGHT) - SYMBOL_EXPLORER_OVERSCAN,
    );
    const endIndex = Math.min(
      filteredSymbols.length,
      Math.ceil((effectiveScrollTop + viewport.height) / SYMBOL_EXPLORER_ROW_HEIGHT)
      + SYMBOL_EXPLORER_OVERSCAN,
    );
    return {
      startIndex,
      endIndex,
      topSpacerHeight: startIndex * SYMBOL_EXPLORER_ROW_HEIGHT,
      bottomSpacerHeight: (filteredSymbols.length - endIndex) * SYMBOL_EXPLORER_ROW_HEIGHT,
    };
  }, [filteredSymbols.length, viewport]);
  const renderedSymbols = filteredSymbols.slice(explorerWindow.startIndex, explorerWindow.endIndex);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || showingSymbolGroups) return;
    const measure = () => {
      const height = element.clientHeight || SYMBOL_EXPLORER_FALLBACK_HEIGHT;
      setViewport((current) => current.height === height ? current : { ...current, height });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [showSymbolsPanel, showingSymbolGroups]);

  useEffect(() => {
    const element = scrollRef.current;
    if (element) element.scrollTop = 0;
    const frame = window.requestAnimationFrame(() => {
      setViewport((current) => current.scrollTop === 0 ? current : { ...current, scrollTop: 0 });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [search, selectedSymbolGroup?.key]);

  const handleScroll = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    const scrollTop = element.scrollTop;
    const height = element.clientHeight || SYMBOL_EXPLORER_FALLBACK_HEIGHT;
    setViewport((current) => (
      current.scrollTop === scrollTop && current.height === height
        ? current
        : { scrollTop, height }
    ));
  }, []);

  useEffect(() => {
    if (highlightIndex < 0 || showingSymbolGroups) return;
    const option = document.getElementById(`${searchListboxId}-option-${highlightIndex}`);
    if (option && typeof option.scrollIntoView === 'function') {
      option.scrollIntoView({ block: 'nearest' });
      return;
    }
    const element = scrollRef.current;
    if (!element) return;
    element.scrollTop = highlightIndex * SYMBOL_EXPLORER_ROW_HEIGHT;
    handleScroll();
  }, [handleScroll, highlightIndex, searchListboxId, showingSymbolGroups]);

  const dismissExplorerOnEscape = useCallback(() => {
    if (search.trim()) {
      onSearchChange('');
      setHighlightIndex(-1);
      return;
    }
    if (selectedSymbolGroup) {
      setSelectedSymbolGroupKey(null);
      setHighlightIndex(-1);
      return;
    }
    onClose();
  }, [onClose, onSearchChange, search, selectedSymbolGroup, setHighlightIndex, setSelectedSymbolGroupKey]);

  const handleInputKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
    onSearchKeyDown(event);
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
    }
  }, [onSearchKeyDown]);

  const handleExplorerKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (!showSymbolsPanel || event.key !== 'Escape' || event.defaultPrevented) return;
    if (event.target === inputRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    dismissExplorerOnEscape();
  }, [dismissExplorerOnEscape, inputRef, showSymbolsPanel]);

  useEffect(() => {
    if (!showSymbolsPanel) return undefined;
    const handleWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      const target = event.target instanceof Element ? event.target : document.activeElement;
      if (target && target === inputRef.current) return;
      if (target && rootRef.current?.contains(target)) {
        event.preventDefault();
        event.stopPropagation();
        dismissExplorerOnEscape();
        return;
      }
      // Leave Escape to modal dialogs or context menus opened above the panel.
      if (
        target?.closest('[role="dialog"], [role="alertdialog"], dialog, [aria-modal="true"], [role="menu"], [role="menubar"]')
        || document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"], [role="menu"]')
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      dismissExplorerOnEscape();
    };
    window.addEventListener('keydown', handleWindowKeyDown);
    return () => window.removeEventListener('keydown', handleWindowKeyDown);
  }, [dismissExplorerOnEscape, inputRef, showSymbolsPanel]);

  return (
    <div
      ref={rootRef}
      tabIndex={showSymbolsPanel ? -1 : undefined}
      onKeyDown={handleExplorerKeyDown}
      className={`rtx-market-watch__search${showSymbolsPanel ? ' rtx-market-watch__search--open' : ' rtx-market-watch__search--inline'}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: showSymbolsPanel ? '1 1 auto' : '0 0 auto',
        minHeight: 0,
        borderBottom: showSymbolsPanel ? '1px solid var(--border-primary)' : undefined,
        background: 'var(--bg-secondary)',
        outline: 'none',
      }}
    >
      <div
        className="rtx-market-watch__search-bar"
        style={{
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          minWidth: 0,
          height: showSymbolsPanel ? 34 : 24,
          margin: showSymbolsPanel ? '7px 8px' : undefined,
          padding: showSymbolsPanel ? '0 6px 0 10px' : '0 8px',
          borderRadius: showSymbolsPanel ? 6 : undefined,
          boxSizing: 'border-box',
          flexShrink: 0,
          overflow: 'hidden',
        }}
      >
        <Icon
          name={showSymbolsPanel ? 'search' : 'plus'}
          size={showSymbolsPanel ? 14 : 12}
          style={{
            flexShrink: 0,
            color: showSymbolsPanel ? 'var(--text-secondary)' : '#4d9e87',
            pointerEvents: 'none',
            transition: 'color 140ms ease',
          }}
        />
        <input
          id="rtxMarketWatchSymbolSearch"
          name="marketWatchSymbolSearch"
          ref={inputRef}
          className="mw-input"
          style={{
            flex: '1 1 auto',
            minWidth: 0,
            width: '100%',
            height: '100%',
            boxSizing: 'border-box',
            background: 'transparent',
            border: 0,
            borderRadius: showSymbolsPanel ? 6 : 0,
            padding: 0,
            fontSize: 12,
            fontWeight: 400,
            color: 'var(--text-primary)',
            outline: 'none',
            fontFamily: 'inherit',
            textOverflow: 'ellipsis',
          }}
          aria-label={translate('Add symbol')}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={showSymbolsPanel}
          aria-controls={showSymbolsPanel ? searchListboxId : undefined}
          aria-activedescendant={activeOptionId}
          autoComplete="off"
          placeholder={translate(showSymbolsPanel ? 'Search symbol' : 'click to add...')}
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
          onKeyDown={handleInputKeyDown}
          onFocus={() => setShowSymbolsPanel(true)}
        />
        {!showSymbolsPanel && (
          <span
            className="rtx-market-watch__symbol-count"
            aria-label={translate('Displayed symbols: {{displayed}} of {{total}}', { displayed: symbolCount, total: searchUniverse.length })}
            style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap', pointerEvents: 'none', color: 'var(--text-secondary)', fontSize: 12, fontVariantNumeric: 'tabular-nums' }}
          >
            {symbolCount} / {searchUniverse.length}
          </span>
        )}
        {showSymbolsPanel && <button
          type="button"
          aria-label={translate('Close symbol search')}
          title={translate('Close symbol search')}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onClose}
          className="rtx-market-watch__close"
          style={{
            flexShrink: 0,
            width: 20,
            height: 20,
            borderRadius: 5,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            border: 0,
            background: 'transparent',
            color: 'var(--text-secondary)',
            cursor: 'pointer',
            transition: 'background-color 120ms ease, color 120ms ease',
          }}
        >
          <Icon name="x-close" size={12} />
        </button>}
      </div>

      {showSymbolsPanel && (
        <div
          className="rtx-market-watch__symbol-explorer"
          style={{
            display: 'flex',
            flex: '1 1 auto',
            flexDirection: 'column',
            minHeight: 0,
            borderTop: '1px solid var(--border-primary)',
            background: 'var(--bg-secondary)',
          }}
        >
          {isSymbolListLoading && symbolGroups.length === 0 ? (
            <div style={{ padding: '12px 13px', fontSize: 12, color: 'var(--text-tertiary)' }}>
              {translate('Loading symbols…')}
            </div>
          ) : showingSymbolGroups ? (
            <div
              id={searchListboxId}
              role="listbox"
              aria-label={translate('Symbol groups')}
              className="rtx-market-watch__group-list mw-scrollbar"
              style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto' }}
            >
              {symbolGroups.length === 0 ? (
                <div style={{ padding: '12px 13px', fontSize: 12, color: 'var(--text-tertiary)' }}>
                  {translate('No symbols available')}
                </div>
              ) : symbolGroups.map((group, index) => (
                <button
                  key={group.key}
                  id={`${searchListboxId}-option-${index}`}
                  type="button"
                  role="option"
                  aria-selected={index === highlightIndex}
                  aria-label={translate('{{value0}} {{value1}} of {{value2}}', {
                    value0: group.label,
                    value1: group.visibleCount,
                    value2: group.symbols.length,
                  })}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setHighlightIndex(index)}
                  onClick={() => {
                    setSelectedSymbolGroupKey(group.key);
                    setHighlightIndex(0);
                  }}
                  className="rtx-market-watch__explorer-option rtx-market-watch__group-option"
                  style={{
                    width: '100%',
                    height: SYMBOL_GROUP_ROW_HEIGHT,
                    padding: '0 12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    border: 0,
                    borderBottom: '1px solid var(--border-primary)',
                    background: index === highlightIndex ? 'var(--bg-quaternary)' : 'transparent',
                    color: 'var(--text-primary)',
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                    fontSize: 12.5,
                    fontWeight: 500,
                    textAlign: 'left',
                    transition: 'background-color 110ms ease',
                  }}
                >
                  <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {translate(group.label)}
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    <span
                      className="rtx-market-watch__group-count"
                      style={{
                        color: 'var(--text-secondary)',
                        fontSize: 11,
                        fontWeight: 500,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {group.visibleCount}/{group.symbols.length}
                    </span>
                    <Icon name="chevron-right" size={12} style={{ color: 'var(--text-tertiary)', opacity: 0.75 }} />
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <>
              {selectedSymbolGroup && !search.trim() && (
                <button
                  type="button"
                  aria-label={translate('Back to symbol groups')}
                  className="rtx-market-watch__group-header"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    setSelectedSymbolGroupKey(null);
                    setHighlightIndex(-1);
                  }}
                  style={{
                    height: SYMBOL_GROUP_ROW_HEIGHT,
                    padding: '0 10px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    flexShrink: 0,
                    border: 0,
                    borderBottom: '1px solid var(--border-primary)',
                    background: 'var(--bg-tertiary)',
                    color: 'var(--text-primary)',
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                    fontSize: 12.5,
                    fontWeight: 600,
                    textAlign: 'left',
                    transition: 'background-color 110ms ease',
                  }}
                >
                  <span
                    aria-hidden="true"
                    className="rtx-market-watch__group-back-icon"
                    style={{
                      width: 20,
                      height: 20,
                      borderRadius: 4,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: 'var(--bg-quaternary)',
                      color: 'var(--text-secondary)',
                      flexShrink: 0,
                    }}
                  >
                    <Icon name="chevron-left" size={12} />
                  </span>
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {selectedSymbolGroup.label}
                  </span>
                  <span
                    className="rtx-market-watch__group-count-pill"
                    style={{
                      flexShrink: 0,
                      padding: '2px 7px',
                      borderRadius: 999,
                      border: '1px solid var(--border-primary)',
                      background: 'var(--bg-secondary)',
                      color: 'var(--text-secondary)',
                      fontSize: 10.5,
                      fontWeight: 500,
                      lineHeight: '14px',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {selectedSymbolGroup.visibleCount}/{selectedSymbolGroup.symbols.length}
                  </span>
                </button>
              )}
              <div
                ref={scrollRef}
                id={searchListboxId}
                role="listbox"
                aria-label={search.trim()
                  ? translate('Symbol search results')
                  : translate('{{value0}} symbols', { value0: selectedSymbolGroup?.label ?? '' })}
                data-testid="market-watch-symbol-scroll"
                onScroll={handleScroll}
                className="rtx-market-watch__symbol-list mw-scrollbar"
                style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain' }}
              >
                {filteredSymbols.length === 0 ? (
                  <div style={{ padding: '12px 13px', fontSize: 12, color: 'var(--text-tertiary)' }}>
                    {search.trim() ? translate('No matches found') : translate('No symbols in this group')}
                  </div>
                ) : (
                  <>
                    {explorerWindow.topSpacerHeight > 0 && (
                      <div aria-hidden="true" style={{ height: explorerWindow.topSpacerHeight }} />
                    )}
                    {renderedSymbols.map((symbol, visibleIndex) => {
                      const absoluteIndex = explorerWindow.startIndex + visibleIndex;
                      const label = getMarketWatchSymbolLabel(symbol, searchUniverse);
                      const description = symbolDescriptionByName.get(normalizeSymbol(symbol))
                        ?? getFallbackSymbolDescription(symbol);
                      const isSubscribed = marketWatchSymbolSet.has(symbol);
                      const isHighlighted = absoluteIndex === highlightIndex;
                      return (
                        <button
                          key={symbol}
                          id={`${searchListboxId}-option-${absoluteIndex}`}
                          type="button"
                          role="option"
                          aria-selected={isHighlighted}
                          aria-disabled={false}
                          aria-label={description ? `${label}, ${description}` : label}
                          aria-posinset={absoluteIndex + 1}
                          aria-setsize={filteredSymbols.length}
                          data-subscribed={isSubscribed ? 'true' : 'false'}
                          tabIndex={-1}
                          onMouseDown={(event) => event.preventDefault()}
                          onMouseEnter={() => setHighlightIndex(absoluteIndex)}
                          onClick={() => onSelectSymbol(symbol)}
                          className="rtx-market-watch__explorer-option rtx-market-watch__symbol-option"
                          style={{
                            width: '100%',
                            height: SYMBOL_EXPLORER_ROW_HEIGHT,
                            padding: '0 12px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10,
                            borderTop: 0,
                            borderRight: 0,
                            borderLeft: 0,
                            borderBottom: '1px solid var(--border-primary)',
                            background: isHighlighted
                              ? 'var(--bg-quaternary)'
                              : 'transparent',
                            color: 'var(--text-primary)',
                            cursor: 'pointer',
                            fontFamily: 'inherit',
                            fontSize: 12.5,
                            fontWeight: 500,
                            textAlign: 'left',
                            transition: 'background-color 110ms ease',
                          }}
                        >
                          <span
                            className="rtx-market-watch__symbol-copy"
                            style={{ minWidth: 0, display: 'flex', flex: 1, flexDirection: 'column', justifyContent: 'center', gap: 1, overflow: 'hidden' }}
                          >
                            <span
                              className="rtx-market-watch__symbol"
                              style={{
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                fontSize: 12.5,
                                fontWeight: 600,
                                letterSpacing: '0.01em',
                                lineHeight: '16px',
                              }}
                            >
                              {label}
                            </span>
                            {description && (
                              <span
                                className="rtx-market-watch__symbol-description"
                                title={description}
                                style={{
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                  color: 'var(--text-secondary)',
                                  fontSize: 11,
                                  fontWeight: 400,
                                  lineHeight: '14px',
                                }}
                              >
                                {description}
                              </span>
                            )}
                          </span>
                          {isSubscribed ? (
                            <span
                              aria-hidden="true"
                              className="rtx-market-watch__subscribed-badge"
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                flexShrink: 0,
                                padding: 0,
                                border: 'none',
                                background: 'transparent',
                                color: '#ffffff',
                                fontSize: 10,
                                fontWeight: 600,
                                lineHeight: '14px',
                                letterSpacing: '0.02em',
                              }}
                            >
                              {translate('Subscribed')}
                            </span>
                          ) : (
                            <span
                              aria-hidden="true"
                              className="rtx-market-watch__add-badge"
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0,
                                width: 20,
                                height: 20,
                                borderRadius: 4,
                                border: '1px solid var(--border-primary)',
                                background: isHighlighted ? 'var(--bg-tertiary)' : 'transparent',
                                color: isHighlighted ? 'var(--text-primary)' : 'var(--text-tertiary)',
                                transition: 'background-color 110ms ease, color 110ms ease, border-color 110ms ease',
                              }}
                            >
                              <Icon name="plus" size={11} />
                            </span>
                          )}
                        </button>
                      );
                    })}
                    {explorerWindow.bottomSpacerHeight > 0 && (
                      <div aria-hidden="true" style={{ height: explorerWindow.bottomSpacerHeight }} />
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
});
