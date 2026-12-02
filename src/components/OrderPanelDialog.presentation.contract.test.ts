import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const readSource = (path: string): string => readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n');

const dialogSource = readSource('src/components/OrderPanelDialog.tsx');
const dialogCss = readSource('src/styles/order-panel-dialog.css');

describe('OrderPanelDialog presentation contract', () => {
  it('uses the terminal design tokens instead of the legacy dialog palette', () => {
    expect(dialogSource).not.toContain('bg-[#1e222d]');
    expect(dialogSource).not.toContain('bg-[#252a37]');
    expect(dialogSource).not.toContain('border-zinc-600');

    expect(dialogCss).toContain('background: var(--bg-secondary);');
    expect(dialogCss).toContain('border: 1px solid var(--border-secondary);');
    expect(dialogCss).toContain('color: var(--text-primary);');
    expect(dialogCss).toContain('--order-bid: var(--color-loss);');
    expect(dialogCss).toContain('--order-ask: var(--color-info);');
  });

  it('keeps secondary captions legible instead of reusing the faint global tertiary text', () => {
    expect(dialogCss).toContain('--order-supporting-text: color-mix(in srgb, var(--text-primary) 68%, var(--bg-secondary));');
    expect(dialogCss).not.toContain('color: var(--text-tertiary);');
    expect(dialogCss).toContain('color: var(--order-supporting-text);');
    expect(dialogSource).toContain("axis: readCssValue('color', '#a1a1aa')");
  });

  it('keeps the tick chart responsive, high-DPI, and aligned to active chart colors', () => {
    expect(dialogSource).toContain('getEffectiveChartColors(chartSettings');
    expect(dialogSource).toContain('window.devicePixelRatio');
    expect(dialogSource).toContain('new ResizeObserver(scheduleDraw)');
    expect(dialogSource).toContain('chartColors={chartColors}');
    expect(dialogSource).toContain('data-testid="order-mini-tick-chart"');
    expect(dialogCss).toContain('width: 100%;');
    expect(dialogCss).toContain('@media (max-width: 760px)');
  });

  it('provides one functional close control and accessible field labels', () => {
    expect(dialogSource).toContain('aria-label={tr("Close New Order dialog")}');
    expect(dialogSource).not.toContain('>—</button>');
    expect(dialogSource).not.toContain('>□</button>');
    expect(dialogSource).toContain('htmlFor={volumeFieldId}');
    expect(dialogSource).toContain('aria-label={tr("Increase volume")}');
    expect(dialogSource).toContain('role="dialog"');
  });

  it('renders BID and ASK side tags on SELL/BUY cards without a background pill', () => {
    const baseSideTag = dialogCss.match(/\.rtx-order-dialog__action-card-side-tag\s*\{([^}]*)\}/)?.[1] ?? '';
    const lightSideTag = dialogCss.match(/\.rtx-order-dialog \.rtx-order-dialog__action-card-side-tag\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(baseSideTag).toContain('background: transparent;');
    expect(baseSideTag).not.toContain('border-radius');
    expect(lightSideTag).toContain('background: transparent !important;');
  });

  it('shows the One Click Trading state as plain text beside the switch, with no pill and no separate button', () => {
    const status = dialogCss.match(/\.rtx-order-dialog__one-click-status\s*\{([^}]*)\}/)?.[1] ?? '';
    const activeStatus = dialogCss.match(/\.rtx-order-dialog__one-click-status--active\s*\{([^}]*)\}/)?.[1] ?? '';

    // Plain text: no pill surface, outline or inset.
    expect(status).toContain('color: var(--order-supporting-text);');
    expect(status).not.toMatch(/background|border|padding/);
    // "Accepted" takes the theme's primary text colour (white in the dark theme).
    expect(activeStatus).toContain('color: var(--text-primary);');
    expect(activeStatus).not.toMatch(/background|border/);

    expect(dialogCss).not.toContain('one-click-badge');
    expect(dialogCss).not.toContain('one-click-btn');
    expect(dialogCss).not.toContain('one-click-actions');
    expect(dialogSource).not.toContain('order-one-click-action');
    expect(dialogSource).toContain('data-testid="order-one-click-switch"');
  });

  it('gives the One Click Trading section its hierarchy through type roles, since every text shares one size', () => {
    const rule = (name: string) => dialogCss.match(new RegExp(`\\.rtx-order-dialog__one-click-${name}\\s*\\{([^}]*)\\}`))?.[1] ?? '';

    expect(rule('title')).toContain('--rtx-type-weight: var(--rtx-font-weight-control);');
    expect(rule('status')).toContain('--rtx-type-weight: var(--rtx-font-weight-body);');
    expect(rule('lead')).toContain('color: var(--text-primary);');
    expect(rule('body')).toContain('color: var(--order-supporting-text);');
    // Sizes follow the user's font-size preference: nothing in the section pins one.
    for (const name of ['card', 'header', 'title', 'status', 'body', 'lead', 'list']) {
      expect(rule(name), name).not.toMatch(/font-size|--rtx-ui-font-size/);
    }
  });

  it('omits the share-icon Order Type shortcut from the hero action bar', () => {
    const heroActions = dialogSource.match(/className="rtx-order-dialog__hero-actions">([\s\S]*?)<\/div>/)?.[1] ?? '';

    expect(heroActions).not.toContain('title={tr("Order Type")}');
    expect(heroActions).not.toContain('M5.6 7.1L10.4 4.4');
    expect(heroActions).toContain('title={tr("Depth of Market")}');
    expect(heroActions).toContain('title={tr("Tick Chart")}');
  });
});
