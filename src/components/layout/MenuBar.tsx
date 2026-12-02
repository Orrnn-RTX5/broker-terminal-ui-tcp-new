import { useDesktopUpdater } from '../../hooks/useDesktopUpdater';
import { useUiTranslation } from '../../hooks/useUiTranslation';
import React, { useCallback, useId, useState, useEffect, useLayoutEffect, useRef } from 'react';
import ReactDOM from 'react-dom';
import { Bot, Bug, Menu as MenuIcon, Play } from 'lucide-react';
import { Icon, type IconName } from '../ui/Icon';
import { RetainedLazyFeature } from '../../startup/RetainedLazyFeature';
import { FileMenu } from './FileMenu';
import { useInlineSubmenuPlacement } from './inlineSubmenuPosition';
import { useTranslation } from 'react-i18next';
import { commandBus } from '../../services/commandBus';
import { getColorSchemeDisplayLabel, normalizeColorSchemeName, useChartSettingsStore, type ChartProperties, type ColorScheme } from '../../store/useChartSettingsStore';
import { isChartBackgroundLogoVisible, toggleChartBackgroundLogoInStore } from '../../utils/brokerWatermark';
import { drawingManager } from '../../services/drawingManager';
import { useDockLayoutStore } from '../../store/useDockLayoutStore';
import { useAppStore } from '../../store/useAppStore';
import type { PayloadFor } from '../../types/commands';
import { STAMP_OPTIONS } from './stampOptions';
import { openWebTrader } from '../../services/webTrader';
import { getActiveChartCommandTarget, getPanelIdFromChartContextId } from '../../services/chartCommandTarget';
import { getChartPanelCount, MAX_CHART_PANELS } from '../../services/dockManager';
import { useDrawingSidebarStore } from '../../store/useDrawingSidebarStore';
import { useTerminalBarsStore } from '../../store/useTerminalBarsStore';
import { TERMINAL_RESOLUTION_PRESETS, useTerminalResolutionStore } from '../../store/useTerminalResolutionStore';
import { isUnavailableDockSection, lockedTerminalTool, unavailableDockSections } from '../../config/terminalToolAvailability';
import { openBottomDockTab, type BottomDockNavigationTab } from '../../services/bottomDockNavigation';
import { supportedLanguages } from '../../config/supportedLanguages';
import { changeInterfaceLanguage } from '../../i18n';
import { getTerminalShortcutHint, runTerminalShortcutAction } from '../../services/shortcutCatalog';
import { getAppVersion } from '../../config/appVersion';
import { canCheckTerminalUpdates, checkTerminalReleaseChannel } from '../../services/terminalUpdateChannel';
import { BrokerLogoImage } from '../BrokerLogoImage';
import { toPublicAssetPath } from '../welcomeHeroAssets';
import { useActiveBrokerBrand } from '../../hooks/useActiveBrokerBrand';
import { useThemeAppearanceStore } from '../../store/useThemeAppearanceStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { syncOneClickChartPanelVisibility, useOneClickDisclaimerStore } from '../../store/useOneClickDisclaimerStore';
import { DARK_THEME_PRESETS, LIGHT_THEME_PRESETS } from '../../utils/themePresets';
import { OPEN_THEME_SETTINGS_EVENT, ThemeSettingsDialog } from '../settings/ThemeAppearanceSettings';
import { isDesktopBackendTarget } from '../../config/backendTarget.js';
import { openLocalDataFolder } from '../../features/orrnn-editor/orrnnLocalStorage';
import { OneClickDisclaimerDialog } from '../ui/OneClickDisclaimerDialog';

import { optionsFeature, symbolsFeature, loginFeature, chartPropertiesFeature, chartObjectsFeature, depthOfMarketFeature } from '../../startup/terminalFeatures';
const OptionsDialog = optionsFeature.Component;
const SymbolsDialog = symbolsFeature.Component;
const LoginDialog = loginFeature.Component;

const openBottomDockSection = (tab: 'Strategy Tester' | 'Script Editor' | 'Visual Replay' | 'Live Bots'): void => {
    try {
        if (typeof useDockLayoutStore.getState().addPanel === 'function') {
            openBottomDockTab(tab as unknown as BottomDockNavigationTab);
            return;
        }
    } catch {
        // Fall through to window event fallback in isolated test harnesses.
    }
    window.dispatchEvent(new CustomEvent('rtx:open-bottom-dock-tab', { detail: { tab } }));
};

interface MenuItem {
    label: string;
    shortcut?: string;
    icon?: React.ReactNode;
    children?: MenuItem[];
    checked?: boolean;
    checkRole?: 'checkbox' | 'radio';
    divider?: boolean;
    disabled?: boolean;
    unavailableReason?: string;
    translateLabel?: boolean;
    action?: () => void;
    scrollableChildren?: boolean;
}

interface ApplicationLauncherItem {
    id: string;
    label: string;
    translateLabel?: boolean;
    icon: IconName;
    children?: MenuItem[];
    opensFileMenu?: boolean;
    checked?: boolean;
    action?: () => void;
    dividerBefore?: boolean;
    disabled?: boolean;
    unavailableReason?: string;
}

const lockedHelpResource = {
    disabled: true,
    unavailableReason: 'This Help resource is currently unavailable.',
} as const;

// T14: Latest Release Version unlocks only when the terminal's host can check
// for updates, so a click is never dead and never a hardcoded link. Without a
// host update bridge it stays locked with this reason.
const updatesRequireDesktopApp = {
    disabled: true,
    unavailableReason: 'Updates are available in the installed desktop app',
} as const;

const formatUpdateVersion = (version: string): string => (/^\d/.test(version) ? `v${version}` : version);

const DESKTOP_MENU_KEYS = ['File', 'View', 'Insert', 'Charts', 'Tools', 'Window', 'Help'] as const;

export interface MenuBarProps {
    advancedViewEnabled?: boolean;
    advancedFontSize?: 'small' | 'normal' | 'large';
    focusChart?: boolean;
    activeDrawingTool?: string | null;
    crosshairEnabled?: boolean;
    chartSymbol?: string;
    accountId?: string;
    accountBrokerName?: string;
    profileSymbols?: readonly string[];
    placement?: 'toolbar' | 'rail';
    onSetAdvancedViewEnabled?: (enabled: boolean) => void;
    onSetAdvancedFontSize?: (fontSize: 'small' | 'normal' | 'large') => void;
    onSetFocusChart?: (enabled: boolean) => void;
    onLogout?: () => void;
    onLogoutAll?: () => void;
}

