/**
 * 真住宅 IP 四关判定纯规则引擎（Single Source of Truth）。
 *
 * 严格遵循《纯净度页整改方案》第 2.3 节四关证据规则与合并顺序：
 * - 任一关 fail -> 「不是住宅」（列出 fail 关与证据）
 * - 四关全 pass -> 「真住宅」
 * - 其余 -> 「无法确认」（列出 unknown 关与原因）
 *
 * 弱信号（原始分配类型、IP 租赁商、孤立 static/host/biz、邻居 PTR 一致数、缺失注册局数据）
 * 永不单独否决或通过。
 */

import {
  areSameIspOrg,
  extractRdapKeywordBreakdown,
  matchCuratedCloudHostingOrg,
  matchCuratedHostingPtrSuffix,
  matchCuratedIpLeasingOrg,
  mergeRegistryKeywordTags,
  RULE_BUNDLE_VERSION,
} from '@/lib/residential/curated-lists';
import type {
  IpType,
  IpTypeReasonCode,
  NeighborPtrSummary,
  PtrInfo,
  RegistryLookupResult,
  ResidentialEvaluationResult,
  ResidentialGateKey,
  ResidentialGateResult,
  ResidentialVerdict,
  SubleaseStatus,
} from '@/types/ipqc';

export { RULE_BUNDLE_VERSION };

export interface FourGatesInput {
  ipType: IpType;
  ipTypeReasonCode?: IpTypeReasonCode | null;
  isPrivate?: boolean;
  asn?: {
    asn: number | null;
    org: string | null;
  } | null;
  flags?: {
    isTor?: boolean;
    isVpn?: boolean;
    isProxy?: boolean;
    isDatacenter?: boolean;
    isMobile?: boolean;
    isRelay?: boolean;
    isBotProxy?: boolean;
    isBogon?: boolean;
    isWarp?: boolean;
    isSubleased?: boolean;
    isResidentialProxy?: boolean;
  } | null;
  subleaseStatus?: SubleaseStatus | null;
  ptr?: PtrInfo | null;
  neighborPtr?: NeighborPtrSummary | null;
  registry?: RegistryLookupResult | null;
}

const GATE_NAMES: Record<ResidentialGateKey, string> = {
  network_attribution: '第一关：网络归属',
  prefix_attribution: '第二关：网段归属',
  registry_content: '第三关：登记内容',
  reverse_dns: '第四关：反向解析',
};

/**
 * 第一关（网络归属）：
 * - fail：datacenter / business / education / government / mobile / backbone_transit / apple_private_relay / VPN / 代理 / Tor / 内网保留
 * - pass：residential / isp_unverified
 * - unknown：unknown
 */
