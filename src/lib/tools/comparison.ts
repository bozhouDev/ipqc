import {
  createHistoryEntryFromScan,
  hasEmptyHistory,
  readHistoryState,
  saveHistoryEntry,
  type StorageLike,
} from '@/lib/probes/history';
import { isPublicIp } from '@/lib/probes/utils';
import { countryCodeToZhName, formatDisplayIp } from '@/components/ui/theme-tokens';
import { resolveDnsProviderName } from '@/lib/probes/dns';
import type { FullScanState, HistoryEntry } from '@/types/ipqc';

export type Baseline = HistoryEntry;

// 重新构造同轮快照可能得到新的随机 id，以完成时间为准，跨标签页也不倒置前后。
export function isFreshPair(before: Baseline, current: Baseline) {
  return before.id !== current.id && Date.parse(current.timestamp) > Date.parse(before.timestamp);
}

export function snapshot(state: FullScanState, profile: 'home' | 'ai' = 'home'): Baseline | null {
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
  const measuredV6 = e?.endpoints.some((ep) =>
    (ep.id === 'ipv6' || ep.id === 'china_cf') && ep.reachable && ep.echoesIp !== false && ep.ip?.includes(':'));
  const rtc = state.webrtc?.data;
  const dns = state.dns?.data;
  const comparable = (e?.comparableIpv4Count ?? 0) > 1 || (e?.comparableIpv6Count ?? 0) > 1;
  return {
    ...entry,
    ...(state.localRecord?.status === 'saved' ? { id: state.localRecord.id } : {}),
    comparisonProfile: profile,
    homeSignals: {
      // 超时没有回显时，不把“未测到”当成已验证关闭 IPv6。
      ipv6: measuredV6 ? true : undefined,
      dnsProviders: dns?.resolvers.length
        ? [
            ...new Set(
              dns.resolvers
                .map(resolveDnsProviderName)
                .filter((name) => !name.includes('解析服务器') && !/[.:@/]/.test(name) && name.length <= 80),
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

/** 编排器仅在实时自检首次完成时调用，缓存恢复和指定查询不会进入写盘路径。 */
export function recordCompletedScan(
  state: FullScanState,
  profile: 'home' | 'ai',
  storage?: StorageLike | null,
): NonNullable<FullScanState['localRecord']> {
  if (!state.completedAt || state.error || state.reportFailure || !state.ipReport ||
      state.ipReport.dataFreshness?.degraded || !isPublicIp(state.ipReport.ip)) {
    return { status: 'incomplete' };
  }
  const value = snapshot(state, profile);
  if (!value) return { status: 'incomplete' };
  const { entries, status } = readHistoryState(storage);
  if (status !== 'enabled') return { status };
  const wasEmpty = !entries.length && state.selfRevisitDays == null && hasEmptyHistory(storage);
  const confirmed = saveHistoryEntry(value, storage);
  const stored = confirmed.find((h) =>
    h.timestamp === value.timestamp && h.ip === value.ip && h.comparisonProfile === profile);
  if (!stored) return { status: 'unavailable' };
  const first = wasEmpty && confirmed.length === 1 && stored.id === value.id;
  return first ? { status: 'saved', id: stored.id, first } : { status: 'saved', id: stored.id };
}

export function earlierChecks(history: HistoryEntry[], current: Baseline): Baseline[] {
  return history.filter((h) => isFreshPair(h, current) &&
    (!h.comparisonProfile || h.comparisonProfile === current.comparisonProfile));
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
    row(
      '地区',
      before.countryCode ? countryCodeToZhName(before.countryCode) : null,
      now.countryCode ? countryCodeToZhName(now.countryCode) : null,
    ),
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
