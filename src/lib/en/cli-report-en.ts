import type {
  CliEgressRelation,
  IpReport,
  IpType,
  IpTypeReasonCode,
  ScoreBreakdownItem,
  ScoreGrade,
} from '@/types/ipqc';

const regionDisplayNames = new Intl.DisplayNames(['en'], { type: 'region' });

function countryCodeToEn(code: string | null | undefined): string | null {
  if (!code) return null;
  const upper = code.trim().toUpperCase();
  if (!upper) return null;
  if (!/^[A-Z]{2}$/.test(upper)) return upper;
  try {
    return regionDisplayNames.of(upper) ?? upper;
  } catch {
    return upper;
  }
}

function gradeLabelEn(grade: ScoreGrade): string {
  switch (grade) {
    case 'extremely_clean':
      return 'Extremely Clean';
    case 'clean':
      return 'Clean';
    case 'moderate':
      return 'Moderate';
    case 'mild_risk':
      return 'Elevated Noise';
    case 'risky':
      return 'High Risk';
    case 'high_risk':
      return 'Critical Risk';
    default:
      return 'Insufficient Evidence';
  }
}

function ipTypeLabelEn(
  ipType: IpType,
  reasonCode?: IpTypeReasonCode | null,
): string {
  if (reasonCode === 'apple_private_relay') {
    return 'Apple iCloud Private Relay';
  }
  if (reasonCode === 'backbone_transit') {
    return 'Backbone / Transit Network';
  }
  if (reasonCode === 'curated_leasing_entity') {
    return 'ISP Network · Suspected Sublease';
  }
  if (reasonCode === 'curated_isp_proxy_asn') {
    return 'ISP Proxy Segment';
  }
  switch (ipType) {
    case 'residential':
      return 'Residential ISP';
    case 'isp_unverified':
      return 'ISP Network · Unverified Residential';
    case 'mobile':
      return 'Mobile / Cellular';
    case 'datacenter':
      return 'Datacenter / Hosting';
    case 'business':
      return 'Business Network';
    case 'education':
      return 'Education Network';
    case 'government':
      return 'Government Network';
    default:
      return 'Unknown Network Type';
  }
}

function formatIpTypeEvidenceEn(report: IpReport): string {
  const asnPart =
    report.asn.asn !== null
      ? `AS${report.asn.asn}${report.asn.org ? ` ${report.asn.org}` : ''}`
      : report.flags.cloudProvider || 'Unknown ASN';

  let reasonPart: string;
  switch (report.ipTypeReasonCode) {
    case 'apple_private_relay':
      reasonPart = 'Apple Private Relay egress';
      break;
    case 'backbone_transit':
      reasonPart = 'Backbone / wholesale transit network';
      break;
    case 'known_mobile':
      reasonPart = 'Known mobile carrier network';
      break;
    case 'known_datacenter':
      reasonPart = 'Known cloud / datacenter range';
      break;
    case 'known_residential_whitelist':
      reasonPart = 'Verified residential ISP whitelist';
      break;
    case 'isp_access_provider':
    case 'ptr_verified_residential':
      reasonPart = 'Verified ISP access range';
      break;
    case 'isp_unverified':
      reasonPart = 'ISP ASN (unverified residential access)';
      break;
    case 'asn_drop_unverified':
      reasonPart = 'ASN listed on Spamhaus ASN-DROP (downgraded to unverified ISP)';
      break;
    case 'curated_leasing_entity':
      reasonPart = 'Direct RDAP registrant matches curated IP leasing list';
      break;
    case 'curated_isp_proxy_asn':
      reasonPart = 'Curated ISP proxy segment';
      break;
    case 'ipverse_category':
      reasonPart = `ipverse ASN category (${report.ipType})`;
      break;
    case 'asn_keyword':
      reasonPart = `ASN org keyword (${report.ipType})`;
      break;
    default:
      reasonPart = 'Insufficient org classification evidence';
  }

  let ptrPart: string;
  if (report.ptr?.status === 'found') {
    ptrPart = report.ptr.ownershipVerified
      ? 'FCrDNS PTR ownership verified'
      : report.ptr.forwardConfirmed
        ? 'FCrDNS PTR confirmed (not in residential PTR table)'
        : 'PTR present (forward check unconfirmed)';
  } else if (report.ptr?.status === 'nxdomain') {
    ptrPart = 'No PTR record';
  } else if (report.ptr?.status === 'error') {
    ptrPart = 'PTR lookup timed out or failed';
  } else {
    ptrPart = 'PTR not queried';
  }

  const asnDropSuffix =
    report.flags.inAsnDrop && report.ipTypeReasonCode !== 'asn_drop_unverified'
      ? ' · ASN on Spamhaus ASN-DROP'
      : '';

  return `${asnPart} · ${reasonPart}${asnDropSuffix} · ${ptrPart}`;
}