export function evaluateGate1NetworkAttribution(
  input: Pick<
    FourGatesInput,
    'ipType' | 'ipTypeReasonCode' | 'isPrivate' | 'asn' | 'flags' | 'subleaseStatus'
  >,
): ResidentialGateResult {
  const gate: ResidentialGateKey = 'network_attribution';
  const name = GATE_NAMES[gate];
  const f = input.flags;
  const asnLabel = input.asn?.asn
    ? `AS${input.asn.asn}${input.asn.org ? ` (${input.asn.org})` : ''}`
    : input.asn?.org || '未知 ASN';

  if (input.isPrivate || f?.isBogon) {
    return {
      gate,
      gateNumber: 1,
      name,
      status: 'fail',
      reasonCode: 'private_or_bogon',
      summary: '属于内网或 RFC 保留地址，不属于公网住宅宽带',
      evidence: ['RFC 保留/内网地址段'],
    };
  }

  if (f?.isTor) {
    return {
      gate,
      gateNumber: 1,
      name,
      status: 'fail',
      reasonCode: 'tor_exit',
      summary: '命中 Tor 匿名出口节点，不属于真实住宅网络',
      evidence: [asnLabel, 'Tor 出口标记'],
    };
  }

  if (f?.isVpn) {
    return {
      gate,
      gateNumber: 1,
      name,
      status: 'fail',
      reasonCode: 'vpn_exit',
      summary: '命中商业 VPN 共享出口，不属于真实住宅网络',
      evidence: [asnLabel, 'VPN 出口标记'],
    };
  }

  if (f?.isWarp) {
    return {
      gate,
      gateNumber: 1,
      name,
      status: 'fail',
      reasonCode: 'warp_exit',
      summary: '命中 Cloudflare WARP 共享隧道出口，不属于真实住宅网络',
      evidence: [asnLabel, 'Cloudflare WARP 隧道出口'],
    };
  }

  if (f?.isProxy || f?.isResidentialProxy || f?.isBotProxy) {
    return {
      gate,
      gateNumber: 1,
      name,
      status: 'fail',
      reasonCode: 'proxy_exit',
      summary: '命中开放代理、住宅代理池或代理 Bot 网段，不属于真实住宅网络',
      evidence: [
        asnLabel,
        f.isBotProxy
          ? '代理 Bot 网段'
          : f.isResidentialProxy
            ? '住宅代理池信号'
            : '开放代理标记',
      ],
    };
  }

  if (input.ipTypeReasonCode === 'apple_private_relay' || f?.isRelay) {
    return {
      gate,
      gateNumber: 1,
      name,
      status: 'fail',
      reasonCode: 'apple_private_relay',
      summary: '属于 Apple iCloud 私密转发中继出口，不属于真实住宅网络',
      evidence: [asnLabel, 'Apple Private Relay 隐私中继'],
    };
  }

  if (input.ipTypeReasonCode === 'backbone_transit') {
    return {
      gate,
      gateNumber: 1,
      name,
      status: 'fail',
      reasonCode: 'backbone_transit',
      summary: '属于纯骨干转接/批发传输网络，不直接提供家庭宽带接入',
      evidence: [asnLabel, '纯骨干转接网络'],
    };
  }

  const isSubleasedHosting =
    input.subleaseStatus === 'subleased_hosting' ||
    (input.subleaseStatus === undefined && Boolean(f?.isSubleased));

  if (input.ipType === 'datacenter' || f?.isDatacenter || isSubleasedHosting) {
    return {
      gate,
      gateNumber: 1,
      name,
      status: 'fail',
      reasonCode: isSubleasedHosting
        ? 'subleased_hosting_network'
        : 'datacenter_network',
      summary: isSubleasedHosting
        ? '运营商子段外租给云厂商/托管机构，不是真实个人住宅宽带'
        : '归属于数据中心/云厂商/CDN 机房网络，不是住宅宽带',
      evidence: [asnLabel, f?.isSubleased ? '运营商子段外租托管' : '数据中心/机房网络'],
    };
  }

  if (input.ipType === 'mobile' || f?.isMobile) {
    return {
      gate,
      gateNumber: 1,
      name,
      status: 'fail',
      reasonCode: 'mobile_network',
      summary: '移动网络不算住宅（移动蜂窝 CGNAT 共享出口）',
      evidence: [asnLabel, '移动网络不算住宅'],
    };
  }

  if (input.ipType === 'business') {
    return {
      gate,
      gateNumber: 1,
      name,
      status: 'fail',
      reasonCode: 'business_network',
      summary: '归属于商业专线/企业网络，不是个人家庭住宅宽带',
      evidence: [asnLabel, '商业/企业网络'],
    };
  }

  if (input.ipType === 'education') {
    return {
      gate,
      gateNumber: 1,
      name,
      status: 'fail',
      reasonCode: 'education_network',
      summary: '归属于教育/科研机构网络，不是住宅宽带',
      evidence: [asnLabel, '教育科研网络'],
    };
  }

  if (input.ipType === 'government') {
    return {
      gate,
      gateNumber: 1,
      name,
      status: 'fail',
      reasonCode: 'government_network',
      summary: '归属于政府机构网络，不是住宅宽带',
      evidence: [asnLabel, '政府机构网络'],
    };
  }

  if (input.ipType === 'residential') {
    return {
      gate,
      gateNumber: 1,
      name,
      status: 'pass',
      reasonCode: 'residential_network',
      summary: '归属于住宅宽带运营商网络',
      evidence: [asnLabel, '网络类型：住宅家宽'],
    };
  }

  if (input.ipType === 'isp_unverified') {
    return {
      gate,
      gateNumber: 1,
      name,
      status: 'pass',
      reasonCode: 'isp_access_candidate',
      summary: 'ASN 归属运营商网络（未确认家宽，待后续三关核验）',
      evidence: [asnLabel, '网络类型：运营商网络 · 未确认家宽'],
    };
  }

  return {
    gate,
    gateNumber: 1,
    name,
    status: 'unknown',
    reasonCode: 'unknown_network',
    summary: 'ASN 归属与网络类型证据不足，无法确认网络归属',
    evidence: [asnLabel, '网络类型未知'],
  };
}

