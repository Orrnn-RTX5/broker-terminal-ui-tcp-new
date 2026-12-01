import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PLATFORM_TITLE } from '../services/brokerDisplayName';
import { resolveLoginTitleBrandFallback, resolveLoginTitleBrandName } from './loginTitleBrand';

// Owner rule: before a broker is selected (server picker) the login shows the RTX5 platform title; a broker
// preselected by deployment config, or selected from the picker, shows "Sign in to <broker>" with its logo and
// falls back to the broker's initial.

type RuntimeWindow = Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> };

const configuredBroker = (brokerName: string) => {
  (window as RuntimeWindow).__RTX_RUNTIME_CONFIG__ = {
    BACKEND_TARGET: 'web',
    BROKER_ID: 'fixture-broker',
    BROKER_NAME: brokerName,
    API_HOST: 'https://api.fixture.example',
    WS_HOST: 'wss://api.fixture.example',
  };
};

afterEach(() => {
  delete (window as RuntimeWindow).__RTX_RUNTIME_CONFIG__;
});

describe('login title selection (owner rule)', () => {
  it('a broker preselected by deployment config counts as selected: the login shows that broker', () => {
    configuredBroker('Fixture Markets');
    // WelcomeTerminal passes the preselected broker's name and hasSelectedBroker = true.
    expect(resolveLoginTitleBrandName('Fixture Markets', true)).toBe('Fixture Markets');
    expect(resolveLoginTitleBrandFallback('Fixture Markets', true)).toBe('F');
  });

  it('the server picker with no selection shows the RTX5 platform title, even when BROKER_NAME is configured', () => {
    configuredBroker('Fixture Markets');
    expect(resolveLoginTitleBrandName(undefined, false)).toBe(PLATFORM_TITLE);
    expect(resolveLoginTitleBrandFallback(undefined, false)).toBe(PLATFORM_TITLE);
    expect(PLATFORM_TITLE).toBe('RTX5 Terminal 64-Bit');
  });

  it('a broker selected from the picker shows that broker name and its initial', () => {
    configuredBroker('Configured Name');
    expect(resolveLoginTitleBrandName('Nexa', true)).toBe('Nexa');
    expect(resolveLoginTitleBrandFallback('Nexa', true)).toBe('N');
  });

  it('WelcomeTerminal wires the heading to broker selection and applies the guest caption', () => {
    const welcome = readFileSync(resolve(process.cwd(), 'src/components/WelcomeTerminal.tsx'), 'utf8');
    expect(welcome).toContain('formatScreenedLoginHeading(selectedBrokerName, Boolean(selectedBroker))');
    expect(welcome).toContain('formatScreenedLoginMark(selectedBrokerName, Boolean(selectedBroker))');
    expect(welcome).toContain('updateLoginTitle: true,');
    expect(welcome).not.toContain('updateLoginTitle: isDesktopBrokerSelection');
  });

  it('the boot splash uses the RTX5 spelling everywhere it is set', () => {
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    const fallback = readFileSync(resolve(process.cwd(), 'src/startup/TerminalLoadFallback.tsx'), 'utf8');
    expect(html).toContain('data-rtx-boot-brand-slot>RTX5</div>');
    expect(fallback).toContain("PLATFORM_BOOT_BRAND = 'RTX5'");
    expect(html).not.toContain('RTX 5<');
    expect(fallback).not.toContain("'RTX 5'");
  });
});