function formatUnavailableReasonEn(reason?: string): string {
  switch (reason) {
    case 'quota_exhausted':
      return 'Unavailable (daily quota reached)';
    case 'timeout':
      return 'Unavailable (timeout)';
    case 'circuit_open':
      return 'Unavailable (circuit open)';
    case 'http_error':
      return 'Unavailable (upstream error)';
    case 'invalid_response':
      return 'Unavailable (invalid response)';
    case 'not_configured':
      return 'Unavailable (not configured)';
    default:
      return 'Unavailable';
  }
}

function formatCliSecuritySummaryEn(report: IpReport): {
  blacklist: string;
  anon: string;
  anonRows: string[];
  sublease: string | null;
} {
  const f = report.flags;
  const blHits: string[] = [];
  if (f.ipsumHits > 0) blHits.push(`IPsum (${f.ipsumHits} sources)`);
  if (f.inBitwire) blHits.push('Bitwire Outbound');
  if (f.inSpamhausDrop) blHits.push('Spamhaus DROP');
  if (f.inAsnDrop) blHits.push('Spamhaus ASN-DROP');
  if (f.isBotProxy) blHits.push('Avastel Proxy Bot');
  if (report.score.breakdown.some((b) => b.id === 'blocklist_de')) {
    blHits.push('Blocklist.de');
  }
  if (f.effectiveDnsblHits && f.effectiveDnsblHits.length > 0) {
    blHits.push(`DNSBL (${f.effectiveDnsblHits.join(', ')})`);
  }
  if (blHits.length === 0 && (f.blacklistHitCount ?? 0) > 0) {
    blHits.push('External abuse signal');
  }

  let blacklist: string;
  if (blHits.length > 0) {
    blacklist = `Listed: ${blHits.join(' · ')}`;
  } else if (
    report.score.breakdown.some((b) => b.id === 'realtime_dnsbl_residential_notice')
  ) {
    blacklist = 'No high-risk hits (single mail-policy DNSBL notice, 0 pts)';
  } else if (
    report.score.breakdown.some((b) => b.id === 'realtime_dnsbl_mobile_dronebl_notice')
  ) {
    blacklist = 'No high-risk hits (mobile/CGNAT DroneBL notice, 0 pts)';
  } else if (
    report.score.breakdown.some((b) => b.id === 'realtime_dnsbl_policy_notice')
  ) {
    blacklist = 'No malicious hits (dynamic/policy notice only, 0 pts)';
  } else if (report.score.breakdown.some((b) => b.id === 'bitwire_inbound')) {
    blacklist = 'Listed on Bitwire inbound scan log';
  } else {
    blacklist = 'No hits in queried blacklists';
  }

  const anonTags: string[] = [];
  if (f.isTor) anonTags.push('Tor Exit Node');
  if (f.isWarp) anonTags.push('Cloudflare WARP');
  if (f.isVpn) {
    anonTags.push(f.vpnProvider ? `Commercial VPN (${f.vpnProvider})` : 'Commercial VPN');
  }
  if (f.isResidentialProxy) anonTags.push('Commercial Residential Proxy');
  if (f.isProxy || f.isBotProxy) anonTags.push('Proxy / Relay Node');
  if (f.isRelay) anonTags.push('Apple iCloud Private Relay');

  let anon: string;
  const anonRows: string[] = [];
  if (report.anonymousNetwork) {
    if (report.anonymousNetwork.overallState === 'clean') {
      anon = 'No Tor / VPN / Proxy detected';
    } else if (report.anonymousNetwork.overallState === 'partial_unavailable') {
      anon =
        report.isPrivate || f.isBogon
          ? 'Skipped (private or reserved IP)'
          : 'Partial check (some external sources unavailable)';
    } else if (report.anonymousNetwork.overallState === 'hint_only') {
      const hintParts: string[] = [];
      if (f.proxyHint) hintParts.push(`${f.proxyHint.source}: ${f.proxyHint.type} hint (unscored)`);
      if (f.avastel1d?.matched) hintParts.push('Avastel 1-day proxy list (unscored)');
      anon =
        hintParts.length > 0
          ? hintParts.join(' / ')
          : anonTags.length > 0
            ? anonTags.join(' / ')
            : 'Proxy hint only (unscored)';
    } else {
      anon = anonTags.length > 0 ? anonTags.join(' / ') : 'Anonymizer signal detected';
    }

    for (const row of report.anonymousNetwork.rows) {
      if (row.state === 'hit' || row.state === 'unavailable' || row.state === 'skipped') {
        const groupEn = row.group === 'own_list' ? 'Local Lists' : 'External Source';
        const labelEn =
          row.sourceId === 'own_list'
            ? 'Offline & Local Lists'
            : row.sourceId === 'avastel_1d'
              ? 'Avastel 1-Day Proxy List'
              : row.sourceId === 'external_online'
                ? 'External Threat Intel'
                : row.sourceLabel;
        const statusEn =
          row.state === 'skipped'
            ? 'Skipped by policy'
            : row.state === 'unavailable'
              ? formatUnavailableReasonEn(row.unavailableReason)
              : row.sourceId === 'own_list'
                ? anonTags.join(' / ') || 'Matched local anonymizer list'
                : row.sourceId === 'avastel_1d'
                  ? `Recent proxy list sighting (${row.observedAt ?? 'recent'}, unscored)`
                  : row.isDynamicHint
                    ? 'Proxy hint (unscored)'
                    : 'Flagged by external source';
        anonRows.push(`${groupEn} · ${labelEn}: ${statusEn}`);
      }
    }
  } else {
    anon = anonTags.length > 0 ? anonTags.join(' / ') : 'No Tor / VPN / Proxy detected';
  }

  let sublease: string | null = null;
  if (report.subleaseInfo?.status === 'subleased_hosting') {
    sublease = `Subleased Hosting Subnet (Pseudo Dual-ISP)${
      report.subleaseInfo.registrantOrg
        ? ` (Registrant: ${report.subleaseInfo.registrantOrg})`
        : ''
    }`;
  } else if (report.subleaseInfo?.status === 'subleased_org') {
    sublease = `Subleased / Different Registrant Org${
      report.subleaseInfo.registrantOrg
        ? ` (Registrant: ${report.subleaseInfo.registrantOrg})`
        : ''
    }`;
  }

  return { blacklist, anon, anonRows, sublease };
}

