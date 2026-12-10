/**
 * Unbound 直连 DNSBL 查询器 + RFC 5782 周期自检引擎：
 * - 通过 Node dns.promises.Resolver 直连容器内网 Unbound（[UNBOUND_HOST:UNBOUND_PORT]）；
 * - 支持 11 家活跃 DNSBL 源（含 zen.spamhaus.org、auth.spamrats.com 等，绝不接入已停服的 SORBS）；
 * - 完整支持 IPv4（4 段倒序）与 IPv6（完整 32 位 nibble 倒序）；
 * - 启动时与每 10 分钟执行 RFC 5782 阳性点（127.0.0.2）与阴性点（127.0.0.1）双点探活，
 *   对返回 127.255.255.*、全阳性劫持或超时的 zone 自动标为 unhealthy 移出有效分母。
 */

import dns from 'node:dns';
import net from 'node:net';
import { buildIntelCacheKey, type EngineStorage } from './db';
import { ipToReversedDnsLabels, type ParsedIp } from './ip-utils';
import { InFlightCoalescer } from './resilience';
import type { DnsblCategory, DnsblSummaryStats, DnsblZoneResult } from './types';

export const DNSBL_PARSER_VERSION = 2;
export const RFC5782_INTERVAL_MS = 10 * 60 * 1000;
const DNSBL_QUERY_TIMEOUT_MS = 1200;
const DNSBL_CACHE_TTL_MS = 30 * 60 * 1000;

export interface UnboundDnsblZoneSpec {
  id: string;
  zone: string;
  name: string;
  defaultCategory: DnsblCategory;
  supportsIpv6: boolean;
}

export const UNBOUND_DNSBL_ZONES: readonly UnboundDnsblZoneSpec[] = [
  { id: 'spamhaus_zen', zone: 'zen.spamhaus.org', name: 'Spamhaus ZEN', defaultCategory: 'attack', supportsIpv6: true },
  { id: 'spamrats_auth', zone: 'auth.spamrats.com', name: 'SpamRats Auth', defaultCategory: 'attack', supportsIpv6: false },
  { id: 'blocklist_de', zone: 'bl.blocklist.de', name: 'Blocklist.de', defaultCategory: 'attack', supportsIpv6: true },
  { id: 'dronebl', zone: 'dnsbl.dronebl.org', name: 'DroneBL', defaultCategory: 'attack', supportsIpv6: true },
  { id: 'spamcop', zone: 'bl.spamcop.net', name: 'SpamCop', defaultCategory: 'mail_policy', supportsIpv6: false },
  { id: 'barracuda', zone: 'b.barracudacentral.org', name: 'Barracuda', defaultCategory: 'mail_policy', supportsIpv6: false },
  { id: 'zerospam', zone: 'bl.0spam.org', name: '0spam', defaultCategory: 'mail_policy', supportsIpv6: true },
  { id: 'justspam', zone: 'dnsbl.justspam.org', name: 'JustSpam', defaultCategory: 'mail_policy', supportsIpv6: false },
  { id: 'dan_torexit', zone: 'torexit.dan.me.uk', name: 'dan.me.uk Tor Exit', defaultCategory: 'tor_exit', supportsIpv6: true },
  { id: 's5h', zone: 'all.s5h.net', name: 'S5H', defaultCategory: 'mail_policy', supportsIpv6: true },
  { id: 'uceprotect', zone: 'dnsbl-1.uceprotect.net', name: 'UCEPROTECT L1', defaultCategory: 'mail_policy', supportsIpv6: false },
];

export interface ZoneHealthState {
  zoneId: string;
  zone: string;
  healthy: boolean;
  reason: string | null;
  checkedAt: string | null;
  positiveCodes?: string[];
  negativeStatus?: string;
}

export interface DnsResolve4Like {
  resolve4(hostname: string): Promise<string[]>;
}

const LOOPBACK_IPV4_RE = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function isValidLoopbackCode(raw: string): boolean {
  const m = LOOPBACK_IPV4_RE.exec(raw.trim());
  if (!m) return false;
  for (let i = 1; i <= 3; i += 1) {
    const seg = m[i];
    if (seg.length > 1 && seg.startsWith('0')) return false;
    const n = Number(seg);
    if (!Number.isInteger(n) || n < 0 || n > 255) return false;
  }
  return true;
}

