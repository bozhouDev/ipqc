'use client';

import { inviteObservation } from '@/lib/analytics/invite-observation';
import { CheckInvite } from '@/components/ui/CheckInvite';
import { useEffect, useState, type ReactNode } from 'react';
import { ActionGuideTrigger } from '@/components/ui/ActionGuideCard';
import { IpsteadyPromo } from '@/components/ui/IpsteadyPromo';
import { formatDisplayIp, maskIpsInText } from '@/components/ui/theme-tokens';
import { trackEvent } from '@/lib/analytics/client';
import { parseIp } from '@/lib/datasets/ip-utils';
import {
  buildDnsActionGuide,
  buildEnDnsActionGuide,
  buildEnIpv6ActionGuide,
  buildEnWebRtcActionGuide,
  buildIpv6ActionGuide,
  buildWebRtcActionGuide,
} from '@/lib/probes/action-guides';
import { resolveDnsProviderName } from '@/lib/probes/dns';
import { getObservedIpv6Detail, type ObservedIpv6Detail } from '@/lib/probes/egress';
import { isPublicIp } from '@/lib/probes/utils';
import { formatStunServerLabel } from '@/lib/probes/webrtc';
import {
  networkToolIdToPromoPage,
  type IpsteadyNetworkSignal,
} from '@/lib/promo/ipsteady-scenarios';
import type { ToolId } from '@/lib/tools/catalog';
import { groupExits, networkReport, type NetworkResult } from '@/lib/tools/network';
import type {
  ActionGuide,
  DnsLeakReport,
  DnsResolverInfo,
  EgressReport,
  WebRtcReport,
} from '@/types/ipqc';
import { EvidenceFold, Fact, Finding, PrivateSummary, Retry, type Tone } from './Controls';
import s from './tools.module.css';

const CJK_RE = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u;

function resolveEnDnsProviderName(resolver: Pick<DnsResolverInfo, 'ip' | 'isp' | 'country'>): string {
  const raw = (resolver.isp ?? '').trim();
  const ip = (resolver.ip ?? '').trim();
  if (/cloudflare/i.test(raw)) return 'Cloudflare DNS';
  if (/google/i.test(raw)) return 'Google Public DNS';
  if (/quad9/i.test(raw)) return 'Quad9 DNS';
  if (/opendns|cisco/i.test(raw)) return 'OpenDNS (Cisco)';
  if (/adguard/i.test(raw)) return 'AdGuard DNS';
  if (/nextdns/i.test(raw)) return 'NextDNS';
  if (/control ?d/i.test(raw)) return 'Control D DNS';
  if (/mullvad/i.test(raw)) return 'Mullvad DNS';
  if (/alidns|alibaba|aliyun|阿里/i.test(raw)) return 'AliDNS (Alibaba)';
  if (/dnspod|tencent|腾讯/i.test(raw)) return 'Tencent DNSPod';
  if (/114dns|nanjiang|114/i.test(raw)) return '114 DNS';
  if (/chinanet|china telecom|电信/i.test(raw)) return 'China Telecom DNS';
  if (/china unicom|联通/i.test(raw)) return 'China Unicom DNS';
  if (/china mobile|移动/i.test(raw)) return 'China Mobile DNS';
  if (/cernet|教育网/i.test(raw)) return 'CERNET DNS';
  if (/fastly/i.test(raw)) return 'Fastly';
  if (/akamai/i.test(raw)) return 'Akamai';
  if (/amazon|aws/i.test(raw)) return 'AWS Route 53';
  if (
    ip === '1.1.1.1' ||
    ip === '1.0.0.1' ||
    /^172\.(?:6[4-9]|7[01])\./.test(ip) ||
    /^104\.(?:1[6-9]|2\d|3[01])\./.test(ip) ||
    /^162\.15[89]\./.test(ip) ||
    /^2606:4700:/i.test(ip)
  ) {
    return 'Cloudflare DNS';
  }
  if (
    ip === '8.8.8.8' ||
    ip === '8.8.4.4' ||
    /^172\.253\./.test(ip) ||
    /^74\.125\./.test(ip) ||
    /^142\.25[01]\./.test(ip) ||
    /^2001:4860:/i.test(ip)
  ) {
    return 'Google Public DNS';
  }
  if (ip === '9.9.9.9' || ip === '149.112.112.112' || /^2620:fe::/i.test(ip)) {
    return 'Quad9 DNS';
  }
  if (/^223\.[56]\./.test(ip)) return 'AliDNS (Alibaba)';
  if (/^119\.2[89]\./.test(ip)) return 'Tencent DNSPod';
  if (/^114\.114\./.test(ip)) return '114 DNS';
  if (raw && !CJK_RE.test(raw)) return raw;
  const safeCountry =
    resolver.country && !CJK_RE.test(resolver.country) ? resolver.country.trim() : null;
  return safeCountry ? `${safeCountry} DNS resolver` : 'Recursive DNS resolver';
}

function formatDnsSourceLabel(source: string, en: boolean): string {
  if (!en) return source;
  if (!CJK_RE.test(source)) return source;
  return source.includes('IPQC') ? 'IPQC DNS' : 'External DNS';
}

function formatEnStunLabel(stunUrl: string): string {
  const host = stunUrl.replace(/^stuns?:/i, '').split(':')[0];
  if (/google/i.test(host)) return 'Google STUN';
  if (/cloudflare/i.test(host)) return 'Cloudflare STUN';
  if (/bilibili/i.test(host)) return 'Bilibili STUN (CN)';
  if (/miwifi/i.test(host)) return 'Xiaomi STUN (CN)';
  if (/hitv/i.test(host)) return 'Mango TV STUN (CN)';
  const fallback = host || stunUrl;
  return fallback && !CJK_RE.test(fallback) ? fallback : 'STUN server';
}

export interface OutboundGroupSummary {
  key: string;
  label: string;
  family: 4 | 6;
  scope: 'all' | 'global' | 'china';
  totalSites: number;
  uniqueIpCount: number;
  status: 'single' | 'consistent' | 'divergent';
  tieKind: 'none' | 'all_equal' | 'top_tie';
  isTie: boolean;
  buckets: string[][];
  majoritySites: string[];
  divergentSites: string[];
}

