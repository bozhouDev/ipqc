/**
 * WebRTC 国内外 STUN 对比检测模块
 *
 * 业务与严谨表述规则（plan.md v1.2 + 第一性原理审核 P0/P1）：
 * - 同时探测国外 STUN（Google、Cloudflare）与国内 STUN（Bilibili、小米、芒果 TV）。
 * - 只提取公网 srflx（Server Reflexive）候选地址，过滤私网、回环、CGNAT、Fake-IP 与 mDNS (.local)。
 * - 若所有候选均为内网或 mDNS（无任何公网 srflx），判为“无法判定”（unknown），绝不误报安全或泄露。
 * - 区分“国外 STUN 观察到非出口公网地址（critical 高危泄露）”与“仅国内 STUN 观察到额外公网地址（notice 分流提示）”：
 *   - 明确写清是由谁观察到（如 Bilibili STUN / 小米 STUN）；
 *   - 说明“若属于预期网络分流可保留现状，若在意网页读到额外地址可查看浏览器隐私设置”；
 *   - 绝不将其武断称为唯一「真实出口」，绝不使用「露馅」字眼。
 * - 默认超时 3800ms（3500–4000ms），兼顾跨境代理 RTT。
 */

import type {
  ProbeResult,
  ProbeStatus,
  WebRtcCandidateResult,
  WebRtcReport,
} from '@/types/ipqc';
import { getIpFamily, isPublicIp, isValidIp, nowIso, perfNow } from './utils';

export interface StunServerConfig {
  url: string;
  label: string;
  region: 'global' | 'china';
}

export const DEFAULT_STUN_SERVERS: StunServerConfig[] = [
  { url: 'stun:stun.l.google.com:19302', label: 'Google STUN', region: 'global' },
  { url: 'stun:stun.cloudflare.com:3478', label: 'Cloudflare STUN', region: 'global' },
  { url: 'stun:stun.chat.bilibili.com:3478', label: 'Bilibili 国内 STUN', region: 'china' },
  { url: 'stun:stun.miwifi.com:3478', label: '小米国内 STUN', region: 'china' },
  { url: 'stun:stun.hitv.com:3478', label: '芒果 TV 国内 STUN', region: 'china' },
];

const STUN_LABEL_MAP = new Map<string, string>(
  DEFAULT_STUN_SERVERS.map((s) => [s.url.toLowerCase(), s.label]),
);

export function formatStunServerLabel(stunUrl: string): string {
  const mapped = STUN_LABEL_MAP.get(stunUrl.toLowerCase());
  if (mapped) return mapped;
  const host = stunUrl.replace(/^stuns?:/i, '').split(':')[0];
  if (/google/i.test(host)) return 'Google STUN';
  if (/cloudflare/i.test(host)) return 'Cloudflare STUN';
  if (/bilibili/i.test(host)) return 'Bilibili 国内 STUN';
  if (/miwifi/i.test(host)) return '小米国内 STUN';
  if (/hitv/i.test(host)) return '芒果 TV 国内 STUN';
  return host || stunUrl;
}

export interface ParsedIceCandidate {
  address: string | null;
  type: 'host' | 'srflx' | 'prflx' | 'relay' | 'unknown';
  isMdns: boolean;
  isPublic: boolean;
}

export interface WebRtcEvaluationContext {
  /** 已知的国际/主出口 HTTP IP（用于同协议族对比） */
  httpExitIps: string[];
  /** 主出口国家码（如 US / JP / CN） */
  primaryCountry?: string | null;
  /** 已测得的国内站出口 IP（用于辅助核对） */
  chinaIp?: string | null;
  /** 浏览器是否支持 RTCPeerConnection */
  supported?: boolean;
  /** 整体耗时（ms） */
  latencyMs?: number;
}

export interface RunWebRtcProbeOptions {
  servers?: StunServerConfig[];
  timeoutMs?: number;
  context?: Omit<WebRtcEvaluationContext, 'supported' | 'latencyMs'>;
}

/**
 * 解析单行 SDP ICE candidate，例如：
 * "candidate:842163049 1 udp 1677729535 203.0.113.42 54321 typ srflx raddr 0.0.0.0 rport 0 generation 0"
 */
