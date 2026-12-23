#!/usr/bin/env node
/**
 * ipqc.cc 离线数据集构建脚本（100% 合规免费开源数据源）
 *
 * 构建紧凑二进制索引至 ./data/：
 * - ASN v4/v6 & 分类: sapics/origin-asn (PDDL) + ipverse/as-metadata as.json (CC0) + Spamhaus ASN-DROP
 * - 自研 ASN 污染指数: 构建期按 ASN 聚合 ipsum + bitwire/outbound + Tor + Joe12387 VPN 密度
 * - 三库离线地理: MaxMind GeoLite2 City v4 / Country v6 (CC BY-SA 4.0) + DB-IP Lite City v4 / Country v6 (CC BY 4.0) + sapics/user-country v4/v6 (PDDL)
 * - 登记国 v4/v6: 五大 RIR delegated-*-extended-latest (官方公开统计，替代实时 RDAP)
 * - 黑名单 & Tor & /24 邻居: stamparm/ipsum (Unlicense) + bitwire outbound/inbound (MIT) + SecOps Tor (MIT) + avastel proxy-bot (MIT) + Spamhaus DROP
 * - 云机房 / Apple Private Relay / 商业 VPN: detect-radar cloud-ip.csv.gz (MIT) + rezmoss (CC0) + Apple Relay CSV + Joe12387 VPN (CC0)
 *
 * 全程流式解析（不把大 CSV 整个吃进内存）+ 暂存目录原子替换支持运行中进程热切换。
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import {
  AVASTEL_1D_WINDOW_DAYS,
  decodeAvastel1dBinaryToMap,
  encodeAvastel1dBinary,
  mergeAvastel1dRollingWindow,
  parseAvastel1dText,
} from './own-library/avastel-1d-lib.mjs';

const DATA_DIR =
  process.env.IPQC_DATA_DIR || path.join(process.cwd(), 'data');
const STAGING_DIR = path.join(DATA_DIR, `.staging-${process.pid}-${Date.now()}`);

const RISK_FLAG_IPSUM_MASK = 0x0f;
const RISK_FLAG_BITWIRE_OUT = 0x10;
const RISK_FLAG_TOR_EXIT = 0x20;
const RISK_FLAG_BITWIRE_IN = 0x40;
const RISK_FLAG_BOT_PROXY = 0x80;

const CLOUD_KIND_DATACENTER = 0x01;
const CLOUD_KIND_CDN_EDGE = 0x02;
const CLOUD_KIND_RELAY = 0x04;
const CLOUD_KIND_VPN = 0x08;
const CLOUD_KIND_WARP = 0x10;

const RISK_V6_FLAG_BLOCKLIST_DE = 0x01;
const DROP_FLAG_SPAMHAUS = 0x01;
const DROP_FLAG_BOT_PROXY = 0x02;

/** Cloudflare WARP 官方消费端出口段（剥离普通 CDN Anycast 豁免，严禁包含 1.1.1.1/1.0.0.1 等公共 DNS） */
const CLOUDFLARE_WARP_CIDRS_V4 = ['104.28.0.0/16'];
const CLOUDFLARE_WARP_CIDRS_V6 = ['2a09:bac0::/29'];

const CDN_PROVIDERS = new Set([
  'cloudflare',
  'fastly',
  'akamai',
  'bunny',
  'cloudfront',
  'imperva',
  'incapsula',
  'stackpath',
  'sucuri',
  'vercel',
  'netlify',
]);

const SKIP_REZMOSS_PROVIDERS = new Set([
  'apple_private_relay',
  'apple-private-relay',
  'tor',
  'googlebot',
  'bingbot',
  'openai',
  'gptbot',
  'claudebot',
]);

const USER_AGENT = 'ipqc-dataset-builder/1.1 (+https://ipqc.cc)';

const URLS = {
  originAsnV4: 'https://github.com/sapics/ip-location-db/releases/download/latest/origin-asn-ipv4-num.csv',
  originAsnV6: 'https://github.com/sapics/ip-location-db/releases/download/latest/origin-asn-ipv6.csv',
  ipverseAsMeta: 'https://raw.githubusercontent.com/ipverse/as-metadata/master/as.json',
  geolite2CityV4: 'https://github.com/sapics/ip-location-db/releases/download/latest/geolite2-city-ipv4-num.csv.gz',
  geolite2CountryV6: 'https://github.com/sapics/ip-location-db/releases/download/latest/geolite2-country-ipv6.csv',
  dbipCityV4: 'https://github.com/sapics/ip-location-db/releases/download/latest/dbip-city-ipv4-num.csv.gz',
  dbipCountryV6: 'https://github.com/sapics/ip-location-db/releases/download/latest/dbip-country-ipv6.csv',
  userCountryV4: 'https://github.com/sapics/ip-location-db/releases/download/latest/user-country-ipv4-num.csv',
  userCountryV6: 'https://github.com/sapics/ip-location-db/releases/download/latest/user-country-ipv6.csv',
  rirDelegated: [
    ['arin', 'https://ftp.arin.net/pub/stats/arin/delegated-arin-extended-latest'],
    ['ripencc', 'https://ftp.ripe.net/pub/stats/ripencc/delegated-ripencc-extended-latest'],
    ['apnic', 'https://ftp.apnic.net/pub/stats/apnic/delegated-apnic-extended-latest'],
    ['lacnic', 'https://ftp.lacnic.net/pub/stats/lacnic/delegated-lacnic-extended-latest'],
    ['afrinic', 'https://ftp.afrinic.net/pub/stats/afrinic/delegated-afrinic-extended-latest'],
  ],
  ipsum: 'https://raw.githubusercontent.com/stamparm/ipsum/master/ipsum.txt',
  bitwireOutbound: 'https://raw.githubusercontent.com/bitwire-it/ipblocklist/main/outbound.txt',
  bitwireInbound: 'https://raw.githubusercontent.com/bitwire-it/ipblocklist/main/inbound.txt',
  torExit: 'https://raw.githubusercontent.com/SecOps-Institute/Tor-IP-Addresses/master/tor-exit-nodes.lst',
  avastelBot: 'https://raw.githubusercontent.com/antoinevastel/avastel-bot-ips-lists/master/avastel-proxy-bot-ips-blocklist-5days.txt',
  avastel1d: 'https://raw.githubusercontent.com/antoinevastel/avastel-bot-ips-lists/master/avastel-proxy-bot-ips-1day.txt',
  avastel1dCommitsApi: 'https://api.github.com/repos/antoinevastel/avastel-bot-ips-lists/commits?path=avastel-proxy-bot-ips-1day.txt&per_page=1',
  spamhausDrop: 'https://www.spamhaus.org/drop/drop.txt',
  spamhausDropV6: 'https://www.spamhaus.org/drop/dropv6.txt',
  spamhausAsnDrop: 'https://www.spamhaus.org/drop/asndrop.json',
  blocklistDe: 'https://lists.blocklist.de/lists/all.txt',
  detectRadarCloud: 'https://github.com/harrisonwang/detect-radar/releases/download/dataset-latest/cloud-ip.csv.gz',
  rezmossCloud: 'https://raw.githubusercontent.com/rezmoss/cloud-provider-ip-addresses/main/all_providers/all_providers.csv',
  x4bnetVpnV4: 'https://raw.githubusercontent.com/X4BNet/lists_vpn/main/output/vpn/ipv4.txt',
  x4bnetDatacenterV4: 'https://raw.githubusercontent.com/X4BNet/lists_vpn/main/output/datacenter/ipv4.txt',
  appleRelay: 'https://mask-api.icloud.com/egress-ip-ranges.csv',
  appleRelayFallback: 'https://raw.githubusercontent.com/rezmoss/cloud-provider-ip-addresses/main/apple_private_relay/apple_private_relay_ips_v4.txt',
  joeVpnBase: 'https://raw.githubusercontent.com/Joe12387/open-source-vpn-ip-lists/master/',
  joeVpnLists: [
    ['Mullvad', 'mullvad.txt'],
    ['NordVPN', 'nordvpn.txt'],
    ['ProtonVPN', 'protonvpn.txt'],
    ['Surfshark', 'surfshark.txt'],
    ['PIA', 'pia.txt'],
    ['AirVPN', 'airvpn.txt'],
    ['IVPN', 'ivpn.txt'],
    ['Windscribe', 'windscribe.txt'],
    ['OVPN', 'ovpn.txt'],
    ['RiseupVPN', 'riseupvpn.txt'],
  ],
};

// ============================================================================
// IP & CIDR 解析
// ============================================================================

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function ipv4ToInt(ip) {
  const m = IPV4_RE.exec(ip);
  if (!m) return null;
  const a = +m[1], b = +m[2], c = +m[3], d = +m[4];
  if (a > 255 || b > 255 || c > 255 || d > 255) return null;
  return (((a << 24) >>> 0) + (b << 16) + (c << 8) + d) >>> 0;
}

