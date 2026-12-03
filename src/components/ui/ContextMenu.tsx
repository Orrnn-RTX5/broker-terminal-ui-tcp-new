import { useUiTranslation } from '../../hooks/useUiTranslation';
import { Icon } from './/Icon';
import React, { useState, useEffect, useMemo, useRef, useLayoutEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useHoverIntent } from '../../hooks/useHoverIntent';
import { useSafeHoverTriangle } from '../../hooks/useSafeHoverTriangle';
import { formatShortcutString } from '../../utils/platformShortcut';

// ============================================================================
// TYPES - Exported from centralized types file
// ============================================================================

import type { ContextMenuItemConfig } from './context-menu.types';
export type { ContextMenuItemConfig } from './context-menu.types';

interface ContextMenuProps {
  items: ContextMenuItemConfig[];
  onClose?: () => void;
  position?: { x: number; y: number };
  triggerSymbol?: string;
  variant?: ContextMenuVariant;
  density?: ContextMenuDensity;
  ignoredElements?: readonly (HTMLElement | null)[];
  children?: React.ReactNode;
}

type ContextMenuVariant = 'dark' | 'mt5-light' | 'mt5-dark' | 'theme';
type ContextMenuDensity = 'default' | 'compact';

// The app's own elevation ladder (theme.css) drives every surface below:
// panels sit between --bg-tertiary and --bg-quaternary, hovered rows take
// --bg-elevated, and the inset highlight is the only "gloss" in the sheet.
type MenuSkin = 'dark' | 'light' | 'theme';

const isDocumentLightTheme = (): boolean => {
  if (typeof document === 'undefined') return false;
  const root = document.documentElement;
  return root.classList.contains('rtx-skin-untitled-light') || root.classList.contains('theme-light');
};

const resolveMenuSkin = (variant: ContextMenuVariant): MenuSkin => {
  if (variant === 'mt5-light') return 'light';
  if (variant === 'theme') return isDocumentLightTheme() ? 'light' : 'theme';
  return isDocumentLightTheme() ? 'light' : 'dark';
};

const menuPanelStyle = (skin: MenuSkin): React.CSSProperties => skin === 'theme' ? ({
  background: 'var(--bg-secondary)',
  borderColor: 'var(--border-secondary)',
  borderRadius: 6,
  color: 'var(--text-primary)',
  boxShadow: 'var(--shadow-xl)',
}) : ({
  background: skin === 'light'
    ? '#ffffff'
    : 'rgba(18, 21, 28, 0.98)',
  borderColor: skin === 'light' ? '#cbd5e1' : 'rgba(148, 163, 184, 0.18)',
  borderRadius: 6,
  color: skin === 'light' ? '#0f172a' : '#f1f5f9',
  boxShadow: skin === 'light'
    ? '0 14px 34px -4px rgba(15, 23, 42, 0.15), 0 4px 12px -2px rgba(15, 23, 42, 0.08), 0 0 0 1px rgba(15, 23, 42, 0.03)'
    : '0 20px 48px -6px rgba(0, 0, 0, 0.78), 0 8px 20px -3px rgba(0, 0, 0, 0.58), 0 0 0 1px rgba(255, 255, 255, 0.06), inset 0 1px 0 rgba(255, 255, 255, 0.08)',
  backdropFilter: 'none',
  WebkitBackdropFilter: 'none',
});

// ============================================================================
// VIEWPORT COLLISION DETECTION
// ============================================================================

interface Position {
  x: number;
  y: number;
}

function calculateMenuPosition(
  triggerX: number,
  triggerY: number,
  menuWidth: number,
  menuHeight: number,
  viewportWidth: number,
  viewportHeight: number
): Position {
  let x = triggerX;
  let y = triggerY;

  const EDGE_PADDING = 8;

  // MT5-style auto-flip: Horizontal overflow check
  if (x + menuWidth > viewportWidth - EDGE_PADDING) {
    // Try to flip left of cursor
    x = Math.max(EDGE_PADDING, triggerX - menuWidth);

    // If still overflows, clamp to right edge
    if (x + menuWidth > viewportWidth - EDGE_PADDING) {
      x = viewportWidth - menuWidth - EDGE_PADDING;
    }
  }

  // MT5-style auto-flip: Vertical overflow check
  if (y + menuHeight > viewportHeight - EDGE_PADDING) {
    // Try to flip above cursor
    y = Math.max(EDGE_PADDING, triggerY - menuHeight);

    // If still overflows, clamp to bottom edge
    if (y + menuHeight > viewportHeight - EDGE_PADDING) {
      y = viewportHeight - menuHeight - EDGE_PADDING;
    }
  }

  // Ensure minimum padding from all edges
  x = Math.max(EDGE_PADDING, Math.min(x, viewportWidth - menuWidth - EDGE_PADDING));
  y = Math.max(EDGE_PADDING, Math.min(y, viewportHeight - menuHeight - EDGE_PADDING));

  return { x, y };
}