/**
 * 第二关（网段归属）：
 * - fail：直接登记机构命中受控云厂商/机房名单
 * - pass：经受控别名表（或法律后缀归一化相等）确认与 ASN 机构同一家（且无 rwhoisHint）
 * - unknown：异名不在名单、普通再分配、只命中 IP 租赁名单、rwhoisHint、注册局查不到
 */
export function evaluateGate2PrefixAttribution(
  input: Pick<FourGatesInput, 'asn' | 'registry'>,
): ResidentialGateResult {
  const gate: ResidentialGateKey = 'prefix_attribution';
  const name = GATE_NAMES[gate];
  const reg = input.registry;

  if (!reg) {
    return {
      gate,
      gateNumber: 2,
      name,
      status: 'unknown',
      reasonCode: 'registry_not_queried',
      summary: '未获取注册局网段登记信息，无法核对网段归属',
      evidence: ['未查询注册局 RDAP'],
    };
  }

  if (reg.status === 'unsupported') {
    return {
      gate,
      gateNumber: 2,
      name,
      status: 'unknown',
      reasonCode: 'registry_unsupported',
      summary: '该网段暂不支持或无法定位对应 RIR 注册局',
      evidence: [reg.reason || '无可用注册局路由'],
    };
  }

  if (reg.status === 'unavailable') {
    return {
      gate,
      gateNumber: 2,
      name,
      status: 'unknown',
      reasonCode: 'registry_unavailable',
      summary: '注册局暂时查不到（超时、限速或跨域受限），无法核对网段归属',
      evidence: [reg.reason || `注册局(${reg.registry})暂不可用`],
    };
  }

  const directName = reg.directRegistrant?.name ?? null;
  const curatedMatch =
    reg.curatedMatch ??
    (directName
      ? matchCuratedCloudHostingOrg(directName) ?? matchCuratedIpLeasingOrg(directName)
      : null);

  if (curatedMatch?.list === 'cloud_hosting') {
    return {
      gate,
      gateNumber: 2,
      name,
      status: 'fail',
      reasonCode: 'curated_cloud_hosting_registrant',
      summary: `网段直接登记机构命中受控云厂商/机房名单（${curatedMatch.entry}）`,
      evidence: [
        ...(directName ? [`直接登记机构：${directName}`] : []),
        `命中受控名单：${curatedMatch.entry}（来源：${curatedMatch.source}）`,
      ],
    };
  }

  if (curatedMatch?.list === 'ip_leasing') {
    return {
      gate,
      gateNumber: 2,
      name,
      status: 'unknown',
      reasonCode: 'curated_ip_leasing_registrant',
      summary: `网段直接登记机构命中受控 IP 租赁名单（${curatedMatch.entry}），仅作提示，无法确认实际用途`,
      evidence: [
        ...(directName ? [`直接登记机构：${directName}`] : []),
        `命中 IP 租赁名单：${curatedMatch.entry}（来源：${curatedMatch.source}）`,
      ],
    };
  }

  if (reg.rwhoisHint) {
    return {
      gate,
      gateNumber: 2,
      name,
      status: 'unknown',
      reasonCode: 'rwhois_subdelegation_hint',
      summary: '注册局指向下级 rwhois 进一步分配，当前记录不足以确认终端归属',
      evidence: [
        ...(directName ? [`上级登记机构：${directName}`] : []),
        '存在 rwhois 下级分配线索',
      ],
    };
  }

  if (!directName) {
    return {
      gate,
      gateNumber: 2,
      name,
      status: 'unknown',
      reasonCode: 'missing_direct_registrant',
      summary: '注册局记录未提供直接挂接的组织登记实体（可能是普通再分配）',
      evidence: [reg.rawType ? `原始类型：${reg.rawType}` : '无 directRegistrant'],
    };
  }

  const asnOrg = input.asn?.org ?? null;
  if (!asnOrg) {
    return {
      gate,
      gateNumber: 2,
      name,
      status: 'unknown',
      reasonCode: 'missing_asn_org',
      summary: '缺少 ASN 机构名，无法与网段直接登记机构比对',
      evidence: [`直接登记机构：${directName}`],
    };
  }

  const sameOrg = areSameIspOrg(asnOrg, directName);
  if (sameOrg.matched) {
    return {
      gate,
      gateNumber: 2,
      name,
      status: 'pass',
      reasonCode:
        sameOrg.via === 'alias_table'
          ? 'registrant_matches_asn_alias'
          : 'registrant_matches_asn_exact',
      summary:
        sameOrg.via === 'alias_table'
          ? `经受控运营商别名表确认网段登记机构与 ASN 机构同属 ${sameOrg.canonicalName}`
          : '网段直接登记机构与 ASN 机构名称一致',
      evidence: [
        `ASN 机构：${asnOrg}`,
        `直接登记机构：${directName}`,
        ...(sameOrg.source ? [`别名出处：${sameOrg.source}`] : []),
      ],
    };
  }

  return {
    gate,
    gateNumber: 2,
    name,
    status: 'unknown',
    reasonCode: 'registrant_mismatch_not_curated',
    summary: '网段直接登记机构与 ASN 机构不一致且未收录于受控别名表或机房名单',
    evidence: [`ASN 机构：${asnOrg}`, `直接登记机构：${directName}`],
  };
}

