import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface FavoriteToolbarPosition {
  x: number;
  y: number;
}

export const DEFAULT_FAVORITE_DRAWING_TOOLS: readonly string[] = [
  'measure:long_position',
  'measure:short_position',
  'trendline:trendline',
  'hline:horizontal_line',
  'shapes:rectangle',
];

export interface FavoriteDrawingToolsState {
  /** Insertion-ordered list of stable favorite tool keys. */
  favorites: string[];
  /** Tracks whether the user has explicitly modified favorites from the initial defaults. */
  hasCustomized: boolean;
  /** Whether the floating horizontal favorites bar is shown when `favorites.length > 0`. */
  toolbarVisible: boolean;
  /** Optional user-dragged position relative to the chart workspace container. */
  position: FavoriteToolbarPosition | null;
  toggleFavorite: (toolKey: string) => void;
  addFavorite: (toolKey: string) => void;
  removeFavorite: (toolKey: string) => void;
  setToolbarVisible: (visible: boolean) => void;
  toggleToolbarVisible: () => void;
  setPosition: (position: FavoriteToolbarPosition | null) => void;
  resetDefaults: () => void;
  clearFavorites: () => void;
}

export const FAVORITE_DRAWING_TOOLS_STORAGE_KEY = 'rtx-favorite-drawing-tools';

export const useFavoriteDrawingToolsStore = create<FavoriteDrawingToolsState>()(
  persist(
    (set) => ({
      favorites: [...DEFAULT_FAVORITE_DRAWING_TOOLS],
      hasCustomized: false,
      toolbarVisible: false,
      position: null,
      toggleFavorite: (toolKey) => {
        if (!toolKey) return;
        set((state) => {
          const existingIndex = state.favorites.indexOf(toolKey);
          if (existingIndex >= 0) {
            const next = state.favorites.filter((key) => key !== toolKey);
            return { favorites: next, hasCustomized: true };
          }
          const wasEmpty = state.favorites.length === 0;
          return {
            favorites: [...state.favorites, toolKey],
            hasCustomized: true,
            // Adding the first favorite automatically reveals the horizontal toolbar.
            ...(wasEmpty ? { toolbarVisible: true } : {}),
          };
        });
      },
      addFavorite: (toolKey) => {
        if (!toolKey) return;
        set((state) => {
          if (state.favorites.includes(toolKey)) return state;
          const wasEmpty = state.favorites.length === 0;
          return {
            favorites: [...state.favorites, toolKey],
            hasCustomized: true,
            ...(wasEmpty ? { toolbarVisible: true } : {}),
          };
        });
      },
      removeFavorite: (toolKey) => {
        if (!toolKey) return;
        set((state) => {
          if (!state.favorites.includes(toolKey)) return state;
          return {
            favorites: state.favorites.filter((key) => key !== toolKey),
            hasCustomized: true,
          };
        });
      },
      setToolbarVisible: (toolbarVisible) => set({ toolbarVisible }),
      toggleToolbarVisible: () => set((state) => ({ toolbarVisible: !state.toolbarVisible })),
      setPosition: (position) => set({ position }),
      resetDefaults: () => set({
        favorites: [...DEFAULT_FAVORITE_DRAWING_TOOLS],
        hasCustomized: false,
        toolbarVisible: true,
        position: null,
      }),
      clearFavorites: () => set({ favorites: [], hasCustomized: true }),
    }),
    {
      name: FAVORITE_DRAWING_TOOLS_STORAGE_KEY,
      version: 4,
      migrate: (persistedState: unknown, version: number) => {
        const raw = (persistedState && typeof persistedState === 'object')
          ? (persistedState as Partial<FavoriteDrawingToolsState>)
          : {};
        if (version < 3) {
          return {
            favorites: [...DEFAULT_FAVORITE_DRAWING_TOOLS],
            hasCustomized: false,
            toolbarVisible: false,
            position: raw.position ?? null,
          };
        }
        const hasCustomized = Boolean(raw.hasCustomized);
        const favorites = hasCustomized && Array.isArray(raw.favorites)
          ? raw.favorites
          : [...DEFAULT_FAVORITE_DRAWING_TOOLS];
        if (version < 4) {
          return {
            favorites,
            hasCustomized,
            toolbarVisible: false,
            position: raw.position ?? null,
          };
        }
        return {
          favorites,
          hasCustomized,
          toolbarVisible: raw.toolbarVisible ?? false,
          position: raw.position ?? null,
        };
      },
      partialize: (state) => ({
        favorites: state.favorites,
        hasCustomized: state.hasCustomized,
        toolbarVisible: state.toolbarVisible,
        position: state.position,
      }),
    },
  ),
);