export function parseIceCandidateLine(candidateLine: string): ParsedIceCandidate {
  const line = String(candidateLine || '').trim();
  if (!line) {
    return { address: null, type: 'unknown', isMdns: false, isPublic: false };
  }

  const typeMatch = line.match(/\btyp\s+(host|srflx|prflx|relay)\b/i);
  const type = (typeMatch?.[1]?.toLowerCase() ?? 'unknown') as ParsedIceCandidate['type'];

  const parts = line.split(/\s+/);
  let address: string | null = null;
  if (parts.length >= 6 && parts[0].toLowerCase().startsWith('candidate:')) {
    address = parts[4];
  } else {
    const addrMatch = line.match(/\s([0-9a-fA-F.:]+|[a-zA-Z0-9-]+\.local)\s+\d+\s+typ\s+/i);
    address = addrMatch?.[1] ?? null;
  }

  if (!address) {
    return { address: null, type, isMdns: false, isPublic: false };
  }

  const isMdns = /\.local$/i.test(address);
  const isPublic = !isMdns && isValidIp(address) && isPublicIp(address);

  return {
    address,
    type,
    isMdns,
    isPublic,
  };
}

/**
 * 纯函数：根据各 STUN 服务器的收集结果与出口上下文做出严谨、不恐吓的分层判定。
 */