/**
 * 第三关（登记内容）：
 * - fail：网段名或备注词标签命中受控机房词（完整词边界）
 * - pass：命中接入词且无机房词、无 STATIC
 * - unknown：同时含 STATIC（原因注明“固定 IP 宽带”）或均未命中或注册局不可用
 */
export function evaluateGate3RegistryContent(
  input: Pick<FourGatesInput, 'registry'>,
): ResidentialGateResult {
  const gate: ResidentialGateKey = 'registry_content';
  const name = GATE_NAMES[gate];
  const reg = input.registry;

  if (!reg) {
    return {
      gate,
      gateNumber: 3,
      name,
      status: 'unknown',
      reasonCode: 'registry_not_queried',
      summary: '未获取注册局登记内容，无法核验网段名与备注关键词',
      evidence: ['未查询注册局 RDAP'],
    };
  }

  if (reg.status === 'unsupported') {
    return {
      gate,
      gateNumber: 3,
      name,
      status: 'unknown',
      reasonCode: 'registry_unsupported',
      summary: '该网段暂不支持注册局查询，无法核验登记内容关键词',
      evidence: [reg.reason || '无可用注册局路由'],
    };
  }

  if (reg.status === 'unavailable') {
    return {
      gate,
      gateNumber: 3,
      name,
      status: 'unknown',
      reasonCode: 'registry_unavailable',
      summary: '注册局暂时查不到，无法核验网段名与备注关键词',
      evidence: [reg.reason || `注册局(${reg.registry})暂不可用`],
    };
  }

  const nameBreakdown = extractRdapKeywordBreakdown(reg.name, []);
  const merged = mergeRegistryKeywordTags(reg.keywordTags, nameBreakdown.keywordTags);
  const effectiveNameHosting = Array.from(
    new Set([
      ...(reg.nameHostingKeywords ?? []),
      ...nameBreakdown.nameHostingKeywords,
    ]),
  );
  // 若网段含 STATIC 标记且网段名(netname)本身未含机房词，则抑制仅来自 remarks 的机房关键词
  const effectiveHosting =
    merged.static.length > 0 && effectiveNameHosting.length === 0
      ? []
      : merged.hosting;

  if (effectiveHosting.length > 0) {
    return {
      gate,
      gateNumber: 3,
      name,
      status: 'fail',
      reasonCode: 'registry_hosting_keywords',
      summary: `登记网段名或备注命中受控机房关键词（${effectiveHosting.join(', ')}）`,
      evidence: [
        ...(reg.name ? [`网段名：${reg.name}`] : []),
        `机房词标签：${effectiveHosting.join(', ')}`,
      ],
    };
  }

  if (merged.access.length > 0 && merged.static.length > 0) {
    return {
      gate,
      gateNumber: 3,
      name,
      status: 'unknown',
      reasonCode: 'registry_static_broadband',
      summary: `固定 IP 宽带：登记内容同时包含接入词（${merged.access.join(', ')}）与 STATIC 静态标记，无法单独确认为动态家宽`,
      evidence: [
        ...(reg.name ? [`网段名：${reg.name}`] : []),
        `接入词标签：${merged.access.join(', ')}`,
        `静态标记：${merged.static.join(', ')}`,
      ],
    };
  }

  if (merged.access.length > 0) {
    return {
      gate,
      gateNumber: 3,
      name,
      status: 'pass',
      reasonCode: 'registry_access_keywords',
      summary: `登记内容命中宽带接入词（${merged.access.join(', ')}）且无机房或静态标记`,
      evidence: [
        ...(reg.name ? [`网段名：${reg.name}`] : []),
        `接入词标签：${merged.access.join(', ')}`,
      ],
    };
  }

  if (merged.static.length > 0) {
    return {
      gate,
      gateNumber: 3,
      name,
      status: 'unknown',
      reasonCode: 'registry_static_only',
      summary: '固定 IP 宽带或商业静态网段：登记内容仅命中 STATIC 标记',
      evidence: [
        ...(reg.name ? [`网段名：${reg.name}`] : []),
        `静态标记：${merged.static.join(', ')}`,
      ],
    };
  }

  return {
    gate,
    gateNumber: 3,
    name,
    status: 'unknown',
    reasonCode: 'registry_no_keyword_match',
    summary: '网段名与备注词标签均未命中受控机房词或接入词',
    evidence: [reg.name ? `网段名：${reg.name}` : '无明显关键词标签'],
  };
}