function cidrV4ToRange(cidr) {
  const slash = cidr.indexOf('/');
  if (slash === -1) {
    const ip = ipv4ToInt(cidr);
    return ip === null ? null : [ip, ip];
  }
  const ip = ipv4ToInt(cidr.slice(0, slash));
  const prefix = Number(cidr.slice(slash + 1));
  if (ip === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
  if (prefix === 0) return [0, 0xffffffff];
  const mask = (~((1 << (32 - prefix)) - 1)) >>> 0;
  const start = (ip & mask) >>> 0;
  const end = (start | (~mask >>> 0)) >>> 0;
  return [start, end];
}

const U64_MASK = 0xffffffffffffffffn;
const U128_MASK = (1n << 128n) - 1n;

function ipv6ToFull(raw) {
  let s = raw.trim().toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const zoneIdx = s.indexOf('%');
  if (zoneIdx !== -1) s = s.slice(0, zoneIdx);
  if (!s.includes(':')) return null;
  if (s.includes('.')) {
    const lastColon = s.lastIndexOf(':');
    const v4 = ipv4ToInt(s.slice(lastColon + 1));
    if (v4 === null) return null;
    s = `${s.slice(0, lastColon)}:${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const parts = s.split('::');
  if (parts.length > 2) return null;
  const left = parts[0] ? parts[0].split(':') : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const total = left.length + right.length;
  if (parts.length === 1 && total !== 8) return null;
  if (parts.length === 2 && total > 7) return null;
  const missing = parts.length === 2 ? 8 - total : 0;
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  if (groups.length !== 8) return null;
  let val = 0n;
  for (let i = 0; i < 8; i++) {
    if (!/^[0-9a-f]{1,4}$/.test(groups[i])) return null;
    const v = Number.parseInt(groups[i], 16);
    val = (val << 16n) | BigInt(v);
  }
  return val;
}

function ipv6ToHi(raw) {
  const full = ipv6ToFull(raw);
  return full === null ? null : full >> 64n;
}

function cidrV6ToHiRange(cidr) {
  const slash = cidr.indexOf('/');
  const addrStr = slash === -1 ? cidr : cidr.slice(0, slash);
  const prefix = slash === -1 ? 128 : Number(cidr.slice(slash + 1));
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 128) return null;
  const hi = ipv6ToHi(addrStr);
  if (hi === null) return null;
  if (prefix >= 64) return [hi, hi];
  if (prefix === 0) return [0n, U64_MASK];
  const shift = BigInt(64 - prefix);
  const mask = (U64_MASK << shift) & U64_MASK;
  const start = hi & mask;
  const end = start | ((1n << shift) - 1n);
  return [start, end];
}

/**
 * 精确解析 IPv6 单地址或 CIDR（/0~/128）为 128 位起止区间，绝不将 /128 或 /80 扩大为整个 /64。
 */
function cidrV6ToFullRange(cidr) {
  const slash = cidr.indexOf('/');
  const addrStr = slash === -1 ? cidr : cidr.slice(0, slash);
  const prefix = slash === -1 ? 128 : Number(cidr.slice(slash + 1));
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 128) return null;
  const addr = ipv6ToFull(addrStr);
  if (addr === null) return null;
  if (prefix === 128) return [addr, addr];
  if (prefix === 0) return [0n, U128_MASK];
  const hostBits = BigInt(128 - prefix);
  const mask = (U128_MASK << hostBits) & U128_MASK;
  const start = addr & mask;
  const end = start | ((1n << hostBits) - 1n);
  return [start, end];
}

// ============================================================================
// 二进制编码与查询辅助
// ============================================================================

function align4(n) {
  return (n + 3) & ~3;
}

function encodeRangeIndexV4(starts, ends, values) {
  const count = starts.length;
  const buf = Buffer.allocUnsafe(16 + count * 12);
  buf.write('IPQ4', 0, 4, 'ascii');
  buf.writeUInt32LE(1, 4);
  buf.writeUInt32LE(count, 8);
  buf.writeUInt32LE(0, 12);
  const ab = buf.buffer;
  const base = buf.byteOffset;
  new Uint32Array(ab, base + 16, count).set(starts);
  new Uint32Array(ab, base + 16 + count * 4, count).set(ends);
  new Uint32Array(ab, base + 16 + count * 8, count).set(values);
  return buf;
}

function lookupRangeArraysV4(starts, ends, values, ipInt) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (ipInt < starts[mid]) hi = mid - 1;
    else if (ipInt > ends[mid]) lo = mid + 1;
    else return values[mid];
  }
  return null;
}

function getAlignedView(buf) {
  if (buf.byteOffset % 8 === 0) {
    return { buffer: buf.buffer, byteOffset: buf.byteOffset };
  }
  const ab = new ArrayBuffer(buf.byteLength);
  new Uint8Array(ab).set(buf);
  return { buffer: ab, byteOffset: 0 };
}

function decodeRangeIndexV4Buffer(raw, label = 'IPQ4') {
  if (raw.byteLength < 16 || raw.toString('ascii', 0, 4) !== 'IPQ4') {
    throw new Error(`${label} 二进制魔数异常`);
  }
  const count = raw.readUInt32LE(8);
  if (count === 0 || raw.byteLength < 16 + count * 12) {
    throw new Error(`${label} 截断或为空 (count=${count}, bytes=${raw.byteLength})`);
  }
  const { buffer: ab, byteOffset: base } = getAlignedView(raw);
  return {
    starts: new Uint32Array(ab, base + 16, count),
    ends: new Uint32Array(ab, base + 16 + count * 4, count),
    values: new Uint32Array(ab, base + 16 + count * 8, count),
  };
}

function decodeRangeIndexV6HiBuffer(raw) {
  if (raw.byteLength < 16 || raw.toString('ascii', 0, 4) !== 'IPQ6') {
    throw new Error('asn-v6.bin 二进制魔数异常');
  }
  const count = raw.readUInt32LE(8);
  if (count === 0 || raw.byteLength < 16 + count * 20) {
    throw new Error(`asn-v6.bin 截断或为空 (count=${count}, bytes=${raw.byteLength})`);
  }
  const { buffer: ab, byteOffset: base } = getAlignedView(raw);
  return {
    startHi: new BigUint64Array(ab, base + 16, count),
    endHi: new BigUint64Array(ab, base + 16 + count * 8, count),
    values: new Uint32Array(ab, base + 16 + count * 16, count),
  };
}

function lookupRangeArraysV6Hi(startHi, endHi, values, ipv6Hi) {
  let lo = 0;
  let hi = startHi.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (ipv6Hi < startHi[mid]) hi = mid - 1;
    else if (ipv6Hi > endHi[mid]) lo = mid + 1;
    else return values[mid];
  }
  return null;
}

function encodeRangeIndexV6Hi(startHi, endHi, values) {
  const count = startHi.length;
  const buf = Buffer.allocUnsafe(16 + count * 20);
  buf.write('IPQ6', 0, 4, 'ascii');
  buf.writeUInt32LE(1, 4);
  buf.writeUInt32LE(count, 8);
  buf.writeUInt32LE(0, 12);
  const ab = buf.buffer;
  const base = buf.byteOffset;
  new BigUint64Array(ab, base + 16, count).set(startHi);
  new BigUint64Array(ab, base + 16 + count * 8, count).set(endHi);
  new Uint32Array(ab, base + 16 + count * 16, count).set(values);
  return buf;
}

function encodeRangeIndexV6Full(startHi, startLo, endHi, endLo, values) {
  const count = startHi.length;
  const buf = Buffer.allocUnsafe(24 + count * 36);
  buf.write('IPQ6F', 0, 5, 'ascii');
  buf[5] = 0;
  buf[6] = 0;
  buf[7] = 0;
  buf.writeUInt32LE(1, 8);
  buf.writeUInt32LE(count, 12);
  buf.writeUInt32LE(0, 16);
  buf.writeUInt32LE(0, 20);
  const ab = buf.buffer;
  const base = buf.byteOffset;
  new BigUint64Array(ab, base + 24, count).set(startHi);
  new BigUint64Array(ab, base + 24 + count * 8, count).set(startLo);
  new BigUint64Array(ab, base + 24 + count * 16, count).set(endHi);
  new BigUint64Array(ab, base + 24 + count * 24, count).set(endLo);
  new Uint32Array(ab, base + 24 + count * 32, count).set(values);
  return buf;
}

function decodeRangeIndexV6FullBuffer(raw, label) {
  if (raw.byteLength < 24 || raw.toString('ascii', 0, 5) !== 'IPQ6F') {
    throw new Error(`${label} 二进制魔数异常 (要求 IPQ6F)`);
  }
  const version = raw.readUInt32LE(8);
  const count = raw.readUInt32LE(12);
  if (version !== 1 || raw.byteLength < 24 + count * 36) {
    throw new Error(`${label} 截断或版本异常 (v=${version}, count=${count}, bytes=${raw.byteLength})`);
  }
  const { buffer: ab, byteOffset: base } = getAlignedView(raw);
  return {
    count,
    startHi: new BigUint64Array(ab, base + 24, count),
    startLo: new BigUint64Array(ab, base + 24 + count * 8, count),
    endHi: new BigUint64Array(ab, base + 24 + count * 16, count),
    endLo: new BigUint64Array(ab, base + 24 + count * 24, count),
    values: new Uint32Array(ab, base + 24 + count * 32, count),
  };
}

function lookupRangeArraysV6Full(index, addr128) {
  const { startHi, startLo, endHi, endLo, values, count } = index;
  if (count === 0) return null;
  const hi = addr128 >> 64n;
  const lo = addr128 & U64_MASK;
  let left = 0;
  let right = count - 1;
  while (left <= right) {
    const mid = (left + right) >>> 1;
    const sHi = startHi[mid];
    if (hi < sHi || (hi === sHi && lo < startLo[mid])) {
      right = mid - 1;
    } else {
      const eHi = endHi[mid];
      if (hi > eHi || (hi === eHi && lo > endLo[mid])) {
        left = mid + 1;
      } else {
        return values[mid];
      }
    }
  }
  return null;
}

function encodeRiskIndexV4(ips, ipFlags, net24Keys, net24Counts, blocklistDeIps) {
  const ipCount = ips.length;
  const net24Count = net24Keys.length;
  const blocklistDeCount = blocklistDeIps ? blocklistDeIps.length : 0;
  const offIps = 24;
  const offFlags = offIps + ipCount * 4;
  const offNetKeys = align4(offFlags + ipCount);
  const offNetCounts = offNetKeys + net24Count * 4;
  const offNetEnd = align4(offNetCounts + net24Count * 2);
  const totalBytes = offNetEnd + blocklistDeCount * 4;

  const buf = Buffer.alloc(totalBytes);
  buf.write('IPQR', 0, 4, 'ascii');
  buf.writeUInt32LE(1, 4);
  buf.writeUInt32LE(ipCount, 8);
  buf.writeUInt32LE(net24Count, 12);
  buf.writeUInt32LE(blocklistDeCount, 16);
  buf.writeUInt32LE(0, 20);

  const ab = buf.buffer;
  const base = buf.byteOffset;
  new Uint32Array(ab, base + offIps, ipCount).set(ips);
  new Uint8Array(ab, base + offFlags, ipCount).set(ipFlags);
  new Uint32Array(ab, base + offNetKeys, net24Count).set(net24Keys);
  new Uint16Array(ab, base + offNetCounts, net24Count).set(net24Counts);
  if (blocklistDeIps && blocklistDeCount > 0) {
    new Uint32Array(ab, base + offNetEnd, blocklistDeCount).set(blocklistDeIps);
  }
  return buf;
}

function flattenRangesV4(intervals) {
  if (intervals.length === 0) {
    return {
      starts: new Uint32Array(0),
      ends: new Uint32Array(0),
      values: new Uint32Array(0),
    };
  }
  intervals.sort((a, b) => a[0] - b[0] || b[3] - a[3] || (a[1] - a[0]) - (b[1] - b[0]));

  let hasOverlap = false;
  for (let i = 1; i < intervals.length; i++) {
    if (intervals[i][0] <= intervals[i - 1][1]) {
      hasOverlap = true;
      break;
    }
  }

  if (!hasOverlap) {
    const outS = [], outE = [], outV = [];
    for (const [s, e, v] of intervals) {
      if (outS.length > 0 && outV[outV.length - 1] === v && outE[outE.length - 1] + 1 === s) {
        outE[outE.length - 1] = e;
      } else {
        outS.push(s); outE.push(e); outV.push(v);
      }
    }
    return {
      starts: Uint32Array.from(outS),
      ends: Uint32Array.from(outE),
      values: Uint32Array.from(outV),
    };
  }

  const events = new Array(intervals.length * 2);
  for (let i = 0; i < intervals.length; i++) {
    events[i * 2] = [intervals[i][0], 0, i];
    events[i * 2 + 1] = [intervals[i][1] + 1, 1, i];
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  const active = new Map();
  const outS = [], outE = [], outV = [];

  function pickWinner() {
    let best = null;
    for (const item of active.values()) {
      if (
        !best ||
        item[3] > best[3] ||
        (item[3] === best[3] && item[1] - item[0] < best[1] - best[0])
      ) {
        best = item;
      }
    }
    return best;
  }

  let idx = 0;
  let prevPos = null;
  while (idx < events.length) {
    const pos = events[idx][0];
    if (prevPos !== null && pos > prevPos && active.size > 0) {
      const winner = pickWinner();
      if (winner) {
        const s = prevPos;
        const e = Math.min(pos - 1, 0xffffffff);
        const v = winner[2];
        if (s <= e) {
          if (outS.length > 0 && outV[outV.length - 1] === v && outE[outE.length - 1] + 1 === s) {
            outE[outE.length - 1] = e;
          } else {
            outS.push(s); outE.push(e); outV.push(v);
          }
        }
      }
    }
    while (idx < events.length && events[idx][0] === pos) {
      const [, type, id] = events[idx];
      if (type === 0) active.set(id, intervals[id]);
      else active.delete(id);
      idx++;
    }
    prevPos = pos;
  }

  return {
    starts: Uint32Array.from(outS),
    ends: Uint32Array.from(outE),
    values: Uint32Array.from(outV),
  };
}

function flattenRangesV6Hi(intervals) {
  if (intervals.length === 0) {
    return {
      startHi: new BigUint64Array(0),
      endHi: new BigUint64Array(0),
      values: new Uint32Array(0),
    };
  }
  intervals.sort((a, b) => {
    if (a[0] < b[0]) return -1;
    if (a[0] > b[0]) return 1;
    if (b[3] !== a[3]) return b[3] - a[3];
    const spanA = a[1] - a[0];
    const spanB = b[1] - b[0];
    return spanA < spanB ? -1 : spanA > spanB ? 1 : 0;
  });

  const outS = [], outE = [], outV = [];
  for (const [s, e, v] of intervals) {
    if (outS.length === 0) {
      outS.push(s); outE.push(e); outV.push(v);
      continue;
    }
    const lastIdx = outS.length - 1;
    const lastE = outE[lastIdx];
    if (s > lastE) {
      if (outV[lastIdx] === v && lastE + 1n === s) {
        outE[lastIdx] = e;
      } else {
        outS.push(s); outE.push(e); outV.push(v);
      }
    } else if (e > lastE) {
      const trimmedS = lastE + 1n;
      if (outV[lastIdx] === v) {
        outE[lastIdx] = e;
      } else if (trimmedS <= e) {
        outS.push(trimmedS); outE.push(e); outV.push(v);
      }
    }
  }

  return {
    startHi: BigUint64Array.from(outS),
    endHi: BigUint64Array.from(outE),
    values: Uint32Array.from(outV),
  };
}

/**
 * 精确 128 位 IPv6 区间扫面线展平器（供 IPQ6F 索引生成，高优先级/更小跨度胜出）。
 */
function flattenRangesV6Full(intervals) {
  if (intervals.length === 0) {
    return {
      startHi: new BigUint64Array(0),
      startLo: new BigUint64Array(0),
      endHi: new BigUint64Array(0),
      endLo: new BigUint64Array(0),
      values: new Uint32Array(0),
    };
  }
  intervals.sort((a, b) => {
    if (a[0] < b[0]) return -1;
    if (a[0] > b[0]) return 1;
    if (b[3] !== a[3]) return b[3] - a[3];
    const spanA = a[1] - a[0];
    const spanB = b[1] - b[0];
    if (spanA < spanB) return -1;
    if (spanA > spanB) return 1;
    return a[2] - b[2];
  });

  let hasOverlap = false;
  for (let i = 1; i < intervals.length; i++) {
    if (intervals[i][0] <= intervals[i - 1][1]) {
      hasOverlap = true;
      break;
    }
  }

  const outS = [];
  const outE = [];
  const outV = [];
  const pushMerged = (s, e, v) => {
    const last = outS.length - 1;
    if (last >= 0 && outV[last] === v && outE[last] + 1n === s) {
      outE[last] = e;
    } else {
      outS.push(s);
      outE.push(e);
      outV.push(v);
    }
  };

  if (!hasOverlap) {
    for (const [s, e, v] of intervals) {
      pushMerged(s, e, v);
    }
  } else {
    const events = new Array(intervals.length * 2);
    for (let i = 0; i < intervals.length; i++) {
      events[i * 2] = [intervals[i][0], 0, i];
      events[i * 2 + 1] = [intervals[i][1] + 1n, 1, i];
    }
    events.sort((a, b) => {
      if (a[0] < b[0]) return -1;
      if (a[0] > b[0]) return 1;
      return a[1] - b[1];
    });

    const active = new Map();
    const pickWinner = () => {
      let best = null;
      for (const item of active.values()) {
        if (
          !best ||
          item[3] > best[3] ||
          (item[3] === best[3] && item[1] - item[0] < best[1] - best[0])
        ) {
          best = item;
        }
      }
      return best;
    };

    let idx = 0;
    let prevPos = null;
    while (idx < events.length) {
      const pos = events[idx][0];
      if (prevPos !== null && pos > prevPos && active.size > 0) {
        const winner = pickWinner();
        if (winner) {
          const s = prevPos;
          const e = pos - 1n;
          if (s <= e) pushMerged(s, e, winner[2]);
        }
      }
      while (idx < events.length && events[idx][0] === pos) {
        const [, type, id] = events[idx];
        if (type === 0) active.set(id, intervals[id]);
        else active.delete(id);
        idx++;
      }
      prevPos = pos;
    }
  }

  const count = outS.length;
  const startHi = new BigUint64Array(count);
  const startLo = new BigUint64Array(count);
  const endHi = new BigUint64Array(count);
  const endLo = new BigUint64Array(count);
  const values = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    startHi[i] = outS[i] >> 64n;
    startLo[i] = outS[i] & U64_MASK;
    endHi[i] = outE[i] >> 64n;
    endLo[i] = outE[i] & U64_MASK;
    values[i] = outV[i] >>> 0;
  }
  return { startHi, startLo, endHi, endLo, values };
}

async function streamLines(url, { gunzip = false, timeoutMs = 90000, retries = 3 } = {}, onLine) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let count = 0;
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        signal: controller.signal,
        headers: { 'User-Agent': USER_AGENT },
      });
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      let nodeStream = Readable.fromWeb(res.body);
      if (gunzip) nodeStream = nodeStream.pipe(zlib.createGunzip());
      const rl = readline.createInterface({ input: nodeStream, crlfDelay: Infinity });
      for await (const line of rl) {
        onLine(line);
        count++;
      }
      return count;
    } catch (err) {
      lastErr = err;
      if (attempt < retries && count === 0) {
        await new Promise((r) => setTimeout(r, 1000 * attempt));
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

function parseCsvRow(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

// ============================================================================
// 构建步骤
// ============================================================================

async function buildAsnDatasets(manifestSources) {
  console.log('[1/5] 构建 ASN 索引与元数据 (origin-asn + ipverse/as-metadata + Spamhaus ASN-DROP)...');
  const asnMeta = {};
  const asnTotalV4 = new Map();

  const v4Starts = [];
  const v4Ends = [];
  const v4Asns = [];
  await streamLines(URLS.originAsnV4, {}, (line) => {
    if (!line) return;
    const c1 = line.indexOf(',');
    const c2 = line.indexOf(',', c1 + 1);
    const c3 = line.indexOf(',', c2 + 1);
    if (c1 === -1 || c2 === -1 || c3 === -1) return;
    const start = Number(line.slice(0, c1));
    const end = Number(line.slice(c1 + 1, c2));
    const asn = Number(line.slice(c2 + 1, c3));
    if (!Number.isFinite(start) || !Number.isFinite(end) || !asn || end < start) return;
    let org = line.slice(c3 + 1).trim();
    if (org.startsWith('"') && org.endsWith('"')) org = org.slice(1, -1);

    if (
      v4Starts.length > 0 &&
      v4Asns[v4Asns.length - 1] === asn &&
      v4Ends[v4Ends.length - 1] + 1 === start
    ) {
      v4Ends[v4Ends.length - 1] = end;
    } else if (v4Starts.length === 0 || start > v4Ends[v4Ends.length - 1]) {
      v4Starts.push(start >>> 0);
      v4Ends.push(end >>> 0);
      v4Asns.push(asn >>> 0);
    }

    if (org && !asnMeta[asn]) {
      asnMeta[asn] = { o: org };
    }
  });

  const v6Intervals = [];
  try {
    await streamLines(URLS.originAsnV6, {}, (line) => {
      if (!line) return;
      const cols = parseCsvRow(line);
      if (cols.length < 4) return;
      const sHi = ipv6ToHi(cols[0]);
      const eHi = ipv6ToHi(cols[1]);
      const asn = Number(cols[2]);
      const org = (cols[3] || '').trim();
      if (sHi === null || eHi === null || !asn || sHi > eHi) return;
      v6Intervals.push([sHi, eHi, asn >>> 0, 1]);
      if (org && !asnMeta[asn]) asnMeta[asn] = { o: org };
    });
  } catch (err) {
    console.warn('  [warn] origin-asn-ipv6 失败:', err.message);
  }

  let ipverseCount = 0;
  let curAsn = null;
  try {
    await streamLines(URLS.ipverseAsMeta, {}, (line) => {
      const mAsn = /"asn":\s*(\d+)/.exec(line);
      if (mAsn) {
        curAsn = Number(mAsn[1]);
        return;
      }
      if (curAsn !== null && line.includes('"metadata":')) {
        const idx = line.indexOf('{');
        if (idx === -1) return;
        let jsonStr = line.slice(idx).trim();
        if (jsonStr.endsWith(',')) jsonStr = jsonStr.slice(0, -1);
        try {
          const meta = JSON.parse(jsonStr);
          const prev = asnMeta[curAsn] || { o: '' };
          const entry = { o: meta.description || prev.o || '' };
          if (meta.countryCode && meta.countryCode !== 'ZZ') entry.c = meta.countryCode;
          if (meta.category) entry.cat = meta.category;
          if (meta.networkRole) entry.r = meta.networkRole;
          if (meta.handle) entry.h = meta.handle;
          asnMeta[curAsn] = entry;
          ipverseCount++;
        } catch {
          // ignore
        }
        curAsn = null;
      }
    });
  } catch (err) {
    throw new Error(`ipverse/as-metadata 拉取失败: ${err.message}`, { cause: err });
  }
  if (ipverseCount < 80000) {
    throw new Error(
      `ipverse/as-metadata 记录数不足: ${ipverseCount} (要求 >= 80000)`
    );
  }

  // Spamhaus ASN-DROP
  let asnDropCount = 0;
  try {
    await streamLines(URLS.spamhausAsnDrop, { timeoutMs: 30000 }, (line) => {
      const s = line.trim();
      if (!s || !s.startsWith('{')) return;
      try {
        const obj = JSON.parse(s);
        if (typeof obj.asn === 'number' && obj.asn > 0) {
          if (!asnMeta[obj.asn]) asnMeta[obj.asn] = { o: obj.asname || `AS${obj.asn}` };
          asnMeta[obj.asn].drop = true;
          asnDropCount++;
        }
      } catch {
        // ignore metadata lines
      }
    });
  } catch (err) {
    console.warn('  [warn] Spamhaus ASN-DROP 失败:', err.message);
  }

  const startsU32 = Uint32Array.from(v4Starts);
  const endsU32 = Uint32Array.from(v4Ends);
  const asnsU32 = Uint32Array.from(v4Asns);

  // 基于去重合并后的 v4Starts/v4Ends/v4Asns 区间精确累加各 ASN 全量宣告 IPv4 总数
  for (let i = 0; i < startsU32.length; i++) {
    const asn = asnsU32[i];
    const span = endsU32[i] - startsU32[i] + 1;
    asnTotalV4.set(asn, (asnTotalV4.get(asn) || 0) + span);
  }

  fs.writeFileSync(
    path.join(STAGING_DIR, 'asn-v4.bin'),
    encodeRangeIndexV4(startsU32, endsU32, asnsU32)
  );
  const v6Flat = flattenRangesV6Hi(v6Intervals);
  fs.writeFileSync(
    path.join(STAGING_DIR, 'asn-v6.bin'),
    encodeRangeIndexV6Hi(v6Flat.startHi, v6Flat.endHi, v6Flat.values)
  );

  manifestSources['origin-asn'] = {
    records: startsU32.length + v6Flat.startHi.length,
    license: 'PDDL v1.0',
    url: 'https://github.com/sapics/ip-location-db',
  };
  manifestSources['ipverse-as-metadata'] = {
    records: ipverseCount,
    license: 'CC0-1.0',
    url: 'https://github.com/ipverse/as-metadata',
  };
  if (asnDropCount > 0) {
    manifestSources['spamhaus-asndrop'] = {
      records: asnDropCount,
      license: 'Spamhaus Free Fair Use',
      url: 'https://www.spamhaus.org/drop/',
    };
  }
  console.log(
    `  ✓ ASN v4=${startsU32.length}, v6=${v6Flat.startHi.length}, meta=${Object.keys(asnMeta).length} (ipverse=${ipverseCount}, asndrop=${asnDropCount})`
  );

  return { asnMeta, asnTotalV4, startsU32, endsU32, asnsU32 };
}

async function buildGeoDatasets(manifestSources, countryMap, countryCodes) {
  console.log('[2/5] 构建三库离线归属地索引 (MaxMind GeoLite2 + DB-IP Lite + sapics/user-country)...');
  const geoStringMap = new Map();
  const geoStrings = [];
  const gl2StringMap = new Map();
  const gl2Strings = [];

  function internGeo(cc, region, city) {
    const key = `${cc}|${region}|${city}`;
    let id = geoStringMap.get(key);
    if (id === undefined) {
      id = geoStrings.length;
      geoStringMap.set(key, id);
      geoStrings.push(key);
    }
    return id;
  }

  function internGeoLite2(cc, region, city) {
    const key = `${cc}|${region}|${city}`;
    let id = gl2StringMap.get(key);
    if (id === undefined) {
      id = gl2Strings.length;
      gl2StringMap.set(key, id);
      gl2Strings.push(key);
    }
    return id;
  }

  function internCountry(cc) {
    const u = (cc || '').trim().toUpperCase();
    if (!u || u.length !== 2 || u === 'ZZ') return null;
    let id = countryMap.get(u);
    if (id === undefined) {
      id = countryCodes.length;
      countryMap.set(u, id);
      countryCodes.push(u);
    }
    return id;
  }

  // 2.0 MaxMind GeoLite2 City v4 & Country v6 (主流基准地理库，CC BY-SA 4.0)
  const gl2V4Starts = [], gl2V4Ends = [], gl2V4Vals = [];
  try {
    await streamLines(URLS.geolite2CityV4, { gunzip: true, timeoutMs: 120000 }, (line) => {
      if (!line) return;
      const cols = parseCsvRow(line);
      if (cols.length < 6) return;
      const start = Number(cols[0]);
      const end = Number(cols[1]);
      const cc = (cols[2] || '').trim().toUpperCase();
      if (!Number.isFinite(start) || !Number.isFinite(end) || !cc || cc === 'ZZ') return;
      const region = (cols[3] || '').trim();
      const city = (cols[5] || '').trim();
      const locId = internGeoLite2(cc, region, city);

      if (
        gl2V4Starts.length > 0 &&
        gl2V4Vals[gl2V4Vals.length - 1] === locId &&
        gl2V4Ends[gl2V4Ends.length - 1] + 1 === start
      ) {
        gl2V4Ends[gl2V4Ends.length - 1] = end;
      } else if (gl2V4Starts.length === 0 || start > gl2V4Ends[gl2V4Ends.length - 1]) {
        gl2V4Starts.push(start >>> 0);
        gl2V4Ends.push(end >>> 0);
        gl2V4Vals.push(locId >>> 0);
      }
    });
  } catch (err) {
    console.warn('  [warn] geolite2-city-ipv4 失败:', err.message);
  }

  const gl2V6Intervals = [];
  try {
    await streamLines(URLS.geolite2CountryV6, {}, (line) => {
      if (!line) return;
      const cols = line.split(',');
      if (cols.length < 3) return;
      const sHi = ipv6ToHi(cols[0]);
      const eHi = ipv6ToHi(cols[1]);
      const ccId = internCountry(cols[2]);
      if (sHi === null || eHi === null || ccId === null || sHi > eHi) return;
      gl2V6Intervals.push([sHi, eHi, ccId, 1]);
    });
  } catch (err) {
    console.warn('  [warn] geolite2-country-ipv6 失败:', err.message);
  }

  // 2a. DB-IP Lite City v4
  const v4Starts = [], v4Ends = [], v4Vals = [];
  await streamLines(URLS.dbipCityV4, { gunzip: true, timeoutMs: 120000 }, (line) => {
    if (!line) return;
    const cols = parseCsvRow(line);
    if (cols.length < 6) return;
    const start = Number(cols[0]);
    const end = Number(cols[1]);
    const cc = (cols[2] || '').trim().toUpperCase();
    if (!Number.isFinite(start) || !Number.isFinite(end) || !cc || cc === 'ZZ') return;
    const region = (cols[3] || '').trim();
    const city = (cols[5] || '').trim();
    const locId = internGeo(cc, region, city);

    if (
      v4Starts.length > 0 &&
      v4Vals[v4Vals.length - 1] === locId &&
      v4Ends[v4Ends.length - 1] + 1 === start
    ) {
      v4Ends[v4Ends.length - 1] = end;
    } else if (v4Starts.length === 0 || start > v4Ends[v4Ends.length - 1]) {
      v4Starts.push(start >>> 0);
      v4Ends.push(end >>> 0);
      v4Vals.push(locId >>> 0);
    }
  });

  // 2b. DB-IP Lite Country v6
  const v6Intervals = [];
  try {
    await streamLines(URLS.dbipCountryV6, {}, (line) => {
      if (!line) return;
      const cols = line.split(',');
      if (cols.length < 3) return;
      const sHi = ipv6ToHi(cols[0]);
      const eHi = ipv6ToHi(cols[1]);
      const ccId = internCountry(cols[2]);
      if (sHi === null || eHi === null || ccId === null || sHi > eHi) return;
      v6Intervals.push([sHi, eHi, ccId, 1]);
    });
  } catch (err) {
    console.warn('  [warn] dbip-country-ipv6 失败:', err.message);
  }

  // 2c. sapics/user-country v4/v6 (PDDL，第二离线地理对比源)
  const g2V4S = [], g2V4E = [], g2V4V = [];
  try {
    await streamLines(URLS.userCountryV4, {}, (line) => {
      if (!line) return;
      const c1 = line.indexOf(',');
      const c2 = line.indexOf(',', c1 + 1);
      if (c1 === -1 || c2 === -1) return;
      const start = Number(line.slice(0, c1));
      const end = Number(line.slice(c1 + 1, c2));
      const ccId = internCountry(line.slice(c2 + 1));
      if (!Number.isFinite(start) || !Number.isFinite(end) || ccId === null) return;
      if (
        g2V4S.length > 0 &&
        g2V4V[g2V4V.length - 1] === ccId &&
        g2V4E[g2V4E.length - 1] + 1 === start
      ) {
        g2V4E[g2V4E.length - 1] = end;
      } else if (g2V4S.length === 0 || start > g2V4E[g2V4E.length - 1]) {
        g2V4S.push(start >>> 0);
        g2V4E.push(end >>> 0);
        g2V4V.push(ccId >>> 0);
      }
    });
  } catch (err) {
    console.warn('  [warn] user-country-ipv4 失败:', err.message);
  }

  const g2V6Intervals = [];
  try {
    await streamLines(URLS.userCountryV6, {}, (line) => {
      if (!line) return;
      const cols = line.split(',');
      if (cols.length < 3) return;
      const sHi = ipv6ToHi(cols[0]);
      const eHi = ipv6ToHi(cols[1]);
      const ccId = internCountry(cols[2]);
      if (sHi === null || eHi === null || ccId === null || sHi > eHi) return;
      g2V6Intervals.push([sHi, eHi, ccId, 1]);
    });
  } catch (err) {
    console.warn('  [warn] user-country-ipv6 失败:', err.message);
  }

  const gl2V6Flat = flattenRangesV6Hi(gl2V6Intervals);
  if (gl2V4Starts.length > 0) {
    fs.writeFileSync(
      path.join(STAGING_DIR, 'geo-geolite2-v4.bin'),
      encodeRangeIndexV4(
        Uint32Array.from(gl2V4Starts),
        Uint32Array.from(gl2V4Ends),
        Uint32Array.from(gl2V4Vals)
      )
    );
    fs.writeFileSync(
      path.join(STAGING_DIR, 'geo-geolite2-strings.json'),
      JSON.stringify(gl2Strings)
    );
  }
  if (gl2V6Flat.startHi.length > 0) {
    fs.writeFileSync(
      path.join(STAGING_DIR, 'geo-geolite2-v6.bin'),
      encodeRangeIndexV6Hi(gl2V6Flat.startHi, gl2V6Flat.endHi, gl2V6Flat.values)
    );
  }

  fs.writeFileSync(
    path.join(STAGING_DIR, 'geo-v4.bin'),
    encodeRangeIndexV4(Uint32Array.from(v4Starts), Uint32Array.from(v4Ends), Uint32Array.from(v4Vals))
  );
  fs.writeFileSync(path.join(STAGING_DIR, 'geo-strings.json'), JSON.stringify(geoStrings));
  const v6Flat = flattenRangesV6Hi(v6Intervals);
  fs.writeFileSync(
    path.join(STAGING_DIR, 'geo-v6.bin'),
    encodeRangeIndexV6Hi(v6Flat.startHi, v6Flat.endHi, v6Flat.values)
  );

  fs.writeFileSync(
    path.join(STAGING_DIR, 'geo2-v4.bin'),
    encodeRangeIndexV4(Uint32Array.from(g2V4S), Uint32Array.from(g2V4E), Uint32Array.from(g2V4V))
  );
  const g2V6Flat = flattenRangesV6Hi(g2V6Intervals);
  fs.writeFileSync(
    path.join(STAGING_DIR, 'geo2-v6.bin'),
    encodeRangeIndexV6Hi(g2V6Flat.startHi, g2V6Flat.endHi, g2V6Flat.values)
  );

  if (gl2V4Starts.length > 0 || gl2V6Flat.startHi.length > 0) {
    manifestSources['maxmind-geolite2'] = {
      records: gl2V4Starts.length + gl2V6Flat.startHi.length,
      license: 'CC BY-SA 4.0 (MaxMind GeoLite2)',
      url: 'https://www.maxmind.com/',
    };
  }
  manifestSources['dbip-lite'] = {
    records: v4Starts.length + v6Flat.startHi.length,
    license: 'CC BY 4.0 (DB-IP.com)',
    url: 'https://db-ip.com/',
  };
  manifestSources['sapics-user-country'] = {
    records: g2V4S.length + g2V6Flat.startHi.length,
    license: 'PDDL v1.0',
    url: 'https://github.com/sapics/ip-location-db',
  };
  console.log(
    `  ✓ GeoLite2 v4=${gl2V4Starts.length} (${gl2Strings.length} cities), v6=${gl2V6Flat.startHi.length}; DB-IP v4=${v4Starts.length} (${geoStrings.length} cities), v6=${v6Flat.startHi.length}; user-country v4=${g2V4S.length}, v6=${g2V6Flat.startHi.length}`
  );
}

function parseRirDate(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (
    year < 1970 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return `${m[1]}-${m[2]}-${m[3]}`;
}

async function buildRirDelegatedDatasets(manifestSources, countryMap, countryCodes) {
  console.log('[3/5] 构建 RIR 登记国索引与 ASN 分配日期 (ARIN/RIPE/APNIC/LACNIC/AFRINIC)...');

  function internCountry(cc) {
    const u = (cc || '').trim().toUpperCase();
    if (!u || u.length !== 2 || u === 'ZZ' || u === 'EU') return null;
    let id = countryMap.get(u);
    if (id === undefined) {
      id = countryCodes.length;
      countryMap.set(u, id);
      countryCodes.push(u);
    }
    return id;
  }

  const v4Intervals = [];
  const v6Intervals = [];
  const asnAllocDates = new Map();

  await Promise.all(
    URLS.rirDelegated.map(async ([rir, url]) => {
      try {
        await streamLines(url, { timeoutMs: 60000 }, (line) => {
          if (!line || line.startsWith('#')) return;
          const parts = line.split('|');
          if (parts.length < 7) return;
          const cc = parts[1];
          const type = parts[2];
          const startStr = parts[3];
          const valueStr = parts[4];
          const dateStr = parts[5];
          const status = parts[6];
          if (status !== 'allocated' && status !== 'assigned') return;

          if (type === 'asn') {
            const startAsn = Number(startStr);
            const count = Number(valueStr);
            const allocDate = parseRirDate(dateStr);
            if (
              allocDate &&
              Number.isInteger(startAsn) &&
              startAsn > 0 &&
              Number.isInteger(count) &&
              count >= 1 &&
              count <= 100000
            ) {
              for (let i = 0; i < count; i++) {
                const asn = startAsn + i;
                const prev = asnAllocDates.get(asn);
                if (!prev || allocDate < prev) {
                  asnAllocDates.set(asn, allocDate);
                }
              }
            }
            return;
          }

          const ccId = internCountry(cc);
          if (ccId === null) return;

          if (type === 'ipv4') {
            const start = ipv4ToInt(startStr);
            const count = Number(valueStr);
            if (start === null || !Number.isFinite(count) || count <= 0) return;
            const end = Math.min(0xffffffff, start + count - 1) >>> 0;
            v4Intervals.push([start, end, ccId, 1]);
          } else if (type === 'ipv6') {
            const prefix = Number(valueStr);
            const range = cidrV6ToHiRange(`${startStr}/${prefix}`);
            if (!range) return;
            v6Intervals.push([range[0], range[1], ccId, 1]);
          }
        });
      } catch (err) {
        console.warn(`  [warn] RIR ${rir} 失败:`, err.message);
      }
    })
  );

  const v4Flat = flattenRangesV4(v4Intervals);
  const v6Flat = flattenRangesV6Hi(v6Intervals);

  fs.writeFileSync(
    path.join(STAGING_DIR, 'reg-v4.bin'),
    encodeRangeIndexV4(v4Flat.starts, v4Flat.ends, v4Flat.values)
  );
  fs.writeFileSync(
    path.join(STAGING_DIR, 'reg-v6.bin'),
    encodeRangeIndexV6Hi(v6Flat.startHi, v6Flat.endHi, v6Flat.values)
  );

  manifestSources['rir-delegated'] = {
    records: v4Flat.starts.length + v6Flat.startHi.length,
    license: 'Public RIR Delegated Stats',
    url: 'https://www.nro.net/about/rirs/statistics/',
  };
  console.log(
    `  ✓ RIR Registered Country v4=${v4Flat.starts.length}, v6=${v6Flat.startHi.length}, asnDates=${asnAllocDates.size}`
  );
  return asnAllocDates;
}

async function buildRiskDatasets(manifestSources, asnLookup) {
  console.log('[4/5] 构建黑名单、Tor 出口、DROP、/24 邻居污染与 ASN 污染统计...');
  const ipFlagMap = new Map();
  const torV6Set = new Set();
  const asnFlaggedCounts = new Map();

  let ipsumCount = 0;
  let bitwireOutCount = 0;
  let bitwireInCount = 0;
  let torCount = 0;
  let dropCount = 0;
  let dropV6Count = 0;
  let avastelCount = 0;
  let blocklistDeV4Count = 0;
  let blocklistDeV6Count = 0;

  const blocklistDeV4Set = new Set();
  const dropV6Intervals = [];
  const riskV6Intervals = [];

  function bumpAsnPollution(ipInt, weight = 1) {
    const asn = lookupRangeArraysV4(
      asnLookup.startsU32,
      asnLookup.endsU32,
      asnLookup.asnsU32,
      ipInt
    );
    if (asn) {
      asnFlaggedCounts.set(asn, (asnFlaggedCounts.get(asn) || 0) + weight);
    }
  }

  // 4a. stamparm/ipsum (Unlicense)
  try {
    await streamLines(URLS.ipsum, {}, (line) => {
      if (!line || line.startsWith('#')) return;
      const parts = line.trim().split(/\s+/);
      if (parts.length < 2) return;
      const ip = ipv4ToInt(parts[0]);
      const hits = Math.min(15, Math.max(1, Number(parts[1]) || 1));
      if (ip === null) return;
      const prev = ipFlagMap.get(ip) || 0;
      const nextHits = Math.max(prev & RISK_FLAG_IPSUM_MASK, hits);
      ipFlagMap.set(ip, (prev & ~RISK_FLAG_IPSUM_MASK) | nextHits);
      ipsumCount++;
      bumpAsnPollution(ip, hits >= 3 ? 2 : 1);
    });
  } catch (err) {
    console.warn('  [warn] ipsum 失败:', err.message);
  }

  // 4b. bitwire outbound (高置信 C2/Botnet)
  try {
    await streamLines(URLS.bitwireOutbound, {}, (line) => {
      const s = line.trim();
      if (!s || s.startsWith('#')) return;
      const ip = ipv4ToInt(s);
      if (ip === null) return;
      ipFlagMap.set(ip, (ipFlagMap.get(ip) || 0) | RISK_FLAG_BITWIRE_OUT);
      bitwireOutCount++;
      bumpAsnPollution(ip, 1);
    });
  } catch (err) {
    console.warn('  [warn] bitwire outbound 失败:', err.message);
  }

  // 4c. bitwire inbound (仅记入单 IP 软标记，不污染 /24 统计)
  try {
    await streamLines(URLS.bitwireInbound, { timeoutMs: 90000 }, (line) => {
      const s = line.trim();
      if (!s || s.startsWith('#')) return;
      const ip = ipv4ToInt(s);
      if (ip === null) return;
      ipFlagMap.set(ip, (ipFlagMap.get(ip) || 0) | RISK_FLAG_BITWIRE_IN);
      bitwireInCount++;
    });
  } catch (err) {
    console.warn('  [warn] bitwire inbound 失败:', err.message);
  }

  // 4d. SecOps Tor Exit List (MIT)
  try {
    await streamLines(URLS.torExit, {}, (line) => {
      const s = line.trim();
      if (!s || s.startsWith('#')) return;
      const ip4 = ipv4ToInt(s);
      if (ip4 !== null) {
        ipFlagMap.set(ip4, (ipFlagMap.get(ip4) || 0) | RISK_FLAG_TOR_EXIT);
        torCount++;
        bumpAsnPollution(ip4, 3);
      } else if (s.includes(':')) {
        torV6Set.add(s.toLowerCase());
        torCount++;
      }
    });
  } catch (err) {
    console.warn('  [warn] tor-exit-nodes 失败:', err.message);
  }

  // 4e. Spamhaus DROP + Spamhaus DROPv6 + avastel proxy-bot
  const dropIntervals = [];
  try {
    await streamLines(URLS.spamhausDrop, { timeoutMs: 30000 }, (line) => {
      const s = line.trim();
      if (!s || s.startsWith(';')) return;
      const cidr = s.split(';')[0].trim();
      const r = cidrV4ToRange(cidr);
      if (r) {
        dropIntervals.push([r[0], r[1], DROP_FLAG_SPAMHAUS, 2]);
        dropCount++;
      }
    });
  } catch (err) {
    console.warn('  [warn] Spamhaus DROP 失败:', err.message);
  }

  // 4f. Spamhaus DROPv6 (精确 128 位 IPv6 区间编码至 drop-v6.bin)
  try {
    await streamLines(URLS.spamhausDropV6, { timeoutMs: 30000 }, (line) => {
      const s = line.trim();
      if (!s || s.startsWith(';') || s.startsWith('#')) return;
      const cidr = s.split(';')[0].trim();
      const r = cidrV6ToFullRange(cidr);
      if (r) {
        dropV6Intervals.push([r[0], r[1], DROP_FLAG_SPAMHAUS, 2]);
        dropV6Count++;
      }
    });
  } catch (err) {
    console.warn('  [warn] Spamhaus DROPv6 失败（可选容错）:', err.message);
  }

  try {
    await streamLines(URLS.avastelBot, { timeoutMs: 30000 }, (line) => {
      const s = line.trim();
      if (!s || s.startsWith('#') || s.startsWith('ip_address')) return;
      const first = s.split(';')[0].trim();
      if (first.includes('/')) {
        const r = cidrV4ToRange(first);
        if (r) {
          dropIntervals.push([r[0], r[1], DROP_FLAG_BOT_PROXY, 1]);
          avastelCount++;
        }
      } else {
        const ip = ipv4ToInt(first);
        if (ip !== null) {
          ipFlagMap.set(ip, (ipFlagMap.get(ip) || 0) | RISK_FLAG_BOT_PROXY);
          avastelCount++;
        }
      }
    });
  } catch (err) {
    console.warn('  [warn] avastel proxy-bot 失败:', err.message);
  }

  // 4g. Blocklist.de 全量实时攻击源（IPv4 并入 risk-v4.bin，IPv6 精确 128 位写入 risk-v6.bin）
  try {
    await streamLines(URLS.blocklistDe, { timeoutMs: 60000 }, (line) => {
      const s = line.trim();
      if (!s || s.startsWith('#')) return;
      if (s.includes(':')) {
        const r = cidrV6ToFullRange(s);
        if (r) {
          riskV6Intervals.push([r[0], r[1], RISK_V6_FLAG_BLOCKLIST_DE, 1]);
          blocklistDeV6Count++;
        }
      } else {
        const cleanV4 = s.endsWith('/32') ? s.slice(0, -3) : s;
        const ip = ipv4ToInt(cleanV4);
        if (ip !== null) {
          if (!blocklistDeV4Set.has(ip)) {
            blocklistDeV4Set.add(ip);
            bumpAsnPollution(ip, 1);
          }
          blocklistDeV4Count++;
        }
      }
    });
  } catch (err) {
    console.warn('  [warn] Blocklist.de 失败（可选容错）:', err.message);
  }

  const sortedIps = Array.from(ipFlagMap.keys()).sort((a, b) => a - b);
  const ipsArr = new Uint32Array(sortedIps.length);
  const flagsArr = new Uint8Array(sortedIps.length);

  // /24 邻居污染仅统计高精准单 IP 威胁（ipsum >= 1 / bitwire outbound / tor / bot-proxy），
  // 排除 bitwire inbound 380 万全量扫描杂讯，严格防止误伤干净网段！
  const net24Map = new Map();
  for (let i = 0; i < sortedIps.length; i++) {
    const ip = sortedIps[i];
    const flag = ipFlagMap.get(ip);
    ipsArr[i] = ip;
    flagsArr[i] = flag;

    const ipsumHits = flag & RISK_FLAG_IPSUM_MASK;
    const isBitwireOut = (flag & RISK_FLAG_BITWIRE_OUT) !== 0;
    const isTor = (flag & RISK_FLAG_TOR_EXIT) !== 0;
    const isBot = (flag & RISK_FLAG_BOT_PROXY) !== 0;

    if (ipsumHits >= 1 || isBitwireOut || isTor || isBot) {
      const prefix24 = (ip >>> 8) >>> 0;
      const isHigh = ipsumHits >= 3 || isBitwireOut || isTor;
      const packed = net24Map.get(prefix24) || 0;
      const total = Math.min(255, (packed & 0xff) + 1);
      const high = Math.min(255, ((packed >>> 8) & 0xff) + (isHigh ? 1 : 0));
      net24Map.set(prefix24, (high << 8) | total);
    }
  }

  const sortedNet24 = Array.from(net24Map.keys()).sort((a, b) => a - b);
  const net24Keys = new Uint32Array(sortedNet24.length);
  const net24Counts = new Uint16Array(sortedNet24.length);
  for (let i = 0; i < sortedNet24.length; i++) {
    net24Keys[i] = sortedNet24[i];
    net24Counts[i] = net24Map.get(sortedNet24[i]);
  }

  const sortedBlocklistDeV4 = Uint32Array.from(
    Array.from(blocklistDeV4Set).sort((a, b) => a - b)
  );

  fs.writeFileSync(
    path.join(STAGING_DIR, 'risk-v4.bin'),
    encodeRiskIndexV4(ipsArr, flagsArr, net24Keys, net24Counts, sortedBlocklistDeV4)
  );
  fs.writeFileSync(
    path.join(STAGING_DIR, 'tor-v6.json'),
    JSON.stringify(Array.from(torV6Set))
  );

  const dropFlat = flattenRangesV4(dropIntervals);
  fs.writeFileSync(
    path.join(STAGING_DIR, 'drop-v4.bin'),
    encodeRangeIndexV4(dropFlat.starts, dropFlat.ends, dropFlat.values)
  );

  const dropV6Flat = flattenRangesV6Full(dropV6Intervals);
  fs.writeFileSync(
    path.join(STAGING_DIR, 'drop-v6.bin'),
    encodeRangeIndexV6Full(
      dropV6Flat.startHi,
      dropV6Flat.startLo,
      dropV6Flat.endHi,
      dropV6Flat.endLo,
      dropV6Flat.values
    )
  );

  const riskV6Flat = flattenRangesV6Full(riskV6Intervals);
  fs.writeFileSync(
    path.join(STAGING_DIR, 'risk-v6.bin'),
    encodeRangeIndexV6Full(
      riskV6Flat.startHi,
      riskV6Flat.startLo,
      riskV6Flat.endHi,
      riskV6Flat.endLo,
      riskV6Flat.values
    )
  );

  manifestSources['stamparm-ipsum'] = {
    records: ipsumCount,
    license: 'Unlicense',
    url: 'https://github.com/stamparm/ipsum',
  };
  manifestSources['bitwire-ipblocklist'] = {
    records: bitwireOutCount + bitwireInCount,
    license: 'MIT',
    url: 'https://github.com/bitwire-it/ipblocklist',
  };
  manifestSources['tor-exit-nodes'] = {
    records: torCount,
    license: 'MIT',
    url: 'https://github.com/SecOps-Institute/Tor-IP-Addresses',
  };
  if (dropCount > 0) {
    manifestSources['spamhaus-drop'] = {
      records: dropCount,
      license: 'Spamhaus Free Fair Use',
      url: 'https://www.spamhaus.org/drop/',
    };
  }
  if (dropV6Count > 0) {
    manifestSources['spamhaus-dropv6'] = {
      records: dropV6Count,
      license: 'Spamhaus Free Fair Use',
      url: 'https://www.spamhaus.org/drop/',
    };
  }
  if (avastelCount > 0) {
    manifestSources['avastel-proxy-bot'] = {
      records: avastelCount,
      license: 'MIT',
      url: 'https://github.com/antoinevastel/avastel-bot-ips-lists',
    };
  }
  if (blocklistDeV4Count + blocklistDeV6Count > 0) {
    manifestSources['blocklist-de'] = {
      records: blocklistDeV4Count + blocklistDeV6Count,
      license: 'Blocklist.de Free Public Feed',
      url: 'https://www.blocklist.de/',
    };
  }
  console.log(
    `  ✓ Risk uniqueIPs=${sortedIps.length} (ipsum=${ipsumCount}, bwOut=${bitwireOutCount}, bwIn=${bitwireInCount}, tor=${torCount}, drop=${dropCount}, dropV6=${dropV6Flat.startHi.length}, avastel=${avastelCount}, blocklistDeV4=${sortedBlocklistDeV4.length}, blocklistDeV6=${riskV6Flat.startHi.length}), /24 nets=${sortedNet24.length}`
  );

  return asnFlaggedCounts;
}

async function buildCloudAndVpnDatasets(manifestSources, asnLookup, asnFlaggedCounts) {
  console.log('[5/5] 构建云厂商、机房、Apple Private Relay 与商业 VPN 索引...');
  const providerMap = new Map();
  const providers = [];

  function internProvider(name) {
    const clean = (name || 'Hosting').trim();
    let id = providerMap.get(clean);
    if (id === undefined) {
      id = providers.length;
      providerMap.set(clean, id);
      providers.push(clean);
    }
    return id;
  }

  function packCloudVal(kindFlags, providerName) {
    const pid = internProvider(providerName);
    return (((kindFlags & 0xff) << 16) | (pid & 0xffff)) >>> 0;
  }

  const v4Intervals = [];
  const v6Intervals = [];

  // 5a. X4BNet Datacenter & VPN 列表 (prio 0 / prio 2，低于精确品牌源避免覆盖品牌名，带容错)
  let x4bnetDcCount = 0;
  try {
    const x4bDcVal = packCloudVal(CLOUD_KIND_DATACENTER, 'Datacenter (X4BNet)');
    await streamLines(URLS.x4bnetDatacenterV4, { timeoutMs: 45000 }, (line) => {
      const s = line.trim();
      if (!s || s.startsWith('#')) return;
      const r = cidrV4ToRange(s);
      if (r) {
        v4Intervals.push([r[0], r[1], x4bDcVal, 0]);
        x4bnetDcCount++;
      }
    });
  } catch (err) {
    console.warn('  [warn] X4BNet Datacenter 失败（可选容错）:', err.message);
  }

  let x4bnetVpnCount = 0;
  try {
    const x4bVpnVal = packCloudVal(CLOUD_KIND_VPN | CLOUD_KIND_DATACENTER, 'X4BNet VPN');
    await streamLines(URLS.x4bnetVpnV4, { timeoutMs: 45000 }, (line) => {
      const s = line.trim();
      if (!s || s.startsWith('#')) return;
      const r = cidrV4ToRange(s);
      if (r) {
        v4Intervals.push([r[0], r[1], x4bVpnVal, 2]);
        x4bnetVpnCount++;
      }
    });
  } catch (err) {
    console.warn('  [warn] X4BNet VPN 失败（可选容错）:', err.message);
  }

  // 5b. detect-radar cloud-ip.csv.gz (MIT；通用 hosting=1，精确品牌=3，CDN=4；IPv6 精确 128 位)
  let detectRadarCount = 0;
  try {
    await streamLines(URLS.detectRadarCloud, { gunzip: true, timeoutMs: 90000 }, (line) => {
      if (!line || line.startsWith('provider,')) return;
      const cols = parseCsvRow(line);
      if (cols.length < 2) return;
      const rawProv = (cols[0] || '').trim().toLowerCase();
      const cidr = (cols[1] || '').trim();
      const service = (cols[3] || '').trim();
      if (!cidr) return;

      const isGeneric = rawProv === 'hosting';
      const isCdn = CDN_PROVIDERS.has(rawProv);
      const display = isGeneric
        ? service || 'Hosting / Datacenter'
        : rawProv === 'aws' || rawProv === 'gcp' || rawProv === 'ovh'
          ? rawProv.toUpperCase()
          : rawProv.charAt(0).toUpperCase() + rawProv.slice(1);
      const flags = CLOUD_KIND_DATACENTER | (isCdn ? CLOUD_KIND_CDN_EDGE : 0);
      const prio = isGeneric ? 1 : isCdn ? 4 : 3;
      const val = packCloudVal(flags, display);

      if (cidr.includes(':')) {
        const r = cidrV6ToFullRange(cidr);
        if (r) { v6Intervals.push([r[0], r[1], val, prio]); detectRadarCount++; }
      } else {
        const r = cidrV4ToRange(cidr);
        if (r) { v4Intervals.push([r[0], r[1], val, prio]); detectRadarCount++; }
      }
    });
  } catch (err) {
    console.warn('  [warn] detect-radar cloud-ip 失败:', err.message);
  }

  // 5c. rezmoss/cloud-provider-ip-addresses (CC0，跳过 apple_private_relay / tor / 爬虫段)
  let rezmossCount = 0;
  try {
    await streamLines(URLS.rezmossCloud, { timeoutMs: 60000 }, (line) => {
      if (!line || line.startsWith('cidr,')) return;
      const cols = parseCsvRow(line);
      if (cols.length < 3) return;
      const cidr = (cols[0] || '').trim();
      const rawProv = (cols[2] || '').trim().toLowerCase();
      if (!cidr || !rawProv || SKIP_REZMOSS_PROVIDERS.has(rawProv)) return;
      const isCdn = CDN_PROVIDERS.has(rawProv);
      const display =
        rawProv === 'aws' || rawProv === 'gcp' || rawProv === 'ovh'
          ? rawProv.toUpperCase()
          : rawProv.charAt(0).toUpperCase() + rawProv.slice(1);
      const flags = CLOUD_KIND_DATACENTER | (isCdn ? CLOUD_KIND_CDN_EDGE : 0);
      const prio = isCdn ? 4 : 3;
      const val = packCloudVal(flags, display);

      if (cidr.includes(':')) {
        const r = cidrV6ToFullRange(cidr);
        if (r) { v6Intervals.push([r[0], r[1], val, prio]); rezmossCount++; }
      } else {
        const r = cidrV4ToRange(cidr);
        if (r) { v4Intervals.push([r[0], r[1], val, prio]); rezmossCount++; }
      }
    });
  } catch (err) {
    console.warn('  [warn] rezmoss 失败:', err.message);
  }

  // 5d. Joe12387/open-source-vpn-ip-lists (CC0, prio=6，精确 128 位 IPv6，同时计入 ASN 污染密度)
  let vpnCount = 0;
  await Promise.all(
    URLS.joeVpnLists.map(async ([name, file]) => {
      try {
        const val = packCloudVal(CLOUD_KIND_VPN | CLOUD_KIND_DATACENTER, name);
        await streamLines(`${URLS.joeVpnBase}${file}`, { timeoutMs: 30000 }, (line) => {
          const s = line.trim();
          if (!s || s.startsWith('#')) return;
          if (s.includes(':')) {
            const r = cidrV6ToFullRange(s);
            if (r) { v6Intervals.push([r[0], r[1], val, 6]); vpnCount++; }
          } else {
            const r = cidrV4ToRange(s);
            if (r) {
              v4Intervals.push([r[0], r[1], val, 6]);
              vpnCount++;
              if (r[0] === r[1]) {
                const asn = lookupRangeArraysV4(
                  asnLookup.startsU32,
                  asnLookup.endsU32,
                  asnLookup.asnsU32,
                  r[0]
                );
                if (asn) {
                  asnFlaggedCounts.set(asn, (asnFlaggedCounts.get(asn) || 0) + 1);
                }
              }
            }
          }
        });
      } catch (err) {
        console.warn(`  [warn] VPN list ${name} 失败:`, err.message);
      }
    })
  );

  // 5e. Cloudflare WARP 官方消费端出口段 (prio=7，高于普通 Cloudflare CDN Edge，剥离 CDN Anycast 豁免)
  let warpCount = 0;
  const warpVal = packCloudVal(CLOUD_KIND_WARP | CLOUD_KIND_DATACENTER, 'Cloudflare WARP');
  for (const cidr of CLOUDFLARE_WARP_CIDRS_V4) {
    const r = cidrV4ToRange(cidr);
    if (r) {
      v4Intervals.push([r[0], r[1], warpVal, 7]);
      warpCount++;
    }
  }
  for (const cidr of CLOUDFLARE_WARP_CIDRS_V6) {
    const r = cidrV6ToFullRange(cidr);
    if (r) {
      v6Intervals.push([r[0], r[1], warpVal, 7]);
      warpCount++;
    }
  }

  // 5f. Apple Private Relay CSV (prio=8，仅覆盖 Apple 官方精确出口，超时自动回退 rezmoss 镜像)
  let appleCount = 0;
  const relayVal = packCloudVal(CLOUD_KIND_RELAY, 'Apple Private Relay');
  try {
    await streamLines(URLS.appleRelay, { timeoutMs: 30000 }, (line) => {
      if (!line) return;
      const comma = line.indexOf(',');
      const cidr = (comma === -1 ? line : line.slice(0, comma)).trim();
      if (!cidr || cidr.startsWith('#')) return;
      if (cidr.includes(':')) {
        const r = cidrV6ToFullRange(cidr);
        if (r) { v6Intervals.push([r[0], r[1], relayVal, 8]); appleCount++; }
      } else {
        const r = cidrV4ToRange(cidr);
        if (r) { v4Intervals.push([r[0], r[1], relayVal, 8]); appleCount++; }
      }
    });
  } catch (err) {
    console.warn('  [warn] Apple Private Relay 官方源超时，切换 rezmoss 镜像:', err.message);
    try {
      await streamLines(URLS.appleRelayFallback, { timeoutMs: 30000 }, (line) => {
        const cidr = line.trim();
        if (!cidr || cidr.startsWith('#')) return;
        const r = cidrV4ToRange(cidr);
        if (r) { v4Intervals.push([r[0], r[1], relayVal, 8]); appleCount++; }
      });
    } catch (err2) {
      console.warn('  [warn] Apple Relay 备选镜像也失败:', err2.message);
    }
  }

  const v4Flat = flattenRangesV4(v4Intervals);
  const v6Flat = flattenRangesV6Full(v6Intervals);

  fs.writeFileSync(
    path.join(STAGING_DIR, 'cloud-v4.bin'),
    encodeRangeIndexV4(v4Flat.starts, v4Flat.ends, v4Flat.values)
  );
  fs.writeFileSync(
    path.join(STAGING_DIR, 'cloud-v6.bin'),
    encodeRangeIndexV6Full(
      v6Flat.startHi,
      v6Flat.startLo,
      v6Flat.endHi,
      v6Flat.endLo,
      v6Flat.values
    )
  );
  fs.writeFileSync(
    path.join(STAGING_DIR, 'cloud-providers.json'),
    JSON.stringify(providers)
  );

  manifestSources['detect-radar-cloud'] = {
    records: detectRadarCount,
    license: 'MIT',
    url: 'https://github.com/harrisonwang/detect-radar',
  };
  manifestSources['rezmoss-cloud'] = {
    records: rezmossCount,
    license: 'CC0-1.0',
    url: 'https://github.com/rezmoss/cloud-provider-ip-addresses',
  };
  manifestSources['apple-private-relay'] = {
    records: appleCount,
    license: 'Public (Apple)',
    url: 'https://mask-api.icloud.com/egress-ip-ranges.csv',
  };
  manifestSources['open-source-vpn-lists'] = {
    records: vpnCount,
    license: 'CC0-1.0',
    url: 'https://github.com/Joe12387/open-source-vpn-ip-lists',
  };
  manifestSources['cloudflare-warp'] = {
    records: warpCount,
    license: 'Cloudflare Official Public Ranges',
    url: 'https://developers.cloudflare.com/cloudflare-one/connections/connect-devices/warp/',
  };
  if (x4bnetVpnCount > 0) {
    manifestSources['x4bnet-vpn'] = {
      records: x4bnetVpnCount,
      license: 'Unlicense (X4BNet)',
      url: 'https://github.com/X4BNet/lists_vpn',
    };
  }
  if (x4bnetDcCount > 0) {
    manifestSources['x4bnet-datacenter'] = {
      records: x4bnetDcCount,
      license: 'Unlicense (X4BNet)',
      url: 'https://github.com/X4BNet/lists_vpn',
    };
  }
  console.log(
    `  ✓ Cloud/Relay/VPN/WARP v4=${v4Flat.starts.length}, v6=${v6Flat.startHi.length} (detect-radar=${detectRadarCount}, rezmoss=${rezmossCount}, apple=${appleCount}, joeVpn=${vpnCount}, x4bVpn=${x4bnetVpnCount}, x4bDc=${x4bnetDcCount}, warp=${warpCount})`
  );
}

async function fetchAvastel1dCommitDateFallback() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(URLS.avastel1dCommitsApi, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/vnd.github+json',
      },
    });
    if (!res.ok) return null;
    const commits = await res.json();
    const rawDate =
      commits?.[0]?.commit?.committer?.date || commits?.[0]?.commit?.author?.date || null;
    return typeof rawDate === 'string' && rawDate.length >= 10 ? rawDate.slice(0, 10) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 构建独立 avastel 1 天名单最近 7 天并集索引（avastel-1d.bin，magic='IPQA'）。
 *
 * 严格隔离规则（Plan B §2.2）：
 * - 绝不写入 risk-v4.bin / drop-v4.bin，绝不复用 5 天名单的 BOT_PROXY 标志，不影响 /24 邻居污染或 ASN 污染密度。
 * - `lastObserved` 严格按上游快照日期（YYYY-MM-DD）记录，重复下载同一份快照绝不续期。
 * - 内部快照哈希状态文件保存在 `DATA_DIR` 外部（默认 `.cache/avastel-1d-state.json`），绝不混入公开发布目录。
 */
async function buildAvastel1dDataset(manifestSources) {
  console.log('[6/6] 构建独立 avastel 1 天名单最近 7 天并集 (avastel-1d.bin，独立非计分字段)...');

  const prevDir = process.env.IPQC_AVASTEL_PREV_DIR || DATA_DIR;
  const stateFile =
    process.env.IPQC_AVASTEL_STATE_FILE ||
    path.join(process.cwd(), '.cache', 'avastel-1d-state.json');

  let previousV4Map = new Map();
  const prevBinPath = path.join(prevDir, 'avastel-1d.bin');
  if (fs.existsSync(prevBinPath)) {
    try {
      previousV4Map = decodeAvastel1dBinaryToMap(fs.readFileSync(prevBinPath));
    } catch (err) {
      console.warn(`  [warn] 读取旧 avastel-1d.bin 失败（忽略旧快照）: ${err.message}`);
    }
  }

  let previousV6Map = new Map();
  const prevV6Path = path.join(prevDir, 'avastel-1d-v6.json');
  if (fs.existsSync(prevV6Path)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(prevV6Path, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === 'string') previousV6Map.set(k.toLowerCase(), v);
        }
      }
    } catch (err) {
      console.warn(`  [warn] 读取旧 avastel-1d-v6.json 失败（忽略旧快照）: ${err.message}`);
    }
  }

  let previousSnapshotsMeta = {};
  if (fs.existsSync(stateFile)) {
    try {
      const stateJson = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (stateJson && typeof stateJson.snapshots === 'object' && stateJson.snapshots) {
        previousSnapshotsMeta = stateJson.snapshots;
      }
    } catch (err) {
      console.warn(`  [warn] 读取 avastel 1d 状态文件失败: ${err.message}`);
    }
  }

  let incoming = null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90000);
    let text = '';
    let lastModified = null;
    try {
      const res = await fetch(URLS.avastel1d, {
        redirect: 'follow',
        signal: controller.signal,
        headers: { 'User-Agent': USER_AGENT },
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} for ${URLS.avastel1d}`);
      }
      lastModified = res.headers.get('last-modified');
      text = await res.text();
    } finally {
      clearTimeout(timer);
    }

    let parsed = parseAvastel1dText(text, { httpLastModified: lastModified });
    if (!parsed.snapshotDate) {
      const commitDate = await fetchAvastel1dCommitDateFallback();
      parsed = parseAvastel1dText(text, {
        httpLastModified: lastModified,
        fallbackUpstreamDate: commitDate,
      });
    }
    incoming = parsed;
  } catch (err) {
    console.warn('  [warn] avastel 1d 拉取失败（保留 7 天内未过期历史并集）:', err.message);
  }

  const merged = mergeAvastel1dRollingWindow({
    previousV4Map,
    previousV6Map,
    previousSnapshotsMeta,
    incoming,
    windowDays: AVASTEL_1D_WINDOW_DAYS,
  });

  if (merged.incomingSkippedReason) {
    console.warn(
      `  [warn] avastel 1d 跳过入库（${merged.incomingSkippedReason}）：无法确认上游快照日期，拒绝用本机时间续期`
    );
  }

  if (merged.v4Map.size > 0) {
    fs.writeFileSync(
      path.join(STAGING_DIR, 'avastel-1d.bin'),
      encodeAvastel1dBinary(merged.v4Map)
    );
  }
  if (merged.v6Map.size > 0) {
    const v6Obj = Object.fromEntries(Array.from(merged.v6Map.entries()).sort());
    fs.writeFileSync(
      path.join(STAGING_DIR, 'avastel-1d-v6.json'),
      JSON.stringify(v6Obj)
    );
  }

  // 内部快照状态文件写到 DATA_DIR 外部，避免随公开发布包泄露
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(
      stateFile,
      JSON.stringify(
        {
          version: 1,
          windowDays: AVASTEL_1D_WINDOW_DAYS,
          updatedAt: new Date().toISOString(),
          latestSnapshotDate: merged.latestSnapshotDate,
          snapshots: merged.snapshotsMeta,
        },
        null,
        2
      )
    );
  } catch (err) {
    console.warn(`  [warn] 写入 avastel 1d 内部状态文件失败: ${err.message}`);
  }

  const totalRecords = merged.v4Map.size + merged.v6Map.size;
  if (totalRecords > 0) {
    manifestSources['avastel-1d'] = {
      records: totalRecords,
      updatedAt: merged.latestSnapshotDate || undefined,
      license: 'MIT',
      url: 'https://github.com/antoinevastel/avastel-bot-ips-lists',
    };
  }

  console.log(
    `  ✓ avastel-1d 7天并集完成: v4=${merged.v4Map.size}, v6=${merged.v6Map.size}, latestSnapshot=${merged.latestSnapshotDate ?? 'none'}, duplicate=${merged.duplicateSnapshot}, pruned=${merged.prunedCount}`
  );
}