export function evaluateWebRtcCandidates(
  candidates: WebRtcCandidateResult[],
  context: WebRtcEvaluationContext,
): WebRtcReport {
  const latencyMs = context.latencyMs ?? 0;

  if (context.supported === false) {
    return {
      status: 'unknown',
      leakedIps: [],
      globalStunIps: [],
      chinaStunIps: [],
      hasDomesticLeak: false,
      hasMdnsOnly: false,
      candidates,
      conclusion: '无法判定（浏览器已禁用或不支持 WebRTC）',
      evidence:
        '当前运行环境未提供 RTCPeerConnection 接口，无法通过 STUN 探测 UDP 反射地址。',
      suggestion:
        '若非主动关闭，可确认是否开启了隐私拦截扩展；该结果仅表示本次无法读取 WebRTC 地址。',
      latencyMs,
    };
  }

  const globalSet = new Set<string>();
  const chinaSet = new Set<string>();
  const allPublicSet = new Set<string>();
  const globalObserverNames = new Set<string>();
  const chinaObserverNames = new Set<string>();

  for (const item of candidates) {
    for (const ip of item.ips) {
      if (!isPublicIp(ip)) continue;
      allPublicSet.add(ip);
      if (item.region === 'china') {
        chinaSet.add(ip);
        chinaObserverNames.add(formatStunServerLabel(item.stunServer));
      } else {
        globalSet.add(ip);
        globalObserverNames.add(formatStunServerLabel(item.stunServer));
      }
    }
  }

  const globalStunIps = [...globalSet];
  const chinaStunIps = [...chinaSet];
  const allPublicIps = [...allPublicSet];
  const globalObserverText = [...globalObserverNames].join(' / ') || '国外 STUN';
  const chinaObserverText = [...chinaObserverNames].join(' / ') || '国内 STUN';

  const hasMdnsOrPrivate = candidates.some(
    (c) => c.status === 'mdns_only' || c.status === 'private_only',
  );

  // 若全部候选只有内网 / mDNS（没有任何公网 srflx），判“无法判定”，绝不误报安全或泄露
  if (allPublicIps.length === 0) {
    const hasMdnsOnly =
      hasMdnsOrPrivate && candidates.every((c) => c.ips.length === 0);
    const allTimedOut =
      candidates.length > 0 &&
      candidates.every((c) => c.status === 'timeout' || c.status === 'error');

    const conclusion = hasMdnsOnly
      ? '无法判定（仅检测到内网或 mDNS 候选地址）'
      : allTimedOut
        ? '无法判定（STUN 探测超时，UDP 可能未放行）'
        : '无法判定（未获取到公网反射地址）';

    const evidence = hasMdnsOnly
      ? '全部 STUN 服务器均未返回公网 srflx 地址，仅采集到浏览器隐藏后的 mDNS (.local) 或内网地址；按严谨口径不据此判为安全或泄露。'
      : '在设定超时内未收到公网 STUN 反射候选，可能是浏览器限制了 WebRTC 或当前网络未放行 STUN UDP 流量。';

    return {
      status: 'unknown',
      leakedIps: [],
      globalStunIps: [],
      chinaStunIps: [],
      hasDomesticLeak: false,
      hasMdnsOnly,
      candidates,
      conclusion,
      evidence,
      suggestion:
        '该结果表示当前网页未能通过 WebRTC 读到公网地址；如需确认隐私策略，可查看浏览器 WebRTC 设置。',
      latencyMs,
    };
  }

  const exitIps = [...new Set(context.httpExitIps.filter((ip) => isPublicIp(ip)))];
  const exitByFamily: Record<4 | 6, Set<string>> = {
    4: new Set(),
    6: new Set(),
  };
  for (const ip of exitIps) {
    const fam = getIpFamily(ip);
    if (fam) exitByFamily[fam].add(ip);
  }

  // 同协议族比较：避免双栈下拿 IPv6 与 IPv4 对比产生误报
  const isDifferentFromExit = (ip: string): boolean => {
    if (exitIps.length === 0) return false;
    const fam = getIpFamily(ip);
    if (!fam) return false;
    if (exitByFamily[fam].size > 0) {
      return !exitByFamily[fam].has(ip);
    }
    return true;
  };

  const leakedGlobalIps = globalStunIps.filter(isDifferentFromExit);
  const leakedChinaIps = chinaStunIps.filter(isDifferentFromExit);
  const leakedIps = [...new Set([...leakedGlobalIps, ...leakedChinaIps])];

  const primaryCountry = (context.primaryCountry ?? '').toUpperCase();
  const chinaIpKnown = context.chinaIp && isPublicIp(context.chinaIp) ? context.chinaIp : null;

  const hasDomesticLeak =
    primaryCountry !== 'CN' &&
    (leakedChinaIps.length > 0 ||
      (chinaIpKnown !== null &&
        allPublicIps.includes(chinaIpKnown) &&
        !exitIps.includes(chinaIpKnown)));

  const hasGlobalLeak = leakedGlobalIps.length > 0;
  const globalAndChinaDiverge =
    globalStunIps.length > 0 &&
    chinaStunIps.length > 0 &&
    chinaStunIps.some((ip) => !globalSet.has(ip));

  let status: ProbeStatus = 'ok';
  let conclusion = '未观察到与主出口不一致的 WebRTC 公网地址';
  let evidence = `国内外 STUN 观察到的公网反射地址（${allPublicIps.join('、')}）与当前 HTTP 主出口一致。`;
  let suggestion: string | null = null;

  if (hasGlobalLeak && hasDomesticLeak) {
    status = 'critical';
    conclusion = `国外 STUN 与国内 STUN 均观察到非主出口公网地址（共 ${leakedIps.length} 个）`;
    evidence = `${globalObserverText} 观察到 ${globalStunIps.join('、')}，${chinaObserverText} 观察到 ${chinaStunIps.join('、')}，均与当前网页主出口（${exitIps.join('、')}）不一致。国外 STUN 返回不同地址说明海外站点也能通过 WebRTC 读到非预期公网地址。`;
    suggestion =
      '建议核对当前浏览器的 WebRTC 隐私设置（如 Chrome/Edge 可安装官方 WebRTC Network Limiter 扩展，Firefox 可调整 about:config 的 default_address_only），调整后点击「重新检测」复核。';
  } else if (hasGlobalLeak) {
    status = 'critical';
    conclusion = `国外 STUN（${globalObserverText}）观察到非主出口公网地址（${leakedGlobalIps.join('、')}）`;
    evidence = `${globalObserverText} 反射出的公网地址 ${leakedGlobalIps.join('、')} 与当前网页主出口（${exitIps.join('、') || '未知'}）不一致，海外站点可能经由 WebRTC 读到该额外公网地址。`;
    suggestion =
      '建议查看当前浏览器的 WebRTC 隐私设置说明，限制暴露非默认接口的公网地址后点击「重新检测」确认。';
  } else if (hasDomesticLeak) {
    // 重要分级修正：国外 STUN 正常、仅国内 STUN 观察到另一地址 -> notice（温和分流提示，绝不与国外真泄露混为一谈）
    status = 'notice';
    conclusion = `国内 STUN（${chinaObserverText}）观察到另一公网地址（${leakedChinaIps.join('、')}）`;
    evidence = `${globalObserverText} 观察到的地址（${globalStunIps.join('、') || '未返回'}）与网页主出口一致，仅 ${chinaObserverText} 观察到额外公网地址 ${leakedChinaIps.join('、')}。这常见于国内域名按分流直连的场景；若属于预期网络分流可保留现状，若在意网页读到额外地址可查看浏览器隐私设置。`;
    suggestion =
      '若属于预期网络分流可保留现状；若在意网页通过国内 STUN 读到额外地址，可查看当前浏览器的 WebRTC 隐私设置后重新检测。';
  } else if (globalAndChinaDiverge && exitIps.length === 0) {
    status = 'notice';
    conclusion = '国内外 STUN 观察到不同公网地址';
    evidence = `${globalObserverText} 观察到 ${globalStunIps.join('、')}，${chinaObserverText} 观察到 ${chinaStunIps.join('、')}。常见于国内域名直连分流；待主出口加载完成后可进一步对照。`;
    suggestion = '可在页面完成主出口检测后对照各路观察结果。';
  } else if (exitIps.length === 0) {
    status = 'notice';
    conclusion = `STUN 观察到公网地址（${allPublicIps.join('、')}），待与主出口核对`;
    evidence = `STUN 返回了公网地址 ${allPublicIps.join('、')}，但当前尚未获取到 HTTP 主出口，暂无法比对是否存在差异。`;
    suggestion = null;
  }

  return {
    status,
    leakedIps,
    globalStunIps,
    chinaStunIps,
    hasDomesticLeak,
    hasMdnsOnly: false,
    candidates,
    conclusion,
    evidence,
    suggestion,
    latencyMs,
  };
}

