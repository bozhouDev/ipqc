'use client';

import { useEffect, useState } from 'react';
import { IpsteadyPromo } from '@/components/ui/IpsteadyPromo';
import { formatDisplayIp, maskIpsInText } from '@/components/ui/theme-tokens';
import { trackEvent } from '@/lib/analytics/client';
import { resolveDnsProviderName } from '@/lib/probes/dns';
import { getObservedIpv6Detail } from '@/lib/probes/egress';
import {
  networkToolIdToPromoPage,
  type IpsteadyNetworkSignal,
} from '@/lib/promo/ipsteady-scenarios';
import type { ToolId } from '@/lib/tools/catalog';
import { groupExits, networkReport, type NetworkResult } from '@/lib/tools/network';
import { Fact, Finding, PrivateSummary, Retry } from './Controls';
import s from './tools.module.css';

export function NetworkTool({ id }: { id: ToolId }) {
  const en = id.startsWith('en/');
  const [round, setRound] = useState(0);
  const [hidden, setHidden] = useState(true);
  const [data, setData] = useState<NetworkResult>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    const controller = new AbortController();
    void networkReport(id, controller.signal, setData)
      .then((value) => {
        if (controller.signal.aborted) return;
        setData(value);
        setBusy(false);
        trackEvent('tool_result', { tool: id, state: 'finished' });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setBusy(false);
        setError(true);
      });
    return () => controller.abort();
  }, [round, id]);
  const show = (addr?: string | null) =>
    addr ? formatDisplayIp(addr, hidden) : en ? 'Not observed' : '未测得';
  const { address, egress, country, dns, rtc } = data ?? {};
  const v6 = getObservedIpv6Detail(egress, country);
  const dnsCount = dns?.resolvers.length ?? 0;
  const rtcText =
    !rtc || rtc.status === 'unknown' || rtc.noticeReason === 'empty_http_exit_list'
      ? en
        ? 'WebRTC comparison unavailable'
        : '本次 WebRTC 证据不足'
      : rtc.noticeReason === 'protocol_family_mismatch'
        ? en
          ? 'Different IP families, comparison inconclusive'
          : '协议族不同，无法直接比对'
        : rtc.status === 'ok'
          ? en
            ? 'Observed WebRTC addresses match HTTP'
            : '已测 WebRTC 公网地址与网页出口一致'
          : rtc.status === 'notice'
            ? en
              ? 'Check the split routing observations'
              : '请核对分流是否符合预期'
            : en
              ? 'Additional public addresses observed'
              : '观察到额外的公网地址';
  const ownCount = dns?.resolvers.filter((r) => r.source.includes('IPQC DNS')).length ?? 0;
  const externalCount = dns?.resolvers.filter((r) => r.source !== 'IPQC DNS').length ?? 0;
  const sharedCount = ownCount + externalCount - dnsCount;
  const summary = [
    rtc && rtcText,
    dns && (en ? `DNS resolvers observed: ${dnsCount}` : `观测到 ${dnsCount} 个 DNS 解析器`),
    (en || id === 'ipv6-test') &&
      (en ? 'IPv6: ' + v6.scope.replace('_', ' ') : 'IPv6 · ' + v6.statusLabel),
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
  return (
    <div className={s.panel} data-nosnippet data-replay-block="">
      <div className={s.toolbar}>
        <span>
          {en ? 'HTTP exit' : '网页出口'}　<strong>{data ? show(address) : '…'}</strong> {country}
        </span>
        <button type="button" className={s.link} onClick={() => setHidden(!hidden)}>
          {en ? (hidden ? 'Reveal IPs' : 'Hide IPs') : hidden ? '显示地址' : '打码'}
        </button>
        <Retry
          busy={busy}
          en={en}
          onClick={() => {
            setData(undefined);
            setBusy(true);
            setError(false);
            setRound((r) => r + 1);
            trackEvent('tool_action', { tool: id, action: 'retest' });
          }}
        />
      </div>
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
        <Exits data={egress} busy={busy || error} show={show} />
      )}
      {!busy && !error && (id === 'ipv6-test' || en) && (
        <>
          <Finding
            title={
              en
                ? v6.scope === 'international'
                  ? egress?.ipv4
                    ? 'Dual-stack IPv4 & IPv6 observed'
                    : 'IPv6-only connectivity observed'
                  : v6.ip
                    ? 'IPv6 observed on a regional endpoint only'
                    : egress?.ipv4
                      ? 'IPv4 only — no public IPv6 observed'
                      : 'No public IPv4 or IPv6 observed'
                : v6.statusLabel
            }
            tone={v6.ip && v6.scope === 'international' ? 'good' : 'muted'}
          >
            {en
              ? v6.scope === 'international'
                ? egress?.ipv4
                  ? v6.hasCrossRegionConflict
                    ? 'Both IPv4 and international IPv6-only endpoints replied with different regions. Compare each address family separately; this test reflects the current browser only.'
                    : 'Both IPv4 and international IPv6-only endpoints returned public addresses. This test reflects the current browser and connection only.'
                  : 'An international IPv6-only endpoint replied while no public IPv4 exit was observed. Legacy IPv4-only hosts may rely on NAT64/DNS64.'
                : v6.ip
                  ? 'A regional dual-stack endpoint returned IPv6 while international IPv6-only probes did not reply. International traffic appears to stay on IPv4 in this browser.'
                  : egress?.ipv4
                    ? 'Public IPv4 replied while IPv6 probes returned no public address. Silence reflects this browser session only and does not prove IPv6 is disabled device-wide.'
                    : 'Neither IPv4 nor IPv6 probes returned a public address in this browser session.'
              : maskIpsInText(v6.summary, hidden)}
          </Finding>
          <dl>
            <Fact label="IPv4">{show(egress?.ipv4)}</Fact>
            <Fact
              label={en ? 'IPv6-only' : 'IPv6 专用站'}
              detail="ipv6.icanhazip.com / api6.ipify.org"
            >
              {show(egress?.endpoints.find((e) => e.id === 'ipv6')?.ip)}
            </Fact>
            <Fact label={en ? 'Regional IPv6' : '国内双栈站 IPv6'} detail="www.cloudflare-cn.com">
              {show(egress?.endpoints.find((e) => e.id === 'china_cf')?.ip)}
            </Fact>
          </dl>
        </>
      )}
      {rtc && (
        <>
          <Finding
            title={rtcText}
            tone={rtc.status === 'ok' ? 'good' : rtc.status === 'critical' ? 'warn' : 'muted'}
          >
            {en
              ? 'Only compare addresses of the same family. Different paths may be intentional.'
              : rtc.noticeReason === 'domestic_stun_with_global_match'
                ? '国外 STUN 与网页出口一致。国内 STUN 使用另一条路径，若本就预期国内直连，可保留现状。'
                : maskIpsInText(rtc.conclusion, hidden)}
          </Finding>
          <dl>
            <Fact label="HTTP IPv4">{show(egress?.ipv4)}</Fact>
            <Fact label="HTTP IPv6">{show(egress?.ipv6)}</Fact>
            <Fact label={en ? 'Global STUN' : '国外 STUN'}>
              {rtc.globalStunIps.map(show).join(' · ') || show(null)}
            </Fact>
            <Fact label={en ? 'Mainland China STUN' : '国内 STUN'}>
              {rtc.chinaStunIps.map(show).join(' · ') || show(null)}
            </Fact>
            <Fact label={en ? 'Public replies' : '返回公网地址的节点'}>
              {rtc.candidates.filter((c) => c.status === 'ok' && c.ips.length).length} /{' '}
              {rtc.candidates.length}
            </Fact>
          </dl>
        </>
      )}
      {dns && (
        <>
          <Finding
            title={
              en
                ? `DNS resolvers observed: ${dnsCount}`
                : dnsCount
                  ? `本次观察到 ${dnsCount} 个解析器`
                  : '未获得有效 DNS 回显'
            }
            tone={dns.hasLeak && country ? 'warn' : 'muted'}
          >
            {en
              ? 'Resolver addresses belong to servers. A missing response is inconclusive.'
              : !country && dnsCount
                ? '缺少网页出口地区，暂时无法跨区比对。'
                : maskIpsInText(dns.conclusion, hidden)}
          </Finding>
          <div className={s.inset} role="status">
            <strong>
              {en
                ? `IPQC authoritative DNS · ${ownCount} observed`
                : `IPQC 权威节点 · ${ownCount ? '观测到 ' + ownCount + ' 个地址' : '本次未收到回显'}`}
            </strong>
            <p>
              {en
                ? externalCount
                  ? `External checks observed ${externalCount} resolver addresses. Both sources observed ${sharedCount} of the same addresses. The list is deduplicated.`
                  : 'No external observations. Coverage is incomplete.'
                : externalCount
                  ? `第三方回显 ${externalCount} 个地址。${ownCount ? '两侧有 ' + sharedCount + ' 个相同地址，列表已去重。地址不同也可能来自同一服务商。' : '本轮仅有第三方结果，无法交叉核对。'}`
                  : '第三方未返回有效样本，本次观测范围有限。'}
            </p>
          </div>
          <dl>
            {dns.resolvers.map((item, i) => (
              <Fact
                key={i}
                label={en ? item.isp || 'Resolver' : resolveDnsProviderName(item)}
                detail={item.source}
              >
                {show(item.ip)} {item.country}
              </Fact>
            ))}
          </dl>
        </>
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

function Exits({
  data,
  busy,
  show,
}: {
  data: NonNullable<NetworkResult['egress']>;
  busy: boolean;
  show: (ip: string | null) => string;
}) {
  const [split, setSplit] = useState(false);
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
  const title = different
    ? '相同协议下观察到不同出口'
    : comparable
      ? '组内可比出口一致'
      : '没有足够的同族回显可比较';
  const description = `${measured} 个站点回显了 ${count} 个地址，${split ? '国内站点单独比较' : '按 IPv4 和 IPv6 分别比较'}。`;
  const rows = data.endpoints.filter((ep) =>
    selected
      ? ep.ip === selected && ep.reachable && ep.echoesIp !== false
      : !echoOnly || (ep.ip && ep.reachable && ep.echoesIp !== false),
  );
  return (
    <>
      <div className={s.switches} aria-label="预期网络" role="group">
        <button type="button" aria-pressed={!split} onClick={() => setSplit(false)}>
          预期统一出口
        </button>
        <button type="button" aria-pressed={split} onClick={() => setSplit(true)}>
          预期国内分流
        </button>
      </div>
      <Finding
        title={busy ? '正在汇总各站点的出口' : title}
        tone={busy || !comparable ? 'muted' : different ? 'warn' : 'good'}
      >
        {description}
        {split && !hasDomestic && '国内站点暂无公网回显。'}
      </Finding>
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
      <div className={s.toolbar}>
        <strong>站点回显</strong>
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
      <dl>
        {rows.map((ep) => (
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
        ))}
      </dl>
      {!rows.length && <p className={s.advice}>暂无符合条件的站点。</p>}
      {!busy && (
        <PrivateSummary
          tool="outbound"
          text={[title, description, 'https://ipqc.cc/ip-outbound-test'].join('\n')}
        />
      )}
    </>
  );
}