function calculateSubmenuPosition(
  triggerRect: DOMRect,
  menuWidth: number,
  menuHeight: number,
  viewportWidth: number,
  viewportHeight: number
): Position {
  const EDGE_PADDING = 8;
  const SUBMENU_OVERLAP = 2; // Subtle overlap for seamless cursor transit
  const MIN_GAP = 8; // Minimum gap to prevent parent/submenu overlap at corners

  let x = triggerRect.right - SUBMENU_OVERLAP;
  let y = triggerRect.top - 4; // Align first submenu item with trigger row accounting for 4px padding
  let horizontalFlipped = false;

  // MT5-style horizontal flip: Try right first, then left
  if (x + menuWidth > viewportWidth - EDGE_PADDING) {
    x = triggerRect.left - menuWidth + SUBMENU_OVERLAP;
    horizontalFlipped = true;

    // If still overflows left, clamp to left edge
    if (x < EDGE_PADDING) {
      x = EDGE_PADDING;
    }
  }

  // MT5-style vertical alignment: Keep submenu aligned with parent item
  // But prevent overflow at bottom
  if (y + menuHeight > viewportHeight - EDGE_PADDING) {
    // PERFORMANCE FIX: Prevent overlap at corners when both horizontal and vertical flip
    // If we flipped horizontally AND need to flip vertically, add extra spacing
    if (horizontalFlipped) {
      // Align bottom of submenu with bottom of trigger item (prevents corner overlap)
      y = triggerRect.bottom - menuHeight;

      // If that causes top overflow, align to bottom edge with gap
      if (y < EDGE_PADDING) {
        y = Math.max(EDGE_PADDING, viewportHeight - menuHeight - EDGE_PADDING);
      }
    } else {
      // Standard vertical positioning
      y = Math.max(EDGE_PADDING, viewportHeight - menuHeight - EDGE_PADDING);

      // Alternative: Align bottom of submenu with bottom of trigger
      const bottomAlign = triggerRect.bottom - menuHeight;
      if (bottomAlign >= EDGE_PADDING && bottomAlign < y) {
        y = bottomAlign;
      }
    }
  }

  // PERFORMANCE FIX: Final bounds check with corner detection
  // Ensure minimum gap between parent menu edges and submenu
  x = Math.max(EDGE_PADDING, Math.min(x, viewportWidth - menuWidth - EDGE_PADDING));
  y = Math.max(EDGE_PADDING, Math.min(y, viewportHeight - menuHeight - EDGE_PADDING));

  // Corner overlap detection: If submenu would overlap parent menu, shift it
  const parentLeft = triggerRect.left;
  const parentRight = triggerRect.right;
  const submenuLeft = x;
  const submenuRight = x + menuWidth;

  // Check if submenu overlaps parent horizontally (shouldn't happen, but safety check)
  if (horizontalFlipped && submenuRight > parentLeft - MIN_GAP) {
    x = Math.max(EDGE_PADDING, parentLeft - menuWidth - MIN_GAP);
  } else if (!horizontalFlipped && submenuLeft < parentRight + MIN_GAP) {
    x = parentRight + MIN_GAP;
  }

  return { x, y };
}

// ============================================================================
// MENU ITEM COMPONENT (WITH SUBMENU SUPPORT)
// ============================================================================

interface MenuItemProps {
  item: ContextMenuItemConfig;
  onClose: () => void;
  onSubmenuOpen: (submenu: ContextMenuItemConfig[], rect: DOMRect, parentIndex: number) => void;
  onSubmenuClose: () => void;
  isSubmenuActive: boolean;
  itemId: string;
  itemIndex: number;
  variant: ContextMenuVariant;
  density: ContextMenuDensity;
  inMultiColumn?: boolean;
  isPointerHovered?: boolean;
  onPointerEnterItem?: () => void;
  onPointerLeaveItem?: () => void;
  isFocused?: boolean;
}

