import path from 'node:path';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { DatasetSourceMeta, GeoReference } from '@/types/ipqc';
import type { ParsedIp } from './ip-utils';

// Only the enclosing interval is eligible. Applying stop >= ? inside the
// subquery would scan every preceding range on a miss.
function prepareRange(db: DatabaseSync, table: string, columns: string, expected: number) {
  const counts = db.prepare('SELECT v4, v6 FROM counts WHERE name = ?').get(table);
  if (!counts || typeof counts.v4 !== 'number' || typeof counts.v6 !== 'number' ||
      counts.v4 <= 0 || counts.v6 <= 0 || counts.v4 + counts.v6 !== expected) {
    throw new Error(`Reference index count mismatch: ${table}`);
  }
  return db.prepare(`
    SELECT ${columns} FROM (
      SELECT stop, ${columns} FROM ${table} WHERE start <= ? ORDER BY start DESC LIMIT 1
    ) WHERE stop >= ?
  `);
}

function addressKey(ip: ParsedIp): number | Buffer {
  if (ip.version === 4) return ip.ipv4Int!;
  const key = Buffer.allocUnsafe(16);
  key.writeBigUInt64BE(ip.ipv6Hi!);
  key.writeBigUInt64BE(ip.ipv6Lo!, 8);
  return key;
}

const providers = {
  'MaxMind GeoLite2': { file: 'geolite2-reference.sqlite', keys: ['maxmind-geolite2'] },
  IPLocate: { file: 'iplocate-reference.sqlite', keys: ['iplocate-country', 'iplocate-asn'] },
} as const;

export class GeoReferenceIndex {
  private readonly db: DatabaseSync;
  private readonly locations: StatementSync;
  private readonly networks?: StatementSync;

  constructor(
    private readonly provider: GeoReference['source'],
    dir: string,
    sources: Record<string, DatasetSourceMeta>,
  ) {
    const { file, keys } = providers[provider];
    if (keys.some((k) => sources[k]?.usage !== 'reference')) {
      throw new Error(`Missing reference metadata for ${provider}`);
    }
    // Old hosts can still serve the core v2 package during an application-first upgrade.
    const sqlite = process.getBuiltinModule?.('node:sqlite') as typeof import('node:sqlite') | undefined;
    if (!sqlite?.DatabaseSync) throw new Error('Reference queries require Node.js 22.13+ with SQLite');
    // The data release is mounted separately. Never trace the dynamic directory into standalone.
    this.db = new sqlite.DatabaseSync(path.join(/*turbopackIgnore: true*/ dir, file), { readOnly: true });
    try {
      this.db.exec('PRAGMA trusted_schema = OFF; PRAGMA query_only = ON; PRAGMA cache_size = -1024');
      if (this.db.prepare('PRAGMA user_version').get()?.user_version !== 1) {
        throw new Error('Unsupported reference database version');
      }
      const fields = provider === 'IPLocate' ? 'country' : 'country, region, city';
      this.locations = prepareRange(this.db, 'locations', fields, sources[keys[0]].records);
      if (keys[1]) {
        this.networks = prepareRange(this.db, 'networks', 'asn, domain', sources[keys[1]].records);
      }
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  get sourceKeys() {
    return providers[this.provider].keys;
  }

  lookup(ip: ParsedIp, asn: number | null) {
    const key = addressKey(ip);
    const row = this.locations.get(key, key);
    const location: GeoReference | null =
      typeof row?.country === 'string' && /^[A-Z]{2}$/.test(row.country) && row.country !== 'ZZ'
        ? {
            source: this.provider,
            countryCode: row.country,
            ...(typeof row.region === 'string' ? { region: row.region } : {}),
            ...(typeof row.city === 'string' ? { city: row.city } : {}),
          }
        : null;
    // Neither the holder's country nor an alternate ASN/org is a location or a risk signal.
    const network = asn ? this.networks?.get(key, key) : null;
    const domain = network && network.asn === asn && typeof network.domain === 'string'
      ? network.domain : null;
    return { location, domain };
  }

  close() {
    this.db.close();
  }
}

export function openReferences(
  dir: string,
  sources: Record<string, DatasetSourceMeta>,
  unavailable: string[],
  reloading: boolean,
) {
  const indexes: GeoReferenceIndex[] = [];
  for (const name of ['MaxMind GeoLite2', 'IPLocate'] as const) {
    const { keys } = providers[name];
    if (keys.every((key) => unavailable.includes(key))) continue;
    if (name === 'IPLocate' && !keys.some((key) => sources[key])) continue;
    try {
      indexes.push(new GeoReferenceIndex(name, dir, sources));
    } catch (err) {
      if (reloading) {
        indexes.forEach((index) => index.close());
        throw err;
      }
      // A damaged reference cannot disable the core checks on a cold start.
      unavailable.push(...keys);
      console.error(`[ipqc/datasets] ${name} reference unavailable`);
    }
  }
  return indexes;
}
