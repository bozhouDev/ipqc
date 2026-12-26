import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeoReferences } from '@/components/ui/GeoReferences';
import { encodeRangeIndexV4 } from '@/lib/datasets/binary-format';
import { parseIp } from '@/lib/datasets/ip-utils';
import { DatasetStore } from '@/lib/datasets/store';
import { evaluateIpReport } from '@/lib/scoring/engine';
import { evaluateAiEnvironmentRisk } from '@/lib/scoring/ai-risk';
import { buildReferenceDb } from '../../../../scripts/lib/reference-db.mjs';

const dirs: string[] = [];
const file = 'geolite2-reference.sqlite';
const key = 'maxmind-geolite2';
const ip = '20.50.1.1';
const v4 = parseIp(ip)!.ipv4Int!;
const v6 = parseIp('2001:4860:4860::8888')!;
const addr6 = (v6.ipv6Hi! << 64n) | v6.ipv6Lo!;
function directory() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-references-'));
  dirs.push(dir);
  return dir;
}
function manifest(dir: string, version = 3, builtAt = '2026-12-26', records = 2) {
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    version, builtAt, sources: {
      [key]: { records, license: 'test', ...(version >= 3 ? { usage: 'reference' } : {}) },
    },
  }));
}
async function fixture(dir: string) {
  await buildReferenceDb(dir, file, async (add: (table: string, fields: string) => (...values: unknown[]) => void) => {
    const insert = add('locations', 'country TEXT NOT NULL, region TEXT, city TEXT');
    insert(v4, v4 + 1, 'NL', 'North Holland', 'Amsterdam');
    insert(addr6, addr6, 'AU', null, null);
  });
  manifest(dir);
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('reference-only geography', () => {
  it('detects a historical v2 manifest missing its advertised files', () => {
    const dir = directory();
    manifest(dir, 2);
    const store = new DatasetStore(dir);
    expect(store.getMetadata()).toMatchObject({ loaded: true, unavailableReferences: [key] });
    expect(store.getMetadata().sources[key]).toBeUndefined();
    expect(store.lookup(ip).geoReferences).toBeUndefined();
  });

  it('uses inclusive range bounds and preserves individual IPv6 addresses and gaps', async () => {
    const dir = directory();
    await fixture(dir);
    fs.writeFileSync(path.join(dir, 'geo-geolite2-v4.bin'), 'stale v2 index');
    const store = new DatasetStore(dir);
    expect(store.getMetadata().sources[key]?.usage).toBe('reference');
    expect(store.lookup(ip).geoLite2).toBeNull();
    expect(store.lookup('20.50.1.0').geoReferences).toBeUndefined();
    expect(store.lookup('20.50.1.2').geoReferences?.[0]?.city).toBe('Amsterdam');
    expect(store.lookup('20.50.1.3').geoReferences).toBeUndefined();
    expect(store.lookup('::ffff:20.50.1.1').geoReferences?.[0]?.countryCode).toBe('NL');
    expect(store.lookup(v6).geoReferences?.[0]?.countryCode).toBe('AU');
    expect(store.lookup('2001:4860:4860::8889').geoReferences).toBeUndefined();
    expect(store.lookup('2001:4860:4860::8887').geoReferences).toBeUndefined();
    expect(store.lookup('127.0.0.1').geoReferences).toBeUndefined();
  });

  it('checks DB-IP content even when a replacement has exactly the same size', () => {
    const dir = directory();
    const bin = path.join(dir, 'geo-v4.bin');
    fs.writeFileSync(path.join(dir, 'geo-strings.json'), JSON.stringify(['US||', 'NL||']));
    const data = (id: number) => encodeRangeIndexV4(
      Uint32Array.of(v4), Uint32Array.of(v4), Uint32Array.of(id),
    );
    fs.writeFileSync(bin, data(0));
    manifest(dir, 2);
    const store = new DatasetStore(dir);
    expect(store.lookup(ip).geo.countryCode).toBe('US');
    const read = vi.spyOn(fs, 'readFileSync');
    manifest(dir, 2, '2026-12-27-extra');
    store.forceReload();
    expect(read.mock.calls.some(([file]) => file === fs.realpathSync(bin))).toBe(false);
    expect(store.lookup(ip).builtAt).toBe('2026-12-27-extra');
    fs.writeFileSync(bin, data(1));
    manifest(dir, 2, '2026-12-28-replaced');
    store.forceReload();
    expect(store.lookup(ip).geo.countryCode).toBe('NL');
  });

  it('keeps the last valid release on reload, but can start core checks without a damaged reference', async () => {
    const dir = directory();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await fixture(dir);
    const store = new DatasetStore(dir);
    expect(store.lookup(ip).geoReferences?.[0]?.countryCode).toBe('NL');
    fs.renameSync(path.join(dir, file), path.join(dir, 'older.sqlite'));
    manifest(dir, 3, '2026-12-27-missing');
    store.forceReload();
    expect(store.getMetadata().builtAt).toBe('2026-12-26');
    expect(store.lookup(ip).geoReferences?.[0]?.countryCode).toBe('NL');
    expect(new DatasetStore(dir).getMetadata()).toMatchObject({ loaded: true, unavailableReferences: [key] });
    fs.renameSync(path.join(dir, 'older.sqlite'), path.join(dir, file));
    manifest(dir, 3, '2026-12-27-wrong-count', 3);
    store.forceReload();
    expect(store.getMetadata().builtAt).toBe('2026-12-26');
    manifest(dir, 3, '2026-12-27-valid');
    store.forceReload();
    expect(store.getMetadata().builtAt).toBe('2026-12-27-valid');
    expect(log).toHaveBeenCalled();
  });

  it('keeps origin, ISP, scores, AI factors and evidence stable on a conflicting reference', async () => {
    const dir = directory();
    await fixture(dir);
    const parsed = parseIp(ip)!;
    const base = new DatasetStore(dir).lookup(parsed);
    base.geo = { countryCode: 'US', region: null, city: null, source: 'DB-IP Lite' };
    base.secondaryGeoCountry = base.registeredCountry = 'US';
    base.asn = { ...base.asn, asn: 8075, org: 'Microsoft', category: 'hosting', country: 'US' };
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const control = evaluateIpReport({ parsed, offline: { ...base, geoReferences: undefined } });
      const result = evaluateIpReport({ parsed, offline: base });
      expect(result.geo.references).toEqual([{ source: 'MaxMind GeoLite2', countryCode: 'NL', region: 'North Holland', city: 'Amsterdam' }]);
      const { references, ...geo } = result.geo;
      expect({ ...result, geo }).toEqual(control);
      for (const platform of ['claude', 'chatgpt', 'gemini'] as const) {
        const assess = (ipReport: typeof result) => evaluateAiEnvironmentRisk({ platform, mode: 'lookup', ipReport });
        expect(assess(result)).toEqual(assess(control));
      }
      const render = (en: boolean) => renderToStaticMarkup(createElement(GeoReferences, { report: result, en }));
      expect(render(false)).toContain('不影响主定位和评分');
      expect(render(true)).toContain('Netherlands');
      expect(render(true)).toContain('https://www.maxmind.com/');
      expect(render(true)).not.toContain(ip);
      expect(renderToStaticMarkup(createElement(GeoReferences, { report: control }))).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });
});