/**
 * 覆盖目标目录前对暂存区数据集执行覆盖率与代表样本硬门槛自检。
 */
function verifyStagedDatasets(stagingDir, asnMeta) {
  const metaEntries = Object.values(asnMeta);
  const totalMeta = metaEntries.length;
  if (totalMeta === 0) {
    throw new Error('质量门禁失败: asnMeta 为空');
  }

  let catCount = 0;
  let rCount = 0;
  let tvCount = 0;
  let adCount = 0;
  for (const entry of metaEntries) {
    if (typeof entry?.cat === 'string' && entry.cat.length > 0) catCount++;
    if (typeof entry?.r === 'string' && entry.r.length > 0) rCount++;
    if (typeof entry?.tv === 'number' && entry.tv > 0) tvCount++;
    if (typeof entry?.ad === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(entry.ad)) adCount++;
  }
  const catRatio = catCount / totalMeta;
  const rRatio = rCount / totalMeta;

  if (catCount < 80000 || catRatio < 0.7) {
    throw new Error(
      `质量门禁失败: asnMeta.cat 覆盖不足 (${catCount}/${totalMeta} = ${(catRatio * 100).toFixed(2)}%, 要求 >= 80,000 且 >= 70%)`
    );
  }
  if (rCount < 50000 || rRatio < 0.5) {
    throw new Error(
      `质量门禁失败: asnMeta.r 覆盖不足 (${rCount}/${totalMeta} = ${(rRatio * 100).toFixed(2)}%, 要求 >= 50,000 且 >= 50%)`
    );
  }
  if (tvCount < 70000) {
    throw new Error(
      `质量门禁失败: asnMeta.tv 全量宣告 IPv4 覆盖不足 (${tvCount}, 要求 >= 70,000)`
    );
  }
  if (adCount < 50000) {
    throw new Error(
      `质量门禁失败: asnMeta.ad RIR ASN 分配日期覆盖不足 (${adCount}, 要求 >= 50,000)`
    );
  }

  const asnV4 = decodeRangeIndexV4Buffer(
    fs.readFileSync(path.join(stagingDir, 'asn-v4.bin')),
    'asn-v4.bin'
  );
  const asnV6 = decodeRangeIndexV6HiBuffer(
    fs.readFileSync(path.join(stagingDir, 'asn-v6.bin'))
  );

  const probe2914 = lookupRangeArraysV4(
    asnV4.starts,
    asnV4.ends,
    asnV4.values,
    ipv4ToInt('129.250.35.250')
  );
  const meta2914 = asnMeta[2914];
  if (
    probe2914 !== 2914 ||
    meta2914?.cat !== 'isp' ||
    meta2914?.r !== 'tier1_transit' ||
    !(meta2914?.tv > 0)
  ) {
    throw new Error(
      `质量门禁失败: 骨干样本 129.250.35.250 校验异常 (asn=${probe2914}, cat=${meta2914?.cat}, r=${meta2914?.r}, tv=${meta2914?.tv})`
    );
  }

  const probe9506 = lookupRangeArraysV4(
    asnV4.starts,
    asnV4.ends,
    asnV4.values,
    ipv4ToInt('116.14.10.5')
  );
  const meta9506 = asnMeta[9506];
  if (
    probe9506 !== 9506 ||
    meta9506?.cat !== 'isp' ||
    meta9506?.r !== 'access_provider' ||
    !(meta9506?.tv > 0)
  ) {
    throw new Error(
      `质量门禁失败: 接入运营商样本 116.14.10.5 校验异常 (asn=${probe9506}, cat=${meta9506?.cat}, r=${meta9506?.r}, tv=${meta9506?.tv})`
    );
  }

  const probe13335 = lookupRangeArraysV6Hi(
    asnV6.startHi,
    asnV6.endHi,
    asnV6.values,
    ipv6ToHi('2606:4700:4700::1111')
  );
  const meta13335 = asnMeta[13335];
  if (probe13335 !== 13335 || meta13335?.cat !== 'hosting' || !(meta13335?.tv > 0)) {
    throw new Error(
      `质量门禁失败: IPv6 样本 2606:4700:4700::1111 校验异常 (asn=${probe13335}, cat=${meta13335?.cat}, tv=${meta13335?.tv})`
    );
  }

  // 校验 IPQ6F 精确 128 位二进制头与 WARP 剥离规则
  const cloudV4 = decodeRangeIndexV4Buffer(
    fs.readFileSync(path.join(stagingDir, 'cloud-v4.bin')),
    'cloud-v4.bin'
  );
  const cloudV6 = decodeRangeIndexV6FullBuffer(
    fs.readFileSync(path.join(stagingDir, 'cloud-v6.bin')),
    'cloud-v6.bin'
  );
  decodeRangeIndexV6FullBuffer(
    fs.readFileSync(path.join(stagingDir, 'drop-v6.bin')),
    'drop-v6.bin'
  );
  decodeRangeIndexV6FullBuffer(
    fs.readFileSync(path.join(stagingDir, 'risk-v6.bin')),
    'risk-v6.bin'
  );

  const warpV4Val = lookupRangeArraysV4(
    cloudV4.starts,
    cloudV4.ends,
    cloudV4.values,
    ipv4ToInt('104.28.198.10')
  );
  const warpV4Flags = warpV4Val !== null ? (warpV4Val >>> 16) & 0xff : 0;
  if ((warpV4Flags & CLOUD_KIND_WARP) === 0 || (warpV4Flags & CLOUD_KIND_CDN_EDGE) !== 0) {
    throw new Error(`质量门禁失败: WARP 样本 104.28.198.10 标志异常 (flags=0x${warpV4Flags.toString(16)})`);
  }
  const dnsV4Val = lookupRangeArraysV4(
    cloudV4.starts,
    cloudV4.ends,
    cloudV4.values,
    ipv4ToInt('1.1.1.1')
  );
  if (dnsV4Val !== null && (((dnsV4Val >>> 16) & 0xff) & CLOUD_KIND_WARP) !== 0) {
    throw new Error('质量门禁失败: 公共 DNS 1.1.1.1 误标 CLOUD_KIND_WARP');
  }

  const warpV6Val = lookupRangeArraysV6Full(cloudV6, ipv6ToFull('2a09:bac1::1'));
  const warpV6Flags = warpV6Val !== null ? (warpV6Val >>> 16) & 0xff : 0;
  if ((warpV6Flags & CLOUD_KIND_WARP) === 0 || (warpV6Flags & CLOUD_KIND_CDN_EDGE) !== 0) {
    throw new Error(`质量门禁失败: WARP IPv6 样本 2a09:bac1::1 标志异常 (flags=0x${warpV6Flags.toString(16)})`);
  }
  const dnsV6Val = lookupRangeArraysV6Full(cloudV6, ipv6ToFull('2606:4700:4700::1111'));
  if (dnsV6Val !== null && (((dnsV6Val >>> 16) & 0xff) & CLOUD_KIND_WARP) !== 0) {
    throw new Error('质量门禁失败: 公共 DNS 2606:4700:4700::1111 误标 CLOUD_KIND_WARP');
  }

  // 可选校验独立 avastel-1d.bin（IPQA 魔数与日期表）
  const avastel1dPath = path.join(stagingDir, 'avastel-1d.bin');
  if (fs.existsSync(avastel1dPath)) {
    const a1dMap = decodeAvastel1dBinaryToMap(fs.readFileSync(avastel1dPath));
    if (a1dMap.size === 0) {
      throw new Error('质量门禁失败: avastel-1d.bin 存在但条目为空');
    }
  }

  console.log(
    `  ✓ 离线质量门禁通过: asnMeta=${totalMeta}, cat=${catCount} (${(catRatio * 100).toFixed(2)}%), r=${rCount} (${(rRatio * 100).toFixed(2)}%), tv=${tvCount}, ad=${adCount}`
  );
  console.log(
    `  ✓ 代表样本校验通过: 129.250.35.250->AS2914(${meta2914.cat}/${meta2914.r}), 116.14.10.5->AS9506(${meta9506.cat}/${meta9506.r}), 2606:4700:4700::1111->AS13335(${meta13335.cat}), WARP=0x${warpV4Flags.toString(16)}`
  );
}

