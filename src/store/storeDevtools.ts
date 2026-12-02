import type { DevtoolsOptions } from 'zustand/middleware';

/**
 * Returns Zustand `devtools` middleware options gated to Vite dev builds so
 * Redux DevTools serialization overhead is disabled in production builds
 * (including custom build modes such as `--mode desktop`).
 */
export function storeDevtoolsOptions(
  nameOrOptions: string | Omit<DevtoolsOptions, 'enabled'>
): DevtoolsOptions {
  const baseOptions = typeof nameOrOptions === 'string'
    ? { name: nameOrOptions }
    : nameOrOptions;

  return {
    ...baseOptions,
    enabled: import.meta.env.DEV,
  };
}