export function analyzeOutboundGroups(
  egress: EgressReport,
  splitExpected: boolean,
): OutboundGroupSummary[] {
  const bucketMap = new Map<
    string,
    {
      family: 4 | 6;
      scope: 'all' | 'global' | 'china';
      byIp: Map<string, string[]>;
    }
  >();

  for (const ep of egress.endpoints) {
    if (!ep.reachable || ep.echoesIp === false || !ep.ip || !isPublicIp(ep.ip)) continue;
    const parsed = parseIp(ep.ip);
    if (!parsed) continue;
    const scope: 'all' | 'global' | 'china' = splitExpected
      ? ep.category === 'china'
        ? 'china'
        : 'global'
      : 'all';
    const key = `${scope}-${parsed.version}`;
    let entry = bucketMap.get(key);
    if (!entry) {
      entry = { family: parsed.version, scope, byIp: new Map() };
      bucketMap.set(key, entry);
    }
    const sites = entry.byIp.get(parsed.normalized) ?? [];
    sites.push(ep.label);
    entry.byIp.set(parsed.normalized, sites);
  }

  const order: Array<'all' | 'global' | 'china'> = ['all', 'global', 'china'];
  const entries = [...bucketMap.entries()].sort((a, b) => {
    const scopeDiff = order.indexOf(a[1].scope) - order.indexOf(b[1].scope);
    if (scopeDiff !== 0) return scopeDiff;
    return a[1].family - b[1].family;
  });

  return entries.map(([key, entry]) => {
    const sortedBuckets = [...entry.byIp.values()].sort((a, b) => b.length - a.length);
    const totalSites = sortedBuckets.reduce((sum, list) => sum + list.length, 0);
    const uniqueIpCount = sortedBuckets.length;
    const status: OutboundGroupSummary['status'] =
      totalSites <= 1 ? 'single' : uniqueIpCount > 1 ? 'divergent' : 'consistent';
    const hasTopTie =
      status === 'divergent' &&
      sortedBuckets.length > 1 &&
      sortedBuckets[1].length === sortedBuckets[0].length;
    const allEqual =
      hasTopTie && sortedBuckets.every((bucket) => bucket.length === sortedBuckets[0].length);
    const tieKind: OutboundGroupSummary['tieKind'] = allEqual
      ? 'all_equal'
      : hasTopTie
        ? 'top_tie'
        : 'none';
    const isTie = tieKind !== 'none';
    const majoritySites = isTie ? [] : (sortedBuckets[0] ?? []);
    const divergentSites = isTie ? [] : sortedBuckets.slice(1).flat();
    const label =
      entry.scope === 'all'
        ? `IPv${entry.family} 全部站点`
        : entry.scope === 'china'
          ? `国内 IPv${entry.family} 组`
          : `海外 IPv${entry.family} 组`;
    return {
      key,
      label,
      family: entry.family,
      scope: entry.scope,
      totalSites,
      uniqueIpCount,
      status,
      tieKind,
      isTie,
      buckets: sortedBuckets,
      majoritySites,
      divergentSites,
    };
  });
}

function formatDivergentGroupsDetail(groups: OutboundGroupSummary[]): string {
  const divergent = groups.filter((g) => g.status === 'divergent');
  if (divergent.length === 0) return '同协议、同预期组内存在出口差异';
  return divergent
    .map((g) => {
      if (g.tieKind === 'all_equal') {
        const splitLabels = g.buckets
          .map((bucket) => {
            const head = bucket.slice(0, 3).join('、');
            return bucket.length > 3 ? `${head} 等` : head;
          })
          .join(' / ');
        const eachCount = g.buckets[0]?.length ?? 0;
        return `${g.label}：各出口站数相同（均为 ${eachCount} 站：${splitLabels}）`;
      }
      if (g.tieKind === 'top_tie') {
        const countsText = g.buckets.map((bucket) => `${bucket.length} 站`).join(' / ');
        const splitLabels = g.buckets
          .map((bucket) => {
            const head = bucket.slice(0, 3).join('、');
            return bucket.length > 3 ? `${head} 等` : head;
          })
          .join(' / ');
        return `${g.label}：多个出口并列最多（${countsText}：${splitLabels}）`;
      }
      const shown = g.divergentSites.slice(0, 4).join('、');
      const more = g.divergentSites.length > 4 ? ` 等 ${g.divergentSites.length} 站` : '';
      return `${g.label}（偏离站点：${shown}${more}）`;
    })
    .join('；');
}

export function buildOutboundActionGuide(
  groups: OutboundGroupSummary[],
  splitExpected: boolean,
): ActionGuide {
  const divergentGroups = groups.filter((g) => g.status === 'divergent');
  const allTie = divergentGroups.length > 0 && divergentGroups.every((g) => g.isTie);
  const divergentDetail = formatDivergentGroupsDetail(groups);
  const singleGroups = groups.filter((g) => g.status === 'single');
  const singleNote =
    singleGroups.length > 0
      ? `（注：${singleGroups.map((g) => g.label).join('、')}仅 1 站，缺少对照，不计入差异。）`
      : '';

  if (!splitExpected) {
    return {
      plainSummary:
        '先确认一件事：国内站点是否原本就要单独走？如果是，顶部切到「预期国内分流」即可；若确实要所有站点统一出口，按情况 2 处理。',
      effort: '1–2 分钟',
      branches: [
        {
          id: 'outbound-confirm-domestic',
          label: '情况 1：国内站点原本就要单独走',
          when: '平时本来就让国内站走直连、海外站走另一出口',
          verdictBadge: { label: '切换「预期国内分流」', tone: 'check' },
          steps: [
            {
              title: '先确认国内站点是否原本就要单独走',
              detail:
                '如果网络原本就按国内外分开出站，看到两个出口属于预期现象，不必修改网络设置。',
            },
            {
              title: '关闭弹窗，把顶部预期切到「预期国内分流」',
              detail:
                '切换后页面会按同协议、同预期组把国内站点与海外站点拆开各自比对；若某组仅 1 站，会标明仅 1 站，缺少对照。',
            },
            {
              title: '核对切换后同组内是否仍有差异',
              detail: '若切完后各可比组均一致，说明当前没有意外分流。',
            },
          ],
        },
        {
          id: 'outbound-unify-all',
          label: '情况 2：所有站点都要统一出口',
          when: '不希望站点分散走多个出口，目标全站统一单一出口',
          verdictBadge: {
            label: allTie ? '选定并统一出口' : '统一偏离站点出口',
            tone: 'change',
          },
          steps: [
            {
              title: allTie
                ? '按同协议、同预期组对照各出口下的站点'
                : '按同协议、同预期组核对偏离站点',
              detail: `${allTie ? '本次组内差异' : '本次检测到偏离'}：${divergentDetail}。可点页面下方「出口 1 / 出口 2」筛选卡片查看完整名单。${singleNote}`,
            },
            {
              title: allTie ? '选定主出口并归并其余站点' : '把偏离站点归并到同一固定出口',
              detail:
                '检查相关站点是否走了单独线路、自动测速轮换或单独的 IPv6 出口，将其统一到同一条固定路径。',
            },
            {
              title: '新开标签页或等 2 秒后点「重新检测」',
              detail: '避免浏览器复用旧连接缓存，确认同协议各站回到同一出口。',
            },
          ],
        },
      ],
      doneWhen: '各可比组内未见额外出口。',
    };
  }

  return {
    plainSummary:
      '已按「预期国内分流」把国内与海外站点拆开比对，但同一预期组内仍有站点走了不同出口，按下面步骤排查：',
    effort: '1–2 分钟',
    branches: [
      {
        id: 'outbound-split-group-fix',
        label: allTie ? '统一同组内多种出口' : '统一同组内偏离站点',
        when: '国内与海外已分开比对，但同协议、同预期组内仍出现多个出口',
        verdictBadge: { label: '统一同组固定出口', tone: 'change' },
        steps: [
          {
            title: '先确认国内外分组是否符合你的网络预期',
            detail:
              '若国内站点并非预期单独走，可先切回顶部「预期统一出口」；若确认要分流，继续看下一步的组内出口差异。',
          },
          {
            title: allTie
              ? '按同协议、同预期组对照各出口下的站点'
              : '定位同协议、同预期组内的偏离站点',
            detail: `${allTie ? '本次组内差异' : '本次组内偏离'}：${divergentDetail}。点击下方「出口」筛选卡片可快速筛出对应站点。${singleNote}`,
          },
          {
            title: '把同组站点归并到同一固定出口',
            detail:
              '让国内组站点统一走同一国内出口、海外组站点统一走同一海外出口，关闭按请求或定时自动切换出口。',
          },
          {
            title: '点击「重新检测」复核（会保留「预期国内分流」模式）',
            detail: '确认各可比组内不再出现额外出口。',
          },
        ],
      },
    ],
    doneWhen: '各可比组内未见额外出口。',
  };
}