const MenuItem: React.FC<MenuItemProps> = ({
  item,
  onClose,
  onSubmenuOpen,
  onSubmenuClose,
  isSubmenuActive,
  itemIndex,
  variant,
  density,
  inMultiColumn = false,
  isPointerHovered = false,
  onPointerEnterItem,
  onPointerLeaveItem,
  isFocused = false
}) => {
    const tr = useUiTranslation();
  const itemRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const [isHovered, setIsHovered] = useState(false);
  const closeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const hasSubmenu = item.submenu && item.submenu.length > 0;

  // MT5-style hover intent: 300ms delay for submenus (MT5 standard)
  const hoverIntent = useHoverIntent({ delay: 300, sensitivity: 7 });

  // Safe hover triangle: prevents submenu closing when moving diagonally toward it
  // eslint-disable-next-line react-hooks/refs -- safeTriangle reads mounted DOM nodes for hover geometry; keeping existing ref reads avoids extra per-item mount state renders
  const safeTriangle = useSafeHoverTriangle({ parentElement: itemRef.current, submenuElement: submenuRef.current, tolerance: 100 });

  // Open submenu when hover intent is triggered
  useEffect(() => {
    if (hasSubmenu && hoverIntent.isHovering && itemRef.current) {
      const rect = itemRef.current.getBoundingClientRect();
      onSubmenuOpen(item.submenu!, rect, itemIndex);
      setIsHovered(true);
    }
  }, [hoverIntent.isHovering, hasSubmenu, item.submenu, itemIndex, onSubmenuOpen]);

  // Track safe zone and close submenu intelligently
  useEffect(() => {
    if (!hasSubmenu || !isSubmenuActive) return;

    const checkSafeZone = () => {
      const shouldStay = safeTriangle.shouldStayOpen();

      if (!shouldStay && !hoverIntent.isHovering) {
        // Clear any pending close
        if (closeTimeoutRef.current) {
          clearTimeout(closeTimeoutRef.current);
        }

        // Delay close to prevent flicker (100ms tolerance)
        closeTimeoutRef.current = setTimeout(() => {
          if (!safeTriangle.shouldStayOpen() && !hoverIntent.isHovering) {
            onSubmenuClose();
            setIsHovered(false);
          }
        }, 100);
      }
    };

    const interval = setInterval(checkSafeZone, 50);
    return () => {
      clearInterval(interval);
      if (closeTimeoutRef.current) {
        clearTimeout(closeTimeoutRef.current);
      }
    };
  }, [hasSubmenu, isSubmenuActive, safeTriangle, hoverIntent.isHovering, onSubmenuClose]);

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();

    if (item.disabled) return;

    if (hasSubmenu) {
      // Toggle submenu on click (secondary interaction method)
      if (isSubmenuActive) {
        onSubmenuClose();
        setIsHovered(false);
      } else if (itemRef.current) {
        const rect = itemRef.current.getBoundingClientRect();
        onSubmenuOpen(item.submenu!, rect, itemIndex);
        setIsHovered(true);
      }
    } else if (item.action) {
      item.action();
      if (item.autoClose !== false) {
        onClose();
      }
    }
  };

  const handleMouseEnter = (e: React.MouseEvent) => {
    setIsHovered(true);
    onPointerEnterItem?.();
    hoverIntent.onMouseEnter(e);

    // For non-submenu items, close any active submenus immediately
    if (!hasSubmenu) {
      onSubmenuClose();
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    hoverIntent.onMouseMove(e);
  };

  const handleMouseLeave = () => {
    setIsHovered(false);
    onPointerLeaveItem?.();
    hoverIntent.onMouseLeave();
  };

  const skin = resolveMenuSkin(variant);
  const isCompact = density === 'compact';

  if (item.divider) {
    return (
      <div
        role="separator"
        className="rtx-context-menu__divider mx-1 my-1 h-px"
        style={{
          background: skin === 'theme' ? 'var(--border-secondary)' : skin === 'light'
            ? '#e2e8f0'
            : 'rgba(255, 255, 255, 0.08)',
        }}
      />
    );
  }

  const isActive = !item.disabled && (isSubmenuActive || isFocused || isPointerHovered || isHovered);
  const fallbackGlyphColor = skin === 'theme'
    ? (item.disabled ? 'var(--text-tertiary)' : 'var(--text-secondary)')
    : item.disabled
    ? (skin === 'light' ? '#94a3b8' : 'rgba(255, 255, 255, 0.25)')
    : isActive
      ? (skin === 'light' ? '#1e4788' : '#ffffff')
      : (skin === 'light' ? '#475569' : 'rgba(255, 255, 255, 0.70)');
  const glyphColor = item.disabled
    ? fallbackGlyphColor
    : `var(${isActive ? '--rtx-light-accent-strong' : '--rtx-light-text-secondary'}, ${fallbackGlyphColor})`;
  const fallbackShortcutColor = skin === 'theme' ? 'var(--text-tertiary)' : item.disabled
    ? (skin === 'light' ? '#94a3b8' : 'rgba(255, 255, 255, 0.20)')
    : isActive
      ? (skin === 'light' ? '#1e4788' : 'rgba(255, 255, 255, 0.70)')
      : (skin === 'light' ? '#64748b' : 'rgba(255, 255, 255, 0.42)');
  const shortcutColor = item.disabled
    ? fallbackShortcutColor
    : `var(${isActive ? '--rtx-light-accent-strong' : '--rtx-light-text-muted'}, ${fallbackShortcutColor})`;

  const isCheckableColumnItem = inMultiColumn && typeof item.checked === 'boolean';
  const isChecked = item.checked === true;

  const checkmark = (
    <svg
      className={isCheckableColumnItem ? 'rtx-context-menu__check w-3 h-3' : 'rtx-context-menu__check w-3.5 h-3.5'}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={isCheckableColumnItem ? 2.35 : 2}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{
        color: isCheckableColumnItem
          ? '#ffffff'
          : (item.disabled ? fallbackGlyphColor : `var(--rtx-light-accent, ${skin === 'light' ? '#2457a7' : '#38bdf8'})`),
      }}
    >
      <polyline points="3 8.5 6.5 12 13 4.5" />
    </svg>
  );

  const checkboxBoxStyle: React.CSSProperties | undefined = isCheckableColumnItem ? {
    width: 14,
    height: 14,
    borderRadius: 3.5,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    background: isChecked
      ? (skin === 'light' ? '#2563eb' : '#3b82f6')
      : isActive
        ? (skin === 'light' ? '#ffffff' : 'rgba(255, 255, 255, 0.07)')
        : (skin === 'light' ? '#f8fafc' : 'rgba(255, 255, 255, 0.03)'),
    border: isChecked
      ? (skin === 'light' ? '1px solid #1d4ed8' : '1px solid #60a5fa')
      : isActive
        ? (skin === 'light' ? '1px solid #94a3b8' : '1px solid rgba(148, 163, 184, 0.48)')
        : (skin === 'light' ? '1px solid #cbd5e1' : '1px solid rgba(148, 163, 184, 0.28)'),
    boxShadow: isChecked
      ? (skin === 'light' ? '0 1px 2px rgba(37, 99, 235, 0.22)' : '0 1px 2px rgba(0, 0, 0, 0.35)')
      : 'none',
    transition: 'background-color 90ms ease, border-color 90ms ease, box-shadow 90ms ease',
  } : undefined;

  const rowStyle: React.CSSProperties = {
    height: isCheckableColumnItem ? 27 : (isCompact ? 26 : 30),
    color: skin === 'theme'
      ? (item.disabled ? 'var(--text-tertiary)' : 'var(--text-primary)')
      : item.disabled
      ? (skin === 'light' ? '#94a3b8' : 'rgba(255, 255, 255, 0.28)')
      : isActive
        ? (skin === 'light' ? 'var(--rtx-light-accent-strong, #1e4788)' : '#ffffff')
        : isCheckableColumnItem && isChecked
          ? (skin === 'light' ? '#1d4ed8' : '#93c5fd')
          : (skin === 'light' ? 'var(--rtx-light-text, #182230)' : 'rgba(241, 245, 249, 0.92)'),
    background: isActive
      ? (skin === 'theme' ? 'var(--bg-elevated)' : skin === 'light' ? 'var(--rtx-light-accent-soft, #dce9fa)' : 'rgba(59, 130, 246, 0.16)')
      : isCheckableColumnItem && isChecked
        ? (skin === 'light' ? 'rgba(37, 99, 235, 0.06)' : 'rgba(59, 130, 246, 0.10)')
        : 'transparent',
    borderRadius: 4,
    cursor: item.disabled ? 'default' : 'pointer',
    transition: 'background-color 80ms ease, color 80ms ease',
  };

  return (
    <div
      ref={itemRef}
      className={`rtx-context-menu__item group relative flex cursor-default select-none items-center px-2.5 py-0.5 text-[12px] font-normal${isActive ? ' is-active' : ''}${isChecked ? ' is-checked' : ''}${item.disabled ? ' is-disabled' : ''}`}
      data-checked={typeof item.checked === 'boolean' ? String(isChecked) : undefined}
      style={rowStyle}
      onClick={handleClick}
      onMouseEnter={handleMouseEnter}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      role="menuitem"
      aria-disabled={item.disabled}
      aria-haspopup={hasSubmenu ? 'true' : undefined}
      aria-expanded={hasSubmenu && isSubmenuActive ? 'true' : 'false'}
      tabIndex={-1}
    >
      {/* Compact menus share one glyph column to keep labels close to the edge. */}
      {!isCompact && (
        <span className="flex w-[18px] shrink-0 items-center justify-center mr-0.5" aria-hidden="true">
          {isCheckableColumnItem ? (
            <span className="rtx-context-menu__checkbox" style={checkboxBoxStyle}>
              {isChecked ? checkmark : null}
            </span>
          ) : (isChecked ? checkmark : null)}
        </span>
      )}
      <span
        className={isCompact
          ? 'flex w-4 shrink-0 items-center justify-center mr-2'
          : 'flex w-5 shrink-0 items-center justify-center mr-2'}
        aria-hidden="true"
      >
        {isCompact && isCheckableColumnItem ? (
          <span className="rtx-context-menu__checkbox" style={checkboxBoxStyle}>
            {isChecked ? checkmark : null}
          </span>
        ) : isCompact && isChecked ? checkmark : item.icon ? (
          <span
            className="rtx-context-menu__glyph flex items-center justify-center transition-colors"
            style={{ color: glyphColor }}
          >
            {item.icon}
          </span>
        ) : null}
      </span>
      <span className="rtx-context-menu__label min-w-0 flex-1 whitespace-nowrap pr-3 text-[12px] font-normal tracking-normal select-none leading-none">
        {tr(item.label)}
      </span>
      {item.shortcut && (
        <span
          aria-hidden="true"
          className="rtx-context-menu__shortcut ml-auto whitespace-nowrap pl-6 pr-0.5 text-[11.5px] font-normal tabular-nums select-none leading-none transition-colors"
          style={{ color: shortcutColor }}
        >
          {formatShortcutString(item.shortcut)}
        </span>
      )}
      {hasSubmenu && (
        <span
          className={`rtx-context-menu__chevron ${item.shortcut ? 'ml-1.5' : 'ml-auto pl-4'} flex items-center justify-center transition-opacity`}
          style={{
            color: glyphColor,
            opacity: item.disabled ? 0.5 : isActive ? 1 : 0.75,
          }}
        >
          <Icon name="chevron-right" size="xs" />
        </span>
      )}
    </div>
  );
};