/**
 * 针对单个 STUN 服务器收集 ICE 候选（带超时与完整资源释放）
 */
async function probeSingleStunServer(
  server: StunServerConfig,
  timeoutMs: number,
): Promise<WebRtcCandidateResult> {
  const startedAt = perfNow();
  const RTC =
    typeof window !== 'undefined'
      ? window.RTCPeerConnection ||
        (window as unknown as { webkitRTCPeerConnection?: typeof RTCPeerConnection })
          .webkitRTCPeerConnection
      : undefined;

  if (!RTC) {
    return {
      stunServer: server.url,
      region: server.region,
      ips: [],
      status: 'error',
      latencyMs: 0,
    };
  }

  const publicSrflxIps = new Set<string>();
  let sawMdns = false;
  let sawPrivate = false;
  let pc: RTCPeerConnection | null = null;

  try {
    pc = new RTC({ iceServers: [{ urls: server.url }] });
    pc.createDataChannel('ipqc-probe');

    const timedOut = await new Promise<boolean>((resolve) => {
      let settled = false;
      let finishTimer: ReturnType<typeof setTimeout> | null = null;

      const done = (isTimeout: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        if (finishTimer) clearTimeout(finishTimer);
        resolve(isTimeout);
      };

      const hardTimer = setTimeout(() => done(true), timeoutMs);

      if (!pc) {
        done(false);
        return;
      }

      pc.onicecandidate = (event) => {
        if (!event.candidate) {
          finishTimer = setTimeout(() => done(false), 80);
          return;
        }
        const parsed = parseIceCandidateLine(event.candidate.candidate || '');
        if (parsed.isMdns) {
          sawMdns = true;
          return;
        }
        if (parsed.type === 'srflx' && parsed.isPublic && parsed.address) {
          publicSrflxIps.add(parsed.address);
        } else if (parsed.address && !parsed.isPublic) {
          sawPrivate = true;
        }
      };

      pc.onicegatheringstatechange = () => {
        if (pc && pc.iceGatheringState === 'complete') {
          finishTimer = setTimeout(() => done(false), 80);
        }
      };

      pc.createOffer()
        .then((offer) => pc?.setLocalDescription(offer))
        .catch(() => done(false));
    });

    const ips = [...publicSrflxIps].sort((a, b) => Number(a.includes(':')) - Number(b.includes(':')));
    const latencyMs = Math.max(0, Math.round(perfNow() - startedAt));

    if (ips.length > 0) {
      return {
        stunServer: server.url,
        region: server.region,
        ips,
        status: 'ok',
        latencyMs,
      };
    }

    if (sawMdns && !sawPrivate) {
      return {
        stunServer: server.url,
        region: server.region,
        ips: [],
        status: 'mdns_only',
        latencyMs,
      };
    }

    if (sawPrivate || sawMdns) {
      return {
        stunServer: server.url,
        region: server.region,
        ips: [],
        status: 'private_only',
        latencyMs,
      };
    }

    return {
      stunServer: server.url,
      region: server.region,
      ips: [],
      status: timedOut ? 'timeout' : 'mdns_only',
      latencyMs,
    };
  } catch {
    return {
      stunServer: server.url,
      region: server.region,
      ips: [],
      status: 'error',
      latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
    };
  } finally {
    try {
      pc?.close();
    } catch {
      // 忽略关闭异常
    }
  }
}

