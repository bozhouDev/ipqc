/**
 * 分流识别：判断"国内直连看到另一个地址"是否属于符合预期的分流
 *
 * 开梯子的用户普遍按规则分流：国内站直连、国外站走代理。此时
 * - 国内 STUN 会看到国内家宽地址；
 * - 只有国内双栈站能测到国内 IPv6。
 * 这两种现象本身不是泄露。只有拿到"国外站确实看到主出口"的正证据时才降级，
 * 国际探测超时、没有数据时一律保留原提示，避免把真实泄露说成"符合分流"。
 */
import { getObservedIpv6Detail } from './egress';
import type { EgressReport, WebRtcReport } from '@/types/ipqc';

/** 单个通道的分流判定结果 */
export type SplitChannelVerdict =
  /** 有正证据：国外站看到的是主出口，额外地址只在国内通道出现 */
  | 'expected_split'
  /** 国外通道看到了非主出口地址，属于跨界泄露 */
  | 'cross_border'
  /** 没有额外地址可言（没有国内额外地址 / 没测到 IPv6） */
  | 'none'
  /** 有额外地址，但缺少能证明"国外站走主出口"的证据 */
  | 'unproven';

export interface SplitRoutingAssessment {
  /** 参与比对的主出口地址集合（本页评分的 IP 与国际 IPv4 回显） */
  mainExits: string[];
  /** 国外 STUN 观察到的地址是否全部等于主出口；没有国外 STUN 结果时为 null */
  globalStunMatchesMain: boolean | null;
  /** 国际双栈站（ipify 双栈）回显是否等于主出口 IPv4；没测到时为 null */
  intlDualStackUsesMain: boolean | null;
  /** WebRTC 通道判定 */
  webrtc: SplitChannelVerdict;
  /** IPv6 通道判定 */
  ipv6: SplitChannelVerdict;
  /** 国内 IPv4 出口（国内站回显或国内 STUN），用于"出口一览" */
  domesticIpv4: string | null;
  /** 只在国内双栈站测到的 IPv6 */
  domesticIpv6: string | null;
}

/** 统一大小写与空白，便于地址比对 */
function norm(ip: string | null | undefined): string | null {
  const v = (ip ?? '').trim().toLowerCase();
  return v.length > 0 ? v : null;
}

/** 粗判 IPv4（只用于从候选地址里挑出国内 IPv4） */
function looksIpv4(ip: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(ip);
}

/**
 * 根据 WebRTC 与多站出口结果判定是否属于符合预期的分流
 * @param mainIp 本页评分的主出口 IP（自检模式下即网页看到的地址）
 */
export function assessSplitRouting(input: {
  mainIp: string | null | undefined;
  /** 主出口所在国家（两位代码），用于判断国际 IPv6 是否跨区 */
  mainCountry?: string | null;
  webrtc?: WebRtcReport | null;
  egress?: EgressReport | null;
}): SplitRoutingAssessment {
  const { webrtc, egress } = input;
  const mainExits = [norm(input.mainIp), norm(egress?.ipv4)].filter(
    (v, i, arr): v is string => Boolean(v) && arr.indexOf(v) === i,
  );
  const isMain = (ip: string | null | undefined) => {
    const v = norm(ip);
    return v !== null && mainExits.includes(v);
  };

  // ---- 国外 STUN 是否全部等于主出口 ----
  const globalIps = (webrtc?.globalStunIps ?? []).map(norm).filter((v): v is string => Boolean(v));
  const globalStunMatchesMain =
    mainExits.length === 0 || globalIps.length === 0 ? null : globalIps.every((ip) => isMain(ip));

  // ---- 国际双栈站回显是否走主出口 ----
  const dualEp = egress?.endpoints.find((e) => e.id === 'ipify_dual' && e.ip);
  const intlDualStackUsesMain = dualEp?.ip ? isMain(dualEp.ip) : null;

  // ---- WebRTC 通道 ----
  let webrtcVerdict: SplitChannelVerdict = 'none';
  if (webrtc) {
    if (webrtc.status === 'critical' || globalStunMatchesMain === false) {
      webrtcVerdict = 'cross_border';
    } else if (webrtc.hasDomesticLeak) {
      webrtcVerdict = globalStunMatchesMain === true ? 'expected_split' : 'unproven';
    }
  }

  // ---- IPv6 通道 ----
  const v6 = egress ? getObservedIpv6Detail(egress, input.mainCountry ?? null) : null;
  let ipv6Verdict: SplitChannelVerdict = 'none';
  let domesticIpv6: string | null = null;
  if (v6?.ip) {
    if (v6.scope === 'international') {
      // 国际站直接拿到了 IPv6：和主出口不同国家才算跨界，同国的 IPv6 属于正常双栈
      ipv6Verdict = v6.hasCrossRegionConflict ? 'cross_border' : 'none';
    } else if (v6.scope === 'domestic_only') {
      domesticIpv6 = v6.ip;
      ipv6Verdict = intlDualStackUsesMain === true ? 'expected_split' : 'unproven';
    }
  }

  // ---- 国内 IPv4 出口：优先国内站回显，其次国内 STUN ----
  const chinaIp = norm(egress?.chinaIp);
  const chinaStun = (webrtc?.chinaStunIps ?? [])
    .map(norm)
    .find((ip): ip is string => Boolean(ip) && looksIpv4(ip as string) && !isMain(ip));
  const domesticIpv4 =
    chinaIp && looksIpv4(chinaIp) && !isMain(chinaIp) ? chinaIp : chinaStun ?? null;

  return {
    mainExits,
    globalStunMatchesMain,
    intlDualStackUsesMain,
    webrtc: webrtcVerdict,
    ipv6: ipv6Verdict,
    domesticIpv4,
    domesticIpv6,
  };
}
