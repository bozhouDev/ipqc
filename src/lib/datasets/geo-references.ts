import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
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

export class GeoReferences {
  private readonly db: DatabaseSync;
  private readonly locations: StatementSync;

  constructor(dir: string, source: DatasetSourceMeta) {
    this.db = new DatabaseSync(path.join(dir, 'geolite2-reference.sqlite'), { readOnly: true });
    try {
      this.db.exec('PRAGMA trusted_schema = OFF; PRAGMA query_only = ON; PRAGMA cache_size = -1024');
      if (this.db.prepare('PRAGMA user_version').get()?.user_version !== 1) {
        throw new Error('Unsupported reference database version');
      }
      this.locations = prepareRange(this.db, 'locations', 'country, region, city', source.records);
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  lookup(ip: ParsedIp): GeoReference | null {
    const key = addressKey(ip);
    const row = this.locations.get(key, key);
    if (typeof row?.country !== 'string' || !/^[A-Z]{2}$/.test(row.country)) return null;
    return {
      source: 'MaxMind GeoLite2',
      countryCode: row.country,
      region: typeof row.region === 'string' ? row.region : null,
      city: typeof row.city === 'string' ? row.city : null,
    };
  }

  close() {
    this.db.close();
  }
}
