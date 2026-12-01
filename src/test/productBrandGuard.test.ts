import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

// Broker names, logos and links come from broker configuration or discovery.

const root = process.cwd();

const SOURCE_ROOTS = ['src', 'public', 'desktop-clients', 'web-terminal-server', 'pkg', 'scripts/ota-packager'];
const OMITTED_DIRS = new Set(['dist', 'node_modules', '__tests__', '__fixtures__']);
const ROUTING_SOURCE_EXTENSION = /\.(?:[cm]?js|jsx|go)$/;
const SOURCE_EXTENSION = /\.(?:[cm]?[jt]s|[jt]sx|go|c|m|html|css|svg)$/;
const TEST_FILE = /(?:_test\.go|\.(?:test|spec)\.[cm]?[jt]sx?)$/;

const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const full = join(dir, entry.name);
  if (entry.isDirectory() && !OMITTED_DIRS.has(entry.name)) return walk(full);
  return entry.isFile() ? [relative(root, full).split(sep).join('/')] : [];
});

const USER_VISIBLE_SOURCES = ['index.html', ...SOURCE_ROOTS.flatMap(dir => walk(resolve(root, dir)))]
  .filter(file => !TEST_FILE.test(file) && !file.startsWith('src/test/'))
  .filter(file => SOURCE_EXTENSION.test(file) || /^(?:src\/locales|public)\/.*\.json$/.test(file));

// Known broker names and broker account numbers that must never be hardcoded (case-insensitive, word-bounded).
const FORBIDDEN_BROKER_TEXT: RegExp[] = [
  /\bFXTrust\b/i,
  /\bAnimeshFX\b/i,
  /\bIC[\s_-]?Markets\b/i,
  /\bAchiever\b/i,
  /\bnexa(?:[\s_-]?markets)?\b/i,
  /\bGrow Trading\b/i,
  /\bFixture Markets\b/i,
  /\bMetaQuotes\b/i,
  /\bExness\b/i,
  /\bPepperstone\b/i,
  /\b6157214\b/,
];