function formatBreakdownItemEn(
  item: ScoreBreakdownItem,
  report: IpReport,
): { label: string; source: string } {
  switch (item.id) {
    case 'bogon':
      return {
        label: 'Private or reserved IP address',
        source: 'RFC reserved ranges',
      };
    case 'insufficient_evidence':
      return {
        label: 'Insufficient independent signal sources',
        source: 'IPQC neutral policy',
      };
    case 'apple_private_relay':
      return {
        label: 'Apple iCloud Private Relay egress',
        source: 'Apple Private Relay CSV',
      };
    case 'tor_exit':
      return {
        label: 'Tor anonymous exit node',
        source: 'Tor Exit Lists / DNSBL',
      };
    case 'ipsum_extreme':
    case 'ipsum_critical':
    case 'ipsum_high':
    case 'ipsum_low':
      return {
        label: `IPsum blacklist hit (${report.flags.ipsumHits} sources)`,
        source: 'stamparm/ipsum (Unlicense)',
      };
    case 'spamhaus_drop':
      return {
        label: 'Spamhaus DROP malicious netblock',
        source: 'Spamhaus DROP',
      };
    case 'spamhaus_asndrop':
      return {
        label: 'Spamhaus ASN-DROP listed ASN',
        source: 'Spamhaus ASN-DROP',
      };
    case 'bitwire_outbound':
      return {
        label: 'Bitwire malicious outbound blocklist',
        source: 'bitwire-it/ipblocklist (MIT)',
      };
    case 'bitwire_inbound':
      return {
        label: 'Bitwire inbound scan log',
        source: 'bitwire-it/ipblocklist (MIT)',
      };
    case 'blocklist_de':
      return {
        label: 'Blocklist.de active attack source',
        source: 'Blocklist.de',
      };
    case 'realtime_dnsbl_mobile_dronebl_notice':
      return {
        label: 'Mobile/CGNAT DroneBL notice (exempt, 0 pts)',
        source: 'Cloudflare DoH DNSBL',
      };
    case 'realtime_dnsbl_residential_notice':
      return {
        label: 'Access-network single mail DNSBL notice (exempt, 0 pts)',
        source: 'Cloudflare DoH DNSBL',
      };
    case 'realtime_dnsbl_policy_notice':
      return {
        label: 'Dynamic/policy DNSBL notice (0 pts)',
        source: 'Realtime DNSBL',
      };
    case 'realtime_dnsbl':
      return {
        label: `Realtime DNSBL hit (${report.flags.effectiveDnsblHits?.join(', ') || 'listed'})`,
        source: 'Realtime DNSBL',
      };
    case 'external_abuser':
      return {
        label: 'External threat intel abuse flag',
        source: 'External threat intel',
      };
    case 'cloudflare_warp':
      return {
        label: 'Cloudflare WARP shared tunnel egress',
        source: 'Cloudflare WARP ranges',
      };
    case 'vpn_confirmed':
      return {
        label: report.flags.vpnProvider
          ? `Commercial VPN (${report.flags.vpnProvider})`
          : 'Commercial VPN node',
        source: 'VPN lists / Threat intel',
      };
    case 'vpn_backbone_asn':
      return {
        label: 'High-frequency VPN/proxy hosting ASN',
        source: 'ASN classification',
      };
    case 'proxy_confirmed':
      return {
        label: report.flags.isResidentialProxy
          ? 'Commercial residential proxy pool signal'
          : 'Confirmed proxy / open proxy node',
        source: 'Proxy intel lists',
      };
    case 'datacenter_type':
      return {
        label: report.flags.cloudProvider
          ? `Datacenter / Cloud (${report.flags.cloudProvider})`
          : 'Datacenter / Hosting network',
        source: 'detect-radar / rezmoss / ipverse',
      };
    case 'high_turnover_vps':
      return {
        label: 'High-turnover public VPS hosting range',
        source: 'IPQC datacenter signals',
      };
    case 'subleased_hosting':
      return {
        label: 'Subleased hosting subnet (pseudo dual-ISP)',
        source: 'RDAP / FCrDNS PTR',
      };
    case 'mobile_cgnat':
      return {
        label: 'Mobile carrier network (CGNAT)',
        source: 'Mobile carrier ASN',
      };
    case 'backbone_transit':
      return {
        label: 'Backbone transit / wholesale network',
        source: 'PeeringDB / CAIDA',
      };
    case 'isp_unverified':
      return {
        label:
          report.ipTypeReasonCode === 'curated_leasing_entity'
            ? 'ISP network · suspected sublease'
            : 'ISP network · unverified residential',
        source: 'ipverse / PTR / RDAP',
      };
    case 'org_network':
      return {
        label: ipTypeLabelEn(report.ipType, report.ipTypeReasonCode),
        source: 'ipverse/as-metadata (CC0)',
      };
    case 'neighbor_catastrophic':
    case 'neighbor_heavy':
    case 'neighbor_high':
    case 'neighbor_elevated':
    case 'neighbor_minor_dc':
      return {
        label: `Same /24 neighbor pollution (${report.neighbor.flaggedCount} flagged)`,
        source: 'ipsum + bitwire + Tor /24',
      };
    case 'asn_pollution_very_high':
    case 'asn_pollution_high':
    case 'asn_pollution_elevated':
      return {
        label: 'ASN-wide abuse pollution density',
        source: 'IPQC ASN pollution index',
      };
    case 'asn_high_bot_traffic':
      return {
        label: 'High ASN automated/bot traffic ratio',
        source: 'Cloudflare Radar',
      };
    case 'broadcast_ip':
      return {
        label: `Broadcast IP (RIR ${report.nativeCheck.registeredCountry ?? '?'} -> Geo ${report.nativeCheck.locatedCountry ?? '?'})`,
        source: 'RIR Delegated',
      };
    case 'geo_country_split':
      return {
        label: 'Multi-database country mismatch',
        source: 'DB-IP + sapics + online',
      };
    case 'all_clear':
      return {
        label: 'No negative risk signals matched',
        source: `${report.score.evidenceCount} independent sources`,
      };
    default:
      return {
        label: item.id.replace(/_/g, ' '),
        source: 'IPQC public rulebook',
      };
  }
}