/**
 * 执行完整 WebRTC 国内外 STUN 对比探测
 */
export async function runWebRtcProbe(
  options: RunWebRtcProbeOptions = {},
): Promise<ProbeResult<WebRtcReport>> {
  const startedAt = perfNow();
  const servers = options.servers ?? DEFAULT_STUN_SERVERS;
  const timeoutMs = options.timeoutMs ?? 3800;

  const hasRtc =
    typeof window !== 'undefined' &&
    Boolean(
      window.RTCPeerConnection ||
        (window as unknown as { webkitRTCPeerConnection?: typeof RTCPeerConnection })
          .webkitRTCPeerConnection,
    );

  if (!hasRtc) {
    const report = evaluateWebRtcCandidates([], {
      ...options.context,
      httpExitIps: options.context?.httpExitIps ?? [],
      supported: false,
      latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
    });
    return wrapWebRtcProbeResult(report);
  }

  const candidates = await Promise.all(
    servers.map((server) => probeSingleStunServer(server, timeoutMs)),
  );

  const report = evaluateWebRtcCandidates(candidates, {
    ...options.context,
    httpExitIps: options.context?.httpExitIps ?? [],
    supported: true,
    latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
  });

  return wrapWebRtcProbeResult(report);
}

/**
 * 将已有的 WebRTC 候选集合按新的出口上下文重新判定（用于主出口或国内出口到达后的流式重算）
 */
export function reevaluateWebRtcProbe(
  previous: ProbeResult<WebRtcReport>,
  context: Omit<WebRtcEvaluationContext, 'supported' | 'latencyMs'>,
): ProbeResult<WebRtcReport> {
  if (!previous.data) return previous;
  const supported =
    previous.data.candidates.length > 0 ||
    !previous.data.conclusion.includes('禁用或不支持');

  const report = evaluateWebRtcCandidates(previous.data.candidates, {
    ...context,
    supported,
    latencyMs: previous.latencyMs,
  });
  return wrapWebRtcProbeResult(report);
}

export function wrapWebRtcProbeResult(report: WebRtcReport): ProbeResult<WebRtcReport> {
  return {
    id: 'webrtc',
    name: 'WebRTC 地址对比',
    status: report.status,
    conclusion: report.conclusion,
    evidence: report.evidence,
    suggestion: report.suggestion ?? null,
    source: '浏览器 RTCPeerConnection + 国内外公开 STUN（Google / Cloudflare / Bilibili / 小米 / 芒果 TV）',
    latencyMs: report.latencyMs,
    data: report,
    updatedAt: nowIso(),
  };
}
