export type BrokerRuntimeConfiguration = {
  source: string
  pinned: boolean
  valid: boolean
  apiHost: string
  apiHostExt: string
  wsHost: string
  brokerId: string
  feedBrokerId: string
  defaultMt5Server: string
  lookupAlias: string
  lookupOnlyHandles: string[]
  aliases?: string[]
  /** Global legacy lookup handles; owner-scoped only for the default route broker. */
  legacyLookupAliases?: string[]
  defaultRouteId?: string
  fallbackDirectoryHandle?: string
  discoveryBaseUrl: string
  explicitBrokerName: string
  brokerName: string
  brokerLogoUrl: string
  brokerLoginHeroUrl: string
  brokerLoginHeroMobileUrl: string
  brokerTermsUrl: string
  extraDiscoveryUrls: string[]
  desktopReleaseApiUrl: string
  defaultChartSymbol: string
  publicCandleBridge: boolean
  publicMarketApi: string
  allowedOrigins: string[]
  errors: string[]
}

/** Pick a complete source; deployment objects outrank compiled objects across legacy globals. */
export function selectBrokerRuntimeConfig(candidates: unknown[]): Record<string, unknown> | undefined {
  const objects = candidates.filter((value): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value)))
  const deployments = objects.filter(value => value.CONFIG_SOURCE === 'deployment')
  const selected = deployments[0] || objects.find(value => value.CONFIG_SOURCE !== 'build') || objects[0]
  if (!selected) return undefined
  const identity = (value: Record<string, unknown>): string => {
    const read = (keys: string[]) => {
      for (const key of keys) if (value[key] !== undefined && value[key] !== null) return String(value[key]).trim()
      return ''
    }
    const origin = (url: string) => { try { return new URL(url).origin } catch { return url } }
    const api = read(['API_HOST', 'API_URL', 'BACKEND_URL', 'RTX5_API_URL', 'API_V2_URL', 'FIX_API_URL', 'VITE_API_HOST', 'VITE_API_URL', 'VITE_BACKEND_URL', 'VITE_RTX5_API_URL', 'VITE_API_V2_URL', 'VITE_FIX_API_URL'])
    const brokerId = read(['BROKER_ID', 'VITE_BROKER_ID', 'brokerId', 'broker_id'])
    return JSON.stringify([
      read(['BACKEND_TARGET', 'BACKEND_MODE', 'VITE_BACKEND_TARGET', 'VITE_BACKEND_MODE']).toLowerCase() || 'web',
      brokerId,
      origin(api),
      origin(read(['API_HOST_EXT', 'API_URL_EXT', 'BACKEND_URL_EXT', 'VITE_API_HOST_EXT', 'VITE_API_URL_EXT', 'VITE_BACKEND_URL_EXT']) || api),
      origin(read(['WS_HOST', 'WS_URL', 'RTX5_WS_URL', 'MARKET_WS_URL', 'FIX_WS_URL', 'VITE_WS_HOST', 'VITE_WS_URL', 'VITE_RTX5_WS_URL', 'VITE_MARKET_WS_URL', 'VITE_FIX_WS_URL'])),
      read(['DEFAULT_MT5_SERVER', 'VITE_DEFAULT_MT5_SERVER', 'defaultMt5Server']),
      read(['FEED_BROKER_ID', 'VITE_FEED_BROKER_ID']) || brokerId,
      origin(read(['DISCOVERY_BASE_URL', 'BROKER_DISCOVERY_URL', 'SHARED_DISCOVERY_BASE_URL', 'VITE_DISCOVERY_BASE_URL', 'VITE_BROKER_DISCOVERY_URL', 'VITE_SHARED_DISCOVERY_BASE_URL'])),
      origin(read(['BROKER_DISCOVERY_URL', 'VITE_BROKER_DISCOVERY_URL'])),
      read(['DESKTOP_RELEASE_API_URL', 'VITE_DESKTOP_RELEASE_API_URL']),
      read(['DEFAULT_CHART_SYMBOL', 'VITE_DEFAULT_CHART_SYMBOL']).toUpperCase(),
      read(['BROKER_ALLOWED_ORIGINS', 'VITE_BROKER_ALLOWED_ORIGINS']).split(/[\s,]+/).filter(Boolean).map(origin).sort(),
      read(['PUBLIC_MARKET_API', 'VITE_PUBLIC_MARKET_API']) || 'gateway-v2',
      read(['BROKER_LOGIN_HERO_URL', 'VITE_BROKER_LOGIN_HERO_URL']),
      read(['BROKER_LOGIN_HERO_MOBILE_URL', 'VITE_BROKER_LOGIN_HERO_MOBILE_URL']),
      read(['BROKER_TERMS_URL', 'VITE_BROKER_TERMS_URL']),
      /^(true|1|yes|on)$/i.test(read(['PUBLIC_CANDLE_BRIDGE', 'VITE_PUBLIC_CANDLE_BRIDGE'])),
      /^(true|1|yes|on)$/i.test(read(['USE_MOCK_DISCOVERY', 'VITE_USE_MOCK_DISCOVERY'])),
      Array.isArray(value.CONFIG_ERRORS) ? value.CONFIG_ERRORS : [],
    ])
  }
  if (deployments.some(value => identity(value) !== identity(selected))) {
    return { ...selected, CONFIG_ERRORS: [...(Array.isArray(selected.CONFIG_ERRORS) ? selected.CONFIG_ERRORS : []), 'Conflicting deployment runtime configuration sources.'] }
  }
  return selected
}

