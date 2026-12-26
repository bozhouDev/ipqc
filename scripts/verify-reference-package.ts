import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseIp } from '@/lib/datasets/ip-utils';
import { DatasetStore } from '@/lib/datasets/store';
import { evaluateIpReport } from '@/lib/scoring/engine';

// Exercise the tarball using the same store and scorer as /api/ip, never the build directory.
const store = new DatasetStore(process.argv[2]);
const meta = store.getMetadata();
const manifest = JSON.parse(fs.readFileSync(path.join(process.argv[2], 'manifest.json'), 'utf8'));
assert(meta.loaded && manifest.version === 3);
assert.deepEqual(meta.unavailableReferences ?? [], manifest.unavailableReferences ?? []);
function checkProvider(filename: string, keys: string[]) {
  const present = fs.existsSync(path.join(process.argv[2], filename));
  for (const key of keys) {
    assert.equal(meta.sources[key]?.usage === 'reference', present, `Missing or undeclared ${key} file`);
    assert.equal(Boolean(manifest.unavailableReferences?.includes(key)), !present, `Invalid availability: ${key}`);
  }
  return present;
}
const hasGeoLite = checkProvider('geolite2-reference.sqlite', ['maxmind-geolite2']);
const hasIPLocate = checkProvider('iplocate-reference.sqlite', ['iplocate-country', 'iplocate-asn']);
for (const ip of ['8.8.8.8', '2001:4860:4860::8888']) {
  const parsed = parseIp(ip)!;
  const offline = store.lookup(parsed);
  assert.equal(offline.geoLite2, null);
  const report = evaluateIpReport({ parsed, offline });
  if (hasGeoLite) assert(report.geo.references?.some((r) => r.source === 'MaxMind GeoLite2' && r.countryCode));
  if (hasIPLocate) {
    assert(report.geo.references?.some((r) => r.source === 'IPLocate' && r.countryCode));
    assert.equal(report.asn.domainSource, 'IPLocate');
    assert(report.asn.domain);
  }
  const control = evaluateIpReport({ parsed, offline: { ...offline, geoReferences: undefined, ipLocateDomain: undefined } });
  assert.deepEqual(report.asn, report.asn.domainSource === 'IPLocate'
    ? { ...control.asn, domain: report.asn.domain, domainSource: 'IPLocate' }
    : control.asn);
  assert.equal(report.ipType, control.ipType);
  assert.equal(report.geo.discrepancyLevel, control.geo.discrepancyLevel);
  assert.deepEqual(report.geo.sources, control.geo.sources);
  assert.deepEqual(report.geo.primary, control.geo.primary);
  assert.deepEqual(report.nativeCheck, control.nativeCheck);
  assert.deepEqual(report.flags, control.flags);
  assert.deepEqual(report.score, control.score);
}
console.log('Reference package verified against the scorer:', { hasGeoLite, hasIPLocate });
