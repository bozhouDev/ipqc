import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { buildReferenceDb } from './reference-db.mjs';

const repo = 'iplocate/ip-address-databases';
const file = 'iplocate-reference.sqlite';
const maxZipBytes = 64 * 1024 * 1024;

async function download(url, format, maxBytes = 1024 * 1024) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(format === 'arrayBuffer' ? 90000 : 15000),
        headers: { 'User-Agent': 'ipqc-dataset-builder (+https://ipqc.cc)' },
      });
      if (!response.ok || Number(response.headers.get('content-length')) > maxBytes) {
        await response.body?.cancel();
        throw new Error(`IPLocate ${new URL(url).host}: HTTP ${response.status}, invalid response`);
      }
      return await response[format]();
    } catch (err) {
      if (attempt === 3) throw err;
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
    }
  }
}

// Both archives must come from the same revision. GitHub raw paths return LFS
// pointers; get the actual data from media and check the declared length and SHA.
async function archive(dir, sha, kind) {
  const name = `ip-to-${kind}/ip-to-${kind}.csv.zip`;
  const remote = `${repo}/${sha}/${name}`;
  let pointer;
  try {
    const info = await download(`https://api.github.com/repos/${repo}/contents/${name}?ref=${sha}`, 'json');
    if (info.encoding !== 'base64' || !info.content) throw new Error('Missing LFS metadata');
    pointer = Buffer.from(info.content, 'base64').toString('utf8');
  } catch {
    pointer = await download(`https://raw.githubusercontent.com/${remote}`, 'text');
  }
  const digest = /^oid sha256:([a-f0-9]{64})$/m.exec(pointer)?.[1];
  const size = Number(/^size (\d+)$/m.exec(pointer)?.[1]);
  if (!digest || !Number.isSafeInteger(size) || size <= 0 || size > maxZipBytes) {
    throw new Error('Invalid IPLocate LFS pointer');
  }
  const bytes = Buffer.from(await download(`https://media.githubusercontent.com/media/${remote}`, 'arrayBuffer', size));
  if (bytes.length !== size || createHash('sha256').update(bytes).digest('hex') !== digest) {
    throw new Error(`IPLocate ${kind} integrity check failed`);
  }
  const zip = path.join(dir, `ip-to-${kind}.zip`);
  fs.writeFileSync(zip, bytes, { flag: 'wx' });
  return zip;
}

async function readCsv(zip, expectedHeader, consume) {
  const child = spawn('unzip', ['-p', zip], { stdio: ['ignore', 'pipe', 'ignore'] });
  const closed = new Promise((resolve) => {
    child.once('error', () => resolve(-1));
    child.once('close', resolve);
  });
  try {
    let header = false;
    const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    for await (const line of lines) {
      if (!header) {
        if (line !== expectedHeader) throw new Error('Unexpected IPLocate CSV header');
        header = true;
      } else if (line) {
        if (line.length > 16384 || child.stdout.bytesRead > 512 * 1024 * 1024) {
          throw new Error('Unexpected IPLocate CSV size');
        }
        consume(line);
      }
    }
    if ((await closed) !== 0 || !header) throw new Error('IPLocate ZIP failed to unpack (requires unzip)');
  } finally {
    if (child.exitCode === null) child.kill();
    await closed;
  }
}

