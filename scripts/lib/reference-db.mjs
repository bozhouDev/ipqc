import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// The main index stays memory-resident. These read-only tables are deliberately
// separate: a v2 application must never mistake them for voting GeoLite2 files.
export async function buildReferenceDb(dir, filename, populate) {
  const file = path.join(dir, filename);
  const db = new DatabaseSync(file);
  let complete = false;
  try {
    db.exec(`
      PRAGMA journal_mode = OFF;
      PRAGMA synchronous = OFF;
      PRAGMA cache_size = -16384;
      BEGIN;
      PRAGMA user_version = 1;
      CREATE TABLE counts (name TEXT PRIMARY KEY, v4 INTEGER, v6 INTEGER);
    `);
    /** @type {Record<string, {v4: number, v6: number}>} */
    const tables = {};
    const unordered = new Set();
    const addTable = (name, fields, { sorted = true } = {}) => {
      if (!sorted) unordered.add(name);
      db.exec(`CREATE TABLE ${name} (start INTEGER PRIMARY KEY, stop INTEGER NOT NULL, ${fields}) WITHOUT ROWID`);
      const params = Array(2 + fields.split(',').length).fill('?').join(',');
      const stmt = db.prepare(`INSERT INTO ${name} VALUES(${params})`);
      const counts = { v4: 0, v6: 0 };
      tables[name] = counts;
      let last4 = -1;
      let last6 = -1n;
      return (start, stop, ...values) => {
        const v6 = typeof start === 'bigint';
        if (start == null || stop == null || typeof start !== typeof stop ||
            start > stop || start < 0 || (sorted && start <= (v6 ? last6 : last4)) ||
            (!v6 && (!Number.isInteger(start) || !Number.isInteger(stop) || stop > 0xffffffff))) {
          throw new Error(`Unsorted, invalid or overlapping range in ${name}`);
        }
        if (v6) {
          // SQLite sorts INTEGER before BLOB. Big-endian bytes preserve all 128 bits.
          stmt.run(ipv6Key(start), ipv6Key(stop), ...values);
          last6 = stop;
          counts.v6++;
        } else {
          stmt.run(start, stop, ...values);
          last4 = stop;
          counts.v4++;
        }
      };
    };
    await populate(addTable);
    const save = db.prepare('INSERT INTO counts VALUES(?, ?, ?)');
    for (const [name, counts] of Object.entries(tables)) {
      if (!counts.v4 || !counts.v6) throw new Error(`Missing address family in ${name}`);
      if (unordered.has(name) && db.prepare(`
        SELECT 1 FROM (SELECT start, lag(stop) OVER (ORDER BY start) AS prev FROM ${name})
        WHERE prev >= start LIMIT 1
      `).get()) throw new Error(`Overlapping reference ranges in ${name}`);
      save.run(name, counts.v4, counts.v6);
    }
    db.exec('COMMIT');
    if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') {
      throw new Error(`Invalid reference database: ${filename}`);
    }
    complete = true;
    return tables;
  } finally {
    db.close();
    if (!complete) fs.rmSync(file, { force: true });
  }
}

function ipv6Key(ip) {
  const key = Buffer.allocUnsafe(16);
  key.writeBigUInt64BE(ip >> 64n);
  key.writeBigUInt64BE(ip & 0xffffffffffffffffn, 8);
  return key;
}

export async function buildGeoLite2(dir, { streamLines, parseCsvRow, ipv6ToFull }) {
  const root = 'https://github.com/sapics/ip-location-db/releases/download/latest';
  const { locations } = await buildReferenceDb(dir, 'geolite2-reference.sqlite', async (addTable) => {
    const insert = addTable('locations', 'country TEXT NOT NULL, region TEXT, city TEXT');
    await streamLines(`${root}/geolite2-city-ipv4-num.csv.gz`, { gunzip: true, timeoutMs: 120000 }, (line) => {
      if (!line) return;
      const [lo, hi, code, region, , city] = parseCsvRow(line);
      const cc = code?.trim().toUpperCase();
      if (!cc || cc === 'ZZ') return;
      if (!/^[A-Z]{2}$/.test(cc) || city === undefined) throw new Error('Invalid GeoLite2 City row');
      insert(Number(lo), Number(hi), cc, region.trim() || null, city.trim() || null);
    });
    await streamLines(`${root}/geolite2-country-ipv6.csv`, {}, (line) => {
      if (!line) return;
      const [lo, hi, code] = line.split(',');
      const cc = code?.trim().toUpperCase();
      if (!cc || cc === 'ZZ') return;
      if (!/^[A-Z]{2}$/.test(cc)) throw new Error('Invalid GeoLite2 Country row');
      insert(ipv6ToFull(lo), ipv6ToFull(hi), cc, null, null);
    });
  });
  if (locations.v4 < 1_000_000 || locations.v6 < 100_000) {
    throw new Error('Incomplete GeoLite2 coverage');
  }
  return {
    records: locations.v4 + locations.v6,
    usage: 'reference',
    license: 'MaxMind GeoLite EULA + CC BY-SA 4.0',
    url: 'https://www.maxmind.com/',
  };
}
