import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC_ROOT = resolve(process.cwd(), 'src');

const listSourceFiles = (dir: string): string[] => readdirSync(dir).flatMap((entry) => {
  const full = join(dir, entry);
  if (statSync(full).isDirectory()) return listSourceFiles(full);
  return /\.(ts|tsx)$/.test(entry) && !/\.test\./.test(entry) ? [full] : [];
});

describe('RTX5 chart branding contract', () => {
  it('disables the third-party chart attribution logo on every chart instance', () => {
    const offenders: string[] = [];
    for (const file of listSourceFiles(SRC_ROOT)) {
      const source = readFileSync(file, 'utf8');
      if (!/\bcreateChart(Ex)?\(/.test(source)) continue;
      if (!/attributionLogo:\s*false/.test(source)) offenders.push(file);
    }
    expect(offenders, 'charts must set layout.attributionLogo: false (no TV watermark)').toEqual([]);
  });
});
