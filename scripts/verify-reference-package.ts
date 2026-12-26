import assert from 'node:assert/strict';
import { parseIp } from '@/lib/datasets/ip-utils';
import { DatasetStore } from '@/lib/datasets/store';
import { evaluateIpReport } from '@/lib/scoring/engine';

// Exercise the tarball using the same store and scorer as /api/ip, never the build directory.
const store = new DatasetStore(process.argv[2]);
const meta = store.getMetadata();
assert(meta.loaded && !meta.unavailableReferences?.length, 'Missing reference data in release');
assert.equal(meta.sources['maxmind-geolite2']?.usage, 'reference');
for (const ip of ['8.8.8.8', '2001:4860:4860::8888']) {
  const parsed = parseIp(ip)!;
  const offline = store.lookup(parsed);
  assert.equal(offline.geoLite2, null);
  const report = evaluateIpReport({ parsed, offline });
  assert(report.geo.references?.some((r) => r.source === 'MaxMind GeoLite2' && r.countryCode));
  const control = evaluateIpReport({ parsed, offline: { ...offline, geoReferences: undefined } });
  assert.deepEqual(report.geo.sources, control.geo.sources);
  assert.deepEqual(report.geo.primary, control.geo.primary);
  assert.deepEqual(report.nativeCheck, control.nativeCheck);
  assert.deepEqual(report.flags, control.flags);
  assert.deepEqual(report.score, control.score);
}
console.log('Packaged IPv4/IPv6 reference lookups passed without changing the scoring inputs.');