/**
 * 第四关（反向解析）：
 * - fail：ptr.forwardConfirmed 为真且后缀命中受控云厂商/机房后缀表
 * - pass：ptr.ownershipVerified 为真
 * - unknown：孤立 static/host/biz、无 PTR、未通过正向回验、邻居一致数（仅作说明）
 */
export function evaluateGate4ReverseDns(
  input: Pick<FourGatesInput, 'ptr' | 'neighborPtr'>,
): ResidentialGateResult {
  const gate: ResidentialGateKey = 'reverse_dns';
  const name = GATE_NAMES[gate];
  const ptr = input.ptr;
  const neighborNote = input.neighborPtr?.applicable
    ? `同段邻居 PTR 样本 ${input.neighborPtr.found}/${input.neighborPtr.sampled} 有记录，同模板 ${input.neighborPtr.sameTemplate} 个（仅作说明，不单独判定）`
    : null;

  if (!ptr || ptr.status === 'not_queried') {
    return {
      gate,
      gateNumber: 4,
      name,
      status: 'unknown',
      reasonCode: 'ptr_not_queried',
      summary: '未查询 PTR 反向解析记录',
      evidence: neighborNote ? [neighborNote] : ['未查询 PTR'],
    };
  }

  if (ptr.status === 'error') {
    return {
      gate,
      gateNumber: 4,
      name,
      status: 'unknown',
      reasonCode: 'ptr_error',
      summary: 'PTR 反向解析查询失败或超时',
      evidence: neighborNote ? [neighborNote] : ['PTR 查询失败'],
    };
  }

  if (ptr.status === 'nxdomain' || !ptr.hostname) {
    return {
      gate,
      gateNumber: 4,
      name,
      status: 'unknown',
      reasonCode: 'ptr_missing',
      summary: '无 PTR 反向解析记录',
      evidence: neighborNote ? ['NXDOMAIN（无 PTR）', neighborNote] : ['NXDOMAIN（无 PTR）'],
    };
  }

  const hostingPtrMatch = ptr.forwardConfirmed
    ? matchCuratedHostingPtrSuffix(ptr.hostname)
    : null;
  if (ptr.forwardConfirmed && hostingPtrMatch) {
    return {
      gate,
      gateNumber: 4,
      name,
      status: 'fail',
      reasonCode: 'ptr_hosting_suffix',
      summary: `PTR 正向回验通过且后缀命中受控云厂商/机房域名（${hostingPtrMatch.suffix}）`,
      evidence: [
        `命中受控后缀：${hostingPtrMatch.suffix}（${hostingPtrMatch.provider}，来源：${hostingPtrMatch.source}）`,
        'FCrDNS 正向回验通过',
        ...(neighborNote ? [neighborNote] : []),
      ],
    };
  }

  if (ptr.ownershipVerified) {
    return {
      gate,
      gateNumber: 4,
      name,
      status: 'pass',
      reasonCode: 'ptr_ownership_verified',
      summary: 'PTR 通过正向回验且归属受控宽带运营商域名',
      evidence: [
        'FCrDNS 正向回验通过',
        '受控运营商家宽 PTR 归属验证通过',
        ...(ptr.template ? [`模板：${ptr.template}`] : []),
        ...(neighborNote ? [neighborNote] : []),
      ],
    };
  }

  if (!ptr.forwardConfirmed) {
    return {
      gate,
      gateNumber: 4,
      name,
      status: 'unknown',
      reasonCode: 'ptr_forward_unconfirmed',
      summary: '存在 PTR 记录但未通过正向 A/AAAA 回验，无法作为可靠归属依据',
      evidence: [
        '未通过 FCrDNS 正向回验',
        ...(neighborNote ? [neighborNote] : []),
      ],
    };
  }

  const hasStaticHostBizInHostname = /(?:^|[.-])(?:static|host|biz)(?:$|[.-])/i.test(
    ptr.hostname,
  );
  if (ptr.keywordHits?.staticBusiness?.length || hasStaticHostBizInHostname) {
    const labelList = ptr.keywordHits?.staticBusiness?.length
      ? ptr.keywordHits.staticBusiness.join(', ')
      : 'static/host/biz';
    return {
      gate,
      gateNumber: 4,
      name,
      status: 'unknown',
      reasonCode: 'ptr_ambiguous_static_keywords',
      summary: `PTR 含孤立静态/通用标识（${labelList}）且未命中受控归属表，无法确认住宅属性`,
      evidence: [
        `弱标识：${labelList}`,
        ...(neighborNote ? [neighborNote] : []),
      ],
    };
  }

  return {
    gate,
    gateNumber: 4,
    name,
    status: 'unknown',
    reasonCode: 'ptr_ownership_unverified',
    summary: 'PTR 未命中受控运营商家宽归属表（仅凭证件外主机名或邻居一致数不单独通过）',
    evidence: [
      'FCrDNS 正向回验通过，但未收录于受控运营商家宽 PTR 归属表',
      ...(ptr.template ? [`模板：${ptr.template}`] : []),
      ...(neighborNote ? [neighborNote] : []),
    ],
  };
}