export function buildDnsblQueryName(parsed: ParsedIp, zone: string): string | null {
  const labels = ipToReversedDnsLabels(parsed);
  if (!labels) return null;
  return `${labels}.${zone}`;
}

function makeCodeRange(prefix: string, start: number, end: number): Set<string> {
  const set = new Set<string>();
  for (let i = start; i <= end; i += 1) set.add(`${prefix}.${i}`);
  return set;
}

const BLOCKLIST_DE_CODES = makeCodeRange('127.0.0', 2, 23);
const ZEROSPAM_CODES = makeCodeRange('127.0.0', 2, 9);
const DRONEBL_PROXY_CODES = new Set(['127.0.0.8', '127.0.0.9', '127.0.0.10', '127.0.0.11', '127.0.0.14', '127.0.0.19']);
const DRONEBL_ATTACK_CODES = new Set(['127.0.0.3', '127.0.0.5', '127.0.0.6', '127.0.0.7', '127.0.0.13', '127.0.0.16', '127.0.0.18']);
const DRONEBL_INFO_CODES = new Set(['127.0.0.12', '127.0.0.15', '127.0.0.17']);
const ZEN_ATTACK_CODES = new Set(['127.0.0.2', '127.0.0.3', '127.0.0.9']);
const ZEN_PROXY_CODES = new Set(['127.0.0.4', '127.0.0.5', '127.0.0.6', '127.0.0.7']);
const ZEN_POLICY_CODES = new Set(['127.0.0.10', '127.0.0.11']);
const SPAMRATS_CODES = new Set(['127.0.0.2', '127.0.0.38', '127.0.0.43']);

const CATEGORY_PRIORITY: readonly DnsblCategory[] = [
  'tor_exit',
  'attack',
  'proxy_abuse',
  'mail_policy',
  'policy_info',
];

function resolveZoneCodes(
  spec: UnboundDnsblZoneSpec,
  codes: readonly string[],
): { knownCodes: string[]; unknownCodes: string[]; category: DnsblCategory; meaning: string } {
  const knownCodes: string[] = [];
  const unknownCodes: string[] = [];
  const cats: DnsblCategory[] = [];
  const meanings: string[] = [];

  for (const code of codes) {
    if (spec.id === 'spamhaus_zen') {
      if (ZEN_ATTACK_CODES.has(code)) {
        knownCodes.push(code);
        cats.push('attack');
        meanings.push(code === '127.0.0.9' ? 'Spamhaus DROP (127.0.0.9)' : `Spamhaus SBL/CSS (${code})`);
      } else if (ZEN_PROXY_CODES.has(code)) {
        knownCodes.push(code);
        cats.push('proxy_abuse');
        meanings.push(`Spamhaus XBL 肉鸡/代理 (${code})`);
      } else if (ZEN_POLICY_CODES.has(code)) {
        knownCodes.push(code);
        cats.push('policy_info');
        meanings.push(`Spamhaus PBL 动态宽带策略提示 (${code}，免扣分)`);
      } else {
        unknownCodes.push(code);
      }
      continue;
    }

    if (spec.id === 'spamrats_auth') {
      if (SPAMRATS_CODES.has(code)) {
        knownCodes.push(code);
        cats.push('attack');
        meanings.push(`SpamRats Auth 暴力破解/垃圾邮件源 (${code})`);
      } else {
        unknownCodes.push(code);
      }
      continue;
    }

    if (spec.id === 'dronebl') {
      if (DRONEBL_PROXY_CODES.has(code)) {
        knownCodes.push(code);
        cats.push('proxy_abuse');
        meanings.push(`DroneBL 开放代理/匿名出口 (${code})`);
      } else if (DRONEBL_ATTACK_CODES.has(code)) {
        knownCodes.push(code);
        cats.push('attack');
        meanings.push(`DroneBL 攻击/僵尸主机 (${code})`);
      } else if (DRONEBL_INFO_CODES.has(code)) {
        knownCodes.push(code);
        cats.push(code === '127.0.0.12' ? 'proxy_abuse' : 'attack');
        meanings.push(`DroneBL 启发式标记 (${code})`);
      } else {
        unknownCodes.push(code);
      }
      continue;
    }

    if (spec.id === 'blocklist_de' && BLOCKLIST_DE_CODES.has(code)) {
      knownCodes.push(code);
      cats.push('attack');
      meanings.push(`Blocklist.de 攻击与暴力破解黑名单 (${code})`);
      continue;
    }

    if (spec.id === 'zerospam' && ZEROSPAM_CODES.has(code)) {
      knownCodes.push(code);
      cats.push('mail_policy');
      meanings.push(`0spam 邮件策略黑名单 (${code})`);
      continue;
    }

    if (spec.id === 'dan_torexit' && code === '127.0.0.100') {
      knownCodes.push(code);
      cats.push('tor_exit');
      meanings.push('实时 Tor 匿名出口节点 (dan.me.uk 127.0.0.100)');
      continue;
    }

    if (
      (spec.id === 'spamcop' || spec.id === 'barracuda' || spec.id === 'justspam' || spec.id === 's5h' || spec.id === 'uceprotect') &&
      code === '127.0.0.2'
    ) {
      knownCodes.push(code);
      cats.push('mail_policy');
      meanings.push(`${spec.name} 邮件策略黑名单 (${code})`);
      continue;
    }

    unknownCodes.push(code);
  }

  let dominant: DnsblCategory = spec.defaultCategory;
  for (const c of CATEGORY_PRIORITY) {
    if (cats.includes(c)) {
      dominant = c;
      break;
    }
  }

  return {
    knownCodes,
    unknownCodes,
    category: dominant,
    meaning: meanings.join('；'),
  };
}

