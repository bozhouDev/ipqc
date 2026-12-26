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
import { prefixWriter, safeDomain } from '../../../../scripts/lib/iplocate.mjs';
import { buildReferenceDb, refreshReference } from '../../../../scripts/lib/reference-db.mjs';

type TableWriter = (table: string, fields: string, options?: { sorted: boolean }) =>
  (...values: unknown[]) => void;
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
  await buildReferenceDb(dir, file, async (add: TableWriter) => {
    const insert = add('locations', 'country TEXT NOT NULL, region TEXT, city TEXT');
    insert(v4, v4 + 1, 'NL', 'North Holland', 'Amsterdam');
    insert(addr6, addr6, 'AU', null, null);
  });
  manifest(dir);
}
async function withIPLocate(dir: string) {
  await fixture(dir);
  fs.writeFileSync(path.join(dir, 'asn-v4.bin'), encodeRangeIndexV4(
    Uint32Array.of(v4), Uint32Array.of(v4 + 3), Uint32Array.of(8075),
  ));
  const tables = await buildReferenceDb(dir, 'iplocate-reference.sqlite', async (add: TableWriter) => {
    const country = add('locations', 'country TEXT NOT NULL', { sorted: false });
    country(v4 + 1, v4 + 3, 'JP');
    country(v4, v4, 'DE');
    country(addr6, addr6, 'CA');
    const network = add('networks', 'asn INTEGER NOT NULL, domain TEXT');
    network(v4, v4, 8075, 'example.org');
    network(v4 + 1, v4 + 1, 15169, 'wrong-operator.example');
    network(v4 + 2, v4 + 2, 8075, null);
    network(addr6, addr6, 15169, 'missing-asn.example');
  });
  const read = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  for (const [key, table] of [['iplocate-country', 'locations'], ['iplocate-asn', 'networks']]) {
    const c = tables[table];
    read.sources[key] = { usage: 'reference', records: c.v4 + c.v6 };
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(read));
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

  it('reloads same-length ASN and city changes even if every binary index is identical', () => {
    const dir = directory();
    for (const [name, value] of [['geo', 0], ['asn', 8075]] as const) {
      fs.writeFileSync(path.join(dir, `${name}-v4.bin`), encodeRangeIndexV4(
        Uint32Array.of(v4), Uint32Array.of(v4), Uint32Array.of(value),
      ));
    }
    const write = (org: string, country: string, date: string) => {
      fs.writeFileSync(path.join(dir, 'asn-meta.json'), JSON.stringify({ 8075: { o: org } }));
      fs.writeFileSync(path.join(dir, 'geo-strings.json'), JSON.stringify([country + '||']));
      manifest(dir, 2, date);
    };
    const store = new DatasetStore(dir);
    write('ISP A', 'US', '2026-12-26');
    expect(store.lookup(ip).asn.org).toBe('ISP A');
    write('ISP B', 'NL', '2026-12-27');
    store.forceReload();
    expect(store.lookup(ip)).toMatchObject({ asn: { org: 'ISP B' }, geo: { countryCode: 'NL' } });
    write('ISP C', 'IT', '2026-12-28-corrupt');
    fs.writeFileSync(path.join(dir, 'geo-strings.json'), 'broken');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    store.forceReload();
    expect(store.lookup(ip)).toMatchObject({ asn: { org: 'ISP B' }, geo: { countryCode: 'NL' } });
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

describe('IPLocate references', () => {
  it('resolves nested IPv4 prefixes and does not inherit a parent domain through a gap', () => {
    const ranges: unknown[][] = [];
    const writer = prefixWriter((...args: unknown[]) => ranges.push(args), 1);
    writer.add(0, 255, 100, 'parent.org');
    writer.add(0, 63, 200, 'child.org');
    writer.add(32, 47, 300, null);
    writer.add(128, 255, 400, 'tail.org');
    writer.add(300, 303, 400, 'tail.org');
    writer.finish();
    expect(ranges).toEqual([
      [0, 31, 200, 'child.org'], [32, 47, 300, null], [48, 63, 200, 'child.org'],
      [64, 127, 100, 'parent.org'], [128, 255, 400, 'tail.org'], [300, 303, 400, 'tail.org'],
    ]);
  });

  it('resolves a single IPv6 child without changing its two neighbors', () => {
    const ranges: unknown[][] = [];
    const writer = prefixWriter((...args: unknown[]) => ranges.push(args), 1n);
    writer.add(addr6, addr6 + 3n, 100, 'isp.org');
    writer.add(addr6 + 1n, addr6 + 1n, 200, 'other.org');
    writer.finish();
    expect(ranges).toEqual([
      [addr6, addr6, 100, 'isp.org'],
      [addr6 + 1n, addr6 + 1n, 200, 'other.org'],
      [addr6 + 2n, addr6 + 3n, 100, 'isp.org'],
    ]);
  });

  it('rejects overlap, duplicate ranges, and anything other than a plain domain', async () => {
    const dir = directory();
    await expect(buildReferenceDb(dir, file, async (add: TableWriter) => {
      const insert = add('locations', 'country TEXT', { sorted: false });
      insert(v4, v4 + 2, 'NL');
      insert(v4 + 1, v4 + 4, 'CA');
      insert(addr6, addr6, 'US');
    })).rejects.toThrow(/Overlapping/);
    expect(fs.existsSync(path.join(dir, file))).toBe(false);
    const writer = prefixWriter(() => undefined, 1);
    writer.add(1, 1, 10, null);
    expect(() => writer.add(1, 1, 10, null)).toThrow();
    for (const bad of ['', 'https://x.org', 'bad@example.org', '1.2.3.4', 'x..org', '-x.com', 'x.org/tag']) {
      expect(safeDomain(bad)).toBeNull();
    }
    expect(safeDomain('EXAMPLE.Org')).toBe('example.org');
  });

  it('supplements missing domains only on exact ASN matches, independently of the country', async () => {
    const dir = directory();
    await withIPLocate(dir);
    const store = new DatasetStore(dir);
    const current = store.lookup(ip);
    expect(current.ipLocateDomain).toBe('example.org');
    expect(current.asn.domain).toBeNull();
    expect(current.geoReferences?.map((r) => r.countryCode)).toEqual(['NL', 'DE']);
    const conflict = store.lookup('20.50.1.2');
    expect(conflict.geoReferences?.at(-1)?.countryCode).toBe('JP');
    expect(conflict.ipLocateDomain).toBeUndefined();
    expect(conflict.asn.asn).toBe(8075);
    expect(store.lookup('20.50.1.3').ipLocateDomain).toBeUndefined();
    expect(store.lookup(v6).ipLocateDomain).toBeUndefined();
    expect(store.lookup(v6).geoReferences?.at(-1)?.countryCode).toBe('CA');
    expect(store.lookup('2001:4860:4860::8889').geoReferences).toBeUndefined();
    const parsed = parseIp(ip)!;
    const existing = evaluateIpReport({ parsed, offline: {
      ...current, asn: { ...current.asn, domain: 'existing.org' },
    } });
    expect(existing.asn.domain).toBe('existing.org');
    expect(existing.asn.domainSource).toBeUndefined();
    const enriched = evaluateIpReport({ parsed, offline: current });
    expect(enriched.asn).toMatchObject({ domain: 'example.org', domainSource: 'IPLocate', asn: 8075 });
    const html = renderToStaticMarkup(createElement(GeoReferences, { report: enriched, en: true }));
    expect(html).toContain('example.org');
    expect(html).toContain('https://www.iplocate.io/');
    expect(html).not.toContain('href="https://example.org');
  });

  it('keeps existing and online votes untouched even when both additional sources disagree', async () => {
    const dir = directory();
    await withIPLocate(dir);
    const offline = new DatasetStore(dir).lookup(ip);
    offline.geo = { countryCode: 'US', region: null, city: 'Seattle', source: 'DB-IP Lite' };
    offline.secondaryGeoCountry = offline.registeredCountry = 'US';
    const parsed = parseIp(ip)!;
    const baseline = { ...offline, geoReferences: undefined, ipLocateDomain: undefined };
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (const online of [null, {
        source: 'test', fetchedAt: '2026-12-26T04:00:00Z', isProxy: true,
        geo: { source: 'test', countryCode: 'JP', countryName: 'Japan' },
        dnsblChecked: 7, dnsblHits: ['spamcop'],
      }]) {
        const control = evaluateIpReport({ parsed, offline: baseline, online });
        const result = evaluateIpReport({ parsed, offline, online });
        const { references, ...geo } = result.geo;
        const { domainSource, ...asn } = result.asn;
        expect(references).toHaveLength(2);
        expect(domainSource).toBe('IPLocate');
        expect({ ...result, geo, asn: { ...asn, domain: null } }).toEqual(control);
        for (const platform of ['claude', 'chatgpt', 'gemini'] as const) {
          const assess = (ipReport: typeof result) => evaluateAiEnvironmentRisk({ platform, mode: 'lookup', ipReport });
          expect(assess(result)).toEqual(assess(control));
        }
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores stale undeclared IPLocate files and isolates a missing advertised index', async () => {
    const dir = directory();
    await withIPLocate(dir);
    const file = path.join(dir, 'manifest.json');
    const declared = fs.readFileSync(file);
    manifest(dir);
    const store = new DatasetStore(dir);
    expect(store.lookup(ip).geoReferences).toHaveLength(1);
    expect(store.lookup(ip).ipLocateDomain).toBeUndefined();
    fs.writeFileSync(file, declared);
    fs.unlinkSync(path.join(dir, 'iplocate-reference.sqlite'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const missing = new DatasetStore(dir);
    expect(missing.lookup(ip).geoReferences).toHaveLength(1);
    expect(missing.getMetadata().unavailableReferences).toEqual(['iplocate-country', 'iplocate-asn']);
    expect(missing.getMetadata().sources['iplocate-asn']).toBeUndefined();
    expect(missing.lookup(ip).asn.asn).toBe(8075);
  });
});

describe('reference refresh outages', () => {
  it('keeps a recent good snapshot without extending its age and rejects expired or corrupt data', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const prevDir = directory();
    const dir = directory();
    await fixture(prevDir);
    const original = '2026-12-01T00:00:00.000Z';
    const source = { usage: 'reference', license: 'test', records: 2, retrievedAt: original };
    const writeMeta = (folder: string, record: unknown) => fs.writeFileSync(
      path.join(folder, 'manifest.json'), JSON.stringify({ version: 3, sources: { [key]: record } }),
    );
    writeMeta(prevDir, source);
    const build = async () => { throw new Error('test outage'); };
    const reused = await refreshReference({
      prevDir, dir, file, keys: [key], build, now: Date.parse('2026-12-07T23:59:59Z'),
    });
    expect(reused[key]).toEqual({ ...source, reused: true });
    expect(fs.readFileSync(path.join(dir, file))).toEqual(fs.readFileSync(path.join(prevDir, file)));
    writeMeta(dir, reused[key]);
    const next = directory();
    const expired = await refreshReference({
      prevDir: dir, dir: next, file, keys: [key], build, now: Date.parse('2026-12-08T00:00:01Z'),
    });
    expect(expired).toEqual({});
    expect(fs.existsSync(path.join(next, file))).toBe(false);
    fs.writeFileSync(path.join(dir, file), 'bad file');
    const corrupt = await refreshReference({
      prevDir: dir, dir: next, file, keys: [key], build, now: Date.parse('2026-12-07T23:59:59Z'),
    });
    expect(corrupt).toEqual({});
    expect(fs.existsSync(path.join(next, file))).toBe(false);
  });

  it('accepts explicitly unavailable references on reload without keeping stale results', async () => {
    const dir = directory();
    await withIPLocate(dir);
    const store = new DatasetStore(dir);
    expect(store.lookup(ip).geoReferences).toHaveLength(2);
    const unavailableReferences = [key, 'iplocate-country', 'iplocate-asn'];
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      version: 3, builtAt: '2026-12-27-core-only', unavailableReferences, sources: {},
    }));
    store.forceReload();
    expect(store.getMetadata()).toMatchObject({ loaded: true, builtAt: '2026-12-27-core-only', unavailableReferences });
    const result = store.lookup(ip);
    expect(result.asn.asn).toBe(8075);
    expect(result.geoReferences).toBeUndefined();
    expect(result.ipLocateDomain).toBeUndefined();
  });
});