// Schemes and quoted protocol-relative URLs make the authority unambiguous, regardless of the suffix.
const URL_HOST = /(?:\b(?:https?|wss?|ftp):|(?<=['"`(]))\/\/(?:[^\s/"'`@]+@)?((?:[a-z0-9-]+\.)+[a-z0-9-]+|\[[a-f0-9:]+\]|[a-z][a-z0-9-]*)(?=\.?(?:[:/\s"'`?#),;<>]|$))/gi;

// Keep detecting common bare domains in prose without confusing property access with hostnames.
const BARE_HOST = /(?<![\w@.-])(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|ai|tv|uk|eu|de|fr|nl|cn|jp|ru|cloud|community|biz|fx)(?![\w.-])/i;

// Text that is never a broker host and is stripped before the hostname check:
// XML namespace URIs (SVG/XHTML identifiers) and RFC 2606 example domains (placeholders).
const NON_HOST_TEXT: RegExp[] = [
  /https?:\/\/www\.w3\.org\/(?:1999\/xhtml|1999\/xlink|2000\/svg|2000\/xmlns\/)(?=[\s'"`)]|$)/gi,
  /(?<![\w.-])(?:[a-z0-9-]+\.)*example\.(?:com|net|org)(?![\w.-])/gi,
  /(?<![\w.-])(?:[a-z0-9-]+\.)+example(?![\w.-])/gi,
];

const LOCAL_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\])$/i;

const hostnameHit = (line: string): string | undefined => {
  const scrubbed = NON_HOST_TEXT.reduce((text, pattern) => text.replace(pattern, ''), line);
  const urlHost = [...scrubbed.matchAll(URL_HOST)].find(([, host]) => !LOCAL_HOST.test(host))?.[1];
  return urlHost ?? BARE_HOST.exec(scrubbed)?.[0];
};

const BRAND_FIELD = String.raw`(?:(?:default|active|configured|resolved|placeholder)_?)?broker_?(?:display_?name|name|title|logo(?:_?url)?|website(?:_?url)?)|brand(?:ing)?(?:_?(?:name|logo(?:_?url)?|website(?:_?url)?))?|company_?(?:name|logo(?:_?url)?|website(?:_?url)?|url)|logo_?url`;
const STRING_LITERAL = '(?:"([^"\r\n]*)"|\'([^\'\r\n]*)\'|`([^`\r\n]*)`)';
const BRAND_ASSIGNMENT = new RegExp(
  String.raw`\b(?:${BRAND_FIELD})\b["']?\s*(?::=|[:=])\s*(?:[\w.]+\s*(?:\|\||\?\?)\s*)?${STRING_LITERAL}`, 'gi',
);
const BRAND_DEFAULT = new RegExp(String.raw`\b(?:envOrDefault|flag\.String)\(\s*["'](?:VITE_)?(?:${BRAND_FIELD})["']\s*,\s*${STRING_LITERAL}`, 'gi');

const brandingLiteralHit = (line: string): boolean => [BRAND_ASSIGNMENT, BRAND_DEFAULT].some(pattern =>
  [...line.matchAll(pattern)].some(([, doubleQuoted, singleQuoted, template]) => {
    const value = (doubleQuoted ?? singleQuoted ?? template).trim();
    return value !== '' && value !== 'Broker' && !value.includes('${');
  }),
);

// Per-occurrence allowlist: a line may match only when the file AND the exact trimmed line text are listed.
const ALLOWED: Array<{ file: string; text: string; reason: string; occurrences?: number; routingLiteral?: true }> = [
  { file: "src/components/layout/companyRuntime.ts", text: "export const DEFAULT_COMPANY_URL = 'https://orrnn.com';", reason: "owner exception: default Company pane URL, kept as the owner decided" },
  { file: "src/components/layout/CompanyTab.tsx", text: "/** URL to render inside the embedded Company pane. Defaults to https://orrnn.com. */", reason: "owner exception: doc comment for the Company pane default URL" },
  { file: "src/components/BrokerLogoImage.tsx", text: ": 'https://broker.local';", reason: "synthetic URL base for resolving relative paths without a window", occurrences: 2 },
  { file: "src/hooks/useTerminalTitle.ts", text: ": 'https://broker.local';", reason: "synthetic URL base for resolving relative paths without a window" },
  { file: "src/utils/debugLogging.ts", text: ": 'https://debug.local/';", reason: "synthetic URL base for sanitizing relative paths without a window" },
  { file: "src/components/market-watch/marketWatchPanelModel.ts", text: "{ label: 'Yahoo Finance', url: `https://finance.yahoo.com/quote/${encoded}` },", reason: "third-party market-research link, not a broker" },
  { file: "src/components/market-watch/marketWatchPanelModel.ts", text: "{ label: 'Google Finance', url: `https://www.google.com/finance/?q=${encoded}` },", reason: "third-party market-research link, not a broker" },
  { file: "src/components/market-watch/marketWatchPanelModel.ts", text: "{ label: 'Market Watch', url: `https://www.marketwatch.com/investing/stock/${encoded.toLowerCase()}` },", reason: "third-party market-research link, not a broker" },
  { file: "src/components/market-watch/marketWatchPanelModel.ts", text: "{ label: 'Finviz', url: `https://finviz.com/quote.ashx?t=${encoded}` },", reason: "third-party market-research link, not a broker" },
  { file: "src/components/market-watch/marketWatchPanelModel.ts", text: "{ label: 'Investing', url: `https://www.investing.com/search/?q=${encoded}` },", reason: "third-party market-research link, not a broker" },
  { file: "src/components/market-watch/marketWatchPanelModel.ts", text: "{ label: 'Bloomberg', url: `https://www.bloomberg.com/search?query=${encoded}` },", reason: "third-party market-research link, not a broker" },
  { file: "src/components/market-watch/marketWatchPanelModel.ts", text: "{ label: 'CNBC', url: `https://www.cnbc.com/quotes/${encoded}` },", reason: "third-party market-research link, not a broker" },
  { file: "src/components/market-watch/marketWatchPanelModel.ts", text: "{ label: 'Seeking Alpha', url: `https://seekingalpha.com/symbol/${encoded}` },", reason: "third-party market-research link, not a broker" },
  { file: "src/components/market-watch/marketWatchPanelModel.ts", text: "{ label: 'The Motley Fool', url: `https://www.fool.com/search/solr.aspx?q=${encoded}` },", reason: "third-party market-research link, not a broker" },
  { file: "src/components/market-watch/marketWatchPanelModel.ts", text: "{ label: 'Barrons', url: `https://www.barrons.com/search?query=${encoded}` },", reason: "third-party market-research link, not a broker" },
  { file: "src/components/market-watch/marketWatchPanelModel.ts", text: "{ label: 'Morningstar', url: `https://www.morningstar.com/search?query=${encoded}` },", reason: "third-party market-research link, not a broker" },
  { file: "src/components/market-watch/marketWatchPanelModel.ts", text: "{ label: 'SEC EDGAR', url: `https://www.sec.gov/edgar/browse/?CIK=${encoded}&owner=exclude&action=getcompany` },", reason: "public company filings from the SEC" },
  { file: "src/components/dialogs/SymbolSpecificationDialog.tsx", text: "href=\"https://www.metatrader5.com/en/terminal/help/trading/market_watch#specification\"", reason: "MetaTrader 5 public documentation link, not a broker" },
  { file: "src/drawing-tools/EmojiPicker.tsx", text: "<a href=\"https://github.com/jdecked/twemoji\" target=\"_blank\" rel=\"noopener noreferrer\">Twemoji</a>", reason: "third-party emoji asset credit link" },
  { file: "src/drawing-tools/EmojiPicker.tsx", text: "<a href=\"https://creativecommons.org/licenses/by/4.0/\" target=\"_blank\" rel=\"noopener noreferrer\">CC BY 4.0</a>", reason: "third-party licence link" },
  { file: "src/constants/countries.ts", text: "// ISO database: https://github.com/pycountry/pycountry/blob/main/src/pycountry/databases/iso3166-1.json", reason: "developer comment: ISO data source link" },
  { file: "src/services/tradingAccountType.ts", text: "// https://www.mql5.com/en/book/automation/account/account_real_demo_contest", reason: "developer comment: MQL5 documentation link" },
  { file: "src/services/tradingAccountType.ts", text: "// Values also match MetaQuotes' MetaTrader5 package constants on PyPI.", reason: "developer comment: names the MetaTrader5 package vendor" },
  { file: "src/services/brokerDisplayName.ts", text: "// 6. Named servers (e.g. 'MetaQuotes-Demo', 'ICMarkets-Live') keep their name.", reason: "developer comment: example server names in a code comment" },
  { file: "src/utils/accountSymbolUniverse.ts", text: "* Flagship MT5 default Market Watch symbols — 100% live IC Markets cServer instruments.", reason: "developer comment: names the symbol source in a code comment" },
  { file: "desktop-clients/clientcore/client.go", text: 'const LegacyTerminalLookupAlias = "AnimeshFX-Live"', reason: "HEAD lookup handle retained for routing and screened in captions" },
  { file: "desktop-clients/clientcore/client.go", text: 'legacyBrokerLookupAlias = "FXTrust-TCP-Live"', reason: "retained handle exported as lookup-only display metadata" },
  { file: "desktop-clients/clientcore/client.go", text: 'legacyBrokerLookupID    = "fxtrust-tcp"', reason: "retained ID exported as lookup-only display metadata", routingLiteral: true },
  { file: "desktop-clients/clientcore/client.go", text: 'if strings.EqualFold(trimmed, id) || strings.EqualFold(trimmed, "FXTrust-TCP-Live") || strings.EqualFold(trimmed, LegacyTerminalLookupAlias) {', reason: "HEAD lookup handle retained for routing and screened in captions" },
  { file: "desktop-clients/clientcore/client.go", text: 'curName = "FXTrust-TCP-Live"', reason: "HEAD lookup handle retained for routing and screened in captions" },
  { file: "desktop-clients/clientcore/client.go", text: 'bnm = "FXTrust-TCP-Live"', reason: "HEAD lookup handle retained for routing and screened in captions" },
  { file: "web-terminal-server/main.go", text: 'if strings.EqualFold(trimmed, id) || strings.EqualFold(trimmed, "FXTrust-TCP-Live") {', reason: "HEAD lookup handle retained for routing and screened in captions" },
  { file: "web-terminal-server/main.go", text: 'const legacyTerminalLookupAlias = "AnimeshFX-Live"', reason: "retained terminal handle exported as lookup-only display metadata" },
  { file: "web-terminal-server/main.go", text: 'handles := []string{legacyTerminalLookupAlias, "FXTrust-TCP-Live", "fxtrust-tcp"}', reason: "retained handles exported as lookup-only display metadata", routingLiteral: true },
  { file: "web-terminal-server/main.go", text: 'curName = "FXTrust-TCP-Live"', reason: "HEAD lookup handle retained for routing and screened in captions" },
  { file: "web-terminal-server/main.go", text: 'bnm = "FXTrust-TCP-Live"', reason: "HEAD lookup handle retained for routing and screened in captions" },
  { file: "desktop-clients/clientcore/client.go", text: "curID = \"fxtrust-tcp\"", reason: "HEAD broker directory fallback routing identifier" },
  { file: "desktop-clients/clientcore/client.go", text: "bid = \"fxtrust-tcp\"", reason: "routing identifier fallback (internal id, never shown)" },
  { file: "web-terminal-server/main.go", text: "defaultBrokerID := envOrDefault(\"BROKER_ID\", envOrDefault(\"VITE_BROKER_ID\", \"fxtrust-tcp\"))", reason: "routing identifier default from env (internal id, never shown)" },
  { file: "web-terminal-server/main.go", text: "curID = \"fxtrust-tcp\"", reason: "HEAD broker directory fallback routing identifier" },
  { file: "web-terminal-server/main.go", text: 'if !matched && (id == "" || id == "fxtrust-tcp") {', reason: "exact HEAD startup discovery condition", routingLiteral: true },
  { file: "web-terminal-server/main.go", text: "bid = \"fxtrust-tcp\"", reason: "routing identifier fallback (internal id, never shown)" },
  { file: "desktop-clients/cmd/rtx5-terminal-client/main.go", text: "DefaultBrokerID:      \"animeshfx\",", reason: "broker routing identifier (not a display name); changing it alters routing, owner decision" },
  { file: "desktop-clients/clientcore/binary_order_bridge.go", text: "\"github.com/gorilla/websocket\"", reason: "Go module import path, not a broker host" },
  { file: "desktop-clients/clientcore/webview_host_windows.go", text: "\"github.com/jchv/go-webview2/webviewloader\"", reason: "Go module import path, not a broker host" },
  { file: "desktop-clients/clientcore/webview_host_windows.go", text: "\"golang.org/x/sys/windows\"", reason: "Go module import path, not a broker host" },
  { file: "desktop-clients/cmd/rtx5-setup-installer/main.go", text: "\"github.com/jchv/go-webview2\"", reason: "Go module import path, not a broker host" },
  { file: "desktop-clients/cmd/rtx5-setup-installer/main.go", text: "\"golang.org/x/sys/windows/registry\"", reason: "Go module import path, not a broker host" },
  { file: "web-terminal-server/binary_order_bridge.go", text: "\"github.com/gorilla/websocket\"", reason: "Go module import path, not a broker host" },
  { file: "web-terminal-server/drawings_sync.go", text: "\"github.com/gorilla/websocket\"", reason: "Go module import path, not a broker host" },
  { file: "web-terminal-server/web_origin_policy.go", text: "// Public-suffix guard: refuse 2-label parents like co.uk / com.au where TLD is 2 letters", reason: "developer comment: public-suffix examples, not a broker" },
  { file: "pkg/rtx5-tcp-protocol/crypto_tunnel.go", text: "\"golang.org/x/crypto/hkdf\"", reason: "Go module import path for the HKDF implementation" },
  { file: "pkg/rtx5-tcp-protocol/mux_session.go", text: "\"github.com/gorilla/websocket\"", reason: "Go module import path for the WebSocket implementation" },
];

const linesOf = (file: string): string[] => readFileSync(resolve(root, file), 'utf8').split(/\r?\n/);

const violation = (line: string, file = ''): string | undefined => {
  if (FORBIDDEN_BROKER_TEXT.some(pattern => pattern.test(line))) return 'known broker or account literal';
  if (hostnameHit(line)) return 'hostname';
  if (!file.startsWith('src/locales/') && brandingLiteralHit(line)) return 'branding field literal';
  return undefined;
};

const violationsIn = (file: string): string[] => {
  const found: string[] = [];
  linesOf(file).forEach((text, index) => {
    const trimmed = text.trim();
    if (ALLOWED.some(entry => entry.file === file && entry.text === trimmed)) return;
    const reason = violation(text, file);
    if (reason) found.push(`${file}:${index + 1}: ${reason}`);
  });
  return found;
};

// Discover the defaults from routing-only assignments and env/flag initializer calls.
const routingDefault = (line: string): string | undefined => {
  const assignment = /(?:\b(?:default_?broker_?id|broker_?id|curID|bid)\b)["']?\s*(?::=|[:=])\s*(?:[^;,\n]*?\|\|\s*)?(['"`])([a-z\d][a-z\d_-]*)\1/i.exec(line);
  if (assignment) return assignment[2]?.toLowerCase();
  const initializer = /(?:envOrDefault|flag\.String)\(\s*["'](?:VITE_)?BROKER[-_]ID["'][^;]*?,\s*(['"`])([a-z\d][a-z\d_-]*)\1/i.exec(line);
  return initializer?.[2]?.toLowerCase();
};

const routingLiteralViolations = (text: string, ids: ReadonlySet<string>): string[] =>
  Array.from(text.matchAll(/(['"`])([a-z\d][a-z\d_-]*)\1/gi), match => match[2].toLowerCase())
    .filter(value => ids.has(value));

const routingSources = new Set(USER_VISIBLE_SOURCES.filter(file => ROUTING_SOURCE_EXTENSION.test(file)));
const routingDefinition = (file: string, line: string): string | undefined => {
  // The drawings namespace uses a generic storage key when neither the token nor link has a broker.
  if (file === 'web-terminal-server/drawings_sync.go' && line.trim() === 'brokerID = "default"') return undefined;
  return routingDefault(line);
};
const routingDefaults = new Set([...routingSources].flatMap(file => linesOf(file).flatMap(line => {
  const value = routingDefinition(file, line);
  return value ? [value] : [];
})));
const routingIdViolationsIn = (file: string): string[] => linesOf(file).flatMap((line, index) => {
  const literals = routingLiteralViolations(line, routingDefaults);
  if (literals.length === 0) return [];
  if (ALLOWED.some(entry => entry.routingLiteral && entry.file === file && entry.text === line.trim())) return [];
  const defaultId = routingSources.has(file) ? routingDefinition(file, line) : undefined;
  if (literals.length === 1 && literals[0] === defaultId) return [];
  return [`${file}:${index + 1}`];
});

describe('product brand guard: no hardcoded broker name, account or hostname in user-visible sources', () => {
  it('the patterns detect broker literals and hostnames, and ignore namespaces, example domains and property access', () => {
    expect(FORBIDDEN_BROKER_TEXT.some(pattern => pattern.test('Connect IC Markets 6157214'))).toBe(true);
    expect(FORBIDDEN_BROKER_TEXT.some(pattern => pattern.test('Connect IC-Markets'))).toBe(true);
    expect(FORBIDDEN_BROKER_TEXT.some(pattern => pattern.test('Login to nexa'))).toBe(true);
    expect(FORBIDDEN_BROKER_TEXT.some(pattern => pattern.test('Login to NexaMarkets'))).toBe(true);
    expect(FORBIDDEN_BROKER_TEXT.some(pattern => pattern.test('curName = "FXTrust-TCP-Live"'))).toBe(true);
    expect(hostnameHit('Login to rtx5.community')).toBeTruthy();
    expect(hostnameHit('https://broker.au')).toBe('broker.au');
    expect(hostnameHit("logoUrl: '//broker.travel/logo.png'")).toBe('broker.travel');
    expect(hostnameHit('wss://feed.broker.newtld:1234')).toBe('feed.broker.newtld');
    expect(hostnameHit('Login to the community')).toBeUndefined();
    expect(hostnameHit("xmlns='http://www.w3.org/2000/svg'")).toBeUndefined();
    expect(hostnameHit("url: 'https://api.example.com'")).toBeUndefined();
    expect(hostnameHit('const dev = import.meta.env.DEV && row.trade.live;')).toBeUndefined();
  });

  it('detects new broker names and logo paths in branding fields', () => {
    expect(violation('BrokerName: "Brand New Markets",')).toBe('branding field literal');
    expect(violation('envOrDefault("BROKER_NAME", "FreshBroker")')).toBe('branding field literal');
    expect(violation('"brand_name": "FreshBroker"')).toBe('branding field literal');
    expect(violation('brokerName: runtime.name || "FreshBroker"')).toBe('branding field literal');
    expect(violation("brokerLogoUrl: '/branding/partner.svg'")).toBe('branding field literal');
    expect(violation('broker_name: runtime.name')).toBeUndefined();
    expect(violation('BrokerName: "",')).toBeUndefined();
    expect(violation('brokerName: "Broker",')).toBeUndefined();
  });

  it('scans frontend sources, public scripts, embedded hosts, protocol, packaging and locale catalogs', () => {
    expect(USER_VISIBLE_SOURCES).toEqual(expect.arrayContaining([
      'index.html',
      'public/runtime-config.js',
      'src/components/layout/DesktopWindowShell.tsx',
      'src/locales/en/ui.json',
      'src/locales/tr/translation.json',
      'desktop-clients/clientcore/security_drawer.js',
      'web-terminal-server/tcp_toolbar.js',
      'pkg/rtx5-tcp-protocol/ota.go',
      'scripts/ota-packager/version_scope.go',
    ]));
    expect(USER_VISIBLE_SOURCES.some(file => TEST_FILE.test(file))).toBe(false);
  });

  it.each(USER_VISIBLE_SOURCES)('%s hardcodes no broker name, account number or hostname', (file) => {
    expect(violationsIn(file)).toEqual([]);
  });

  it('rejects literals equal to discovered routing defaults, including new defaults', () => {
    expect(routingDefaults.has('fxtrust-tcp')).toBe(true);
    expect(routingDefaults.has('animeshfx')).toBe(true);
    const example = routingDefault("var defaultBrokerId = options.id || 'new-routing-key';");
    expect(example).toBe('new-routing-key');
    expect(routingDefault("const row = { broker_id: id, broker_name: name || 'Broker' };")).toBeUndefined();
    const ids = new Set([...routingDefaults, example!]);
    expect(routingLiteralViolations('const heading = "NEW-ROUTING-KEY";', ids)).toEqual(['new-routing-key']);
    expect(routingLiteralViolations('const heading = "Broker";', ids)).toEqual([]);
    expect(USER_VISIBLE_SOURCES.flatMap(routingIdViolationsIn)).toEqual([]);
  });

  it('enforces the exact number of violating lines for each scoped exception', () => {
    for (const entry of ALLOWED) {
      expect(USER_VISIBLE_SOURCES, entry.file).toContain(entry.file);
      const matches = linesOf(entry.file).filter(line => line.trim() === entry.text && violation(line, entry.file));
      expect(matches, `${entry.file}: ${entry.reason}`).toHaveLength(entry.occurrences ?? 1);
      expect(entry.reason.length, entry.file).toBeGreaterThan(10);
    }
  });
});