export const MenuBar = ({
    advancedViewEnabled = false,
    advancedFontSize = 'normal',
    focusChart = false,
    activeDrawingTool = null,
    crosshairEnabled = false,
    chartSymbol,
    accountId,
    accountBrokerName,
    profileSymbols,
    placement = 'toolbar',
    onSetAdvancedViewEnabled,
    onSetAdvancedFontSize,
    onSetFocusChart,
    onLogout,
    onLogoutAll,
}: MenuBarProps = {}) => {
    const tr = useUiTranslation();
    const desktopUpdater = useDesktopUpdater();
    const { t, i18n } = useTranslation();
    const drawingSidebarVisible = useDrawingSidebarStore((state) => state.visible);
    const statusBarVisible = useTerminalBarsStore(state => state.statusBarVisible);
    const chartsBarVisible = useTerminalBarsStore(state => state.chartsBarVisible);
    const timeframesVisible = useTerminalBarsStore(state => state.timeframesVisible);
    const canArrangeIcons = useDockLayoutStore(state => state.layout.floatingPanels.some(container =>
        container.children.some(child => !('children' in child) && child.minimized === true)));
    const chartCount = useDockLayoutStore(state => getChartPanelCount(state.layout));
    // SUI-T19b: no reactive workspace-modified source exists; best available
    // dirty-state is open positions + pending orders (mirrors exitHandler).
    const openPositionsCount = useAppStore(state => state.positions?.length ?? 0);
    const pendingOrdersCount = useAppStore(state => state.orders?.filter(o => o.status === 'PENDING').length ?? 0);
    const hasUnsavedChanges = openPositionsCount > 0 || pendingOrdersCount > 0;
    const isElectronDesktop = typeof window !== 'undefined' && Boolean(window.electron?.window);
    const canOpenDataFolder = isElectronDesktop || isDesktopBackendTarget();
    const [isMenuOpen, setIsMenuOpen] = useState(false);
    const [activeMenu, setActiveMenu] = useState<string | null>(null);
    const applicationMenuFallbackLogoSrc = toPublicAssetPath('brand/rtx5-chart-watermark.png');
    const activeBrand = useActiveBrokerBrand({
        symbol: chartSymbol ?? '',
        accountBrokerName,
    });
    const applicationMenuBrokerId = activeBrand.brokerId;
    const applicationMenuLogoUrl = activeBrand.logoUrl;
    const applicationMenuBrokerName = activeBrand.brokerName;
    const applicationMenuBrandTitle = tr(activeBrand.brandTitle);
    const [isOptionsOpen, setIsOptionsOpen] = useState(false);
    const [isThemeSettingsOpen, setIsThemeSettingsOpen] = useState(false);
    const [isSymbolsOpen, setIsSymbolsOpen] = useState(false);
    const [isLoginDialogOpen, setIsLoginDialogOpen] = useState(false);
    const [tradeLoginRequested, setTradeLoginRequested] = useState(false);
    useEffect(() => {
        const openLogin = () => {
            if ((window as Window & { __RTX_APP_ACTIVE__?: boolean }).__RTX_APP_ACTIVE__) return;
            setTradeLoginRequested(true);
            setIsLoginDialogOpen(true);
        };
        window.addEventListener('rtx:requestTradeLogin', openLogin);
        return () => window.removeEventListener('rtx:requestTradeLogin', openLogin);
    }, []);
    const [isFileDialogOpen, setIsFileDialogOpen] = useState(false);
    const menuRef = useRef<HTMLDivElement>(null);
    const menuButtonRef = useRef<HTMLButtonElement>(null);
    const menuPopupRef = useRef<HTMLDivElement>(null);
    const desktopMenuButtonRef = useRef<HTMLButtonElement>(null);
    const desktopMenuButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);
    const [menuPosition, setMenuPosition] = useState({ top: 40, left: 4, inRail: false });
    const [revealedSubmenuPath, setRevealedSubmenuPath] = useState<string[] | undefined>(undefined);
    const hoverCloseTimerRef = useRef<number | null>(null);
    const isClickPinnedRef = useRef(false);
    const hoverOpenedSubmenuRef = useRef<string | null>(null);

    const cancelHoverClose = useCallback(() => {
        if (hoverCloseTimerRef.current !== null) {
            window.clearTimeout(hoverCloseTimerRef.current);
            hoverCloseTimerRef.current = null;
        }
    }, []);

    const pinMenu = useCallback(() => {
        cancelHoverClose();
        isClickPinnedRef.current = true;
    }, [cancelHoverClose]);

    const isPointerInsideMenu = useCallback(() => {
        try {
            const hoveredLauncher = Boolean(menuRef.current?.matches?.(':hover'));
            const hoveredPopup = Boolean(menuPopupRef.current?.matches?.(':hover'));
            return hoveredLauncher || hoveredPopup;
        } catch {
            return false;
        }
    }, []);

    // eslint-disable-next-line react-hooks/preserve-manual-memoization -- setIsMenuOpen, setActiveMenu, and setRevealedSubmenuPath are stable React useState dispatchers
    const closeMenu = useCallback(() => {
        cancelHoverClose();
        isClickPinnedRef.current = false;
        hoverOpenedSubmenuRef.current = null;
        setIsMenuOpen(false);
        setActiveMenu(null);
        setRevealedSubmenuPath(undefined);
    }, [cancelHoverClose]);

    const handleLauncherItemHover = (item: ApplicationLauncherItem, hasSubmenu: boolean) => {
        cancelHoverClose();
        if (item.disabled) return;
        if (hasSubmenu) {
            if (activeMenu !== item.id) hoverOpenedSubmenuRef.current = item.id;
            setActiveMenu(item.id);
        } else {
            hoverOpenedSubmenuRef.current = null;
            setActiveMenu(null);
        }
    };

    const handleLauncherItemClick = (item: ApplicationLauncherItem, hasSubmenu: boolean) => {
        if (item.disabled) return;
        cancelHoverClose();
        if (hasSubmenu) {
            isClickPinnedRef.current = true;
            if (activeMenu === item.id && hoverOpenedSubmenuRef.current !== item.id) {
                setActiveMenu(null);
            } else {
                hoverOpenedSubmenuRef.current = null;
                setActiveMenu(item.id);
            }
            return;
        }
        item.action?.();
    };

    const scheduleHoverClose = useCallback(() => {
        if (isFileDialogOpen || isClickPinnedRef.current) return;
        cancelHoverClose();
        hoverCloseTimerRef.current = window.setTimeout(() => {
            hoverCloseTimerRef.current = null;
            if (isClickPinnedRef.current || isPointerInsideMenu()) return;
            closeMenu();
        }, 220);
    }, [cancelHoverClose, closeMenu, isFileDialogOpen, isPointerInsideMenu]);

    const handleHoverLeave = useCallback((event: React.MouseEvent) => {
        if (isClickPinnedRef.current) {
            cancelHoverClose();
            return;
        }
        const nextTarget = event.relatedTarget;
        if (
            nextTarget instanceof Node
            && (menuRef.current?.contains(nextTarget) || menuPopupRef.current?.contains(nextTarget))
        ) {
            cancelHoverClose();
            return;
        }
        scheduleHoverClose();
    }, [cancelHoverClose, scheduleHoverClose]);

    useEffect(() => () => {
        if (hoverCloseTimerRef.current !== null) {
            window.clearTimeout(hoverCloseTimerRef.current);
            hoverCloseTimerRef.current = null;
        }
    }, []);

    const terminalResolution = useTerminalResolutionStore(state => state.resolution);
    const setTerminalResolution = useTerminalResolutionStore(state => state.setResolution);

    useEffect(() => {
        if ((!isElectronDesktop && (!isMenuOpen || activeMenu !== 'chart-settings')) || (isElectronDesktop && activeMenu !== 'Charts')) return;
        // Opening chart controls expresses intent to use these tools. Download
        // their UI now instead of waiting for an idle warmup after the click.
        for (const feature of [chartPropertiesFeature, chartObjectsFeature, depthOfMarketFeature]) {
            void feature.preload().catch(() => undefined);
        }
    }, [activeMenu, isElectronDesktop, isMenuOpen]);

    const terminalShortcut = (id: Parameters<typeof runTerminalShortcutAction>[0]): Pick<MenuItem, 'shortcut' | 'action'> => ({
        shortcut: getTerminalShortcutHint(id),
        action: () => { runTerminalShortcutAction(id); closeMenu(); },
    });

    useEffect(() => {
        const openOptions = () => { closeMenu(); setIsOptionsOpen(true); };
        const openThemeSettings = () => { closeMenu(); setIsThemeSettingsOpen(true); };
        window.addEventListener('open-terminal-options', openOptions);
        window.addEventListener(OPEN_THEME_SETTINGS_EVENT, openThemeSettings);
        return () => {
            window.removeEventListener('open-terminal-options', openOptions);
            window.removeEventListener(OPEN_THEME_SETTINGS_EVENT, openThemeSettings);
        };
    }, [closeMenu]);

    // Shared shortcuts and desktop quick actions open the same Symbols dialog.
    useEffect(() => {
        const handleOpenSymbolsDialog = () => setIsSymbolsOpen(true);
        window.addEventListener('openSymbolsDialog', handleOpenSymbolsDialog);
        return () => {
            window.removeEventListener('openSymbolsDialog', handleOpenSymbolsDialog);
        };
    }, []);

    // Close the launcher when clicking outside either the trigger or its portal.
    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (isFileDialogOpen) return;
            const target = event.target as Node;
            if (target instanceof Element && (target.closest('[data-rtx-desktop-submenu]') || target.closest('[data-rtx-universal-search]'))) return;
            if (!menuRef.current?.contains(target) && !menuPopupRef.current?.contains(target)) {
                closeMenu();
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [closeMenu, isFileDialogOpen]);

    useEffect(() => {
        const handleRevealMenuPath = (event: Event) => {
            const detail = (event as CustomEvent<{
                close?: boolean;
                webRootId?: string;
                desktopMenuKey?: (typeof DESKTOP_MENU_KEYS)[number];
                submenuPath?: string[];
                openDepth?: number;
            }>).detail;
            if (!detail) return;
            if (detail.close) {
                closeMenu();
                return;
            }
            setIsFileDialogOpen(false);
            const depth = detail.openDepth ?? 0;
            isClickPinnedRef.current = true;
            setIsMenuOpen(true);
            if (isElectronDesktop) {
                setActiveMenu(detail.desktopMenuKey ?? 'View');
                setRevealedSubmenuPath((detail.submenuPath ?? []).slice(0, depth));
            } else {
                if (depth <= 0) {
                    setActiveMenu(null);
                    setRevealedSubmenuPath([]);
                } else {
                    setActiveMenu(detail.webRootId ?? null);
                    setRevealedSubmenuPath((detail.submenuPath ?? []).slice(0, depth - 1));
                }
            }
        };
        window.addEventListener('rtx:reveal-menu-path', handleRevealMenuPath);
        return () => window.removeEventListener('rtx:reveal-menu-path', handleRevealMenuPath);
    }, [closeMenu, isElectronDesktop]);

    useLayoutEffect(() => {
        if (!isMenuOpen) return;

        const updateMenuPosition = (event?: Event) => {
            if (event?.type === 'scroll' && event.target instanceof Node && menuPopupRef.current?.contains(event.target)) return;
            const rect = menuButtonRef.current?.getBoundingClientRect();
            if (!rect) return;
            const menuHeight = menuPopupRef.current?.offsetHeight || 0;
            const maxTop = menuHeight > 0
                ? Math.max(4, window.innerHeight - menuHeight - 8)
                : Math.max(4, window.innerHeight - 250);
            const isRailPlacement = placement === 'rail'
                || Boolean(menuButtonRef.current?.closest('.web-drawing-tools-rail'));
            if (isRailPlacement) {
                setMenuPosition({
                    top: Math.max(4, Math.min(rect.top, maxTop)),
                    left: Math.max(4, Math.min(rect.right + 4, window.innerWidth - 264)),
                    inRail: true,
                });
                return;
            }
            setMenuPosition({
                top: Math.min(rect.bottom + 2, maxTop),
                left: Math.max(4, Math.min(rect.left, window.innerWidth - 264)),
                inRail: false,
            });
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            if (isFileDialogOpen) return;
            event.preventDefault();
            closeMenu();
            (menuButtonRef.current || desktopMenuButtonRef.current)?.focus();
        };

        updateMenuPosition();
        window.addEventListener('resize', updateMenuPosition);
        window.addEventListener('scroll', updateMenuPosition, true);
        window.addEventListener('keydown', handleKeyDown);
        return () => {
            window.removeEventListener('resize', updateMenuPosition);
            window.removeEventListener('scroll', updateMenuPosition, true);
            window.removeEventListener('keydown', handleKeyDown);
        };
    }, [closeMenu, isFileDialogOpen, isMenuOpen, placement]);

    const globalChartProperties = useChartSettingsStore(state => state.globalProperties);
    const symbolChartProperties = useChartSettingsStore(state => state.symbolProperties);

    const languageList: MenuItem[] = supportedLanguages.map(({ code, name }) => ({
        label: name,
        translateLabel: false,
        checkRole: 'radio',
        checked: (i18n.resolvedLanguage || i18n.language) === code,
        action: () => {
            void changeInterfaceLanguage(code).catch(() => {
                window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
                    detail: { message: tr('Unable to change language. Please try again.'), type: 'error' },
                }));
            });
        },
    }));

    const resolveChartTarget = () => getActiveChartCommandTarget(chartSymbol);

    const updateActiveChartProperty = <K extends keyof ChartProperties>(
        key: K,
        value: ChartProperties[K],
        symbol = resolveChartTarget().symbol,
    ) => {
        const store = useChartSettingsStore.getState();
        if (symbol) {
            store.updateSymbolProperty(symbol, key, value);
        } else {
            store.updateGlobalProperty(key, value);
        }
    };

    const selectDrawingTool = (tool: PayloadFor<'SELECT_TOOL'>['tool'], subtype?: string) => {
        const { targetContextId } = resolveChartTarget();
        commandBus.dispatch({
            type: 'SELECT_TOOL',
            payload: subtype
                ? { tool, subtype, targetContextId }
                : { tool, targetContextId },
        });
    };

    const openIndicatorList = (category?: string) => {
        const target = resolveChartTarget();
        commandBus.dispatch({
            type: 'OPEN_INDICATOR_LIST',
            payload: {
                ...(category ? { category } : {}),
                targetContextId: target.targetContextId,
                symbol: target.symbol,
            },
        });
        setActiveMenu(null);
    };

    const menuChartTarget = getActiveChartCommandTarget(chartSymbol);
    const menuChartProperties = menuChartTarget.symbol
        ? (symbolChartProperties[menuChartTarget.symbol] || globalChartProperties)
        : globalChartProperties;
    const menuChartType = menuChartProperties.chartType === 'Bar'
        ? 'bar'
        : menuChartProperties.chartType === 'Line'
            ? 'line'
            : menuChartProperties.chartType === 'Area'
                ? 'area'
                : 'candlestick';

    const oneClickDisclaimerOwnerId = useId();
    const oneClickTradingSetting = useSettingsStore((state) => state.trade.oneClickTrading);
    const oneClickAcceptedInSession = useOneClickDisclaimerStore((state) => state.acceptedInSession);
    const oneClickActive = oneClickTradingSetting && oneClickAcceptedInSession;

    const toggleOneClickTrading = () => {
        if (oneClickActive) {
            useOneClickDisclaimerStore.getState().resetSessionAcceptance();
            useSettingsStore.getState().updateTradeSettings({ oneClickTrading: false });
            syncOneClickChartPanelVisibility(false);
            return;
        }
        void useOneClickDisclaimerStore.getState().requestOneClickAcceptance(oneClickDisclaimerOwnerId);
    };

    const openShortcutHelp = () => {
        runTerminalShortcutAction('help.shortcuts');
    };

    // T14: About has no dedicated dialog in-app, so it surfaces the build
    // version (existing appVersion module) through the existing
    // rtx:order-feedback toast surface instead of a dead click.
    const openAboutVersion = () => {
        window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
            detail: { message: `Version ${getAppVersion()}`, type: 'success' },
        }));
    };

    // T14: Latest Release Version asks the terminal's host to check the release
    // channel and reports its answer through the same feedback toast surface.
    // The host shows its own reload/restart prompt when an update was applied.
    const checkLatestRelease = () => {
        const publish = (status: string, type: 'success' | 'error') => {
            window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
                detail: { message: `${tr('Latest Release Version')}: ${status}`, type },
            }));
        };
        publish(tr('Checking...'), 'success');
        void checkTerminalReleaseChannel().then((result) => {
            if (!result.ok) {
                publish(tr('Update failed'), 'error');
                return;
            }
            const state = result.state === 'update-ready'
                ? tr('Update ready')
                : result.state === 'update-available' ? tr('Update available') : tr('Up to date');
            publish(result.version ? `${formatUpdateVersion(result.version)} · ${state}` : state, 'success');
        });
    };

    const fontSizeMenuItem: MenuItem = {
        label: 'Font Size',
        icon: <Icon name="text" size="sm" />,
        children: (['small', 'normal', 'large'] as const).map((fontSize) => ({
            label: fontSize.charAt(0).toUpperCase() + fontSize.slice(1),
            checked: advancedFontSize === fontSize,
            checkRole: 'radio' as const,
            action: () => onSetAdvancedFontSize?.(fontSize),
        })),
    };

    const focusChartMenuItem: MenuItem = {
        label: 'Focus Chart',
        icon: <Icon name="crosshair" size="sm" />,
        checked: focusChart,
        checkRole: 'checkbox',
        action: () => onSetFocusChart?.(!focusChart),
    };

    const lightPresetId = useThemeAppearanceStore((state) => state.light.preset);
    const darkPresetId = useThemeAppearanceStore((state) => state.dark.preset);

    const lightThemePresetMenuItems: MenuItem[] = LIGHT_THEME_PRESETS.map((preset) => ({
        label: preset.label,
        translateLabel: false,
        checked: lightPresetId === preset.id,
        checkRole: 'radio',
        action: () => {
            useThemeAppearanceStore.getState().setLightPreset(preset.id);
            useThemeAppearanceStore.getState().setThemeMode('light');
            onSetAdvancedViewEnabled?.(true);
            closeMenu();
        },
    }));

    const darkThemePresetMenuItems: MenuItem[] = DARK_THEME_PRESETS.map((preset) => ({
        label: preset.label,
        translateLabel: false,
        checked: darkPresetId === preset.id,
        checkRole: 'radio',
        action: () => {
            useThemeAppearanceStore.getState().setDarkPreset(preset.id);
            useThemeAppearanceStore.getState().setThemeMode('dark');
            onSetAdvancedViewEnabled?.(false);
            closeMenu();
        },
    }));

    const viewThemeMenuItem: MenuItem = {
        label: 'Theme',
        icon: <Icon name="palette" size="sm" />,
        children: [
            {
                label: 'Dark Theme',
                checked: !advancedViewEnabled,
                checkRole: 'radio',
                action: () => {
                    useThemeAppearanceStore.getState().setDarkPreset('default-dark', true);
                    onSetAdvancedViewEnabled?.(false);
                },
            },
            {
                label: 'Light Theme',
                checked: advancedViewEnabled,
                checkRole: 'radio',
                action: () => {
                    useThemeAppearanceStore.getState().setLightPreset('default-light', true);
                    onSetAdvancedViewEnabled?.(true);
                },
            },
            { divider: true, label: '' },
            {
                label: 'Light Theme Presets',
                icon: <Icon name="palette" size="sm" />,
                children: lightThemePresetMenuItems,
            },
            {
                label: 'Dark Theme Presets',
                icon: <Icon name="palette" size="sm" />,
                children: darkThemePresetMenuItems,
            },
            { divider: true, label: '' },
            {
                label: 'Appearance & Themes...',
                icon: <Icon name="settings" size="sm" />,
                action: () => {
                    closeMenu();
                    setIsThemeSettingsOpen(true);
                },
            },
        ],
    };

    const viewMiddleMenuItems: MenuItem[] = [
        { divider: true, label: '' },
        { label: t('menu.view.languages'), icon: <Icon name="globe" size="sm" />, children: languageList, scrollableChildren: true },

        { divider: true, label: '' },
        {
            label: t('menu.view.toolbars'),
            icon: <Icon name="sliders-horizontal" size="sm" />,
            children: [
                { label: 'Standard', icon: <Icon name="box" size="xs" /> },
                { label: 'Line Studies', checked: drawingSidebarVisible, checkRole: 'checkbox', action: () => useDrawingSidebarStore.getState().toggle() },
                { label: 'Timeframes', checked: timeframesVisible, checkRole: 'checkbox', action: () => useTerminalBarsStore.getState().toggleTimeframes() },
            ],
        },
        { label: t('menu.view.statusBar'), icon: <Icon name="layout" size="sm" />, checked: statusBarVisible, checkRole: 'checkbox', action: () => useTerminalBarsStore.getState().toggleStatusBar() },
        { label: t('menu.view.chartsBar'), icon: <Icon name="layers" size="sm" />, checked: chartsBarVisible, checkRole: 'checkbox', action: () => useTerminalBarsStore.getState().toggleChartsBar() },
        { divider: true, label: '' },
        { label: 'Search Symbols', shortcut: getTerminalShortcutHint('view.symbols'), icon: <Icon name="search" size="sm" />, action: () => { setIsSymbolsOpen(true); setActiveMenu(null); } },
        { label: t('menu.view.depthOfMarket'), icon: <Icon name="box" size="sm" />, ...terminalShortcut('view.depth-of-market') },
        { label: t('menu.view.marketWatch'), icon: <Icon name="monitor" size="sm" />, ...terminalShortcut('view.market-watch') },
        { label: t('menu.view.dataWindow'), icon: <Icon name="data-window" size="sm" />, ...terminalShortcut('view.data-window') },
        { label: t('menu.view.navigator'), icon: <Icon name="compass" size="sm" />, ...terminalShortcut('view.navigator') },
        { label: t('menu.view.toolbox'), icon: <Icon name="terminal" size="sm" />, ...terminalShortcut('view.terminal') },
        { label: t('menu.view.strategyTester'), icon: <Icon name="strategy-tester" size="sm" />, action: () => { openBottomDockSection('Strategy Tester'); closeMenu(); } },
    ];

    const viewTrailingMenuItems: MenuItem[] = [
        { divider: true, label: '' },
        { label: t('menu.view.fullScreen'), icon: <Icon name="layout-template" size="sm" />, action: () => { if (!document.fullscreenElement) { document.documentElement.requestFullscreen().catch(() => { }); } else { document.exitFullscreen().catch(() => { }); } setActiveMenu(null); } },
    ];

    const toolsNewOrderItem: MenuItem = {
        label: t('menu.tools.newOrder'),
        icon: <Icon name="plus" size="sm" className="text-emerald-500" />,
        ...terminalShortcut('tools.new-order'),
    };

    const toolsRemainingItems: MenuItem[] = [
        { divider: true, label: '' },

        // Development & Automation (RTX5 Rebranded)
        {
            label: t('menu.tools.strategyTester'),
            icon: <Icon name="activity" size="sm" />,
            action: () => {
                openBottomDockSection('Strategy Tester');
                closeMenu();
            },
        },
        {
            label: t('menu.tools.scriptEditor'),
            icon: <Icon name="code" size="sm" />,
            action: () => {
                openBottomDockSection('Script Editor');
                closeMenu();
            },
        },
        {
            label: 'Visual Replay',
            translateLabel: false,
            icon: <Play size={14} aria-hidden="true" />,
            action: () => {
                openBottomDockSection('Visual Replay');
                closeMenu();
            },
        },
        {
            label: 'Live Algo Bots',
            translateLabel: false,
            icon: <Bot size={14} aria-hidden="true" />,
            action: () => {
                openBottomDockSection('Live Bots');
                closeMenu();
            },
        },
        {
            label: t('menu.tools.agentsManager'),
            icon: <Icon name="cpu" size="sm" />,
            ...lockedTerminalTool('agentsManager'),
        },
        { divider: true, label: '' },

        // System & Monitoring
        {
            label: t('menu.tools.taskManager'),
            icon: <Icon name="server" size="sm" />,
            ...lockedTerminalTool('taskManager'),
        },
        {
            label: t('menu.tools.globalVariables'),
            icon: <Icon name="globe" size="sm" />,
            ...lockedTerminalTool('globalVariables'),
        },
        { divider: true, label: '' },

        // RTX5 Services
        { label: t('menu.tools.marketplace'), icon: <Icon name="box" size="sm" />, ...lockedTerminalTool('marketplace') },
        { label: t('menu.tools.signalsHub'), icon: <Icon name="activity" size="sm" />, ...lockedTerminalTool('signalsHub') },
        { label: t('menu.tools.cloudHosting'), icon: <Icon name="shield" size="sm" />, ...lockedTerminalTool('cloudHosting') },
        { divider: true, label: '' },

        // Settings
        {
            label: 'Access Server...',
            translateLabel: false,
            // Alt+Shift+T belongs to trading.toggle-one-click; do not advertise it here.
            icon: <Icon name="server" size="sm" className="text-emerald-400" />,
            action: () => {
                closeMenu();
                (window as unknown as { rtx5OpenTcpEndpointDialog?: () => void }).rtx5OpenTcpEndpointDialog?.();
            },
        },
        { label: t('menu.tools.options'), icon: <Icon name="settings" size="sm" />, ...terminalShortcut('tools.options') },
    ];

    const menuItems: { [key: string]: MenuItem[] } = {
        File: [], // FileMenu owns file actions in both terminal shells.
        View: [
            viewThemeMenuItem,
            ...viewMiddleMenuItems,
            ...viewTrailingMenuItems,
        ],
        Insert: [
            {
                label: t('menu.insert.indicators'),
                icon: <Icon name="line-chart" size="sm" />,
                children: [
                    { label: 'All Indicators', icon: <Icon name="activity" size="sm" />, action: () => openIndicatorList() },
                    { divider: true, label: '' },
                    { label: 'Trend', icon: <Icon name="trending-up" size="sm" />, action: () => openIndicatorList('Trend') },
                    { label: 'Oscillators', icon: <Icon name="activity" size="sm" />, action: () => openIndicatorList('Oscillators') },
                    { label: 'Volumes', icon: <Icon name="bar-chart-3" size="sm" />, action: () => openIndicatorList('Volume') },
                    { label: 'Bill Williams', icon: <Icon name="zap" size="sm" />, action: () => openIndicatorList('Bill Williams') },
                ]
            },
            {
                label: t('menu.insert.objects'),
                icon: <Icon name="paintbrush" size="sm" />,
                children: [
                    {
                        label: 'Lines',
                        icon: <Icon name="trend-line" size="sm" />,
                        children: [
                            { label: 'Trend Line', icon: <Icon name="trend-line" size="sm" />, action: () => { commandBus.dispatch({ type: 'SELECT_TOOL', payload: { tool: 'trendline' } }); setActiveMenu(null); } },
                            { label: 'Horizontal Line', icon: <Icon name="minus" size="sm" />, action: () => { commandBus.dispatch({ type: 'SELECT_TOOL', payload: { tool: 'hline' } }); setActiveMenu(null); } },
                            { label: 'Vertical Line', icon: <Icon name="v-line" size="sm" />, action: () => { commandBus.dispatch({ type: 'SELECT_TOOL', payload: { tool: 'vline' } }); setActiveMenu(null); } },
                        ]
                    },
                    {
                        label: 'Channels',
                        icon: <Icon name="parallel-channel" size="sm" />,
                        children: [
                            { label: 'Equidistant Channel', icon: <Icon name="layers" size="sm" />, action: () => { commandBus.dispatch({ type: 'SELECT_TOOL', payload: { tool: 'channel' } }); setActiveMenu(null); } },
                        ]
                    },
                    {
                        label: 'Fibonacci',
                        icon: <Icon name="fibonacci" size="sm" />,
                        children: [
                            { label: 'Fibonacci Retracement', icon: <Icon name="fibonacci" size="sm" />, action: () => { commandBus.dispatch({ type: 'SELECT_TOOL', payload: { tool: 'fibonacci' } }); setActiveMenu(null); } },
                            { label: 'Fibonacci Extension', icon: <Icon name="fib-extension" size="sm" />, action: () => { commandBus.dispatch({ type: 'SELECT_TOOL', payload: { tool: 'fib_extension' } }); setActiveMenu(null); } },
                        ]
                    },
                    {
                        label: 'Shapes',
                        icon: <Icon name="shapes" size="sm" />,
                        children: [
                            { label: 'Rectangle', icon: <Icon name="rectangle" size="sm" />, action: () => { commandBus.dispatch({ type: 'SELECT_TOOL', payload: { tool: 'rectangle' } }); setActiveMenu(null); } },
                            { label: 'Ellipse', icon: <Icon name="ellipse" size="sm" />, action: () => { commandBus.dispatch({ type: 'SELECT_TOOL', payload: { tool: 'ellipse' } }); setActiveMenu(null); } },
                        ]
                    },
                    {
                        label: 'Stamps',
                        icon: <Icon name="thumbs-up" size="sm" />,
                        children: STAMP_OPTIONS.map((stamp) => ({
                            label: stamp.label,
                            icon: <Icon
                                name={stamp.icon}
                                size="sm"
                                className={stamp.subtype === 'buy' ? 'text-emerald-400' : stamp.subtype === 'sell' ? 'text-rose-400' : undefined}
                            />,
                            action: () => selectDrawingTool('stamp', stamp.subtype),
                        })),
                    },
                    { divider: true, label: '' },
                    { label: 'Text', icon: <Icon name="text" size="sm" />, action: () => { commandBus.dispatch({ type: 'SELECT_TOOL', payload: { tool: 'text' } }); setActiveMenu(null); } },
                    { label: 'Callout', icon: <Icon name="callout" size="sm" />, action: () => { commandBus.dispatch({ type: 'SELECT_TOOL', payload: { tool: 'callout' } }); setActiveMenu(null); } },
                    { label: 'Measure', icon: <Icon name="measure" size="sm" />, action: () => { commandBus.dispatch({ type: 'SELECT_TOOL', payload: { tool: 'measure' } }); setActiveMenu(null); } },
                ]
            },
            { divider: true, label: '' },
            { label: t('menu.insert.scripts'), icon: <Icon name="code" size="sm" />, disabled: isUnavailableDockSection('Code Base'), unavailableReason: isUnavailableDockSection('Code Base') ? unavailableDockSections['Code Base'] : undefined, action: () => { window.dispatchEvent(new CustomEvent('togglePanel', { detail: 'Scripts' })); setActiveMenu(null); } },
        ],
        Charts: [
            { label: t('menu.charts.depthOfMarket'), icon: <Icon name="box" size="sm" />, ...terminalShortcut('view.depth-of-market') },
            { label: t('menu.charts.indicatorList'), icon: <Icon name="line-chart" size="sm" />, ...terminalShortcut('charts.indicator-list') },
            {
                label: 'Crosshair',
                icon: <Icon name="crosshair" size="sm" />,
                checked: crosshairEnabled,
                checkRole: 'checkbox',
                action: () => { const { targetContextId } = resolveChartTarget(); commandBus.dispatch({ type: 'TOGGLE_CROSSHAIR', payload: { targetContextId } }); setActiveMenu(null); },
            },
            {
                label: t('menu.charts.objects'),
                icon: <Icon name="shapes" size="sm" />,
                children: [
                    // Management
                    { label: 'Object List', icon: <Icon name="layout-list" size="sm" />, ...terminalShortcut('charts.object-list') },
                    { divider: true, label: '' },

                    // Destructive Actions (Muted Red)
                    { label: 'Delete Last', icon: <Icon name="x-close" size="sm" className="text-rose-400" />, action: () => { drawingManager.deleteLast(resolveChartTarget().targetContextId); setActiveMenu(null); } },
                    { label: 'Delete All Selected', icon: <Icon name="trash" size="sm" className="text-rose-400" />, action: () => { const { targetContextId } = resolveChartTarget(); commandBus.dispatch({ type: 'DELETE_SELECTED_DRAWING', payload: { targetContextId } }); setActiveMenu(null); } },
                    { label: 'Delete All Arrows', icon: <Icon name="minus" size="sm" className="text-rose-400" />, action: () => { drawingManager.deleteArrows(resolveChartTarget().targetContextId); setActiveMenu(null); } },
                    { label: 'Delete All', icon: <Icon name="trash" size="sm" className="text-rose-500" />, action: () => { drawingManager.clearAllDrawings(true, resolveChartTarget().targetContextId); selectDrawingTool('cursor'); setActiveMenu(null); } },
                    { divider: true, label: '' },

                    // Selection / Undo
                    { label: 'Selection Mode', icon: <Icon name="cursor" size="sm" />, checked: activeDrawingTool === null || activeDrawingTool === 'cursor', checkRole: 'radio', action: () => { selectDrawingTool('cursor'); setActiveMenu(null); } },
                    { label: 'Undo Delete', icon: <Icon name="refresh" size="sm" />, action: () => { const { targetContextId } = resolveChartTarget(); commandBus.dispatch({ type: 'UNDO', payload: { targetContextId } }); setActiveMenu(null); } }
                ]
            },
            { divider: true, label: '' },
            { label: t('menu.charts.candlesticks'), icon: <Icon name="candlestick" size="sm" />, checked: menuChartType === 'candlestick', checkRole: 'radio', ...terminalShortcut('charts.candlestick') },
            { label: t('menu.charts.barChart'), icon: <Icon name="bar-chart" size="sm" />, checked: menuChartType === 'bar', checkRole: 'radio', ...terminalShortcut('charts.bar-chart') },
            { label: t('menu.charts.lineChart'), icon: <Icon name="line-chart" size="sm" />, checked: menuChartType === 'line', checkRole: 'radio', ...terminalShortcut('charts.line-chart') },
            { label: t('menu.charts.areaChart'), icon: <Icon name="area-chart" size="sm" />, checked: menuChartType === 'area', checkRole: 'radio', ...terminalShortcut('charts.area-chart') },
            { divider: true, label: '' },
            { label: t('menu.charts.grid'), icon: <Icon name="grid-3x3" size="sm" />, checked: menuChartProperties.showGrid, checkRole: 'checkbox', action: () => { const target = resolveChartTarget(); const s = useChartSettingsStore.getState(); const current = target.symbol ? (s.symbolProperties[target.symbol] || s.globalProperties) : s.globalProperties; updateActiveChartProperty('showGrid', !current.showGrid, target.symbol); setActiveMenu(null); } },
            { label: t('menu.charts.autoScroll'), icon: <Icon name="auto-scroll" size="sm" />, checked: menuChartProperties.chartAutoScroll, checkRole: 'checkbox', action: () => { const target = resolveChartTarget(); const s = useChartSettingsStore.getState(); const current = target.symbol ? (s.symbolProperties[target.symbol] || s.globalProperties) : s.globalProperties; const enabled = !current.chartAutoScroll; updateActiveChartProperty('chartAutoScroll', enabled, target.symbol); commandBus.dispatch({ type: 'SET_AUTO_SCROLL', payload: { enabled, targetContextId: target.targetContextId } }); setActiveMenu(null); } },
            { label: t('menu.charts.chartShift'), icon: <Icon name="chart-shift" size="sm" />, checked: menuChartProperties.chartShift, checkRole: 'checkbox', action: () => { const target = resolveChartTarget(); const s = useChartSettingsStore.getState(); const current = target.symbol ? (s.symbolProperties[target.symbol] || s.globalProperties) : s.globalProperties; const enabled = !current.chartShift; updateActiveChartProperty('chartShift', enabled, target.symbol); commandBus.dispatch({ type: 'SET_CHART_SHIFT', payload: { enabled, targetContextId: target.targetContextId } }); setActiveMenu(null); } },
            { label: t('menu.charts.volumes'), icon: <Icon name="bar-chart-3" size="sm" />, checked: menuChartProperties.showTickVolumes || menuChartProperties.showRealVolumes, checkRole: 'checkbox', action: () => { const target = resolveChartTarget(); const s = useChartSettingsStore.getState(); const current = target.symbol ? (s.symbolProperties[target.symbol] || s.globalProperties) : s.globalProperties; const visible = !(current.showTickVolumes || current.showRealVolumes); updateActiveChartProperty('showTickVolumes', visible, target.symbol); updateActiveChartProperty('showRealVolumes', false, target.symbol); setActiveMenu(null); } },
            { label: t('menu.charts.ohlc', 'Show OHLC'), shortcut: getTerminalShortcutHint('charts.ohlc'), icon: <Icon name="activity" size="sm" />, checked: menuChartProperties.showOHLC, checkRole: 'checkbox', action: () => { const target = resolveChartTarget(); const s = useChartSettingsStore.getState(); const current = target.symbol ? (s.symbolProperties[target.symbol] || s.globalProperties) : s.globalProperties; updateActiveChartProperty('showOHLC', !current.showOHLC, target.symbol); setActiveMenu(null); } },
            { label: t('menu.charts.backgroundLogo', 'Background Logo'), icon: <Icon name="eye" size="sm" />, checked: isChartBackgroundLogoVisible(menuChartProperties), checkRole: 'checkbox', action: () => { const target = resolveChartTarget(); toggleChartBackgroundLogoInStore(target.symbol); setActiveMenu(null); } },
            { divider: true, label: '' },
            { label: t('menu.charts.zoomIn'), icon: <Icon name="zoom-in" size="sm" />, action: () => { const { targetContextId } = resolveChartTarget(); commandBus.dispatch({ type: 'ZOOM_IN', payload: { targetContextId } }); setActiveMenu(null); } },
            { label: t('menu.charts.zoomOut'), icon: <Icon name="zoom-out" size="sm" />, action: () => { const { targetContextId } = resolveChartTarget(); commandBus.dispatch({ type: 'ZOOM_OUT', payload: { targetContextId } }); setActiveMenu(null); } },
            { divider: true, label: '' },
            { label: t('menu.charts.properties'), icon: <Icon name="settings" size="sm" />, action: () => { const target = resolveChartTarget(); window.dispatchEvent(new CustomEvent('openChartProperties', { detail: target })); setActiveMenu(null); } }
        ],
        Tools: [
            toolsNewOrderItem,
            ...toolsRemainingItems,
        ],

        Window: [
            { label: 'Add chart', icon: <Icon name="plus" size="sm" />, ...terminalShortcut('window.add-chart'), disabled: chartCount >= MAX_CHART_PANELS, unavailableReason: chartCount >= MAX_CHART_PANELS ? tr('Maximum {{limit}} charts are open', { limit: MAX_CHART_PANELS }) : undefined },
            { label: t('menu.window.tileWindows'), icon: <Icon name="grid" size="sm" />, ...terminalShortcut('window.tile') },
            { label: t('menu.window.cascade'), icon: <Icon name="layers" size="sm" />, ...terminalShortcut('window.cascade') },
            { label: t('menu.window.tileHorizontally'), icon: <Icon name="layout" size="sm" />, ...terminalShortcut('window.tile-horizontal') },
            { label: t('menu.window.tileVertically'), icon: <Icon name="layout" size="sm" />, ...terminalShortcut('window.tile-vertical') },
            { label: t('menu.window.arrangeIcons'), icon: <Icon name="grid" size="sm" />, ...terminalShortcut('window.arrange-icons'), disabled: !canArrangeIcons, unavailableReason: canArrangeIcons ? undefined : 'Minimize a floating window before arranging icons' },
            { divider: true, label: '' },
            { label: 'Reset Windows', icon: <Icon name="refresh" size="sm" className="text-emerald-500" />, ...terminalShortcut('window.reset') },
            { divider: true, label: '' },
            {
                label: t('menu.window.resolution'),
                icon: <Icon name="monitor" size="sm" />,
                children: [
                    {
                        label: 'Auto (fit window)',
                        checked: terminalResolution === 'auto',
                        checkRole: 'radio',
                        action: () => { setTerminalResolution('auto'); closeMenu(); },
                    },
                    ...TERMINAL_RESOLUTION_PRESETS.map(preset => ({
                        label: `${preset.width} × ${preset.height}`,
                        translateLabel: false,
                        checked: terminalResolution === preset.id,
                        checkRole: 'radio' as const,
                        action: () => { setTerminalResolution(preset.id); closeMenu(); },
                    })),
                ],
            }
        ],
        Help: [{ label: 'Report a Bug', icon: <Bug size={16} strokeWidth={1.5} aria-hidden="true" />, action: () => window.dispatchEvent(new CustomEvent('rtx5:open-bug-report')) },
            { label: t('menu.help.helpTopics'), icon: <Icon name="help-circle" size="sm" />, ...lockedHelpResource },
            { label: t('menu.help.whatsNew'), icon: <Icon name="zap" size="sm" className="text-yellow-400" />, ...lockedHelpResource },
            { label: t('menu.help.telegramChannel'), icon: <Icon name="arrow-right" size="sm" className="text-blue-400" />, ...lockedHelpResource },
            { label: t('menu.help.videoGuides'), icon: <Icon name="play" size="sm" />, ...lockedHelpResource, children: [{ label: 'Getting Started' }, { label: 'Trading' }, { label: 'Analysis' }] },
            { divider: true, label: '' },
            { label: t('menu.help.documentation'), icon: <Icon name="book-open" size="sm" />, disabled: true, unavailableReason: 'Documentation is not configured for this deployment' },
            { label: t('menu.help.algoBook'), icon: <Icon name="book-open" size="sm" className="text-amber-400" />, ...lockedHelpResource },
            { label: t('menu.help.neuroBook'), icon: <Icon name="cpu" size="sm" className="text-purple-400" />, ...lockedHelpResource },
            { label: t('menu.help.marketplace'), icon: <Icon name="box" size="sm" />, ...lockedTerminalTool('marketplace') },
            { label: t('menu.help.signals'), icon: <Icon name="signal" size="sm" />, ...lockedTerminalTool('signalsHub') },
            { label: t('menu.help.quotes'), icon: <Icon name="trending-up" size="sm" />, ...lockedHelpResource },
            { label: t('menu.help.forum'), icon: <Icon name="callout" size="sm" />, ...lockedHelpResource },
            { label: t('menu.help.cloudHosting'), icon: <Icon name="globe" size="sm" className="rtx-menu-icon--neutral" />, ...lockedTerminalTool('cloudHosting') },
            { divider: true, label: '' },
            {
                label: t('menu.help.mobile'),
                icon: <Icon name="smartphone" size="sm" />,
                ...lockedHelpResource,
                children: [
                    { label: 'Economic Calendar' },
                    { label: 'RTX5 Messenger' },
                    { label: 'RTX5 for iOS' },
                    { label: 'RTX5 for Android' }
                ]
            },
            { label: t('menu.help.mac'), icon: <Icon name="monitor" size="sm" />, ...lockedHelpResource },
            { label: t('menu.help.linux'), icon: <Icon name="terminal" size="sm" />, ...lockedHelpResource },
            { divider: true, label: '' },
            {
                label: t('menu.help.checkForUpdates'),
                icon: <Icon name="download" size="sm" className="text-blue-500" />,
                children: [
                    {
                        label: 'Latest Release Version',
                        icon: <Icon name="check-circle" size="xs" className="text-emerald-500" />,
                        ...(canCheckTerminalUpdates() ? { action: checkLatestRelease } : updatesRequireDesktopApp),
                    },
                ]
            },
            { divider: true, label: '' },
            { label: t('menu.help.about'), icon: <Icon name="box" size="sm" />, action: openAboutVersion }
        ]
    };

    const hamburgerViewItems: MenuItem[] = [
        viewThemeMenuItem,
        fontSizeMenuItem,
        focusChartMenuItem,
        ...viewMiddleMenuItems,
        ...viewTrailingMenuItems,
    ];

    const applyActiveColorTemplate = (scheme: ColorScheme) => {
        const { symbol } = resolveChartTarget();
        const store = useChartSettingsStore.getState();
        if (symbol) {
            store.applySymbolPresetScheme(symbol, scheme);
            return;
        }
        store.applyPresetScheme(scheme);
    };

    const syncQuoteColorsWithChart = useChartSettingsStore((state) => state.syncQuoteColorsWithChart);
    const isLightColorTemplateSurface = advancedViewEnabled || (
        typeof document !== 'undefined'
        && document.documentElement.classList.contains('rtx-advanced-view')
        && document.documentElement.classList.contains('rtx-skin-untitled-light')
    );
    const colorTemplateItems: MenuItem[] = [
        ...(['Green and Red', 'Green and White', 'Green and Blue', 'Blue and White', 'Blue and Red', 'Gray and White', 'Yellow and White'] as const).map((scheme) => ({
            label: getColorSchemeDisplayLabel(scheme, { isAdvancedUntitledLight: isLightColorTemplateSurface }),
            checked: normalizeColorSchemeName(menuChartProperties.colorScheme) === scheme,
            checkRole: 'radio' as const,
            action: () => applyActiveColorTemplate(scheme),
        })),
        { divider: true, label: '' },
        {
            label: 'Change Bid/Ask price color with chart',
            checked: syncQuoteColorsWithChart,
            checkRole: 'checkbox' as const,
            action: () => {
                useChartSettingsStore.getState().setSyncQuoteColorsWithChart(!syncQuoteColorsWithChart);
            },
        },
    ];

    const toggleDrawingTools = () => {
        useDrawingSidebarStore.getState().toggle();
        closeMenu();
    };
    const drawingToolsVisibilityLabel = drawingSidebarVisible ? 'Hide drawing tools' : 'Show drawing tools';

    const desktopMenuItems: Record<(typeof DESKTOP_MENU_KEYS)[number], MenuItem[]> = {
        File: menuItems.File,
        View: [
            viewThemeMenuItem,
            fontSizeMenuItem,
            focusChartMenuItem,
            ...viewMiddleMenuItems,
            {
                label: 'Economic Calendar',
                icon: <Icon name="calendar" size="sm" />,
                disabled: true,
                unavailableReason: unavailableDockSections.Calendar,
            },
            ...viewTrailingMenuItems,
            { divider: true, label: '' },
            { label: `Version ${getAppVersion()}`, icon: <Icon name="info" size="sm" />, disabled: true },
            {
                label: desktopUpdater.updateLabel,
                icon: <Icon name="download" size="sm" />,
                disabled: desktopUpdater.updateButtonDisabled,
                unavailableReason: desktopUpdater.hasUpdater ? undefined : 'Updates are available in the installed desktop app',
                action: () => { void desktopUpdater.handleUpdateClick(); },
            },
        ],
        Insert: menuItems.Insert,
        Charts: [
            { label: 'Color Templates', icon: <Icon name="palette" size="sm" />, children: colorTemplateItems },
            { divider: true, label: '' },
            ...menuItems.Charts,
        ],
        Tools: [
            toolsNewOrderItem,
            {
                label: 'One Click Trading',
                shortcut: getTerminalShortcutHint('trading.toggle-one-click'),
                icon: <Icon name="cursor" size="sm" />,
                checked: oneClickActive,
                checkRole: 'checkbox',
                action: toggleOneClickTrading,
            },
            ...toolsRemainingItems,
        ],
        Window: menuItems.Window,
        Help: [
            {
                label: 'Shortcuts',
                shortcut: getTerminalShortcutHint('help.shortcuts'),
                icon: <Icon name="help-circle" size="sm" />,
                action: openShortcutHelp,
            },
            { divider: true, label: '' },
            ...menuItems.Help,
        ],
    };

    const fileMenu = (
        <FileMenu
            accountId={accountId}
            brokerId={activeBrand.brokerId}
            brokerName={activeBrand.brokerName}
            brokerLogoUrl={activeBrand.logoUrl}
            brokerServerUrl={activeBrand.serverUrl}
            profileSymbols={profileSymbols}
            profileShortcutsEnabled={false}
            onDialogOpenChange={setIsFileDialogOpen}
            onInteractPin={pinMenu}
            onLogout={onLogout ? () => {
                onLogout();
                closeMenu();
            } : undefined}
            onLogoutAll={onLogoutAll ? () => {
                onLogoutAll();
                closeMenu();
            } : undefined}
            onSave={(workspaceName) => {
                window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
                    detail: {
                        message: `Workspace "${workspaceName || 'Default'}" saved.`,
                        type: 'success',
                    },
                }));
                closeMenu();
            }}
            onCloseActiveChart={() => {
                const activeTarget = getActiveChartCommandTarget(chartSymbol);
                const closed = useDockLayoutStore.getState().closeActiveChart(
                    activeTarget.symbol || chartSymbol,
                    getPanelIdFromChartContextId(activeTarget.targetContextId) || undefined,
                );
                window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
                    detail: closed
                        ? { message: 'Chart closed. Use Open Deleted to restore it.', type: 'success' }
                        : { message: 'No chart is available to close.', type: 'error' },
                }));
                closeMenu();
            }}
            onChartRestored={() => {
                window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
                    detail: { message: 'Chart restored.', type: 'success' },
                }));
                closeMenu();
            }}
            onProfileRestored={(profileName) => {
                window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
                    detail: { message: `Workspace "${profileName}" restored.`, type: 'success' },
                }));
                closeMenu();
            }}
            onSaveAsPicture={() => {
                console.log('Save as picture');
            }}
            onOpenDataFolder={canOpenDataFolder ? () => {
                console.log('[MenuBar] Open data folder triggered');
                if (isElectronDesktop) {
                    window.dispatchEvent(new CustomEvent('openDataFolder'));
                }
                void openLocalDataFolder()
                    .then((res) => {
                        if (!res.opened && isElectronDesktop) return;
                        window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
                            detail: {
                                message: res.opened
                                    ? `Opened data folder: ${res.path}`
                                    : (res.message || 'Data folder opened'),
                                type: res.opened ? 'success' : 'info',
                            },
                        }));
                    })
                    .catch(() => undefined);
                closeMenu();
            } : undefined}
            onPrint={async (chartData, preferences) => {
                const { chartPrinter } = await import('../../services/chartPrinter');
                await chartPrinter.printChart(chartData, preferences);
                closeMenu();
            }}
            onPrintPreview={() => {
                console.log('Print preview');
            }}
            onPrintSetup={() => {
                console.log('Print setup');
            }}
            onLoginTrade={() => {
                if (typeof window !== 'undefined' && (window as Window & { __RTX_APP_ACTIVE__?: boolean }).__RTX_APP_ACTIVE__) {
                    window.dispatchEvent(new CustomEvent('rtx:openLoginDialog'));
                } else {
                    setTradeLoginRequested(false);
                    setIsLoginDialogOpen(true);
                }
                closeMenu();
            }}
            onLoginWebTrader={async () => {
                closeMenu();
                const result = await openWebTrader();
                window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
                    detail: result.status === 'opened'
                        ? { message: `Opened ${result.brokerName} Web Trader.`, type: 'success' }
                        : { message: result.message, type: 'error' },
                }));
            }}
            onExit={() => {
                closeMenu();
                const quit = (window as unknown as { rtx5DesktopQuit?: () => void }).rtx5DesktopQuit;
                if (typeof quit === 'function') {
                    quit();
                } else if (!isElectronDesktop) {
                    onLogout?.();
                }
            }}
            hasUnsavedChanges={hasUnsavedChanges}
        />
    );

    const applicationLauncherItems: ApplicationLauncherItem[] = [
        {
            id: 'trading-accounts',
            label: 'Trading accounts',
            icon: 'user',
            opensFileMenu: true,
        },
        {
            id: 'chart-settings',
            label: 'Chart settings',
            icon: 'settings',
            children: [
                { label: 'Chart controls', icon: <Icon name="candlestick" size="sm" />, children: menuItems.Charts },
                { label: 'Insert & drawing tools', icon: <Icon name="paintbrush" size="sm" />, children: menuItems.Insert },
            ],
        },
        {
            id: 'one-click-trading',
            label: 'One Click Trading',
            icon: 'cursor',
            checked: oneClickActive,
            action: () => {
                closeMenu();
                toggleOneClickTrading();
            },
        },
        {
            id: 'drawing-sidebar',
            label: drawingToolsVisibilityLabel,
            icon: 'paintbrush',
            action: toggleDrawingTools,
        },
        {
            id: 'theme',
            label: 'Theme',
            icon: 'palette',
            dividerBefore: true,
            children: [
                {
                    label: advancedViewEnabled ? 'Dark Theme' : 'Light Theme',
                    icon: <Icon name="eye" size="sm" />,
                    action: () => {
                        const nextLight = !advancedViewEnabled;
                        if (nextLight) {
                            useThemeAppearanceStore.getState().setLightPreset('default-light', true);
                        } else {
                            useThemeAppearanceStore.getState().setDarkPreset('default-dark', true);
                        }
                        onSetAdvancedViewEnabled?.(nextLight);
                        closeMenu();
                    },
                },
                {
                    label: 'Color Templates',
                    icon: <Icon name="palette" size="sm" />,
                    children: colorTemplateItems,
                },
                {
                    label: 'Appearance',
                    icon: <Icon name="settings" size="sm" />,
                    action: () => {
                        closeMenu();
                        setIsThemeSettingsOpen(true);
                    },
                },
            ],
        },
        {
            id: 'algo-trading',
            label: 'RTX5 Algo Trading',
            icon: 'code',
            dividerBefore: true,
            children: menuItems.Tools,
        },
        {
            id: 'terminal',
            label: 'RTX5 Terminal',
            icon: 'monitor',
            children: [
                { label: 'View & interface', icon: <Icon name="eye" size="sm" />, children: hamburgerViewItems },
                { label: 'Window layout', icon: <Icon name="layout" size="sm" />, children: menuItems.Window },
                { label: 'Help & resources', icon: <Icon name="help-circle" size="sm" />, children: menuItems.Help },
            ],
        },
        {
            id: 'economic-calendar',
            label: 'Economic Calendar',
            icon: 'calendar',
            dividerBefore: true,
            disabled: true,
            unavailableReason: unavailableDockSections.Calendar,
        },
        {
            id: 'language',
            label: 'Language',
            icon: 'globe',
            dividerBefore: true,
            children: languageList,
        },
        {
            id: 'shortcuts',
            label: 'Shortcuts',
            icon: 'help-circle',
            action: () => {
                openShortcutHelp();
                closeMenu();
            },
        },
        {
            id: 'contact',
            label: 'Contact us',
            icon: 'mail',
            dividerBefore: true,
            children: menuItems.Help,
        },
        {
            id: 'about',
            label: 'About program',
            icon: 'info',
            children: menuItems.Help,
        },
    ];

    useEffect(() => {
        if (!isMenuOpen || isElectronDesktop) return;
        const frame = window.requestAnimationFrame(() => {
            if (document.activeElement?.closest('[data-rtx-universal-search]')) return;
            menuPopupRef.current?.querySelector<HTMLButtonElement>('[data-root-menu-item="true"]')?.focus();
        });
        return () => window.cancelAnimationFrame(frame);
    }, [isElectronDesktop, isMenuOpen]);

    return (
        <>
            {React.cloneElement(fileMenu, { shortcutsOnly: true, profileShortcutsEnabled: !isFileDialogOpen })}
            {isElectronDesktop && (
                <div
                    ref={menuRef}
                    className="rtx-desktop-menu-bar flex h-full w-full min-w-0 items-center gap-px px-1 text-[13px] font-normal"
                    style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
                >
                    <div
                        role="menubar"
                        aria-label={tr("Desktop application menu")}
                        className="rtx-desktop-menu-items flex h-full shrink-0 items-center gap-px"
                        onKeyDown={(event) => {
                            const target = event.target as HTMLButtonElement;
                            if (target.dataset.desktopMenuButton !== 'true') return;

                            const currentIndex = desktopMenuButtonRefs.current.indexOf(target);
                            if (currentIndex < 0) return;

                            let nextIndex: number | null = null;
                            if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % DESKTOP_MENU_KEYS.length;
                            if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + DESKTOP_MENU_KEYS.length) % DESKTOP_MENU_KEYS.length;
                            if (event.key === 'Home') nextIndex = 0;
                            if (event.key === 'End') nextIndex = DESKTOP_MENU_KEYS.length - 1;

                            if (nextIndex !== null) {
                                event.preventDefault();
                                desktopMenuButtonRefs.current[nextIndex]?.focus();
                                if (isMenuOpen) setActiveMenu(DESKTOP_MENU_KEYS[nextIndex]);
                                return;
                            }

                            if (!['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) return;

                            event.preventDefault();
                            const menuKey = DESKTOP_MENU_KEYS[currentIndex];
                            setActiveMenu(menuKey);
                            setIsMenuOpen(true);
                            window.requestAnimationFrame(() => {
                                const menuItemsForKey = Array.from(
                                    target.parentElement
                                        ?.querySelector<HTMLDivElement>('[role="menu"]')
                                        ?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [],
                                );
                                const itemToFocus = event.key === 'ArrowUp'
                                    ? menuItemsForKey[menuItemsForKey.length - 1]
                                    : menuItemsForKey[0];
                                itemToFocus?.focus();
                            });
                        }}
                    >
                        {DESKTOP_MENU_KEYS.map((menuKey, index) => {
                            const isActive = isMenuOpen && activeMenu === menuKey;

                            return (
                                <div key={menuKey} className="relative flex h-full items-center">
                                    <button
                                        ref={(button) => {
                                            desktopMenuButtonRefs.current[index] = button;
                                        }}
                                        type="button"
                                        role="menuitem"
                                        data-desktop-menu-button="true"
                                        aria-haspopup="menu"
                                        aria-expanded={isActive}
                                        onFocus={(event) => {
                                            desktopMenuButtonRef.current = event.currentTarget;
                                        }}
                                        onMouseEnter={(event) => {
                                            if (!isMenuOpen) return;
                                            desktopMenuButtonRef.current = event.currentTarget;
                                            setActiveMenu(menuKey);
                                        }}
                                        onClick={(event) => {
                                            desktopMenuButtonRef.current = event.currentTarget;
                                            if (isActive) {
                                                closeMenu();
                                            } else {
                                                setActiveMenu(menuKey);
                                                setIsMenuOpen(true);
                                            }
                                        }}
                                        className={`rtx-application-menu-trigger flex h-[23px] items-center border border-transparent px-2.5 leading-none outline-none transition-colors ${isActive ? 'is-open' : ''}`}
                                    >
                                        {tr(menuKey)}
                                    </button>

                                    {isActive && (
                                        <div
                                            className={`absolute left-0 top-full z-[10000] mt-px ${menuKey === 'File' ? 'rtx-desktop-file-menu-container' : ''}`}
                                            role="menu"
                                            aria-label={tr("{{value0}} menu", { value0: tr(menuKey) })}
                                        >
                                            {menuKey === 'File' ? (
                                                fileMenu
                                            ) : (
                                                <div className="rtx-menu-surface min-w-[260px] py-1">
                                                    <MenuList items={desktopMenuItems[menuKey]} onClose={closeMenu} openPath={revealedSubmenuPath} />
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>

                </div>
            )}

            {!isElectronDesktop && <div
                ref={menuRef}
                data-placement={placement}
                className="rtx-menu-launcher flex h-[40px] shrink-0 items-center"
                style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
                onMouseEnter={() => {
                    cancelHoverClose();
                    if (!isMenuOpen) {
                        isClickPinnedRef.current = false;
                        hoverOpenedSubmenuRef.current = null;
                        setActiveMenu(null);
                        setIsMenuOpen(true);
                    }
                }}
                onMouseMove={cancelHoverClose}
                onMouseLeave={handleHoverLeave}
            >
                <button
                    ref={menuButtonRef}
                    type="button"
                    aria-label={tr("Open application menu")}
                    aria-haspopup="menu"
                    aria-expanded={isMenuOpen}
                    title={tr("Application menu")}
                    onClick={() => {
                        cancelHoverClose();
                        if (!isMenuOpen) {
                            isClickPinnedRef.current = true;
                            hoverOpenedSubmenuRef.current = null;
                            setActiveMenu(null);
                            setIsMenuOpen(true);
                            return;
                        }
                        if (!isClickPinnedRef.current) {
                            isClickPinnedRef.current = true;
                            return;
                        }
                        closeMenu();
                    }}
                    className={`rtx-application-menu-trigger flex h-[36px] w-[56px] items-center justify-center border border-transparent transition-colors outline-none ${isMenuOpen ? 'is-open' : ''}`}
                >
                    <MenuIcon size={23} strokeWidth={1.8} aria-hidden="true" />
                </button>
            </div>}

            {!isElectronDesktop && isMenuOpen && ReactDOM.createPortal(
                <div
                    ref={menuPopupRef}
                    data-placement={placement === 'rail' || menuPosition.inRail ? 'rail' : 'toolbar'}
                    className="rtx-application-menu fixed z-[9999] w-[256px] text-[14px] font-normal"
                    style={{ top: menuPosition.top, left: menuPosition.left }}
                    role="menu"
                    aria-label={tr("Application menu")}
                    onMouseEnter={cancelHoverClose}
                    onMouseMove={cancelHoverClose}
                    onMouseLeave={handleHoverLeave}
                    onKeyDown={(event) => {
                        const target = event.target as HTMLElement;
                        if (target.dataset.rootMenuItem !== 'true') return;
                        const rootItems = Array.from(menuPopupRef.current?.querySelectorAll<HTMLButtonElement>('[data-root-menu-item="true"]:not(:disabled)') ?? []);
                        const currentIndex = rootItems.indexOf(target as HTMLButtonElement);
                        if (currentIndex < 0) return;

                        let nextIndex: number | null = null;
                        if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % rootItems.length;
                        if (event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + rootItems.length) % rootItems.length;
                        if (event.key === 'Home') nextIndex = 0;
                        if (event.key === 'End') nextIndex = rootItems.length - 1;
                        if (nextIndex !== null) {
                            event.preventDefault();
                            rootItems[nextIndex]?.focus();
                            return;
                        }

                        if (event.key === 'ArrowRight') {
                            const key = target.dataset.menuKey;
                            if (!key || target.getAttribute('aria-haspopup') !== 'menu') return;
                            event.preventDefault();
                            setActiveMenu(key);
                            window.requestAnimationFrame(() => {
                                target.parentElement
                                    ?.querySelector<HTMLDivElement>('[role="menu"]')
                                    ?.querySelector<HTMLButtonElement>('button:not(:disabled)')
                                    ?.focus();
                            });
                        }
                        if (event.key === 'ArrowLeft' && activeMenu) {
                            event.preventDefault();
                            setActiveMenu(null);
                        }
                    }}
                >
                    <div className="rtx-application-menu__brand" data-testid="application-menu-brand">
                        <BrokerLogoImage
                            broker={
                                applicationMenuLogoUrl || applicationMenuBrokerId
                                    ? {
                                        broker_id: applicationMenuBrokerId,
                                        broker_name: applicationMenuBrokerName,
                                        logo_url: applicationMenuLogoUrl,
                                        server_url: activeBrand.serverUrl,
                                    }
                                    : null
                            }
                            alt={`${applicationMenuBrandTitle} Logo`}
                            className="rtx-application-menu__brand-logo"
                            appFallbackUrl={applicationMenuFallbackLogoSrc}
                        />
                        <span
                            dir="auto"
                            className="rtx-application-menu__brand-title min-w-0 flex-1 truncate"
                            title={applicationMenuBrandTitle}
                        >
                            {applicationMenuBrandTitle}
                        </span>
                    </div>
                    <div className="rtx-application-menu__items">
                        <ApplicationLauncherMenuList
                            items={applicationLauncherItems}
                            activeMenu={activeMenu}
                            fileMenu={fileMenu}
                            revealedSubmenuPath={revealedSubmenuPath}
                            onHoverItem={handleLauncherItemHover}
                            onClickItem={handleLauncherItemClick}
                            onSubmenuHover={cancelHoverClose}
                            onPinMenu={pinMenu}
                            onClose={closeMenu}
                        />
                    </div>
                </div>,
                document.body,
            )}

            {/* Options Dialog Modal */}
            <RetainedLazyFeature active={isOptionsOpen}>
            <OptionsDialog isOpen={isOptionsOpen} onClose={() => setIsOptionsOpen(false)} />
            </RetainedLazyFeature>

            <ThemeSettingsDialog
                isOpen={isThemeSettingsOpen}
                onClose={() => setIsThemeSettingsOpen(false)}
            />

            {/* Keep account login available when the desktop status bar is absent. */}
            <RetainedLazyFeature active={isLoginDialogOpen}>
            <LoginDialog
                reason={tradeLoginRequested ? 'trade' : undefined}
                isOpen={isLoginDialogOpen}
                onClose={() => setIsLoginDialogOpen(false)}
            />
            </RetainedLazyFeature>

            {/* Symbols Dialog */}
            <RetainedLazyFeature active={isSymbolsOpen}>
            <SymbolsDialog
                isOpen={isSymbolsOpen}
                onClose={() => setIsSymbolsOpen(false)}
                onShowSymbol={(symbol) => {
                    window.dispatchEvent(new CustomEvent('watchlist:addSymbol', { detail: { symbol } }));
                }}
                onOpenChart={(symbol) => {
                    window.dispatchEvent(new CustomEvent('openChart', { detail: { symbol } }));
                }}
            />
            </RetainedLazyFeature>

            <OneClickDisclaimerDialog ownerId={oneClickDisclaimerOwnerId} />
        </>
    );
};

const ApplicationLauncherMenuList = ({
    items,
    activeMenu,
    fileMenu,
    revealedSubmenuPath,
    onHoverItem,
    onClickItem,
    onSubmenuHover,
    onPinMenu,
    onClose,
}: {
    items: ApplicationLauncherItem[];
    activeMenu: string | null;
    fileMenu: React.ReactElement;
    revealedSubmenuPath?: string[];
    onHoverItem: (item: ApplicationLauncherItem, hasSubmenu: boolean) => void;
    onClickItem: (item: ApplicationLauncherItem, hasSubmenu: boolean) => void;
    onSubmenuHover: () => void;
    onPinMenu: () => void;
    onClose: () => void;
}) => (
    <>
        {items.map((item) => {
            const hasSubmenu = Boolean(item.opensFileMenu || item.children);

            return (
                <ApplicationRootMenuItem
                    key={item.id}
                    item={item}
                    hasSubmenu={hasSubmenu}
                    isActive={activeMenu === item.id}
                    fileMenu={fileMenu}
                    revealedSubmenuPath={revealedSubmenuPath}
                    onHover={() => onHoverItem(item, hasSubmenu)}
                    onClick={() => onClickItem(item, hasSubmenu)}
                    onSubmenuHover={onSubmenuHover}
                    onPinMenu={onPinMenu}
                    onClose={onClose}
                />
            );
        })}
    </>
);

const ApplicationRootMenuItem = ({
    item,
    hasSubmenu,
    isActive,
    fileMenu,
    revealedSubmenuPath,
    onHover,
    onClick,
    onSubmenuHover,
    onPinMenu,
    onClose,
}: {
    item: ApplicationLauncherItem;
    hasSubmenu: boolean;
    isActive: boolean;
    fileMenu: React.ReactElement;
    revealedSubmenuPath?: string[];
    onHover: () => void;
    onClick: () => void;
    onSubmenuHover: () => void;
    onPinMenu: () => void;
    onClose: () => void;
}) => {
    const tr = useUiTranslation();
    const rowRef = useRef<HTMLDivElement>(null);
    const submenuRef = useRef<HTMLDivElement>(null);
    const isSubmenuOpen = isActive && hasSubmenu;
    const submenuPlacement = useInlineSubmenuPlacement(isSubmenuOpen, rowRef, submenuRef, item.id);

    return (
        <>
            {item.dividerBefore && (
                <div className="rtx-application-menu__divider" role="separator" />
            )}
            <div
                ref={rowRef}
                className="relative px-1.5"
                onMouseEnter={onHover}
            >
                <button
                    type="button"
                    role="menuitem"
                    disabled={item.disabled}
                    aria-disabled={item.disabled || undefined}
                    aria-description={item.unavailableReason ? tr(item.unavailableReason) : undefined}
                    title={item.unavailableReason ? tr(item.unavailableReason) : undefined}
                    data-root-menu-item="true"
                    data-menu-key={item.id}
                    data-checked={item.checked !== undefined ? (item.checked ? 'true' : 'false') : undefined}
                    aria-haspopup={hasSubmenu ? 'menu' : undefined}
                    aria-expanded={hasSubmenu ? isActive : undefined}
                    onClick={onClick}
                    className={`rtx-application-menu__root-item ${item.disabled ? 'is-disabled cursor-not-allowed' : ''} ${isActive ? 'is-active' : ''}`}
                >
                    <span className="rtx-application-menu__root-icon" aria-hidden="true">
                        <Icon name={item.icon} size={18} />
                    </span>
                    <span dir="auto" className="min-w-0 flex-1 truncate">{item.translateLabel === false ? item.label : tr(item.label)}</span>
                    {item.unavailableReason ? (
                        <span className="rtx-menu-row__lock" aria-hidden="true">
                            <Icon name="lock" size="xs" />
                        </span>
                    ) : hasSubmenu ? (
                        <Icon name="chevron-right" size="xs" className="rtx-application-menu__chevron" />
                    ) : item.checked ? (
                        <Icon name="check-circle" size="xs" className="rtx-menu-row__check" />
                    ) : null}
                </button>

                {isSubmenuOpen && (
                    <div
                        ref={submenuRef}
                        data-submenu-side={submenuPlacement.alignLeft ? 'left' : 'right'}
                        className={`absolute z-[10000] w-max ${submenuPlacement.alignLeft ? 'right-full pr-[2px]' : 'left-full pl-[2px]'}`}
                        style={{ top: submenuPlacement.topOffset }}
                        role="menu"
                        aria-label={tr("{{value0}} menu", { value0: item.label })}
                        onMouseEnter={onSubmenuHover}
                        onMouseMove={onSubmenuHover}
                    >
                        {item.opensFileMenu ? (
                            fileMenu
                        ) : (
                            <div className={`rtx-menu-surface min-w-[260px] w-max py-1 ${item.id === 'language' ? 'max-h-[min(400px,calc(100vh-16px))] overflow-y-auto no-scrollbar' : ''}`}>
                                <MenuList items={item.children || []} onClose={onClose} onPinMenu={onPinMenu} openPath={revealedSubmenuPath} />
                            </div>
                        )}
                    </div>
                )}
            </div>
        </>
    );
};

const MenuList = ({
    items,
    onClose,
    onPinMenu,
    openPath,
}: {
    items: MenuItem[];
    onClose?: () => void;
    onPinMenu?: () => void;
    openPath?: string[];
}) => {
    const [openIndex, setOpenIndex] = useState<number | null>(null);
    const hoverOpenedIndexRef = useRef<number | null>(null);
    const pathTarget = openPath?.[0]?.trim().toLowerCase() || '';
    const hasOpenPath = openPath !== undefined;

    useEffect(() => {
        if (!pathTarget) {
            if (hasOpenPath) {
                hoverOpenedIndexRef.current = null;
                // eslint-disable-next-line react-hooks/set-state-in-effect -- synchronizes openIndex with programmatic openPath search reveal target while preserving user hover/click state
                setOpenIndex(null);
            }
            return;
        }
        const foundIndex = items.findIndex((candidate) => !candidate.divider && candidate.label.trim().toLowerCase() === pathTarget);
        hoverOpenedIndexRef.current = null;
        if (foundIndex >= 0 && items[foundIndex]?.children) {
            setOpenIndex(foundIndex);
        } else {
            setOpenIndex(null);
        }
        // Only synchronize openIndex when pathTarget changes, not when parent re-renders with a new items array reference.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [hasOpenPath, pathTarget]);

    return (
        <>
            {items.map((item, index) => (
                <MenuItem
                    key={index}
                    item={item}
                    isSubmenuOpen={openIndex === index}
                    onClickSubmenu={() => {
                        onPinMenu?.();
                        if (openIndex === index && hoverOpenedIndexRef.current !== index) {
                            setOpenIndex(null);
                        } else {
                            hoverOpenedIndexRef.current = null;
                            setOpenIndex(index);
                        }
                    }}
                    onHoverActivate={() => {
                        if (item.disabled) return;
                        if (item.children) {
                            if (openIndex !== index) hoverOpenedIndexRef.current = index;
                            setOpenIndex(index);
                        } else {
                            hoverOpenedIndexRef.current = null;
                            setOpenIndex(null);
                        }
                    }}
                    onClose={onClose}
                    onPinMenu={onPinMenu}
                    openPath={openIndex === index && openPath?.length ? openPath.slice(1) : undefined}
                />
            ))}
        </>
    );
};

const MenuItem = ({
    item,
    isSubmenuOpen,
    onClickSubmenu,
    onHoverActivate,
    onClose,
    onPinMenu,
    openPath,
}: {
    item: MenuItem;
    isSubmenuOpen: boolean;
    onClickSubmenu: () => void;
    onHoverActivate?: () => void;
    onClose?: () => void;
    onPinMenu?: () => void;
    openPath?: string[];
}) => {
    const tr = useUiTranslation();
    const submenuRef = useRef<HTMLDivElement>(null);
    const anchorRef = useRef<HTMLDivElement>(null);
    const desktop = typeof window !== 'undefined' && Boolean(window.electron?.window);
    const [position, setPosition] = useState({ left: 0, top: 0 });
    const inlinePlacement = useInlineSubmenuPlacement(!desktop && isSubmenuOpen, anchorRef, submenuRef, item.label);
    useLayoutEffect(() => {
        if (!desktop || !isSubmenuOpen) return;
        const place = () => {
            const anchor = anchorRef.current?.getBoundingClientRect();
            const submenu = submenuRef.current?.getBoundingClientRect();
            if (!anchor || !submenu) return;
            const left = anchor.right + submenu.width <= window.innerWidth - 8
                ? anchor.right - 2 : Math.max(8, anchor.left - submenu.width + 2);
            setPosition({ left, top: Math.max(8, Math.min(anchor.top, window.innerHeight - submenu.height - 8)) });
        };
        place();
        window.addEventListener('resize', place);
        window.addEventListener('scroll', place, true);
        return () => {
            window.removeEventListener('resize', place);
            window.removeEventListener('scroll', place, true);
        };
    }, [desktop, isSubmenuOpen, item.label]);

    const submenu = item.children && isSubmenuOpen ? (
        <div ref={submenuRef} role="menu" aria-label={tr("{{value0}} menu", { value0: item.label })}
            data-rtx-desktop-submenu={desktop ? 'true' : undefined}
            data-submenu-side={!desktop ? (inlinePlacement.alignLeft ? 'left' : 'right') : undefined}
            className={`rtx-menu-surface min-w-[240px] w-max py-1 ${
                desktop
                    ? 'fixed z-[10010]'
                    : `absolute z-[101] ${inlinePlacement.alignLeft ? 'right-full mr-[-1px]' : 'left-full ml-[-1px]'}`
            } ${item.scrollableChildren ? 'max-h-[min(400px,calc(100vh-16px))] overflow-y-auto no-scrollbar' : ''}`}
            style={desktop
                ? { ...position, maxHeight: Math.min(400, window.innerHeight - 16), maxWidth: 'calc(100vw - 16px)', overflowY: 'auto' }
                : { top: inlinePlacement.topOffset }}>
            <MenuList items={item.children} onClose={onClose} onPinMenu={onPinMenu} openPath={openPath} />
        </div>
    ) : null;


    if (item.divider) {
        return <div className="rtx-menu-divider" role="separator" />;
    }

    return (
        <div
            ref={anchorRef}
            className="relative px-1"
            onMouseEnter={() => {
                onHoverActivate?.();
            }}
        >
            <button
                type="button"
                disabled={item.disabled}
                aria-disabled={item.disabled || undefined}
                aria-label={item.translateLabel === false ? item.label : tr(item.label)}
                data-menu-item-label={item.label}
                aria-description={tr(item.unavailableReason)}
                title={tr(item.unavailableReason)}
                role={item.checkRole === 'radio' ? 'menuitemradio' : item.checkRole === 'checkbox' ? 'menuitemcheckbox' : 'menuitem'}
                aria-checked={item.checkRole ? Boolean(item.checked) : undefined}
                aria-haspopup={item.children ? 'menu' : undefined}
                aria-expanded={item.children ? isSubmenuOpen : undefined}
                onClick={() => {
                    if (item.disabled) return;
                    if (item.children) {
                        onClickSubmenu();
                        return;
                    }
                    if (item.action) {
                        item.action();
                        onClose?.();
                    }
                }}
                className={`rtx-menu-row group ${item.disabled ? 'is-disabled cursor-not-allowed' : 'cursor-default'} ${isSubmenuOpen ? 'is-open' : ''}`}
            >
                {/* Icon Area */}
                <div className="rtx-menu-row__icon">
                    {item.icon}
                </div>

                {/* Label */}
                <span dir="auto" className="flex-1 whitespace-nowrap font-segoe">{item.translateLabel === false ? item.label : tr(item.label)}</span>

                {/* Shortcut or Submenu Arrow */}
                {item.unavailableReason ? (
                    <span className="rtx-menu-row__lock" aria-hidden="true">
                        <Icon name="lock" size="xs" />
                    </span>
                ) : item.children ? (
                    <Icon name="chevron-right" size="xs" className="rtx-menu-row__chevron" />
                ) : (
                    <span className="flex items-center gap-2">
                        {item.shortcut && <span className="rtx-menu-row__shortcut pl-4">{item.shortcut}</span>}
                        {item.checkRole && (
                            item.checked
                                ? <Icon name="check-circle" size="xs" className="rtx-menu-row__check" />
                                : <span className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                    </span>
                )}
            </button>

            {/* Portals escape the desktop root menu's scrolling/clipping boundary. */}
            {desktop && submenu ? ReactDOM.createPortal(submenu, document.body) : submenu}
        </div>
    );
};