// The ASN CSV is ordered by network address, parent before child. Emit each
// parent's uncovered spans, restoring it after the more specific prefix ends.
// A child with no domain must also mask its parent.
export function prefixWriter(write, step) {
  const stack = [];
  let cursor;
  let pending;
  function emit(stop) {
    const active = stack.at(-1);
    if (cursor > stop) return;
    if (pending && pending.stop + step === cursor &&
        pending.asn === active.asn && pending.domain === active.domain) {
      pending.stop = stop;
    } else {
      if (pending) write(pending.start, pending.stop, pending.asn, pending.domain);
      pending = { start: cursor, stop, asn: active.asn, domain: active.domain };
    }
    cursor = stop + step;
  }
  function pop() {
    emit(stack.at(-1).stop);
    stack.pop();
  }
  return {
    add(start, stop, asn, domain) {
      if (cursor !== undefined && start < cursor) throw new Error('Out-of-order IPLocate ASN prefix');
      while (stack.length && stack.at(-1).stop < start) pop();
      const parent = stack.at(-1);
      if (parent) {
        if (stop > parent.stop || (start === parent.start && stop === parent.stop)) {
          throw new Error('Invalid nested IPLocate ASN prefix');
        }
        emit(start - step);
      }
      stack.push({ start, stop, asn, domain });
      cursor = start;
    },
    finish() {
      while (stack.length) pop();
      if (pending) write(pending.start, pending.stop, pending.asn, pending.domain);
    },
  };
}

export function safeDomain(raw) {
  const value = raw?.trim().toLowerCase();
  if (!value || value.length > 253 || !/[a-z]/.test(value) || !value.includes('.')) return null;
  return value.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ? value : null;
}

export async function buildIPLocate(dir, { cidrV4ToRange, cidrV6ToFullRange, parseCsvRow }) {
  const commit = await download(`https://api.github.com/repos/${repo}/commits/main`, 'json');
  const { sha } = commit;
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Missing IPLocate revision');
  const updatedAt = new Date(commit.commit.committer.date).toISOString().slice(0, 10);
  function range(network) {
    const r = network.includes(':') ? cidrV6ToFullRange(network) : cidrV4ToRange(network);
    if (!r || !/\/\d+$/.test(network)) throw new Error('Invalid IPLocate network');
    return r;
  }

  const work = fs.mkdtempSync(path.join(dir, '.iplocate-'));
  try {
    const countryZip = await archive(work, sha, 'country');
    const asnZip = await archive(work, sha, 'asn');
    const { locations, networks } = await buildReferenceDb(dir, file, async (addTable) => {
      // Country prefixes are disjoint but not always sorted, including /128 entries.
      const insert = addTable('locations', 'country TEXT NOT NULL', { sorted: false });
      await readCsv(countryZip, 'network,continent_code,country_code,country_name', (line) => {
        const [net, , cc] = line.split(',', 3);
        if (!/^[A-Z]{2}$/.test(cc) || cc === 'ZZ') throw new Error('Invalid IPLocate country');
        const [start, stop] = range(net);
        insert(start, stop, cc);
      });
      const put = addTable('networks', 'asn INTEGER NOT NULL, domain TEXT');
      const v4 = prefixWriter(put, 1);
      const v6 = prefixWriter(put, 1n);
      await readCsv(asnZip, 'network,asn,country_code,name,org,domain', (line) => {
        const fields = parseCsvRow(line);
        const asn = Number(fields[1]);
        if (fields.length !== 6 || !Number.isInteger(asn) || asn <= 0 || asn > 0xffffffff) {
          throw new Error('Invalid IPLocate ASN fields');
        }
        const [start, stop] = range(fields[0]);
        const writer = typeof start === 'bigint' ? v6 : v4;
        writer.add(start, stop, asn, safeDomain(fields[5]));
      });
      v4.finish();
      v6.finish();
    });
    if (locations.v4 < 100000 || locations.v6 < 100000 || networks.v4 < 100000 || networks.v6 < 30000) {
      throw new Error('Incomplete IPLocate IPv4/IPv6 coverage');
    }
    const meta = { updatedAt, usage: 'reference', license: 'CC BY-SA 4.0 (IPLocate.io)', url: 'https://www.iplocate.io/', revision: sha };
    return {
      'iplocate-country': { ...meta, records: locations.v4 + locations.v6 },
      'iplocate-asn': { ...meta, records: networks.v4 + networks.v6 },
    };
  } catch (err) {
    fs.rmSync(path.join(dir, file), { force: true });
    throw err;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