interface VerdictView {
  tone: Tone;
  badge: string;
  title: string;
  description: string;
  action?: ReactNode;
}

function buildDnsVerdict(
  dns: DnsLeakReport,
  country: string | null | undefined,
  en: boolean,
  onRetest: () => void,
): VerdictView {
  const dnsCount = dns.resolvers.length;

  if (dnsCount === 0) {
    return en
      ? {
          tone: 'muted',
          badge: 'No samples',
          title: 'No DNS resolver replies observed',
          description:
            'DNS probes timed out or returned no samples, so resolver routing cannot be determined yet. Try retesting shortly.',
        }
      : {
          tone: 'muted',
          badge: '暂无样本',
          title: '本次未测得 DNS 解析器',
          description: '探测请求超时或未收到回显，暂无法判断 DNS 解析路径，可稍后点击重新检测。',
        };
  }

  if (dns.cnLeakScope === 'all_cn') {
    const title = en
      ? 'All DNS lookups went through restricted-region resolvers'
      : '域名解析全部经过国内 DNS';
    return {
      tone: 'bad',
      badge: en ? 'Action needed' : '需处理',
      title,
      description: en
        ? 'Your HTTP exit is overseas, yet every observed DNS lookup resolved through mainland China ISP resolvers.'
        : '你的网页出口在海外，但本次域名解析全走国内运营商或本地 DNS，容易让目标网站察觉跨区差异。',
      action: (
        <ActionGuideTrigger
          title={title}
          guide={en ? buildEnDnsActionGuide('all_cn') : buildDnsActionGuide('all_cn')}
          tone="bad"
          locale={en ? 'en' : 'zh'}
          onRetest={onRetest}
        />
      ),
    };
  }

  if (dns.cnLeakScope === 'mixed_split') {
    const title = en
      ? 'Both overseas and local DNS resolvers observed'
      : '同时测到海外与国内 DNS（常见于分流）';
    return {
      tone: 'warn',
      badge: en ? 'Split DNS' : '分流留意',
      title,
      description: en
        ? 'Common when split routing is enabled. If target sites work normally you can leave it as-is, or unify DNS below.'
        : '国内直连分流时很常见；如果访问 AI 或海外网站一切正常可以不管，若仍提示地区异常再按步骤统一。',
      action: (
        <ActionGuideTrigger
          title={en ? 'Unify split DNS resolvers' : '同时测到海外与国内 DNS'}
          guide={en ? buildEnDnsActionGuide('mixed_split') : buildDnsActionGuide('mixed_split')}
          tone="warn"
          locale={en ? 'en' : 'zh'}
          buttonLabel={en ? 'How to unify DNS' : '想统一走海外 DNS？看步骤'}
          onRetest={onRetest}
        />
      ),
    };
  }

  if (dns.hasLeak) {
    const title = en
      ? 'DNS resolver region differs from HTTP exit'
      : 'DNS 解析地区与网页出口不同';
    return {
      tone: 'warn',
      badge: en ? 'Cross-region' : '跨区留意',
      title,
      description: en
        ? 'Observed non-public DNS resolvers sit in a different country from your HTTP exit. Switch to a custom public DoH provider or let your OS handle DNS.'
        : '替你查域名的 DNS 服务器与当前网页出口不在同一国家，如遇地区识别错位，可改为公共加密 DNS 或交回系统统一管理。',
      action: (
        <ActionGuideTrigger
          title={title}
          guide={en ? buildEnDnsActionGuide('cross_region') : buildDnsActionGuide('cross_region')}
          tone="warn"
          locale={en ? 'en' : 'zh'}
          onRetest={onRetest}
        />
      ),
    };
  }

  if (dns.status === 'ok') {
    const normalizedExit = country?.trim().toUpperCase() || null;
    const hasCrossRegionResolver = Boolean(
      normalizedExit &&
        dns.resolvers.some(
          (r) => r.country && r.country.trim().toUpperCase() !== normalizedExit,
        ),
    );
    const isCrossRegionPublicDns = hasCrossRegionResolver || /anycast/i.test(dns.conclusion);
    if (isCrossRegionPublicDns) {
      return en
        ? {
            tone: 'good',
            badge: 'No leak found',
            title: 'Public DNS resolvers observed; no local ISP hijacking detected',
            description:
              'Observed resolvers belong to global public Anycast DNS, which answers from a nearby edge even when its country differs from your HTTP exit. No changes needed.',
          }
        : {
            tone: 'good',
            badge: '未见泄露',
            title: '使用公共 DNS，未见本地运营商接管',
            description:
              '当前使用的是全球公共 Anycast DNS，会按路由就近应答，所在国家与网页出口不同属正常现象，未发现本地运营商接管，无需改动。',
          };
    }
    return en
      ? {
          tone: 'good',
          badge: 'No leak found',
          title: 'DNS resolvers match your HTTP exit',
          description:
            'Observed DNS resolvers align with your HTTP exit region with no local ISP hijacking detected. No changes needed.',
        }
      : {
          tone: 'good',
          badge: '未见泄露',
          title: 'DNS 解析归属与网页出口一致',
          description: '本次替你查域名的 DNS 服务器归属与网页出口一致，未发现异常，无需改动。',
        };
  }

  return en
    ? {
        tone: 'muted',
        badge: 'Partial info',
        title: `DNS resolvers observed: ${dnsCount}`,
        description: country
          ? 'Resolver location data was incomplete for automatic comparison. Review the observed resolvers below.'
          : 'HTTP exit country was unavailable for automatic comparison. Review the observed resolvers below.',
      }
    : {
        tone: 'muted',
        badge: '待补充地区',
        title: `已观测到 ${dnsCount} 个 DNS 解析器`,
        description: !country
          ? '本次缺少网页出口国家信息，暂无法自动比对是否跨区，可在下方列表查看解析服务商与地区。'
          : '部分解析器缺少地区信息，暂无法完整比对是否跨区，可在下方列表查看解析服务商。',
      };
}

