import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AVASTEL_1D_MAGIC,
  decodeAvastel1dIndexV4,
  encodeAvastel1dIndexV4,
  encodeRangeIndexV4,
  encodeRiskIndexV4,
  lookupAvastel1dV4,
  RISK_FLAG_BOT_PROXY,
} from '@/lib/datasets/binary-format';
import { ipv4ToInt, parseIp } from '@/lib/datasets/ip-utils';
import { DatasetStore } from '@/lib/datasets/store';
import { evaluateIpReport } from '@/lib/scoring';
import {
  decodeAvastel1dBinaryToMap,
  encodeAvastel1dBinary,
  mergeAvastel1dRollingWindow,
  parseAvastel1dText,
} from '../../../../scripts/own-library/avastel-1d-lib.mjs';

describe('avastel 1-day independent binary index & 7-day rolling window (Plan B §2.2)', () => {
  it('encodes, decodes, and binary-searches Avastel1dIndexV4 (magic=IPQA)', () => {
    const ip1 = ipv4ToInt('198.51.100.10')!;
    const ip2 = ipv4ToInt('203.0.113.20')!;
    const ip3 = ipv4ToInt('198.51.100.5')!;

    const buf = encodeAvastel1dIndexV4([
      { ipInt: ip1, lastObserved: '2026-12-08' },
      { ipInt: ip2, lastObserved: '2026-12-10' },
      { ipInt: ip3, lastObserved: '2026-12-04' },
      // 同 IP 出现更新的快照日期时保留较新日期
      { ipInt: ip1, lastObserved: '2026-12-09' },
    ]);

    expect(buf.toString('ascii', 0, 4)).toBe(AVASTEL_1D_MAGIC);
    const decoded = decodeAvastel1dIndexV4(buf);
    expect(decoded.ipCount).toBe(3);
    expect(decoded.dates).toEqual(['2026-12-04', '2026-12-09', '2026-12-10']);
    expect(lookupAvastel1dV4(decoded, ip1)).toBe('2026-12-09');
    expect(lookupAvastel1dV4(decoded, ip2)).toBe('2026-12-10');
    expect(lookupAvastel1dV4(decoded, ip3)).toBe('2026-12-04');
    expect(lookupAvastel1dV4(decoded, ipv4ToInt('198.51.100.99')!)).toBeNull();

    // 验证 scripts/own-library/avastel-1d-lib.mjs 与 TypeScript 解码器二进制完全兼容
    const roundTripMap = decodeAvastel1dBinaryToMap(buf);
    expect(roundTripMap.get(ip1)).toBe('2026-12-09');
    const reEncoded = encodeAvastel1dBinary(roundTripMap);
    expect(lookupAvastel1dV4(decodeAvastel1dIndexV4(reEncoded), ip2)).toBe('2026-12-10');
  });

  it('rejects malformed avastel-1d binary headers or invalid date formats', () => {
    expect(() =>
      encodeAvastel1dIndexV4([{ ipInt: ipv4ToInt('198.51.100.1')!, lastObserved: '2026/12/10' }])
    ).toThrow();
    expect(() => decodeAvastel1dIndexV4(Buffer.from('NOPE000000000000000000000000'))).toThrow();
  });

  it('parses upstream snapshot date strictly from header/HTTP/commit and never fabricates today', () => {
    const sampleWithHeader = [
      '# Avastel 1 day proxy bots IPs',
      '# Last update: 2026-12-09T01:03:54.705897Z',
      '# Number of proxy IPs: 2',
      '',
      'ip_address;autonomous_system',
      '198.51.100.11;Example ISP',
      '203.0.113.22;Another ISP',
    ].join('\n');

    const parsed = parseAvastel1dText(sampleWithHeader);
    expect(parsed.snapshotDate).toBe('2026-12-09');
    expect(parsed.ipv4s).toHaveLength(2);

    const noDateSample = 'ip_address;autonomous_system\n198.51.100.11;Example ISP\n';
    const parsedNoDate = parseAvastel1dText(noDateSample);
    expect(parsedNoDate.snapshotDate).toBeNull();

    const parsedHttpDate = parseAvastel1dText(noDateSample, {
      httpLastModified: 'Wed, 09 Dec 2026 01:05:00 GMT',
    });
    expect(parsedHttpDate.snapshotDate).toBe('2026-12-09');
  });

  it('maintains 7-day rolling union and NEVER renews lastObserved when re-downloading the same snapshot', () => {
    const ipDay3 = ipv4ToInt('198.51.100.3')!;
    const ipDay4 = ipv4ToInt('198.51.100.4')!;
    const ipDay10 = ipv4ToInt('198.51.100.10')!;

    // 1. 构造历史 8 天前（12-03）与 7 天内（12-04）的记录
    const prevV4 = new Map<number, string>([
      [ipDay3, '2026-12-03'],
      [ipDay4, '2026-12-04'],
    ]);

    const snapshotDec10Text = [
      '# Last update: 2026-12-10T01:03:54Z',
      'ip_address;autonomous_system',
      '198.51.100.10;ISP A',
    ].join('\n');
    const incomingDec10 = parseAvastel1dText(snapshotDec10Text);

    const mergedDay10 = mergeAvastel1dRollingWindow({
      previousV4Map: prevV4,
      previousSnapshotsMeta: {},
      incoming: incomingDec10,
      referenceDate: '2026-12-10',
      windowDays: 7,
    });

    // 12-03 距离 12-10 已满 7 天被淘汰；12-04（第 6 天）和 12-10（第 0 天）保留
    expect(mergedDay10.v4Map.has(ipDay3)).toBe(false);
    expect(mergedDay10.v4Map.get(ipDay4)).toBe('2026-12-04');
    expect(mergedDay10.v4Map.get(ipDay10)).toBe('2026-12-10');
    expect(mergedDay10.duplicateSnapshot).toBe(false);

    // 2. 次日（2026-12-12）重复下载完全相同的 12-10 快照：绝不能续期为 2026-12-12！
    const redownloadedSame = parseAvastel1dText(snapshotDec10Text);
    const mergedDay12 = mergeAvastel1dRollingWindow({
      previousV4Map: mergedDay10.v4Map,
      previousSnapshotsMeta: mergedDay10.snapshotsMeta,
      incoming: redownloadedSame,
      referenceDate: '2026-12-12',
      windowDays: 7,
    });

    expect(mergedDay12.duplicateSnapshot).toBe(true);
    // 严格保持上游快照日 2026-12-10，绝不续期到 2026-12-12
    expect(mergedDay12.v4Map.get(ipDay10)).toBe('2026-12-10');
    // 12-04 距离 12-12 已 8 天，被自然淘汰
    expect(mergedDay12.v4Map.has(ipDay4)).toBe(false);

    // 3. 即使上游临时把文件头日期改为更新日期但内容 SHA-256 完全一致，哈希查重也能防止假续期
    const sameHashNoRenewal = mergeAvastel1dRollingWindow({
      previousV4Map: mergedDay12.v4Map,
      previousSnapshotsMeta: mergedDay12.snapshotsMeta,
      incoming: {
        ...redownloadedSame,
        snapshotDate: '2026-12-13',
      },
      referenceDate: '2026-12-13',
      windowDays: 7,
    });
    expect(sameHashNoRenewal.duplicateSnapshot).toBe(true);
    expect(sameHashNoRenewal.v4Map.get(ipDay10)).toBe('2026-12-10');
  });

  it('populates OfflineLookupResult.risk.avastel1d independently without setting BOT_PROXY or changing purity score', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-avastel1d-test-'));
    try {
      const targetIp = '73.158.20.42';
      const targetInt = ipv4ToInt(targetIp)!;
      const bot5dIp = '73.158.20.99';
      const bot5dInt = ipv4ToInt(bot5dIp)!;

      fs.writeFileSync(
        path.join(tmpDir, 'asn-v4.bin'),
        encodeRangeIndexV4(
          Uint32Array.from([ipv4ToInt('73.158.20.0')!]),
          Uint32Array.from([ipv4ToInt('73.158.20.255')!]),
          Uint32Array.from([7922])
        )
      );
      fs.writeFileSync(
        path.join(tmpDir, 'asn-meta.json'),
        JSON.stringify({
          '7922': { o: 'Comcast Cable', c: 'US', cat: 'isp', r: 'access_provider', tv: 42193664 },
        })
      );
      // risk-v4.bin 仅放 5 天名单 IP（BOT_PROXY），绝不包含 1 天名单的 targetIp
      fs.writeFileSync(
        path.join(tmpDir, 'risk-v4.bin'),
        encodeRiskIndexV4(
          Uint32Array.from([bot5dInt]),
          Uint8Array.from([RISK_FLAG_BOT_PROXY]),
          Uint32Array.from([(bot5dInt >>> 8) >>> 0]),
          Uint16Array.from([1])
        )
      );
      fs.writeFileSync(
        path.join(tmpDir, 'avastel-1d.bin'),
        encodeAvastel1dIndexV4([{ ipInt: targetInt, lastObserved: '2026-12-09' }])
      );
      fs.writeFileSync(
        path.join(tmpDir, 'avastel-1d-v6.json'),
        JSON.stringify({ '2606:4700:4700::88': '2026-12-10' })
      );
      fs.writeFileSync(
        path.join(tmpDir, 'manifest.json'),
        JSON.stringify({ version: 2, builtAt: '2026-12-10T02:00:00Z', sources: {} })
      );

      const store = new DatasetStore(tmpDir);
      const hit1d = store.lookup(targetIp);
      expect(hit1d.risk.avastel1d).toEqual({
        matched: true,
        source: 'avastel_1d',
        lastObserved: '2026-12-09',
      });
      // 严禁复用 5 天名单的 BOT_PROXY
      expect(hit1d.risk.isBotProxy).toBe(false);

      // 5 天名单继续维持原有 isBotProxy=true，不误触发 avastel1d
      const hit5d = store.lookup(bot5dIp);
      expect(hit5d.risk.isBotProxy).toBe(true);
      expect(hit5d.risk.avastel1d).toBeNull();

      // IPv6 独立 1 天名单查询
      const hitV6 = store.lookup('2606:4700:4700::88');
      expect(hitV6.risk.avastel1d).toEqual({
        matched: true,
        source: 'avastel_1d',
        lastObserved: '2026-12-10',
      });
      expect(hitV6.risk.isBotProxy).toBe(false);

      // 验收（Plan B §2.2）：只命中 1 天名单时，评分器分数与封顶和无 1 天名单完全一致
      const parsedTarget = parseIp(targetIp)!;
      const without1d = { ...hit1d, risk: { ...hit1d.risk, avastel1d: null } };
      const reportWith1d = evaluateIpReport({ parsed: parsedTarget, offline: hit1d });
      const reportWithout1d = evaluateIpReport({ parsed: parsedTarget, offline: without1d });
      expect(reportWith1d.score.value).toBe(reportWithout1d.score.value);
      expect(reportWith1d.score.appliedCap).toEqual(reportWithout1d.score.appliedCap);
      expect(reportWith1d.flags.isBotProxy).toBe(false);
      expect(reportWith1d.flags.isProxy).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