function summarizeDnsbl(results: DnsblZoneResult[]): {
  hits: string[];
  checked: number;
  stats: DnsblSummaryStats;
} {
  let applicable = 0;
  let succeeded = 0;
  let listed = 0;
  let failed = 0;
  const hits: string[] = [];

  for (const r of results) {
    if (r.status === 'unsupported') continue;
    applicable += 1;
    if (r.status === 'listed') {
      succeeded += 1;
      listed += 1;
      hits.push(r.name);
    } else if (r.status === 'clean') {
      succeeded += 1;
    } else {
      failed += 1;
    }
  }

  return {
    hits,
    checked: succeeded,
    stats: { applicable, succeeded, listed, failed },
  };
}

function getDnsErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string') {
    return (err as { code: string }).code;
  }
  return 'UNKNOWN';
}

export class UnboundDnsblService {
  private resolver: DnsResolve4Like | null = null;
  private resolvedServerIp: string | null = null;
  private readonly healthMap = new Map<string, ZoneHealthState>();
  private selfCheckTimer: ReturnType<typeof setInterval> | null = null;
  private bootstrapRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private readonly coalescer = new InFlightCoalescer();

  constructor(
    private readonly unboundHost: string,
    private readonly unboundPort: number,
    private readonly resolverFactory?: (serverAddr: string) => DnsResolve4Like,
  ) {
    for (const z of UNBOUND_DNSBL_ZONES) {
      this.healthMap.set(z.id, {
        zoneId: z.id,
        zone: z.zone,
        healthy: true,
        reason: '尚未完成初始自检',
        checkedAt: null,
      });
    }
  }

  private async getResolver(): Promise<DnsResolve4Like> {
    if (this.resolverFactory) {
      return this.resolverFactory(`${this.unboundHost}:${this.unboundPort}`);
    }

    let targetIp = this.unboundHost;
    if (net.isIP(targetIp) === 0) {
      const looked = await dns.promises.lookup(this.unboundHost, { family: 4 });
      targetIp = looked.address;
    }

    if (!this.resolver || this.resolvedServerIp !== targetIp) {
      const r = new dns.promises.Resolver({ timeout: DNSBL_QUERY_TIMEOUT_MS, tries: 1 });
      const formatted = net.isIPv6(targetIp)
        ? `[${targetIp}]:${this.unboundPort}`
        : `${targetIp}:${this.unboundPort}`;
      r.setServers([formatted]);
      this.resolver = r;
      this.resolvedServerIp = targetIp;
    }
    return this.resolver;
  }