function buildWebRtcVerdict(
  rtc: WebRtcReport,
  en: boolean,
  hidden: boolean,
  onRetest: () => void,
): VerdictView {
  if (rtc.status === 'critical') {
    const title = en ? 'WebRTC exposed an extra public IP' : 'WebRTC 暴露了额外公网 IP';
    return {
      tone: 'bad',
      badge: en ? 'Action needed' : '需处理',
      title,
      description: en
        ? 'Your browser peer-to-peer channel revealed another public IP outside your HTTP exit. Limit WebRTC exposure below.'
        : '浏览器点对点通道透出了另一条公网出口，部分网站可能借此看到与网页出口不同的公网地址。',
      action: (
        <ActionGuideTrigger
          title={title}
          guide={en ? buildEnWebRtcActionGuide() : buildWebRtcActionGuide('global_leak')}
          tone="bad"
          locale={en ? 'en' : 'zh'}
          onRetest={onRetest}
        />
      ),
    };
  }

  if (rtc.status === 'notice') {
    if (rtc.noticeReason === 'domestic_stun_with_global_match') {
      return en
        ? {
            tone: 'muted',
            badge: 'Normal split',
            title: 'Global WebRTC matches; regional STUN used direct path',
            description:
              'Global STUN matches your HTTP exit while regional STUN took a direct path. This is normal with split routing and usually needs no changes.',
          }
        : {
            tone: 'muted',
            badge: '分流正常',
            title: '国外通道一致，仅国内测试走了直连',
            description:
              '开着国内分流时这是正常现象，一般不用改；国外节点看到的地址已与网页出口一致。',
          };
    }

    if (rtc.noticeReason === 'domestic_stun_no_global_response') {
      const title = en
        ? 'Regional STUN saw another IP; global probes silent'
        : '国内通道看到另一地址，国外节点未返回';
      return {
        tone: 'warn',
        badge: en ? 'Incomplete' : '缺少国外对照',
        title,
        description: en
          ? 'Regional STUN servers observed a different public IP while global STUN probes did not reply, so overseas parity is unconfirmed.'
          : '国内测试节点看到了与网页出口不同的公网地址，但国外节点本次无返回，无法确认海外站点看到的出口是否一致。',
        action: (
          <ActionGuideTrigger
            title={title}
            guide={en ? buildEnWebRtcActionGuide() : buildWebRtcActionGuide('domestic_unproven')}
            tone="warn"
            locale={en ? 'en' : 'zh'}
            onRetest={onRetest}
          />
        ),
      };
    }

    if (rtc.noticeReason === 'protocol_family_mismatch') {
      return en
        ? {
            tone: 'muted',
            badge: 'Mixed family',
            title: 'Different IP families — comparison inconclusive',
            description:
              'HTTP exit and WebRTC returned different IP families (IPv4 vs IPv6), so direct comparison cannot establish a match or leak.',
          }
        : {
            tone: 'muted',
            badge: '协议不同',
            title: 'WebRTC 与网页出口协议族不同',
            description:
              '网页出口与 WebRTC 分别返回了 IPv4 和 IPv6，不同协议族不能直接比对，暂不判定泄露。',
          };
    }

    if (rtc.noticeReason === 'empty_http_exit_list') {
      return en
        ? {
            tone: 'muted',
            badge: 'Inconclusive',
            title: 'WebRTC comparison unavailable',
            description:
              'No public HTTP exit address was available to compare against the observed STUN replies. Retry on a stable connection.',
          }
        : {
            tone: 'muted',
            badge: '证据不足',
            title: '缺少网页出口对照，暂无法比对',
            description:
              '本次未取得可用的网页公网出口地址，无法与 WebRTC 返回结果对照，可稍后点击重新检测。',
          };
    }

    const fallbackTitle = en
      ? 'WebRTC observed a separate routing path'
      : 'WebRTC 观测到分流路径';
    return {
      tone: 'warn',
      badge: en ? 'Split notice' : '分流留意',
      title: fallbackTitle,
      description: en
        ? 'A non-primary path responded to STUN probes. Limit WebRTC below if you want browsers to avoid exposing it.'
        : maskIpsInText(rtc.conclusion, hidden),
      action: (
        <ActionGuideTrigger
          title={fallbackTitle}
          guide={en ? buildEnWebRtcActionGuide() : buildWebRtcActionGuide('domestic_unproven')}
          tone="warn"
          locale={en ? 'en' : 'zh'}
          onRetest={onRetest}
        />
      ),
    };
  }

  if (rtc.status === 'ok') {
    if (rtc.noticeReason === 'exit_in_cn_no_split_compare') {
      return en
        ? {
            tone: 'good',
            badge: 'No leak found',
            title: 'Exit is in mainland China; split compare skipped',
            description:
              'Your HTTP exit is already in mainland China, so cross-border split routing comparison does not apply.',
          }
        : {
            tone: 'good',
            badge: '未见泄露',
            title: '出口位于国内，不做跨境分流比对',
            description: '当前网页出口位于中国大陆，不适用跨境分流泄露比对，无需调整。',
          };
    }
    return en
      ? {
          tone: 'good',
          badge: 'No leak found',
          title: 'No extra WebRTC public IP observed',
          description:
            'Public addresses returned via STUN match your current HTTP exit. No extra route was exposed.',
        }
      : {
          tone: 'good',
          badge: '未见泄露',
          title: 'WebRTC 未见额外公网地址',
          description: '点对点通道测得的公网地址与网页出口一致，没有透出额外线路，无需改动。',
        };
  }

  const noPublicTitle = en
    ? 'No public address observed — unable to compare'
    : '本次未取得公网地址，无法比对';

  if (rtc.unknownReason === 'webrtc_disabled') {
    return {
      tone: 'muted',
      badge: en ? 'Inconclusive' : '无法比对',
      title: noPublicTitle,
      description: en
        ? 'WebRTC is disabled or unsupported in this browser, so websites cannot read a public IP through this channel.'
        : '当前浏览器已关闭或不支持 WebRTC 接口，网页无法通过该通道读取公网地址。',
    };
  }

  if (rtc.unknownReason === 'mdns_only' || rtc.unknownReason === 'private_only') {
    return {
      tone: 'muted',
      badge: en ? 'Inconclusive' : '无法比对',
      title: noPublicTitle,
      description: en
        ? 'Only mDNS (.local) or LAN candidates were observed, so no public IP was returned for comparison or exposed to this page.'
        : '浏览器仅返回了 mDNS (.local) 或局域网候选地址，未取得公网反射地址，暂无法与网页出口比对，也未向本页暴露额外公网 IP。',
    };
  }

  if (rtc.unknownReason === 'all_timeout') {
    return {
      tone: 'muted',
      badge: en ? 'Inconclusive' : '无法比对',
      title: noPublicTitle,
      description: en
        ? 'All STUN probes timed out (UDP may be blocked on this network), so no public address was observed for comparison.'
        : 'STUN 探测全部超时（当前网络可能未放行 UDP），未取得公网反射地址，可稍后点击重新检测。',
    };
  }

  return {
    tone: 'muted',
    badge: en ? 'Inconclusive' : '无法比对',
    title: noPublicTitle,
    description: en
      ? 'No comparable public STUN replies were collected in this browser session.'
      : '未采集到可供比对的公网反射地址，可稍后点击重新检测。',
  };
}