function formatNativeCheckEn(report: IpReport): string {
  const label =
    report.nativeCheck.status === 'native'
      ? 'Likely Native'
      : report.nativeCheck.status === 'broadcast'
        ? 'Broadcast / Cross-Region'
        : 'Undetermined';
  return `${label} (RIR: ${report.nativeCheck.registeredCountry ?? '?'} / Geo: ${report.nativeCheck.locatedCountry ?? '?'})`;
}

export function formatCliReportEn(
  report: IpReport,
  opts: {
    siteOrigin: string;
    isExplicitLookup?: boolean;
    cliSessionLinked?: {
      token: string;
      browserIp: string | null;
      same: boolean | null;
      egressRelation?: CliEgressRelation;
    } | null;
  },
): string {
  const gradeEn = gradeLabelEn(report.score.grade);
  const scoreVal =
    report.score.value !== null
      ? `${report.score.value} / 100`
      : 'Insufficient Evidence';
  const loc = [
    countryCodeToEn(report.geo.primary.countryCode) ?? 'Unknown',
    report.geo.primary.region,
    report.geo.primary.city,
  ]
    .filter(Boolean)
    .join(' · ');

  const asnLine = report.asn.asn
    ? `AS${report.asn.asn}${report.asn.org ? ` (${report.asn.org})` : ''}`
    : 'Unknown ASN';
  const typeLabel = ipTypeLabelEn(report.ipType, report.ipTypeReasonCode);
  const evidenceEn = formatIpTypeEvidenceEn(report);
  const secSummary = formatCliSecuritySummaryEn(report);

  const barFilled =
    report.score.value !== null ? Math.round(report.score.value / 5) : 0;
  const bar =
    report.score.value !== null
      ? `[${'#'.repeat(barFilled)}${'.'.repeat(20 - barFilled)}]`
      : '[....................]';

  const headerLines = opts.isExplicitLookup
    ? [
        `  Target IP   : ${report.ip} (IPv${report.version})`,
        '  Scope       : Explicit IP lookup (not your terminal exit); offline & public reputation only.',
      ]
    : [
        `  Egress IP   : ${report.ip} (IPv${report.version})`,
        '  Scope       : Terminal exit IP seen when connecting to ipqc.cc. If split-routing is active,',
        '                other domains or API endpoints may observe a different egress address.',
      ];

  const lines: string[] = [
    '+--------------------------------------------------------------+',
    '|  IPQC · IP Purity Terminal Audit          https://ipqc.cc/en |',
    '+--------------------------------------------------------------+',
    '',
    ...headerLines,
    '',
    `  Purity Score: ${scoreVal}  ${bar}  [${gradeEn}]`,
    `  Network Type: ${typeLabel}${report.flags.cloudProvider ? ` (${report.flags.cloudProvider})` : ''}`,
    `  Basis       : ${evidenceEn}`,
    ...(secSummary.sublease ? [`  Subnet Owner: ${secSummary.sublease}`] : []),
    `  Blacklists  : ${secSummary.blacklist}`,
    `  Anonymizers : ${secSummary.anon}`,
    ...secSummary.anonRows.map((row) => `                - ${row}`),
    `  Location    : ${loc}`,
    `  ASN         : ${asnLine}`,
    `  Origin/RIR  : ${formatNativeCheckEn(report)}`,
    `  /24 Abuse   : ${report.neighbor.cidr24 ? `${report.neighbor.cidr24} (${report.neighbor.flaggedCount} flagged in /24)` : 'N/A for IPv6'}`,
    '',
    '  Score Breakdown & Evidence:',
  ];

  for (const item of report.score.breakdown) {
    const mapped = formatBreakdownItemEn(item, report);
    const deltaStr = item.delta === 0 ? '  0' : String(item.delta).padStart(3);
    const capStr = typeof item.cap === 'number' ? ` [cap<=${item.cap}]` : '';
    lines.push(`    ${deltaStr}  ${mapped.label}${capStr}  (${mapped.source})`);
  }

  if (report.score.appliedCap) {
    lines.push(`    * Hard cap applied <= ${report.score.appliedCap.cap} pts`);
  }

  if (opts.cliSessionLinked) {
    lines.push('');
    lines.push('  -- Browser <-> Terminal Egress Comparison --------------------');
    lines.push(`  Session     : ${opts.cliSessionLinked.token}`);
    if (opts.cliSessionLinked.browserIp) {
      const relation = opts.cliSessionLinked.egressRelation;
      const verdict =
        relation === 'dual_stack_same_asn'
          ? '~ Same-ISP dual-stack (IPv4/IPv6 split within same ASN & country)'
          : relation === 'unknown'
            ? '? Private/loopback address detected; cannot compare public exit'
            : opts.cliSessionLinked.same === true
              ? 'OK Matched (terminal and browser share the same exit IP)'
              : 'MISMATCH (terminal and browser use different exit IPs)';
      lines.push(`  Browser IP  : ${opts.cliSessionLinked.browserIp}`);
      lines.push(`  Verdict     : ${verdict}`);
    } else {
      lines.push('  Status      : Terminal exit recorded; return to browser to view comparison.');
    }
  }

  lines.push('');
  const normalizedOrigin = opts.siteOrigin.replace(/\/+$/, '');
  const mdUrl = opts.isExplicitLookup
    ? `${normalizedOrigin}/en?ip=${encodeURIComponent(report.ip)}&format=md`
    : `${normalizedOrigin}/en?format=md`;
  lines.push(`  Full Web Audit & Leaks : ${normalizedOrigin}/en`);
  lines.push(`  Claude IP & Code Check : ${normalizedOrigin}/en/claude`);
  lines.push(`  Markdown Summary Card  : curl -s "${mdUrl}"`);
  lines.push('  Attribution            : IP Geolocation by DB-IP (https://db-ip.com)');
  lines.push('');
  return lines.join('\n');
}