// ============================================================================
// MENU COMPONENT (PORTAL-BASED)
// ============================================================================

interface MenuProps {
  items: ContextMenuItemConfig[];
  position: Position;
  onClose: () => void;
  zIndex: number;
  variant: ContextMenuVariant;
  density: ContextMenuDensity;
  isSubmenu?: boolean;
  triggerRect?: DOMRect;
}

const Menu: React.FC<MenuProps> = ({ items, position, onClose, zIndex, variant, density, isSubmenu = false, triggerRect }) => {
    const tr = useUiTranslation();
  const menuRef = useRef<HTMLDivElement>(null);
  const [adjustedPosition, setAdjustedPosition] = useState(position);
  const [activeSubmenu, setActiveSubmenu] = useState<{
    items: ContextMenuItemConfig[];
    triggerRect: DOMRect;
    parentIndex: number;
  } | null>(null);
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [isPositioned, setIsPositioned] = useState(false);

  const panelSkin = resolveMenuSkin(variant);

  // Calculate adjusted position after render using useLayoutEffect
  // This prevents menu clipping at viewport edges (MT5 behavior)
  useLayoutEffect(() => {
    if (menuRef.current) {
      const rect = menuRef.current.getBoundingClientRect();
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;

      const newPos = isSubmenu && triggerRect
        ? calculateSubmenuPosition(
          triggerRect,
          rect.width,
          rect.height,
          viewportWidth,
          viewportHeight
        )
        : isSubmenu
          ? position
          : calculateMenuPosition(
          position.x,
          position.y,
          rect.width,
          rect.height,
          viewportWidth,
          viewportHeight
        );

      setAdjustedPosition(prev => (
        prev.x === newPos.x && prev.y === newPos.y ? prev : newPos
      ));
      setIsPositioned(prev => prev ? prev : true); // Prevent flash of mispositioned menu
    }
  }, [
    position.x,
    position.y,
    isSubmenu,
    triggerRect?.left,
    triggerRect?.right,
    triggerRect?.top,
    triggerRect?.bottom,
    items,
  ]);

  const handleSubmenuOpen = useCallback((submenuItems: ContextMenuItemConfig[], rect: DOMRect, parentIndex: number) => {
    setActiveSubmenu(prev => {
      if (
        prev
        && prev.parentIndex === parentIndex
        && prev.items === submenuItems
        && prev.triggerRect.left === rect.left
        && prev.triggerRect.right === rect.right
        && prev.triggerRect.top === rect.top
        && prev.triggerRect.bottom === rect.bottom
      ) {
        return prev;
      }
      return { items: submenuItems, triggerRect: rect, parentIndex };
    });
  }, []);

  const handleSubmenuClose = useCallback(() => {
    setActiveSubmenu(prev => prev === null ? prev : null);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- keeps open submenu items synchronized when parent items array updates without changing render timing
    setActiveSubmenu(prev => {
      if (!prev) return prev;
      const nextItems = items[prev.parentIndex]?.submenu;
      if (!nextItems || nextItems.length === 0) return null;
      return prev.items === nextItems ? prev : { ...prev, items: nextItems };
    });
  }, [items]);

  // Keyboard navigation (MT5-style) with proper focus management
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const nonDividerItems = items.filter(item => !item.divider && !item.disabled);

      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          e.stopPropagation();
          setFocusedIndex(prev => {
            const nextIndex = (prev + 1) % nonDividerItems.length;
            // Scroll focused item into view
            const itemIndex = items.indexOf(nonDividerItems[nextIndex]);
            itemRefs.current[itemIndex]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            return nextIndex;
          });
          break;

        case 'ArrowUp':
          e.preventDefault();
          e.stopPropagation();
          setFocusedIndex(prev => {
            const prevIndex = (prev - 1 + nonDividerItems.length) % nonDividerItems.length;
            // Scroll focused item into view
            const itemIndex = items.indexOf(nonDividerItems[prevIndex]);
            itemRefs.current[itemIndex]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            return prevIndex;
          });
          break;

        case 'ArrowRight': {
          e.preventDefault();
          e.stopPropagation();
          const currentItem = nonDividerItems[focusedIndex];
          if (currentItem?.submenu && currentItem.submenu.length > 0) {
            const itemIndex = items.indexOf(currentItem);
            const itemElement = itemRefs.current[itemIndex];
            if (itemElement) {
              const rect = itemElement.getBoundingClientRect();
              handleSubmenuOpen(currentItem.submenu, rect, itemIndex);
            }
          }
          break;
        }

        case 'ArrowLeft':
          e.preventDefault();
          e.stopPropagation();
          if (activeSubmenu) {
            handleSubmenuClose();
          } else if (isSubmenu) {
            onClose();
          }
          break;

        case 'Enter':
        case ' ': {
          e.preventDefault();
          e.stopPropagation();
          const selectedItem = nonDividerItems[focusedIndex];
          if (selectedItem?.submenu && selectedItem.submenu.length > 0) {
            const itemIndex = items.indexOf(selectedItem);
            const itemElement = itemRefs.current[itemIndex];
            if (itemElement) {
              const rect = itemElement.getBoundingClientRect();
              handleSubmenuOpen(selectedItem.submenu, rect, itemIndex);
            }
          } else if (selectedItem?.action) {
            selectedItem.action();
            if (selectedItem.autoClose !== false) {
              onClose();
            }
          }
          break;
        }

        case 'Escape':
          e.preventDefault();
          e.stopPropagation();
          if (activeSubmenu) {
            handleSubmenuClose();
          } else {
            onClose();
          }
          break;

        default:
          // First-letter navigation (MT5 feature)
          if (e.key.length === 1 && /[a-zA-Z0-9]/.test(e.key)) {
            const letter = e.key.toLowerCase();
            const matchingIndex = nonDividerItems.findIndex(item =>
              item.label?.toLowerCase().startsWith(letter)
            );
            if (matchingIndex !== -1) {
              setFocusedIndex(matchingIndex);
              const itemIndex = items.indexOf(nonDividerItems[matchingIndex]);
              itemRefs.current[itemIndex]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            }
          }
          break;
      }
    };

    // Only attach listener when menu is focused or a submenu is active
    if (menuRef.current) {
      window.addEventListener('keydown', handleKeyDown);
      return () => window.removeEventListener('keydown', handleKeyDown);
    }
  }, [focusedIndex, items, activeSubmenu, isSubmenu, handleSubmenuOpen, handleSubmenuClose, onClose]);

  // Focus management - set focus on menu when it opens (MT5 behavior)
  useLayoutEffect(() => {
    if (menuRef.current && !isSubmenu && isPositioned) {
      // Delay focus to prevent immediate keyboard event conflicts
      const timer = setTimeout(() => {
        menuRef.current?.focus();
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [isSubmenu, isPositioned]);

  const itemColumns = React.useMemo(() => {
    const result: Array<Array<{ item: ContextMenuItemConfig; index: number }>> = [];
    items.forEach((item, index) => {
      if (result.length === 0 || (item.columnBreak && result[result.length - 1].length > 0)) {
        result.push([]);
      }
      result[result.length - 1].push({ item, index });
    });
    return result;
  }, [items]);
  const isMultiColumn = itemColumns.length > 1;
  const nonDividerItems = items.filter(i => !i.divider && !i.disabled);
  const focusedItem = focusedIndex >= 0 ? nonDividerItems[focusedIndex] : null;
  const columnSeparatorColor = panelSkin === 'theme'
    ? 'var(--border-secondary)'
    : panelSkin === 'light'
      ? '#e2e8f0'
      : 'rgba(148, 163, 184, 0.14)';

  const renderEntry = (item: ContextMenuItemConfig, index: number) => {
    const itemId = `item-${index}`;
    const isFocused = !item.divider && !item.disabled && focusedItem === item;

    return (
      <div
        key={itemId}
        ref={el => { itemRefs.current[index] = el; }}
      >
        <MenuItem
          item={item}
          onClose={onClose}
          onSubmenuOpen={handleSubmenuOpen}
          onSubmenuClose={handleSubmenuClose}
          isSubmenuActive={activeSubmenu !== null && activeSubmenu.parentIndex === index}
          itemId={itemId}
          itemIndex={index}
          variant={variant}
          density={density}
          inMultiColumn={isMultiColumn}
          isPointerHovered={hoveredIndex === index}
          onPointerEnterItem={() => setHoveredIndex(index)}
          onPointerLeaveItem={() => setHoveredIndex(prev => prev === index ? null : prev)}
          isFocused={isFocused}
        />
      </div>
    );
  };

  return (
    <>
      <div
        ref={menuRef}
        className={`rtx-context-menu${density === 'compact' ? ' rtx-context-menu--compact' : ''}${isSubmenu ? ' rtx-context-menu--submenu' : ''}${isMultiColumn ? ' rtx-context-menu--multicolumn' : ''} fixed w-max ${density === 'compact' ? 'min-w-[212px]' : 'min-w-[232px]'} ${isMultiColumn ? 'max-w-[calc(100vw-16px)] overflow-x-auto p-1' : 'max-w-[min(440px,calc(100vw-16px))] overflow-x-hidden p-1'} max-h-[calc(100vh-16px)] rounded-[6px] border text-[12px] font-normal outline-none transition-opacity duration-75 overflow-y-auto scrollbar-thin scrollbar-thumb-zinc-600 scrollbar-track-transparent shadow-2xl`}
        style={{
          ...menuPanelStyle(panelSkin),
          left: `${adjustedPosition.x}px`,
          top: `${adjustedPosition.y}px`,
          zIndex,
          opacity: isPositioned ? 1 : 0,
          pointerEvents: isPositioned ? 'auto' : 'none',
          outline: 'none',
          userSelect: 'none',
        }}
        tabIndex={-1}
        role="menu"
        aria-label={tr("Context menu")}
      >
        {isMultiColumn ? (
          <div className="rtx-context-menu__columns flex flex-row items-stretch" data-column-count={itemColumns.length}>
            {itemColumns.map((columnEntries, colIndex) => (
              <div
                key={`col-${colIndex}`}
                className="rtx-context-menu__column flex flex-col gap-0 min-w-[126px] py-0"
                style={colIndex > 0 ? {
                  borderLeft: `1px solid ${columnSeparatorColor}`,
                  paddingLeft: 4,
                  marginLeft: 4,
                } : undefined}
              >
                {columnEntries.map(({ item, index }) => renderEntry(item, index))}
              </div>
            ))}
          </div>
        ) : (
          items.map((item, index) => renderEntry(item, index))
        )}
      </div>

      {/* Render submenu with collision detection and higher z-index */}
      {activeSubmenu && (
        <SubmenuPortal
          items={activeSubmenu.items}
          triggerRect={activeSubmenu.triggerRect}
          onClose={onClose}
          zIndex={zIndex + 10} // Ensure submenus are always above parent menus
          variant={variant}
          density={density}
        />
      )}
    </>
  );
};

// ============================================================================
// SUBMENU PORTAL (WITH VIEWPORT COLLISION DETECTION)
// ============================================================================

interface SubmenuPortalProps {
  items: ContextMenuItemConfig[];
  triggerRect: DOMRect;
  onClose: () => void;
  zIndex: number;
  variant: ContextMenuVariant;
  density: ContextMenuDensity;
}

const SubmenuPortal: React.FC<SubmenuPortalProps> = ({ items, triggerRect, onClose, zIndex, variant, density }) => {
  const initialPosition = { x: triggerRect.right, y: triggerRect.top };

  return (
    <Menu
      items={items}
      position={initialPosition}
      onClose={onClose}
      zIndex={zIndex}
      variant={variant}
      density={density}
      isSubmenu
      triggerRect={triggerRect}
    />
  );
};

// ============================================================================
// MAIN CONTEXT MENU COMPONENT (PORTAL-BASED)
// ============================================================================

export const ContextMenu: React.FC<ContextMenuProps> = ({
  items,
  onClose: externalOnClose,
  position: externalPosition,
  triggerSymbol,
  variant = 'dark',
  density = 'compact',
  ignoredElements = [],
  children
}) => {
  const [internalVisible, setInternalVisible] = useState(false);
  const [internalPosition, setInternalPosition] = useState({ x: 0, y: 0 });
  const menuRef = useRef<HTMLDivElement>(null);

  const isControlled = externalPosition !== undefined && externalOnClose !== undefined;
  const visible = isControlled ? true : internalVisible;
  const position = isControlled ? externalPosition : internalPosition;
  const onClose = useMemo(
    () => (isControlled && externalOnClose ? externalOnClose : () => setInternalVisible(false)),
    [isControlled, externalOnClose],
  );

  // Keep track of the latest onClose to avoid re-running the effect on every render
  const onCloseRef = useRef(onClose);
  const ignoredElementsRef = useRef(ignoredElements);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  useLayoutEffect(() => {
    ignoredElementsRef.current = ignoredElements;
  }, [ignoredElements]);

  // Close on click outside
  useEffect(() => {
    if (!visible) return;

    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      const isIgnoredTarget = ignoredElementsRef.current.some(element => element?.contains(target));

      if (!isIgnoredTarget && menuRef.current && !menuRef.current.contains(target)) {
        onCloseRef.current();
      }
    };

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseRef.current();
      }
    };

    // Delay to avoid immediate close from the opening click
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', handleClickOutside, true);
      document.addEventListener('keydown', handleEscape, true);
    }, 0);

    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', handleClickOutside, true);
      document.removeEventListener('keydown', handleEscape, true);
    };
  }, [visible]); // Omit onCloseRef from dependencies to prevent remounting

  const handleContextMenu = (e: React.MouseEvent) => {
    if (children) {
      e.preventDefault();
      e.stopPropagation();
      setInternalPosition({ x: e.clientX, y: e.clientY });
      setInternalVisible(true);
    }
  };

  const menuContent = visible ? createPortal(
    <div ref={menuRef}>
      {triggerSymbol && (
        <div
          className="fixed w-max min-w-[256px] rounded-lg border p-1 text-[12px] font-normal shadow-2xl"
          style={{
            ...menuPanelStyle(resolveMenuSkin(variant)),
            top: position.y,
            left: position.x,
            zIndex: 9998 // Symbol header just below menu
          }}
        >
          <div
            className="mx-1 mb-1 border-b px-2 py-1 font-medium"
            style={{ color: 'var(--color-profit)', borderColor: 'var(--border-secondary)' }}
          >
            {triggerSymbol}
          </div>
        </div>
      )}
      <Menu items={items} position={position} onClose={onClose} zIndex={9999} variant={variant} density={density} />
    </div>,
    document.body
  ) : null;

  if (children) {
    if (React.isValidElement<{ onContextMenu?: React.MouseEventHandler }>(children)) {
      const existingContextMenu = children.props.onContextMenu;
      return (
        <>
          {React.cloneElement(children, {
            onContextMenu: (event: React.MouseEvent) => {
              existingContextMenu?.(event);
              if (!event.defaultPrevented) {
                handleContextMenu(event);
              }
            },
          })}
          {menuContent}
        </>
      );
    }

    return (
      <div onContextMenu={handleContextMenu} className="contents">
        {children}
        {menuContent}
      </div>
    );
  }

  return menuContent;
};

// ============================================================================
// UTILITY: SECTION HEADER
// ============================================================================

export const MenuSectionHeader: React.FC<{ label: string }> = ({ label }) => { const tr = useUiTranslation(); return ((
  <div className="px-3 py-1.5 text-[12px] font-medium text-zinc-500 uppercase tracking-wider pl-2">
    {tr(label)}
  </div>
)); };

// ============================================================================
// UTILITY: DIVIDER
// ============================================================================

export const MenuDivider: React.FC = () => (
  <div className="mx-2 my-1 h-px" style={{ background: 'var(--border-secondary)' }} />
);