function buildIpv6Verdict(
  v6: ObservedIpv6Detail,
  hasIpv4: boolean,
  en: boolean,
  onRetest: () => void,
): VerdictView {
  if (v6.ip && v6.scope === 'domestic_only') {
    if (hasIpv4 && v6.hasCrossRegionConflict) {
      return en
        ? {
            tone: 'muted',
            badge: 'Normal split',
            title: 'IPv6 observed on a regional endpoint only',
            description:
              'International IPv6-only probes returned no address while a regional dual-stack endpoint returned IPv6 alongside your IPv4 exit. This is common under split routing and does not establish international IPv6 routing.',
          }
        : {
            tone: 'muted',
            badge: '分流正常',
            title: '仅国内站测得 IPv6，海外探测走 IPv4',
            description:
              '国际 IPv6 专用站本次未测得地址，仅国内双栈站测得 IPv6；在国内外分流环境下属常见现象，仅凭国内站回显尚不能判断海外站点的 IPv6 出口，无需关闭网卡 IPv6。',
          };
    }
    return en
      ? {
          tone: 'muted',
          badge: 'Regional IPv6',
          title: 'IPv6 observed on a regional endpoint only',
          description:
            'International IPv6-only probes did not reply while a regional dual-stack endpoint returned IPv6, so international IPv6 routing cannot be determined from this check alone.',
        }
      : {
          tone: 'muted',
          badge: '仅国内 IPv6',
          title: '仅国内站测得 IPv6，尚不能判断海外站点的 IPv6 出口',
          description:
            '国际 IPv6 专用站本次未返回地址，仅国内双栈站测得公网 IPv6，尚不能据此判断海外站点的 IPv6 出口。',
        };
  }

  if (v6.scope === 'international' && v6.hasCrossRegionConflict) {
    const title = en
      ? 'IPv6 and IPv4 exit in different countries'
      : 'IPv6 与 IPv4 出口不在同一国家';
    const description = en
      ? 'Both IPv4 and international IPv6 are reachable, but they exit in different countries. Many websites prefer IPv6, which can cause region mismatches.'
      : '当前 IPv4 与国际 IPv6 落在不同国家；部分网站会优先走 IPv6，容易导致地区识别错位。';
    return {
      tone: 'bad',
      badge: en ? 'Action needed' : '需处理',
      title,
      description,
      action: (
        <ActionGuideTrigger
          title={title}
          guide={en ? buildEnIpv6ActionGuide() : buildIpv6ActionGuide()}
          tone="bad"
          locale={en ? 'en' : 'zh'}
          onRetest={onRetest}
        />
      ),
    };
  }

  if (v6.ip && v6.scope === 'international') {
    if (hasIpv4) {
      return en
        ? {
            tone: 'good',
            badge: 'Dual-stack',
            title: 'Dual-stack IPv4 & IPv6 observed',
            description:
              'Both public IPv4 and international IPv6 are reachable with no country conflict observed. Optional: if a workflow requires IPv4-only testing, temporarily set IPv6 to Link-Local Only in system network settings and retest.',
          }
        : {
            tone: 'good',
            badge: '双栈可达',
            title: 'IPv4 与 IPv6 均可正常访问',
            description:
              '当前浏览器同时取得了公网 IPv4 和国际 IPv6，暂未发现跨国冲突，无需调整。可选：如需排查纯 IPv4 场景，可在系统网络设置中临时将 IPv6 设为仅本地链接后复测。',
          };
    }

    return en
      ? {
          tone: 'good',
          badge: 'IPv6-only',
          title: 'IPv6-only connectivity observed',
          description:
            'An international IPv6-only endpoint replied while no public IPv4 exit was observed. Legacy IPv4-only hosts may rely on NAT64/DNS64.',
        }
      : {
          tone: 'good',
          badge: '仅 IPv6',
          title: '已连通国际 IPv6（未测得 IPv4）',
          description:
            '国际 IPv6 专用站返回了公网地址，未测得公网 IPv4 出口；访问仅支持 IPv4 的老旧站点可能依赖网络侧转换。',
        };
  }

  if (hasIpv4) {
    return en
      ? {
          tone: 'muted',
          badge: 'IPv4 only',
          title: 'Only IPv4 observed in this test',
          description:
            'Public IPv4 replied while no public IPv6 address was observed in this test. Silence reflects this browser session only and does not establish device-level IPv6 status.',
        }
      : {
          tone: 'muted',
          badge: '仅 IPv4',
          title: '本次只测到 IPv4',
          description:
            '未测到公网 IPv6 地址，一般不会因 IPv6 引发跨国分流（仅反映当前浏览器本次探测结果）。',
        };
  }

  return en
    ? {
        tone: 'muted',
        badge: 'No reply',
        title: 'No public IPv4 or IPv6 observed',
        description:
          'Neither IPv4 nor IPv6 probes returned a public address in this browser session. Retry on a stable connection.',
      }
    : {
        tone: 'muted',
        badge: '未测得',
        title: '本次未测得公网 IPv4 或 IPv6',
        description: '当前浏览器会话中未能取得公网出口回显，请检查网络连接后点击重新检测。',
      };
}