/** Pure and self-contained so the same validator runs before HTML warmups and in SDKs. */
export function validateBrokerRuntimeConfig(
  config: Record<string, unknown> | undefined,
  options: { allowLocal?: boolean; desktop?: boolean } = {},
): BrokerRuntimeConfiguration {
  const read = (...keys: string[]): string => {
    for (const key of keys) {
      const value = config?.[key]
      // A present empty primary key clears lower-priority aliases; it never revives a compiled broker.
      if (value !== undefined && value !== null) return String(value).trim()
    }
    return ''
  }
  const errors: string[] = []
  const source = read('CONFIG_SOURCE') || 'runtime'
  const target = read('BACKEND_TARGET', 'BACKEND_MODE', 'VITE_BACKEND_TARGET', 'VITE_BACKEND_MODE') || 'web'
  if (!/^(web|browser|public|desktop|electron|direct)$/i.test(target)) errors.push('BACKEND_TARGET is not a supported transport mode.')
  if (source === 'deployment' && !/^(web|browser|public)$/i.test(target)) errors.push('Web container deployments must use BACKEND_TARGET=web.')
  const brokerId = read('BROKER_ID', 'VITE_BROKER_ID', 'brokerId', 'broker_id')
  // eslint-disable-next-line no-control-regex -- Intentional ASCII control-char (0x00-0x1F, 0x7F) guard for BROKER_ID; \p{Cc} would also match 0x80-0x9F.
  if (/[\u0000-\u001f\u007f]/.test(brokerId)) errors.push('BROKER_ID must not contain control characters.')
  const defaultMt5Server = read('DEFAULT_MT5_SERVER', 'VITE_DEFAULT_MT5_SERVER', 'defaultMt5Server')
  const apiValue = read('API_HOST', 'API_URL', 'BACKEND_URL', 'RTX5_API_URL', 'API_V2_URL', 'FIX_API_URL', 'VITE_API_HOST', 'VITE_API_URL', 'VITE_BACKEND_URL', 'VITE_RTX5_API_URL', 'VITE_API_V2_URL', 'VITE_FIX_API_URL')
  const extValue = read('API_HOST_EXT', 'API_URL_EXT', 'BACKEND_URL_EXT', 'VITE_API_HOST_EXT', 'VITE_API_URL_EXT', 'VITE_BACKEND_URL_EXT') || apiValue
  const wsValue = read('WS_HOST', 'WS_URL', 'RTX5_WS_URL', 'MARKET_WS_URL', 'FIX_WS_URL', 'VITE_WS_HOST', 'VITE_WS_URL', 'VITE_RTX5_WS_URL', 'VITE_MARKET_WS_URL', 'VITE_FIX_WS_URL')
  const discoveryValue = read('DISCOVERY_BASE_URL', 'BROKER_DISCOVERY_URL', 'SHARED_DISCOVERY_BASE_URL', 'VITE_DISCOVERY_BASE_URL', 'VITE_BROKER_DISCOVERY_URL', 'VITE_SHARED_DISCOVERY_BASE_URL')
  const explicitDiscovery = read('BROKER_DISCOVERY_URL', 'VITE_BROKER_DISCOVERY_URL')
  const parseOrigin = (value: string, label: string, ws = false): string => {
    if (!value) return ''
    try {
      // Schemes are explicit: never repair malformed deployment values into a new destination.
      const url = new URL(value)
      const protocol = ws ? 'wss:' : 'https:'
      const local = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(url.hostname) || url.hostname.endsWith('.localhost')
      const allowedLocalProtocol = Boolean(options.allowLocal) && local && url.protocol === (ws ? 'ws:' : 'http:')
      if (url.protocol !== protocol && !allowedLocalProtocol) throw new Error(`must use ${protocol.slice(0, -1).toUpperCase()}`)
      if (local && !options.allowLocal) throw new Error('loopback is permitted only in explicit development or desktop mode')
      if (url.username || url.password || url.search || url.hash) throw new Error('must not contain credentials, query strings, or fragments')
      if (url.pathname !== '/' && !(ws && /^\/ws\/(v2|feed)\/?$/.test(url.pathname))) throw new Error('must be an origin without an API path')
      return url.origin
    } catch (error) {
      errors.push(`${label}: ${error instanceof Error ? error.message : 'invalid URL'}`)
      return ''
    }
  }
  if (!config) errors.push('Runtime broker configuration is missing. Configure this deployment before using the terminal.')
  const apiHost = parseOrigin(apiValue, 'API_HOST')
  const apiHostExt = parseOrigin(extValue, 'API_HOST_EXT')
  const wsHost = parseOrigin(wsValue, 'WS_HOST', true)
  const discoveryBaseUrl = parseOrigin(discoveryValue, 'DISCOVERY_BASE_URL')
  if (explicitDiscovery && discoveryValue && explicitDiscovery.replace(/\/+$/, '') !== discoveryValue.replace(/\/+$/, '')) errors.push('DISCOVERY_BASE_URL and BROKER_DISCOVERY_URL must identify the same catalog.')
  for (const [label, value] of [['API_HOST', apiValue], ['WS_HOST', wsValue], ['BROKER_ID', brokerId], ['DEFAULT_MT5_SERVER', defaultMt5Server]]) {
    if (!value) errors.push(`${label} is required for this broker deployment.`)
  }
  const allowedOrigins = [apiHost].filter(Boolean)
  const extraOrigins = read('BROKER_ALLOWED_ORIGINS', 'VITE_BROKER_ALLOWED_ORIGINS').split(/[\s,]+/).filter(Boolean)
  for (const value of extraOrigins) {
    const origin = parseOrigin(value, 'BROKER_ALLOWED_ORIGINS')
    if (origin && !allowedOrigins.includes(origin)) allowedOrigins.push(origin)
  }
  if (apiHostExt && !allowedOrigins.includes(apiHostExt)) errors.push('API_HOST_EXT must belong to API_HOST or explicit BROKER_ALLOWED_ORIGINS.')
  const wsHttpOrigin = wsHost.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:')
  if (wsHost && !allowedOrigins.includes(wsHttpOrigin)) errors.push('WS_HOST must belong to API_HOST or explicit BROKER_ALLOWED_ORIGINS.')
  if (Array.isArray(config?.CONFIG_ERRORS)) {
    for (const value of config.CONFIG_ERRORS) if (typeof value === 'string' && value && !errors.includes(value)) errors.push(value)
  }
  if (/^(true|1|yes|on)$/i.test(read('USE_MOCK_DISCOVERY', 'VITE_USE_MOCK_DISCOVERY')) && source === 'deployment') errors.push('Mock discovery is unavailable in production deployments.')
  const brokerLogoUrl = read('BROKER_LOGO_URL', 'VITE_BROKER_LOGO_URL')
  const brokerLoginHeroUrl = read('BROKER_LOGIN_HERO_URL', 'VITE_BROKER_LOGIN_HERO_URL')
  const brokerLoginHeroMobileUrl = read('BROKER_LOGIN_HERO_MOBILE_URL', 'VITE_BROKER_LOGIN_HERO_MOBILE_URL')
  const brokerTermsUrl = read('BROKER_TERMS_URL', 'VITE_BROKER_TERMS_URL')
  // Optional tenant download source. Absence hides the download UI; a present
  // value must be an explicit endpoint (paths/queries allowed for versioned
  // release APIs) and never credentials-bearing.
  const parseOptionalEndpoint = (value: string, label: string): string => {
    if (!value) return ''
    try {
      const url = new URL(value)
      const host = url.hostname.replace(/^\[|\]$/g, '')
      const local = /^(localhost|127\.0\.0\.1|::1)$/i.test(host) || url.hostname.endsWith('.localhost')
      const allowedLocalProtocol = (options.allowLocal || options.desktop) && local && url.protocol === 'http:'
      if (url.protocol !== 'https:' && !allowedLocalProtocol) {
        errors.push(`${label} must be a public HTTPS URL without credentials.`)
        return ''
      }
      if (url.username || url.password) {
        errors.push(`${label} must be a public HTTPS URL without credentials.`)
        return ''
      }
      return value
    } catch {
      errors.push(`${label} is not a valid URL.`)
      return ''
    }
  }
  const desktopReleaseApiUrl = parseOptionalEndpoint(
    read('DESKTOP_RELEASE_API_URL', 'VITE_DESKTOP_RELEASE_API_URL'), 'DESKTOP_RELEASE_API_URL')
  // Optional tenant chart default. Absence falls back to the first authorized
  // symbol; a present value must be a plain symbol string, never a URL/host.
  const defaultChartSymbol = read('DEFAULT_CHART_SYMBOL', 'VITE_DEFAULT_CHART_SYMBOL').toUpperCase()
  if (defaultChartSymbol && !/^[A-Z0-9._-]{1,20}$/.test(defaultChartSymbol)) {
    errors.push('DEFAULT_CHART_SYMBOL must be a plain symbol string (A-Z, 0-9, ., _, -).')
  }
  const publicMarketApi = read('PUBLIC_MARKET_API', 'VITE_PUBLIC_MARKET_API') || 'gateway-v2'
  if (!['gateway-v2', 'mt5-bridge-v1'].includes(publicMarketApi)) errors.push('PUBLIC_MARKET_API must be gateway-v2 or mt5-bridge-v1.')
  for (const [label, value] of [
    ['BROKER_LOGO_URL', brokerLogoUrl], ['BROKER_LOGIN_HERO_URL', brokerLoginHeroUrl],
    ['BROKER_LOGIN_HERO_MOBILE_URL', brokerLoginHeroMobileUrl], ['BROKER_TERMS_URL', brokerTermsUrl],
  ]) {
    if (!value) continue
    try {
      const asset = new URL(value)
      if (asset.protocol !== 'https:' || asset.username || asset.password) errors.push(`${label} must be a public HTTPS URL without credentials.`)
    } catch { errors.push(`${label} is not a valid HTTPS URL.`) }
  }
  const explicitBrokerName = read('BROKER_NAME', 'VITE_BROKER_NAME')
  // Handle lists arrive as arrays (runtime payload) or comma/semicolon lists (env text).
  const readHandleList = (...keys: string[]): string[] => keys.flatMap(key => {
    const value = config?.[key]
    const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,;]/) : []
    return items.filter((item): item is string => typeof item === 'string').map(item => item.trim()).filter(Boolean)
  })
  const lookupOnlyHandles = [config?.lookupOnlyHandles, config?.lookup_only_handles, config?.BROKER_LOOKUP_ONLY_HANDLES]
    .flatMap(value => Array.isArray(value) ? value.filter((handle): handle is string => typeof handle === 'string') : [])
  return {
    source, pinned: !options.desktop, valid: errors.length === 0,
    apiHost, apiHostExt, wsHost, brokerId,
    feedBrokerId: read('FEED_BROKER_ID', 'VITE_FEED_BROKER_ID') || brokerId,
    defaultMt5Server, discoveryBaseUrl,
    lookupAlias: read('BROKER_LOOKUP_ALIAS'),
    aliases: [
      ...(Array.isArray(config?.aliases) ? config.aliases.filter((handle): handle is string => typeof handle === 'string') : []),
      ...readHandleList('BROKER_LEGACY_ALIASES'),
      read('feed_broker_id'), read('feedBrokerId'), read('lookup_alias'), read('lookupAlias'),
    ].filter(Boolean),
    lookupOnlyHandles: lookupOnlyHandles.filter(Boolean),
    legacyLookupAliases: readHandleList('legacyLookupAliases', 'legacy_lookup_aliases', 'BROKER_LEGACY_LOOKUP_ALIASES'),
    defaultRouteId: read('BROKER_DEFAULT_ROUTE_ID', 'defaultRouteId', 'default_route_id'),
    fallbackDirectoryHandle: read('BROKER_FALLBACK_DIRECTORY_HANDLE', 'fallbackDirectoryHandle', 'fallback_directory_handle'),
    explicitBrokerName,
    brokerName: explicitBrokerName || defaultMt5Server || brokerId,
    brokerLogoUrl, brokerLoginHeroUrl, brokerLoginHeroMobileUrl, brokerTermsUrl,
    extraDiscoveryUrls: options.desktop ? read('EXTRA_BROKER_DISCOVERY_URLS', 'VITE_EXTRA_BROKER_DISCOVERY_URLS').split(/[\s,]+/).filter(Boolean) : [],
    desktopReleaseApiUrl,
    defaultChartSymbol: /^[A-Z0-9._-]{1,20}$/.test(defaultChartSymbol) ? defaultChartSymbol : '',
    publicCandleBridge: /^(true|1|yes|on)$/i.test(read('PUBLIC_CANDLE_BRIDGE', 'VITE_PUBLIC_CANDLE_BRIDGE')),
    publicMarketApi,
    allowedOrigins, errors,
  }
}