async function main() {
  const t0 = Date.now();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(STAGING_DIR, { recursive: true });

  const manifestSources = {};
  const countryMap = new Map();
  const countryCodes = [];

  try {
    const asnBundle = await buildAsnDatasets(manifestSources);
    await buildGeoDatasets(manifestSources, countryMap, countryCodes);
    const asnAllocDates = await buildRirDelegatedDatasets(
      manifestSources,
      countryMap,
      countryCodes
    );

    fs.writeFileSync(
      path.join(STAGING_DIR, 'country-codes.json'),
      JSON.stringify(countryCodes)
    );

    const asnFlaggedCounts = await buildRiskDatasets(manifestSources, asnBundle);
    await buildCloudAndVpnDatasets(manifestSources, asnBundle, asnFlaggedCounts);
    await buildAvastel1dDataset(manifestSources);

    // 写入所有有宣告 IPv4 的 ASN 全量去重总数 (tv) 与 RIR 分配日期 (ad)
    let totalV4Asns = 0;
    for (const [asn, totalV4] of asnBundle.asnTotalV4.entries()) {
      if (totalV4 <= 0) continue;
      if (!asnBundle.asnMeta[asn]) {
        asnBundle.asnMeta[asn] = { o: '' };
      }
      asnBundle.asnMeta[asn].tv = totalV4;
      totalV4Asns++;
    }

    let allocDateAsns = 0;
    for (const [asn, ad] of asnAllocDates.entries()) {
      if (asnBundle.asnMeta[asn]) {
        asnBundle.asnMeta[asn].ad = ad;
        allocDateAsns++;
      }
    }

    // 写入自研 ASN 污染密度指标到 asn-meta.json
    let scoredAsns = 0;
    for (const [asn, flagged] of asnFlaggedCounts.entries()) {
      const totalV4 = asnBundle.asnTotalV4.get(asn) || 0;
      if (totalV4 < 256) continue;
      const meta = asnBundle.asnMeta[asn];
      if (!meta) continue;
      const pd = Math.min(10000, Math.round((flagged / totalV4) * 10000));
      if (pd > 0 || flagged >= 5) {
        meta.fc = flagged;
        meta.pd = pd;
        scoredAsns++;
      }
    }
    fs.writeFileSync(
      path.join(STAGING_DIR, 'asn-meta.json'),
      JSON.stringify(asnBundle.asnMeta)
    );
    console.log(
      `  ✓ ASN 元数据扩展完成: tv=${totalV4Asns}, ad=${allocDateAsns}, 自研污染指数=${scoredAsns}`
    );

    const manifest = {
      version: 2,
      builtAt: new Date().toISOString(),
      sources: manifestSources,
    };
    fs.writeFileSync(
      path.join(STAGING_DIR, 'manifest.json'),
      JSON.stringify(manifest, null, 2)
    );

    verifyStagedDatasets(STAGING_DIR, asnBundle.asnMeta);

    const files = fs.readdirSync(STAGING_DIR).filter((f) => f !== 'manifest.json');
    for (const file of files) {
      fs.renameSync(path.join(STAGING_DIR, file), path.join(DATA_DIR, file));
    }
    fs.renameSync(
      path.join(STAGING_DIR, 'manifest.json'),
      path.join(DATA_DIR, 'manifest.json')
    );
    fs.rmSync(STAGING_DIR, { recursive: true, force: true });

    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`\n✅ 离线索引构建完成 (${elapsed}s) -> ${DATA_DIR}`);
  } catch (err) {
    fs.rmSync(STAGING_DIR, { recursive: true, force: true });
    console.error('\n❌ 离线索引构建失败:', err);
    process.exit(1);
  }
}

main();