/**
 * 四关综合判定函数：
 * 1. 任一关 fail -> 「不是住宅」
 * 2. 四关全 pass -> 「真住宅」
 * 3. 其余 -> 「无法确认」
 */
export function evaluateFourGates(
  input: FourGatesInput,
): ResidentialEvaluationResult {
  const networkAttribution = evaluateGate1NetworkAttribution(input);
  const prefixAttribution = evaluateGate2PrefixAttribution(input);
  const registryContent = evaluateGate3RegistryContent(input);
  const reverseDns = evaluateGate4ReverseDns(input);

  const ordered = [
    networkAttribution,
    prefixAttribution,
    registryContent,
    reverseDns,
  ];

  const failed = ordered.filter((g) => g.status === 'fail');
  const unknown = ordered.filter((g) => g.status === 'unknown');
  const passed = ordered.filter((g) => g.status === 'pass');

  let verdict: ResidentialVerdict;
  let summary: string;

  if (failed.length > 0) {
    verdict = '不是住宅';
    summary = `已触发反证（${failed.map((g) => `${g.name}：${g.summary}`).join('；')}）`;
  } else if (passed.length === 4) {
    verdict = '真住宅';
    summary = '四关核验全部通过：网络归属、网段归属、登记内容与反向解析均符合住宅宽带证据';
  } else {
    verdict = '无法确认';
    summary = `暂缺足够强证据（未确认项：${unknown.map((g) => `${g.name}：${g.summary}`).join('；')}）`;
  }

  return {
    ruleBundleVersion: RULE_BUNDLE_VERSION,
    verdict,
    gates: {
      networkAttribution,
      prefixAttribution,
      registryContent,
      reverseDns,
    },
    failedGates: failed.map((g) => g.gate),
    unknownGates: unknown.map((g) => g.gate),
    passedGates: passed.map((g) => g.gate),
    summary,
  };
}