  private async resolve4Bounded(resolver: DnsResolve4Like, qname: string, timeoutMs = DNSBL_QUERY_TIMEOUT_MS): Promise<string[]> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        resolver.resolve4(qname),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            const err = new Error(`DNS query timeout for ${qname}`) as Error & { code: string };
            err.code = 'ETIMEOUT';
            reject(err);
          }, timeoutMs);
          if (typeof timer === 'object' && 'unref' in timer) timer.unref();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * RFC 5782 双点自检：
   * - 阳性点 2.0.0.127.<zone> 必须返回有效 127.* 且不含 127.255.255.*；
   * - 阴性点 1.0.0.127.<zone> 必须返回 NXDOMAIN（ENOTFOUND），严禁全阳性劫持。
   */
  public async runRfc5782SelfCheck(): Promise<ZoneHealthState[]> {
    const nowIso = new Date().toISOString();
    let resolver: DnsResolve4Like;
    try {
      this.resolver = null; // 允许容器重启后重新解析 unbound 服务 IP
      resolver = await this.getResolver();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unbound 主机名不可解析';
      for (const z of UNBOUND_DNSBL_ZONES) {
        this.healthMap.set(z.id, {
          zoneId: z.id,
          zone: z.zone,
          healthy: false,
          reason: `Unbound 解析不可达: ${msg}`,
          checkedAt: nowIso,
        });
      }
      return this.getHealthSnapshot();
    }

    await Promise.all(
      UNBOUND_DNSBL_ZONES.map(async (spec) => {
        const posName = `2.0.0.127.${spec.zone}`;
        const negName = `1.0.0.127.${spec.zone}`;

        const [posOutcome, negOutcome] = await Promise.all([
          this.resolve4Bounded(resolver, posName, 1800)
            .then((ips) => ({ ok: true as const, ips }))
            .catch((err) => ({ ok: false as const, code: getDnsErrorCode(err) })),
          this.resolve4Bounded(resolver, negName, 1800)
            .then((ips) => ({ ok: true as const, ips }))
            .catch((err) => ({ ok: false as const, code: getDnsErrorCode(err) })),
        ]);

        if (!posOutcome.ok) {
          this.healthMap.set(spec.id, {
            zoneId: spec.id,
            zone: spec.zone,
            healthy: false,
            reason: `RFC 5782 阳性点 (127.0.0.2) 失败: ${posOutcome.code}`,
            checkedAt: nowIso,
            negativeStatus: negOutcome.ok ? 'UNEXPECTED_POSITIVE' : negOutcome.code,
          });
          return;
        }

        const posLoopbacks = posOutcome.ips
          .map((x) => x.trim())
          .filter((x) => isValidLoopbackCode(x));

        const refusedCode = posLoopbacks.find((c) => c.startsWith('127.255.255.'));
        if (refusedCode) {
          this.healthMap.set(spec.id, {
            zoneId: spec.id,
            zone: spec.zone,
            healthy: false,
            reason: `DNSBL 返回查询受限码 ${refusedCode}`,
            checkedAt: nowIso,
            positiveCodes: posLoopbacks,
          });
          return;
        }

        if (posLoopbacks.length === 0) {
          this.healthMap.set(spec.id, {
            zoneId: spec.id,
            zone: spec.zone,
            healthy: false,
            reason: 'RFC 5782 阳性点 (127.0.0.2) 未返回有效 127.x A 记录',
            checkedAt: nowIso,
            positiveCodes: posOutcome.ips,
          });
          return;
        }

        if (negOutcome.ok) {
          this.healthMap.set(spec.id, {
            zoneId: spec.id,
            zone: spec.zone,
            healthy: false,
            reason: `RFC 5782 阴性点 (127.0.0.1) 异常返回阳性 (${negOutcome.ips.join(',')})，疑似全阳性劫持`,
            checkedAt: nowIso,
            positiveCodes: posLoopbacks,
            negativeStatus: `HIJACK:${negOutcome.ips.join(',')}`,
          });
          return;
        }

        if (negOutcome.code !== 'ENOTFOUND' && negOutcome.code !== 'NOTFOUND') {
          this.healthMap.set(spec.id, {
            zoneId: spec.id,
            zone: spec.zone,
            healthy: false,
            reason: `RFC 5782 阴性点 (127.0.0.1) 返回异常状态 ${negOutcome.code}`,
            checkedAt: nowIso,
            positiveCodes: posLoopbacks,
            negativeStatus: negOutcome.code,
          });
          return;
        }

        this.healthMap.set(spec.id, {
          zoneId: spec.id,
          zone: spec.zone,
          healthy: true,
          reason: null,
          checkedAt: nowIso,
          positiveCodes: posLoopbacks,
          negativeStatus: 'NXDOMAIN',
        });
      }),
    );

    return this.getHealthSnapshot();
  }

  public startPeriodicSelfCheck(): void {
    if (this.selfCheckTimer) return;
    this.stopped = false;
    const retryDelaysMs = [4000, 10_000, 20_000];

    const runWithBootstrapRetry = (attempt: number) => {
      void this.runRfc5782SelfCheck()
        .then((snap) => {
          // 容器冷启动时若 Unbound 尚未安装完毕，按阶梯退避补检直至至少一个 zone 就绪
          if (!this.stopped && snap.every((s) => !s.healthy) && attempt < retryDelaysMs.length) {
            this.bootstrapRetryTimer = setTimeout(() => {
              this.bootstrapRetryTimer = null;
              runWithBootstrapRetry(attempt + 1);
            }, retryDelaysMs[attempt]);
            if (typeof this.bootstrapRetryTimer === 'object' && 'unref' in this.bootstrapRetryTimer) {
              this.bootstrapRetryTimer.unref();
            }
          }
        })
        .catch(() => {});
    };

    runWithBootstrapRetry(0);

    this.selfCheckTimer = setInterval(() => {
      void this.runRfc5782SelfCheck().catch(() => {});
    }, RFC5782_INTERVAL_MS);
    if (typeof this.selfCheckTimer === 'object' && 'unref' in this.selfCheckTimer) {
      this.selfCheckTimer.unref();
    }
  }

  public stopPeriodicSelfCheck(): void {
    this.stopped = true;
    if (this.bootstrapRetryTimer) {
      clearTimeout(this.bootstrapRetryTimer);
      this.bootstrapRetryTimer = null;
    }
    if (this.selfCheckTimer) {
      clearInterval(this.selfCheckTimer);
      this.selfCheckTimer = null;
    }
  }

  public getHealthSnapshot(): ZoneHealthState[] {
    return UNBOUND_DNSBL_ZONES.map((z) => this.healthMap.get(z.id)!);
  }

  public async queryIp(
    parsed: ParsedIp,
    storage?: EngineStorage,
  ): Promise<{
    hits: string[];
    checked: number;
    results: DnsblZoneResult[];
    stats: DnsblSummaryStats;
    parserVersion: number;
  }> {
    if (parsed.isPrivate || parsed.isBogon) {
      const unsupportedResults: DnsblZoneResult[] = UNBOUND_DNSBL_ZONES.map((z) => ({
        zoneId: z.id,
        name: z.name,
        category: z.defaultCategory,
        status: 'unsupported',
        meaning: '内网或保留地址不查询 DNSBL',
      }));
      return {
        hits: [],
        checked: 0,
        results: unsupportedResults,
        stats: { applicable: 0, succeeded: 0, listed: 0, failed: 0 },
        parserVersion: DNSBL_PARSER_VERSION,
      };
    }

    const cacheKey = buildIntelCacheKey('unbound_dnsbl', 'ip', parsed.normalized);
    if (storage) {
      const cached = await storage.getIntelCache<{
        hits: string[];
        checked: number;
        results: DnsblZoneResult[];
        stats: DnsblSummaryStats;
        parserVersion: number;
      }>(cacheKey);
      if (cached && cached.payload && Array.isArray(cached.payload.results)) {
        return cached.payload;
      }
    }

    return this.coalescer.run(cacheKey, async () => {
      let resolver: DnsResolve4Like | null = null;
      try {
        resolver = await this.getResolver();
      } catch {
        resolver = null;
      }

      const results: DnsblZoneResult[] = await Promise.all(
        UNBOUND_DNSBL_ZONES.map(async (spec): Promise<DnsblZoneResult> => {
          if (parsed.version === 6 && !spec.supportsIpv6) {
            return {
              zoneId: spec.id,
              name: spec.name,
              category: spec.defaultCategory,
              status: 'unsupported',
              meaning: '该 DNSBL 仅支持 IPv4 查询，IPv6 不适用',
            };
          }

          const health = this.healthMap.get(spec.id);
          if (health && !health.healthy) {
            const isRefused = Boolean(health.reason?.includes('127.255.255') || health.reason?.includes('REFUSED'));
            return {
              zoneId: spec.id,
              name: spec.name,
              category: spec.defaultCategory,
              status: isRefused ? 'refused' : 'error',
              meaning: `RFC 5782 自检未通过，已移出有效分母 (${health.reason || 'unhealthy'})`,
            };
          }

          if (!resolver) {
            return {
              zoneId: spec.id,
              name: spec.name,
              category: spec.defaultCategory,
              status: 'error',
              meaning: 'Unbound 解析器不可达',
            };
          }

          const qname = buildDnsblQueryName(parsed, spec.zone);
          if (!qname) {
            return {
              zoneId: spec.id,
              name: spec.name,
              category: spec.defaultCategory,
              status: 'error',
              meaning: '无法构造反向 DNSBL 查询域名',
            };
          }

          try {
            const answers = await this.resolve4Bounded(resolver, qname, DNSBL_QUERY_TIMEOUT_MS);
            const loopbackCodes = Array.from(
              new Set(answers.map((x) => x.trim()).filter((x) => isValidLoopbackCode(x))),
            );
            if (loopbackCodes.length === 0) {
              return {
                zoneId: spec.id,
                name: spec.name,
                category: spec.defaultCategory,
                status: 'error',
                meaning: 'DNSBL 返回无有效 127.x A 记录，按查询异常处理',
              };
            }

            const refusedCode = loopbackCodes.find((c) => c.startsWith('127.255.255.'));
            if (refusedCode) {
              this.healthMap.set(spec.id, {
                zoneId: spec.id,
                zone: spec.zone,
                healthy: false,
                reason: `实时查询返回受限码 ${refusedCode}`,
                checkedAt: new Date().toISOString(),
              });
              return {
                zoneId: spec.id,
                name: spec.name,
                category: spec.defaultCategory,
                status: 'refused',
                codes: loopbackCodes,
                code: refusedCode,
                meaning: `DNSBL 拒绝查询 (${refusedCode})，已自动移出有效分母`,
              };
            }

            const resolved = resolveZoneCodes(spec, loopbackCodes);
            if (resolved.knownCodes.length === 0) {
              return {
                zoneId: spec.id,
                name: spec.name,
                category: spec.defaultCategory,
                status: 'error',
                codes: loopbackCodes,
                code: loopbackCodes[0],
                meaning: `DNSBL 返回未知状态码 (${resolved.unknownCodes.join(', ')})，不视作干净`,
              };
            }

            return {
              zoneId: spec.id,
              name: spec.name,
              category: resolved.category,
              status: 'listed',
              codes: loopbackCodes,
              code: resolved.knownCodes[0],
              meaning:
                resolved.unknownCodes.length > 0
                  ? `${resolved.meaning}（另含未收录状态码: ${resolved.unknownCodes.join(', ')}）`
                  : resolved.meaning,
            };
          } catch (err) {
            const code = getDnsErrorCode(err);
            if (code === 'ENOTFOUND' || code === 'NOTFOUND') {
              return {
                zoneId: spec.id,
                name: spec.name,
                category: spec.defaultCategory,
                status: 'clean',
                meaning: '未列入',
              };
            }
            if (code === 'EREFUSED' || code === 'REFUSED') {
              return {
                zoneId: spec.id,
                name: spec.name,
                category: spec.defaultCategory,
                status: 'refused',
                meaning: 'DNSBL 拒绝查询 (REFUSED)',
              };
            }
            return {
              zoneId: spec.id,
              name: spec.name,
              category: spec.defaultCategory,
              status: 'error',
              meaning: code === 'ETIMEOUT' || code === 'TIMEOUT' ? 'DNSBL 查询超时' : `DNSBL 查询异常 (${code})`,
            };
          }
        }),
      );

      const summary = summarizeDnsbl(results);
      const outcome = {
        ...summary,
        results,
        parserVersion: DNSBL_PARSER_VERSION,
      };

      if (storage && summary.stats.succeeded > 0) {
        await storage.setIntelCache(
          'unbound_dnsbl',
          'ip',
          parsed.normalized,
          outcome,
          DNSBL_CACHE_TTL_MS,
        );
      }

      return outcome;
    });
  }
}