export function formatCliMarkdownCardEn(report: IpReport, siteOrigin: string): string {
  const gradeEn = gradeLabelEn(report.score.grade);
  const scoreVal =
    report.score.value !== null
      ? `**${report.score.value} / 100 (${gradeEn})**`
      : '**Insufficient Evidence**';
  const loc = [
    countryCodeToEn(report.geo.primary.countryCode) ?? 'Unknown',
    report.geo.primary.region,
    report.geo.primary.city,
  ]
    .filter(Boolean)
    .join(' · ');
  const asnLine = report.asn.asn
    ? `AS${report.asn.asn}${report.asn.org ? ` ${report.asn.org}` : ''}`
    : 'Unknown';
  const typeLabel = ipTypeLabelEn(report.ipType, report.ipTypeReasonCode);
  const evidenceEn = formatIpTypeEvidenceEn(report);
  const secSummary = formatCliSecuritySummaryEn(report);

  const normalizedOrigin = siteOrigin.replace(/\/+$/, '');
  const canonicalEnHome = `${normalizedOrigin}/en`;
  const canonicalEnClaude = `${normalizedOrigin}/en/claude`;
  const lines = [
    `### IPQC IP Purity Report · \`${report.ip}\``,
    '',
    '| Metric | Result |',
    '|---|---|',
    `| Purity Score | ${scoreVal} |`,
    `| Network Type | ${typeLabel}${report.flags.cloudProvider ? ` (${report.flags.cloudProvider})` : ''} |`,
    `| Basis | ${evidenceEn} |`,
    ...(secSummary.sublease ? [`| Subnet Ownership | ${secSummary.sublease} |`] : []),
    `| Blacklists | ${secSummary.blacklist} |`,
    `| Anonymizers | ${secSummary.anon} |`,
    `| Location | ${loc} |`,
    `| ASN | ${asnLine} |`,
    `| Native / Broadcast | ${formatNativeCheckEn(report)} |`,
    `| /24 Neighbor Abuse | ${report.neighbor.cidr24 ? `${report.neighbor.flaggedCount} flagged in /24` : 'N/A for IPv6'} |`,
    '',
    `> Source: [IPQC Free IP Purity Check](${canonicalEnHome}) · [Claude IP Check](${canonicalEnClaude}) · IP Geolocation by DB-IP`,
    '',
  ];
  return lines.join('\n');
}
