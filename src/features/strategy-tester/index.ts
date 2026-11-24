export * from './types';
export { StrategyTesterPanel, type StrategyTesterPanelProps } from './components/StrategyTesterPanel';
export { TesterSettingsTab, type TesterSettingsTabProps } from './components/TesterSettingsTab';
export { TesterInputsTab, type TesterInputsTabProps } from './components/TesterInputsTab';
export { TesterOverviewTab } from './components/TesterOverviewTab';
export { TesterEquityChart } from './components/TesterEquityChart';
export { TesterTradesTable, TESTER_ROW_HEIGHT } from './components/TesterTradesTable';
export { TesterJournalTab } from './components/TesterJournalTab';
export {
  parseSetFile,
  serializeSetFile,
  applySetToInputs,
  coerceInputValue,
  createDefaultInputEntry,
  decodeCborValue,
  parseRx5Manifest,
  type ParsedSetEntry,
  type ParsedSetFile,
  type ApplySetResult,
} from './services/setFileCodec';
export {
  escapeCsvCell,
  exportReportToCsv,
  exportReportToHtml,
  exportReportToJson,
  formatTesterDateTime,
  type TesterJsonExportPayload,
} from './services/reportExporter';
export {
  DEFAULT_DESKTOP_CACHE_URL,
  isLoopbackCacheOrigin,
  normalizeDesktopCacheBaseUrl,
  isDesktopCacheBridgeAvailable,
  fetchDesktopCacheStats,
  updateDesktopCacheLimitGb,
  checkDesktopCacheHas,
  readDesktopCacheChunk,
  putDesktopCacheChunk,
} from './services/desktopCacheBridge';