export function NetworkTool({
  id,
  initialData,
  initialSplit = false,
}: {
  id: ToolId;
  initialData?: NetworkResult;
  initialSplit?: boolean;
}) {
  const en = id.startsWith('en/');
  const multiSection = id === 'en/ip-leak-test';
  const [{ round, retestFrom }, setScan] = useState<{
    round: number;
    retestFrom?: 'guide' | 'toolbar';
  }>({ round: 0 });
  const [hidden, setHidden] = useState(true);
  const [split, setSplit] = useState(initialSplit);
  const [data, setData] = useState<NetworkResult | undefined>(initialData);
  const [busy, setBusy] = useState(!initialData);
  const [error, setError] = useState(false);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (round === 0 && initialData) return;
    const controller = new AbortController();
    void networkReport(id, controller.signal, setData)
      .then((value) => {
        if (controller.signal.aborted) return;
        setData(value);
        setBusy(false);
        trackEvent('tool_result', { tool: id, state: 'finished', retest_from: retestFrom });
        if (id === 'ip-outbound-test' && value.egress && groupExits(value.egress, false).comparable) {
          inviteObservation.complete('outbound', window.location);
        }
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setBusy(false);
        setError(true);
        if (retestFrom) trackEvent('tool_result', { tool: id, state: 'error', retest_from: retestFrom });
      });
    return () => controller.abort();
  }, [round, id, initialData, retestFrom]);

  const handleRetest = (origin: 'guide' | 'toolbar') => {
    setData(undefined);
    setBusy(true);
    setError(false);
    setHidden(true);
    setScan((prev) => ({ round: prev.round + 1, retestFrom: origin }));
    trackEvent('tool_action', { tool: id, action: 'retest', retest_from: origin });
  };
  const retestFromGuide = () => handleRetest('guide');

  const show = (addr?: string | null) =>
    addr ? formatDisplayIp(addr, hidden) : en ? 'Not observed' : '未测得';
  const { address, egress, country, dns, rtc } = data ?? {};
  const v6 = getObservedIpv6Detail(egress, country);
  const dnsCount = dns?.resolvers.length ?? 0;

  const dnsVerdict = dns ? buildDnsVerdict(dns, country, en, retestFromGuide) : null;
  const rtcVerdict = rtc ? buildWebRtcVerdict(rtc, en, hidden, retestFromGuide) : null;
  const ipv6Verdict =
    !busy && !error && (id === 'ipv6-test' || en)
      ? buildIpv6Verdict(v6, Boolean(egress?.ipv4), en, retestFromGuide)
      : null;

  const ownCount = dns?.resolvers.filter((r) => r.source.includes('IPQC DNS')).length ?? 0;
  const externalCount = dns?.resolvers.filter((r) => r.source !== 'IPQC DNS').length ?? 0;
  const sharedCount = Math.max(0, ownCount + externalCount - dnsCount);
  const rtcPublicNodeCount = rtc
    ? rtc.candidates.filter((c) => c.status === 'ok' && c.ips.length > 0).length
    : 0;

  const summary = [
    rtcVerdict && (en ? `WebRTC: ${rtcVerdict.title}` : `WebRTC · ${rtcVerdict.title}`),
    dnsVerdict &&
      (en
        ? `DNS: ${dnsVerdict.title} (${dnsCount} observed)`
        : `DNS · ${dnsVerdict.title}（观测到 ${dnsCount} 个解析器）`),
    ipv6Verdict && (en ? `IPv6: ${ipv6Verdict.title}` : `IPv6 · ${ipv6Verdict.title}`),
    'https://ipqc.cc/' + id,
  ]
    .filter(Boolean)
    .join('\n');

  const promoPage = en ? null : networkToolIdToPromoPage(id);
  const networkSignal: IpsteadyNetworkSignal | null = (() => {
    if (!promoPage || !mounted || busy || error || !data) return null;
    if (id === 'ip-outbound-test') {
      if (!egress) return null;
      const summaryExits = groupExits(egress, false);
      if (summaryExits.measured === 0) return null;
      return { kind: summaryExits.different ? 'outbound_split' : 'outbound_clean' };
    }
    if (id === 'dns-leak-test') {
      if (!dns || dns.resolvers.length === 0) return null;
      return { kind: dns.hasLeak && Boolean(country) ? 'leak_risk' : 'leak_clean' };
    }
    if (id === 'webrtc-leak-test') {
      if (!rtc || (!address && !egress)) return null;
      return { kind: rtc.status === 'critical' ? 'leak_risk' : 'leak_clean' };
    }
    return null;
  })();

  const intlIpv6Ep = egress?.endpoints.find((e) => e.id === 'ipv6');
  const domesticIpv6Ep = egress?.endpoints.find((e) => e.id === 'china_cf');

  return (
    <div className={s.panel} data-nosnippet data-replay-block="">
      <div className={s.toolbar}>
        <span className={s.toolbarInfo}>
          {en ? 'HTTP exit' : '网页出口'}
          <strong>{data ? show(address) : '…'}</strong>
          {country ? <span>{country}</span> : null}
        </span>
        <div className={s.toolbarActions}>
          <button type="button" className={s.link} onClick={() => setHidden(!hidden)}>
            {en ? (hidden ? 'Reveal IPs' : 'Hide IPs') : hidden ? '显示地址' : '打码'}
          </button>
          <Retry busy={busy} en={en} onClick={() => handleRetest('toolbar')} />
        </div>
      </div>
      {id === 'ip-outbound-test' && (
        <div className={s.switches} aria-label="预期网络" role="group">
          <button type="button" aria-pressed={!split} onClick={() => setSplit(false)}>
            预期统一出口
          </button>
          <button type="button" aria-pressed={split} onClick={() => setSplit(true)}>
            预期国内分流
          </button>
        </div>
      )}
      {mounted && busy && (
        <p className={s.pending} role="status">
          {en ? 'Waiting for network observations…' : '正在等待网络回显…'}
        </p>
      )}
      {error && (
        <p role="alert" className={s.caution}>
          {en
            ? 'Incomplete test. Retry on a stable connection.'
            : '部分探测未完成，请检查网络后重试。'}
        </p>
      )}
      {id === 'ip-outbound-test' && egress && (
        <Exits
          data={egress}
          busy={busy || error}
          show={show}
          split={split}
          onRetest={retestFromGuide}
        />
      )}
      {ipv6Verdict && (
        <section className={multiSection ? s.sectionBlock : undefined}>
          {multiSection && <h3 className={s.sectionHeading}>IPv6 Dual-Stack</h3>}
          <Finding
            title={ipv6Verdict.title}
            tone={ipv6Verdict.tone}
            badge={ipv6Verdict.badge}
            action={ipv6Verdict.action}
          >
            {ipv6Verdict.description}
          </Finding>
          <dl>
            <Fact
              label={en ? 'IPv4 exit' : 'IPv4 出口'}
              detail={<span className={s.probeHost}>ipv4.icanhazip.com / api4.ipify.org</span>}
            >
              {show(egress?.ipv4)}
              {country ? ` ${country}` : ''}
            </Fact>
            <Fact
              label={en ? 'International IPv6' : '国际 IPv6'}
              tone={
                v6.hasCrossRegionConflict && v6.scope === 'international' ? 'bad' : undefined
              }
              detail={<span className={s.probeHost}>ipv6.icanhazip.com / api6.ipify.org</span>}
            >
              {show(intlIpv6Ep?.ip)}
              {intlIpv6Ep?.ip && intlIpv6Ep.country ? ` ${intlIpv6Ep.country}` : ''}
            </Fact>
            <Fact
              label={en ? 'Regional dual-stack IPv6' : '国内双栈 IPv6'}
              detail={<span className={s.probeHost}>www.cloudflare-cn.com</span>}
            >
              {show(domesticIpv6Ep?.ip)}
              {domesticIpv6Ep?.ip && domesticIpv6Ep.country ? ` ${domesticIpv6Ep.country}` : ''}
            </Fact>
          </dl>
        </section>
      )}
      {rtc && rtcVerdict && (
        <section className={multiSection ? s.sectionBlock : undefined}>
          {multiSection && <h3 className={s.sectionHeading}>WebRTC STUN</h3>}
          <Finding
            title={rtcVerdict.title}
            tone={rtcVerdict.tone}
            badge={rtcVerdict.badge}
            action={rtcVerdict.action}
          >
            {rtcVerdict.description}
          </Finding>
          <dl>
            <Fact label="HTTP IPv4">{show(egress?.ipv4)}</Fact>
            <Fact label="HTTP IPv6">{show(egress?.ipv6)}</Fact>
            <Fact
              label={en ? 'Global STUN' : '国外 STUN'}
              tone={rtc.status === 'critical' ? 'bad' : undefined}
            >
              {rtc.globalStunIps.map(show).join(' · ') || show(null)}
            </Fact>
            <Fact label={en ? 'Mainland China STUN' : '国内 STUN'}>
              {rtc.chinaStunIps.map(show).join(' · ') || show(null)}
            </Fact>
          </dl>
          <EvidenceFold
            title={en ? 'STUN probe node details' : 'STUN 节点观测明细'}
            meta={
              en
                ? `${rtcPublicNodeCount} / ${rtc.candidates.length} public`
                : `${rtcPublicNodeCount} / ${rtc.candidates.length} 返回公网`
            }
          >
            <p>
              {en
                ? 'Only public server-reflexive (srflx) addresses are compared within the same IP family. Local LAN and mDNS (.local) candidates are excluded.'
                : '仅提取公网反射地址（srflx）并与同协议族网页出口比对，局域网地址与 mDNS (.local) 不判为泄露。'}
            </p>
            {rtc.candidates.length > 0 && (
              <ul className={s.evidenceList}>
                {rtc.candidates.map((cand) => {
                  const statusLabel =
                    cand.status === 'ok' && cand.ips.length > 0
                      ? cand.ips.map(show).join(' · ')
                      : en
                        ? {
                            ok: 'No public IP',
                            mdns_only: 'mDNS only',
                            private_only: 'Local only',
                            timeout: 'Timed out',
                            error: 'Unavailable',
                          }[cand.status]
                        : {
                            ok: '无公网地址',
                            mdns_only: '仅 mDNS',
                            private_only: '仅内网地址',
                            timeout: '超时',
                            error: '异常',
                          }[cand.status];
                  return (
                    <li key={cand.stunServer}>
                      <span className={s.evidenceKey}>
                        {en
                          ? formatEnStunLabel(cand.stunServer)
                          : formatStunServerLabel(cand.stunServer)}
                      </span>
                      <span className={s.evidenceVal}>{statusLabel}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </EvidenceFold>
        </section>
      )}
      {dns && dnsVerdict && (
        <section className={multiSection ? s.sectionBlock : undefined}>
          {multiSection && <h3 className={s.sectionHeading}>DNS Resolvers</h3>}
          <Finding
            title={dnsVerdict.title}
            tone={dnsVerdict.tone}
            badge={dnsVerdict.badge}
            action={dnsVerdict.action}
          >
            {dnsVerdict.description}
          </Finding>
          {dns.resolvers.length > 0 && (
            <dl>
              {dns.resolvers.map((item, i) => (
                <Fact
                  key={`${item.ip}-${i}`}
                  label={en ? resolveEnDnsProviderName(item) : resolveDnsProviderName(item)}
                  detail={
                    <span className={s.probeHost}>{formatDnsSourceLabel(item.source, en)}</span>
                  }
                >
                  {show(item.ip)}
                  {item.country ? ` ${item.country}` : ''}
                </Fact>
              ))}
            </dl>
          )}
          <EvidenceFold
            title={en ? 'Probe sources & deduplication' : '探测来源与去重说明'}
            meta={
              en
                ? `Authoritative ${ownCount} · External ${externalCount}`
                : `权威 ${ownCount} · 第三方 ${externalCount}`
            }
          >
            <p>
              <strong>
                {en
                  ? `IPQC authoritative DNS · ${ownCount} observed`
                  : `IPQC 权威节点 · ${ownCount ? '观测到 ' + ownCount + ' 个地址' : '本次未收到回显'}`}
              </strong>
            </p>
            <p>
              {en
                ? externalCount
                  ? `External checks observed ${externalCount} resolver addresses. ${ownCount ? `Both sources observed ${sharedCount} of the same addresses. The list is deduplicated.` : 'Only external probes replied in this round.'}`
                  : 'No external observations. Coverage is incomplete.'
                : externalCount
                  ? `第三方回显 ${externalCount} 个地址。${ownCount ? `两侧有 ${sharedCount} 个相同地址，列表已去重。地址不同也可能来自同一服务商。` : '本轮仅有第三方结果，无法交叉核对。'}`
                  : '第三方未返回有效样本，本次观测范围有限。'}
            </p>
            <p>
              {en
                ? 'Note: Resolver addresses belong to recursive DNS servers querying domains for you, not a second public IP of your device.'
                : '注：这里列出的是替你查域名的 DNS 解析服务器地址，不是你设备的另一个出口 IP。'}
            </p>
          </EvidenceFold>
        </section>
      )}
      {!busy && !error && id !== 'ip-outbound-test' && (
        <PrivateSummary text={summary} tool={id} en={en} />
      )}
      {promoPage && !busy && !error && data && (
        <IpsteadyPromo
          page={promoPage}
          ready={Boolean(networkSignal)}
          scanRoundKey={`net-${round}`}
          score={null}
          networkSignal={networkSignal}
          placement="after_result"
        />
      )}
    </div>
  );
}

const COMPACT_OUTBOUND_ROWS = 6;

function Exits({
  data,
  busy,
  show,
  split,
  onRetest,
}: {
  data: NonNullable<NetworkResult['egress']>;
  busy: boolean;
  show: (ip: string | null) => string;
  split: boolean;
  onRetest: () => void;
}) {
  const [echoOnly, setEchoOnly] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const groups = new Map<string, string[]>();
  for (const e of data.endpoints) {
    if (!e.ip || !e.reachable || e.echoesIp === false) continue;
    const labels = groups.get(e.ip) ?? [];
    labels.push(e.label);
    groups.set(e.ip, labels);
  }
  const { count, measured, different, comparable, hasDomestic } = groupExits(data, split);
  const groupSummaries = analyzeOutboundGroups(data, split);
  const singleGroups = groupSummaries.filter((g) => g.status === 'single');
  const divergentGroups = groupSummaries.filter((g) => g.status === 'divergent');

  const tone: Tone = busy || !comparable ? 'muted' : different ? 'warn' : 'good';
  const badge = busy
    ? '检测中'
    : !comparable
      ? measured === 0
        ? '暂无样本'
        : '缺少对照'
      : different
        ? '存在分流'
        : '出口一致';
  const title = busy
    ? '正在汇总各站点的出口'
    : !comparable
      ? measured === 0
        ? '本次未取得站点回显'
        : measured > 1
          ? '各组均缺少对照'
          : '仅 1 站，缺少对照'
      : different
        ? '有站点走了不同出口'
        : split
          ? '可比分组内出口各自一致'
          : '所测站点出口一致';
  const description = busy
    ? `已收到 ${measured} 个站点回显，正在继续比对…`
    : !comparable
      ? measured === 0
        ? '探测请求暂未取得有效的公网地址回显，请检查网络后点击重新检测。'
        : measured > 1
          ? `${measured} 个站点回显了 ${count} 个地址，但分别落在不同协议或预期分组中，各组均只有 1 站，缺少同组对照。`
          : '仅 1 个站点回显了公网地址，缺少同协议对照站点，暂无法判断是否分流。'
      : different
        ? split
          ? `已按「预期国内分流」拆开比对，但同组内仍有站点走了不同出口（${formatDivergentGroupsDetail(groupSummaries)}）。`
          : divergentGroups.some((g) => g.isTie)
            ? `已测 ${measured} 个站点共出现 ${count} 个出口地址，${formatDivergentGroupsDetail(groupSummaries)}。若国内站点本就单独走，可切到「预期国内分流」。`
            : `已测 ${measured} 个站点共出现 ${count} 个出口地址，与「预期统一出口」不符。若国内站点本就单独走，可切到「预期国内分流」。`
        : `${measured} 个回显站点在可比组内均使用相同出口${split ? '（国内与海外已分开比对）' : ''}，未发现额外分流。`;
  const singleSummaryNote =
    !busy && comparable && singleGroups.length > 0
      ? ` ${singleGroups.map((g) => g.label).join('、')}仅 1 站，缺少对照。`
      : '';
  const domesticNote = split && !hasDomestic ? ' 国内站点暂无公网回显。' : '';

  const action =
    !busy && different ? (
      <ActionGuideTrigger
        title={split ? '同预期组内有站点走了不同出口' : '有站点走了不同出口'}
        guide={buildOutboundActionGuide(groupSummaries, split)}
        tone="warn"
        onRetest={onRetest}
      />
    ) : undefined;

  const allRows = data.endpoints.filter(
    (ep) => !echoOnly || (ep.ip && ep.reachable && ep.echoesIp !== false),
  );
  const selectedRows = selected
    ? data.endpoints.filter(
        (ep) => ep.ip === selected && ep.reachable && ep.echoesIp !== false,
      )
    : null;

  const highlightLabels = new Set<string>();
  for (const g of divergentGroups) {
    if (g.isTie) {
      for (const bucket of g.buckets) {
        for (const label of bucket) highlightLabels.add(label);
      }
    } else {
      for (const label of g.divergentSites) highlightLabels.add(label);
    }
  }
  const highlightRows =
    !selected && highlightLabels.size > 0
      ? data.endpoints
          .filter(
            (ep) =>
              ep.reachable &&
              ep.echoesIp !== false &&
              Boolean(ep.ip) &&
              highlightLabels.has(ep.label),
          )
          .slice(0, COMPACT_OUTBOUND_ROWS)
      : [];

  const shouldFoldFullList = !busy && !selected && allRows.length > COMPACT_OUTBOUND_ROWS;

  const renderEndpointFact = (ep: EgressReport['endpoints'][number]) => (
    <Fact
      key={ep.id}
      label={ep.label}
      detail={
        ep.reachable
          ? [ep.country, ep.latencyMs ? ep.latencyMs + ' ms' : null]
              .filter(Boolean)
              .join(' · ')
          : null
      }
    >
      {ep.reachable
        ? ep.echoesIp === false || !ep.ip
          ? '仅确认连通'
          : show(ep.ip)
        : '未取得回显'}
    </Fact>
  );

  return (
    <>
      <Finding title={title} tone={tone} badge={badge} action={action}>
        {description}
        {singleSummaryNote}
        {domesticNote}
      </Finding>
      {!busy && (
        <CheckInvite topic="outbound"
          observation={{ topic: 'outbound', different: comparable ? different : null }}
        />
      )}
      {!busy && groupSummaries.length > 0 && (
        <div className={s.groupStrip} aria-label="同协议分组状态">
          {groupSummaries.map((g) => {
            const chipTone =
              g.status === 'divergent' ? 'warn' : g.status === 'consistent' ? 'good' : 'muted';
            const chipText =
              g.status === 'single'
                ? '仅 1 站，缺少对照'
                : g.status === 'divergent'
                  ? g.tieKind === 'all_equal'
                    ? `各出口站数相同（均为 ${g.buckets[0]?.length ?? 0} 站）`
                    : g.tieKind === 'top_tie'
                      ? `多个出口并列最多（${g.buckets.map((b) => `${b.length} 站`).join(' / ')}）`
                      : `存在差异 · ${g.uniqueIpCount} 个出口`
                  : `出口一致 · ${g.totalSites} 站`;
            return (
              <div key={g.key} className={s.groupChip} data-tone={chipTone}>
                <strong>{g.label}</strong>
                <span>{chipText}</span>
              </div>
            );
          })}
        </div>
      )}
      {groups.size > 1 && (
        <div className={s.paths}>
          {[...groups.entries()]
            .sort((a, b) => b[1].length - a[1].length)
            .map(([ip, labels], index) => (
              <button
                type="button"
                key={ip}
                aria-pressed={selected === ip}
                onClick={() => setSelected(selected === ip ? null : ip)}
              >
                <span>
                  <strong>
                    出口 {index + 1} · {show(ip)}
                  </strong>
                  <small>
                    {labels.slice(0, 3).join('、')}
                    {labels.length > 3 ? ' 等' : ''}
                  </small>
                </span>
                <b>{selected === ip ? '取消筛选' : labels.length + ' 站'}</b>
              </button>
            ))}
        </div>
      )}
      {shouldFoldFullList ? (
        <>
          {highlightRows.length > 0 && (
            <>
              <div className={s.toolbar}>
                <strong>
                  {divergentGroups.every((g) => g.isTie) ? '存在差异的站点' : '偏离与关注站点'}
                </strong>
                <span>共 {highlightRows.length} 站优先列出</span>
              </div>
              <dl>{highlightRows.map(renderEndpointFact)}</dl>
            </>
          )}
          <EvidenceFold
            title={`查看全部 ${allRows.length} 站回显`}
            meta={echoOnly ? `已回显 ${allRows.length} 站` : `共 ${allRows.length} 站`}
          >
            <div className={s.toolbar}>
              <strong>全部站点回显</strong>
              <label>
                <input
                  type="checkbox"
                  checked={echoOnly}
                  onChange={(e) => {
                    setSelected(null);
                    setEchoOnly(e.target.checked);
                  }}
                />{' '}
                仅看有地址的站点
              </label>
            </div>
            <dl>{allRows.map(renderEndpointFact)}</dl>
          </EvidenceFold>
        </>
      ) : (
        <>
          <div className={s.toolbar}>
            <strong>{selected ? '筛选出口下的站点' : '站点回显'}</strong>
            <label>
              <input
                type="checkbox"
                checked={echoOnly}
                onChange={(e) => {
                  setSelected(null);
                  setEchoOnly(e.target.checked);
                }}
              />{' '}
              仅看有地址的站点
            </label>
          </div>
          <dl>{(selectedRows ?? allRows).map(renderEndpointFact)}</dl>
          {!(selectedRows ?? allRows).length && <p className={s.advice}>暂无符合条件的站点。</p>}
        </>
      )}
      {!busy && (
        <PrivateSummary
          tool="outbound"
          text={[
            title,
            description + singleSummaryNote + domesticNote,
            'https://ipqc.cc/ip-outbound-test',
          ].join('\n')}
        />
      )}
    </>
  );
}
