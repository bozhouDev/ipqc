import { createHistoryEntryFromScan } from '@/lib/probes/history';
import { formatDisplayIp } from '@/components/ui/theme-tokens';
import { resolveDnsProviderName } from '@/lib/probes/dns';
import type { FullScanState, HistoryEntry } from '@/types/ipqc';

export interface Baseline extends HistoryEntry {
  // Extended local snapshot. No raw resolver or STUN address.
  homeSignals?: { ipv6?: boolean; dnsProviders?: string; rtcExtra?: string; split?: boolean };
}

// 重新构造同轮快照可能得到新的随机 id，以完成时间为准，跨标签页也不倒置前后。
export function isFreshPair(before: Baseline, current: Baseline) {
  return before.id !== current.id && Date.parse(current.timestamp) > Date.parse(before.timestamp);
}

export function snapshot(state: FullScanState): Baseline | null {
  if (
    state.mode !== 'self' ||
    state.phase !== 'complete' ||
    !state.ipReport ||
    state.ipReport.isPrivate
  )
    return null;
  const entry = createHistoryEntryFromScan(state);
  if (!entry) return null;
  const e = state.egress?.data;
  const rtc = state.webrtc?.data;
  const dns = state.dns?.data;
  const comparable = (e?.comparableIpv4Count ?? 0) > 1 || (e?.comparableIpv6Count ?? 0) > 1;
  return {
    ...entry,
    homeSignals: {
      ipv6: e && e.endpoints.some((ep) => ep.id === 'ipv6') ? !!e.hasIpv6 : undefined,
      dnsProviders: dns?.resolvers.length
        ? [
            ...new Set(
              dns.resolvers
                .map(resolveDnsProviderName)
                .filter((name) => !name.includes('解析服务器') && !/[.:]/.test(name)),
            ),
          ]
            .sort()
            .join('、') || undefined
        : undefined,
      rtcExtra:
        rtc &&
        !rtc.unknownReason &&
        rtc.noticeReason !== 'empty_http_exit_list' &&
        !rtc.protocolFamilyMismatch &&
        rtc.status !== 'unknown' &&
        rtc.status !== 'error'
          ? rtc.noticeReason === 'domestic_stun_with_global_match'
            ? '国内分流'
            : rtc.noticeReason === 'domestic_stun_no_global_response'
              ? undefined
              : rtc.leakedIps.length
                ? '额外地址'
                : '同出口'
          : undefined,
      split: e && comparable ? e.splitRoutingDetected : undefined,
    },
  };
}

export function compareSnapshots(before: Baseline, now: Baseline, reveal = false) {
  const showIp = (ip: string) => formatDisplayIp(ip, !reveal);
  const yesNo = (v?: boolean) => (v === undefined ? undefined : v ? '有' : '未见');
  const a = before.homeSignals;
  const b = now.homeSignals;
  const sameModel = !!before.modelVersion && before.modelVersion === now.modelVersion;
  function row(
    label: string,
    left: unknown,
    right: unknown,
    canCompare = true,
    changed = left !== right,
  ) {
    const known = canCompare && left != null && right != null;
    return {
      label,
      left: String(left ?? '—'),
      right: String(right ?? '—'),
      changed: known ? changed : null,
    };
  }
  return [
    row('公网出口', showIp(before.ip), showIp(now.ip), true, before.ip !== now.ip),
    row('地区', before.countryCode, now.countryCode),
    row('网络归属', before.asn ? 'AS' + before.asn : null, now.asn ? 'AS' + now.asn : null),
    row(
      '网络类型',
      before.ipTypeLabel,
      now.ipTypeLabel,
      before.ipType !== 'unknown' && now.ipType !== 'unknown',
    ),
    row('纯净度', before.score, now.score, sameModel),
    row('IPv6 回显', yesNo(a?.ipv6), yesNo(b?.ipv6)),
    row('多站分流', yesNo(a?.split), yesNo(b?.split)),
    row('WebRTC', a?.rtcExtra, b?.rtcExtra),
    row('DNS 服务商', a?.dnsProviders, b?.dnsProviders),
  ];
}
