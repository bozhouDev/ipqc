export const tools = {
  'residential-ip-check': {
    name: '住宅 IP 检测',
    title: '住宅 IP 检测与家宽验收',
    seoTitle: '住宅 IP 检测与假家宽验收 - 双 ISP、RDAP 与 PTR 核对',
    seoDescription:
      '输入公网 IP 或检测当前出口，用网络角色、网段归属、RDAP 登记内容与反向解析四关验证住宅 IP 真实性，辅助识别假家宽、骨干转接与双 ISP 宣传，生成脱敏验收单。',
    keywords: [
      '住宅 IP 检测',
      '假家宽验收',
      '双 ISP',
      'RDAP 核对',
      '真家宽验证',
      '反向解析 PTR',
      'ipqc',
    ] as const,
    group: 'address',
    intro: '输入公网 IP 或检测当前出口，核对网络角色、网段归属、登记内容与反向解析。对照双 ISP 和家宽承诺，生成脱敏验收单。',
    question: '高分或双 ISP 就能证明是家宽吗？',
    answer:
      '纯净度看 IP 信誉，住宅核验看地址分给了哪类用户。骨干网可以同时承载家庭宽带和企业流量。要确认住宅接入，还需结合具体网段的分配记录、用途和反向域名。',
    related: ['native-ip-check', 'vps-ip-check', 'ip-blacklist-check'],
  },
  'native-ip-check': {
    name: '原生 IP 检测',
    title: '原生 IP 检测与广播 IP 判断',
    seoTitle: '原生 IP 检测与广播查询 - RIR 登记国与多地理库对比',
    seoDescription:
      '输入 IPv4 或 IPv6 查询 RIR 登记国、WHOIS 分配记录与多地理库定位对比，快速区分原生 IP、广播 IP 与跨库国家分歧，透明核对地区一致性，不做虚假承诺。',
    keywords: [
      '原生 IP 检测',
      '广播 IP 查询',
      'RIR 登记国',
      '多地理库对比',
      'IP 归属地核对',
      'ipqc',
    ] as const,
    group: 'address',
    intro: '核对公网 IP 的登记国和多个地理库的定位，区分同国、跨国与暂时无法判断的情况。支持 IPv4 和 IPv6。',
    question: '为什么同一地址可能显示好几个城市？',
    answer:
      '登记记录描述地址资源的分配，定位库则各自估计使用地点。网络搬迁、转租和全球分布的服务都可能带来差异。同国只能说明资料一致，不能证明住宅接入或物理位置。',
    related: ['residential-ip-check', 'vps-ip-check', 'ip-outbound-test'],
  },
  'ip-blacklist-check': {
    name: 'IP 黑名单检测',
    title: 'IP 黑名单查询与 DNSBL 检测',
    seoTitle: 'IP 黑名单查询与 DNSBL 检测 - Spamhaus 及滥用核查',
    seoDescription:
      '在线核对公网 IP 是否命中 Spamhaus、SpamCop 等实时 DNSBL 与 IPsum 等离线威胁名单，明确区分邮件策略提示、恶意滥用记录与超时未响应项，支持只看命中项。',
    keywords: [
      'IP 黑名单查询',
      'DNSBL 检测',
      'Spamhaus',
      '滥用核查',
      'IP 信誉查询',
      'ipqc',
    ] as const,
    group: 'address',
    intro: '查询指定 IP 或当前出口的 DNSBL 和离线名单记录。按名单查看命中、未命中和失败项，区分邮件策略与滥用记录。',
    question: '邮件策略名单命中后，需要更换线路吗？',
    answer:
      '先看名单用途。限制动态地址直接投递邮件的策略记录，不足以证明网页访问有异常。需要发信时，先查看退信码和发信策略。未响应的名单不计入已核验项。',
    related: ['vps-ip-check', 'native-ip-check'],
  },
  'vps-ip-check': {
    name: 'VPS IP 验收',
    title: 'VPS IP 质量检测与新机验收',
    seoTitle: 'VPS IP 质量检测与新机验收 - 同 /24 邻居与黑名单核查',
    seoDescription:
      '输入新买 VPS 的公网 IP 核验交付地区、云厂商归属、PTR 反向解析、实时黑名单及同 /24 邻居污染统计，把单机风险与网段背景分开呈现，生成脱敏验收摘要。',
    keywords: [
      'VPS IP 质量检测',
      '新机验收',
      '同 /24 邻居',
      '黑名单',
      '云服务器 IP 检测',
      'vps ip检测脚本',
      'linux ip纯净度检测',
      'ipqc',
    ] as const,
    group: 'address',
    intro: '输入新服务器的公网地址，核对交付地区、机房、反向解析和同网段记录。区分当前 IP 与邻居的风险，生成 VPS 验收摘要。',
    question: '同段地址有记录，代表我的 VPS 被滥用过吗？',
    answer:
      '邻居记录只反映网段背景。先看当前地址的名单和记录类型，再核对机房与交付约定。这里不测服务器带宽、端口或登录状态。IPv6 地址不套用 IPv4 的 /24 统计。',
    related: ['ip-blacklist-check', 'native-ip-check'],
  },
  'tiktok-ip-check': {
    name: 'TikTok IP 检测',
    title: 'TikTok IP 检测与环境自查',
    seoTitle: 'TikTok IP 检测 - TK 住宅原生、伪装度与环境自查',
    seoDescription:
      '免费 TikTok IP 检测（TK IP 检测）与环境自查：支持本机体检及指定代理 IP 验货，透明呈现纯净度账单、4 关住宅核验、原生/广播、WebRTC/DNS 泄露与时区语言自洽。',
    keywords: [
      'TikTok IP 检测',
      'TK IP 检测',
      'TikTok 伪装度检测',
      'TikTok 环境检测',
      'TikTok 原生 IP 检测',
      'TikTok IP 纯净度检测',
      'ipqc',
    ] as const,
    group: 'address',
    intro:
      '支持本机全链路环境自查与粘贴任意公网 IP 验货，透明呈现纯净度扣分账单、4 关住宅核验、原生/广播、WebRTC/DNS 泄露与时区语言自洽，可导出脱敏验收单。',
    question: '为什么在 Whoer 测出伪装度 100%，发 TikTok 视频还是 0 播放？',
    answer:
      '伪装度百分比只覆盖浅层网络设置，不代表平台流量认证。除 IP 与 DNS、WebRTC、时区外，SIM 卡运营商信息、硬件设备历史、虚拟号段、应用缓存、账号行为与内容原创度及审核状态同样决定播放与推荐，网络层排查只能排除显性雷区。',
    related: [
      'residential-ip-check',
      'native-ip-check',
      'ip-blacklist-check',
      'dns-leak-test',
      'webrtc-leak-test',
    ],
  },
  muse: {
    name: 'Muse IP 检测',
    title: 'Muse IP 检测与环境自查',
    seoTitle: 'Muse IP 检测 - Meta Muse 地区核对、住宅与环境自查',
    seoDescription:
      '免费 Meta Muse IP 检测与地区自查：支持本机排查与指定代理 IP 验货，透明呈现纯净度账单、4 关住宅核验、开放地区快照、WebRTC/DNS 泄露与 muse.ai 连通耗时。',
    keywords: [
      'Muse IP 检测',
      'Meta Muse IP 检测',
      'Muse 地区查询',
      'Muse 节点检测',
      'Muse 环境检测',
      'Muse Code 403 排查',
      'ipqc',
    ] as const,
    group: 'address',
    intro:
      '支持本机全链路环境自查与粘贴任意公网 IP 验货，对照 Meta Muse 开放地区快照、4 关住宅核验、多库分歧、WebRTC/DNS 泄露与 muse.ai 连通耗时，可导出脱敏验收单。',
    question: '出口 IP 已在 Muse 开放地区且黑名单全绿，为什么还是卡 Waitlist？',
    answer:
      '开放地区与黑名单未命中只是基础门槛。实际注册还受三重因素影响：一是 Meta 仍按批次与服务器容量放行；二是机房 ASN、共享出口或伪住宅段即使 0 黑名单也容易触发风控误判；三是账号地区、邮箱历史与浏览器旧缓存会独立决定资格，网络排查只能排除显性出口雷区。',
    related: [
      'residential-ip-check',
      'native-ip-check',
      'ip-blacklist-check',
      'dns-leak-test',
      'webrtc-leak-test',
    ],
  },
  'ip-outbound-test': {
    name: '多站出口对比',
    title: 'IP 出口检测与多站分流测试',
    seoTitle: 'IP 出口检测与多站分流测试 - IPv4/IPv6 回显对比',
    seoDescription:
      '在当前浏览器同时探测国内外主流站点的公网 IPv4/IPv6 回显，一键切换统一出口与国内分流两种预期，按出口地址快速分组筛选，精准找出走不同线路的网站。',
    keywords: [
      'IP 出口检测',
      '多站分流测试',
      'IPv4/IPv6',
      '分流对比',
      '浏览器出口检测',
      'ipqc',
    ] as const,
    group: 'network',
    intro: '在当前浏览器按公网出口分组查看站点回显，切换统一出口与国内分流两种预期，找出使用不同 IPv4 或 IPv6 的站点。',
    question: '多个出口就代表泄露吗？',
    answer:
      '分流网络可以有意让不同站点走不同路径。只比较同一协议族，先选中你预期的路径，再核对例外。只能验证连通的站点无法确认其看到的 IP。',
    related: ['ipv6-test', 'webrtc-leak-test'],
  },
  'webrtc-leak-test': {
    name: 'WebRTC 泄露检测',
    title: 'WebRTC 泄露检测与出口核对',
    seoTitle: 'WebRTC 泄露检测 - 国内外 STUN 节点与公网出口对比',
    seoDescription:
      '通过多组国内外 STUN 节点同步探测 WebRTC 候选地址，并与浏览器 HTTP IPv4/IPv6 出口逐族比对，区分预期国内分流、额外公网出口泄露与超时无法判断。',
    keywords: [
      'WebRTC 泄露检测',
      '国内外 STUN 对比',
      '公网出口',
      'STUN 探测',
      '浏览器隐私检测',
      'ipqc',
    ] as const,
    group: 'network',
    intro: '比较国内外 STUN 返回的公网地址与浏览器 HTTP 出口，查看 WebRTC 是否暴露了额外地址，区分预期分流和无法判断。',
    question: '没有回显就代表没有泄露吗？',
    answer:
      '浏览器策略、UDP 受限和超时都可能没有回显。仅看到局域网地址或 mDNS 名称也无法判断公网出口。应当使用同一协议族的公网观测进行对比。',
    related: ['ip-outbound-test', 'dns-leak-test'],
  },
  'dns-leak-test': {
    name: 'DNS 泄露检测',
    title: 'DNS 泄露检测与解析器查询',
    seoTitle: 'DNS 泄露检测与递归解析器查询 - 服务商与地区核对',
    seoDescription:
      '通过 IPQC 自建权威 DNS 节点与第三方回显检测当前浏览器的递归解析器，核对 DNS 服务商、所在地区和网页出口，查看实际观测来源与缺失项。',
    keywords: [
      'DNS 泄露检测',
      '递归解析器查询',
      '服务商与地区',
      'DNS 服务商检测',
      'DNS 出口查询',
      'ipqc',
    ] as const,
    group: 'network',
    intro: '通过 IPQC 自建权威 DNS 节点和第三方回显交叉核对递归解析器、服务商及地区。结果仅代表本次浏览器查询。',
    question: 'DNS 地址和我的公网 IP 不一样，正常吗？',
    answer:
      '解析器替你查询域名，两者的地址通常不同。公共 DNS 还可能在多地接入。按解析服务商和预期网络判断，异地回显仅供复核。第三方观测可能缺失，结果仅代表本次浏览器请求。',
    related: ['webrtc-leak-test', 'ip-outbound-test'],
  },
  'ipv6-test': {
    name: 'IPv6 检测',
    title: 'IPv6 检测与双栈出口对照',
    seoTitle: 'IPv6 检测与双栈出口测试 - 国内与国际 IPv6 连通对照',
    seoDescription:
      '检测当前浏览器是否取得公网 IPv6 地址，分别比对 IPv4、国际 IPv6 专用站与国内双栈站的出口回显，快速定位只有国内可达或单栈回退的网络情况。',
    keywords: [
      'IPv6 检测',
      '双栈出口测试',
      '国内与国际 IPv6',
      'IPv6 连通性检查',
      'ipqc',
    ] as const,
    group: 'network',
    intro: '测试当前浏览器是否取得公网 IPv6，分别查看 IPv4、IPv6 专用站点和国内双栈站点的回显，定位只有部分站点可达的情况。',
    question: '这次没有 IPv6，代表设备不支持吗？',
    answer:
      '只说明本次探测没有拿到公网 IPv6。网络、浏览器和目标站点都可能影响结果。如果只有国内双栈站回显 IPv6，就不能据此断定国际 IPv6 也已连通。',
    related: ['ip-outbound-test', 'webrtc-leak-test'],
  },
  'en/residential-ip-check': {
    name: 'Residential IP check',
    title: 'Residential IP check for home and datacenter networks',
    seoTitle: 'Residential IP Check – Home Broadband vs Datacenter',
    seoDescription:
      'Verify whether a public IPv4 or IPv6 matches a residential ISP: check network role, RDAP allocation, registry purpose, and reverse DNS in one view.',
    keywords: [
      'residential IP check',
      'home broadband vs datacenter',
      'RDAP lookup',
      'reverse DNS check',
      'ISP verification',
      'IPQC',
    ] as const,
    group: 'address',
    intro:
      'Check a public IPv4 or IPv6 address against its network role, allocation, registry record and reverse DNS. Preview a redacted summary without raw IPs.',
    question: 'Does a high reputation score prove this is a residential connection?',
    answer:
      'No. A provider can run home broadband, enterprise links and backbone networks. These checks compare independent clues. They cannot establish physical installation, exclusive use or account eligibility.',
    related: ['en/ip-blacklist-check', 'en/ip-leak-test'],
  },
  'en/ip-leak-test': {
    name: 'IP leak test',
    title: 'IP leak test for WebRTC, DNS and IPv6',
    seoTitle: 'IP Leak Test – WebRTC, DNS Resolver & IPv6 Check',
    seoDescription:
      'Test WebRTC STUN candidates, DNS resolvers, and IPv4/IPv6 dual-stack exits in your browser. Compare observations within the same address family.',
    keywords: [
      'IP leak test',
      'WebRTC leak test',
      'DNS leak test',
      'IPv6 dual-stack test',
      'STUN IP check',
      'IPQC',
    ] as const,
    group: 'network',
    intro:
      'Compare HTTP, STUN and DNS observations in this browser. Check both address families and see what could not be measured.',
    question: 'Does every different address indicate a leak?',
    answer:
      'Split routing can be intentional. Compare public addresses within the same family. A DNS resolver is a separate server. Silence from a probe is inconclusive, and a browser test cannot establish how other apps connect.',
    related: ['en/ipv6-test', 'en/residential-ip-check', 'en/ip-blacklist-check'],
  },
  'en/ipv6-test': {
    name: 'IPv6 test',
    title: 'IPv6 test & dual-stack connectivity check',
    seoTitle: 'IPv6 Test – Free Dual-Stack IPv4/IPv6 & Leak Check',
    seoDescription:
      'Test IPv6 connectivity and dual-stack routing in your browser with no CAPTCHA. Compare IPv4, IPv6-only, and regional dual-stack exits to spot IPv6 leaks or fallback.',
    keywords: [
      'ipv6 test',
      'test ipv6',
      'ipv6 leak test',
      'dual-stack ipv6 check',
      'ipv4 ipv6 connectivity test',
      'IPQC',
    ] as const,
    group: 'network',
    intro:
      'Check whether this browser reaches a public IPv6 exit alongside IPv4. Compare an international IPv6-only host and a regional dual-stack host to verify dual-stack parity or IPv4 fallback.',
    question: 'Does seeing no IPv6 here prove my device does not support IPv6?',
    answer:
      'No. A missing reply only shows that this browser session did not receive a public IPv6 response from the tested endpoints. Router settings, ISP prefix delegation, firewall filters, and browser preferences can all produce an IPv4-only result.',
    related: ['en/ip-leak-test', 'en/residential-ip-check', 'en/ip-blacklist-check'],
  },
  'en/ip-blacklist-check': {
    name: 'IP blacklist check',
    title: 'IP blacklist check & live DNSBL lookup',
    seoTitle: 'IP Blacklist Check – Live DNSBL, Spamhaus & Abuse Lookup',
    seoDescription:
      'Check any public IPv4 or IPv6 against core live DNSBLs and daily offline threat lists with open scoring and no CAPTCHA. Separate mail policy notices from abuse and lookup errors.',
    keywords: [
      'IP blacklist check',
      'DNSBL lookup',
      'IP reputation check',
      'Spamhaus PBL check',
      'IP abuse blocklist',
      'IPQC',
    ] as const,
    group: 'address',
    intro:
      'Check a public IPv4 or IPv6 address against core live DNSBLs and daily open-source offline blocklists. Separate mail policy notices from abuse listings and see unanswered lookups clearly.',
    question: 'Does a Spamhaus PBL listing mean my IP is infected or blocked from normal websites?',
    answer:
      'No. Spamhaus PBL flags dynamic or residential ISP ranges that should not send unauthenticated SMTP mail directly. It is a mail policy notice, not proof of malware, web browsing blocks, or abuse, and IPQC applies zero score penalty for it.',
    related: ['en/ip-fraud-score', 'en/residential-ip-check', 'en/ip-leak-test', 'en/ipv6-test'],
  },
  'en/ip-fraud-score': {
    name: 'IP fraud score',
    title: 'IP Fraud Score Check & Transparent Risk Audit',
    seoTitle: 'IP Fraud Score Check – Free 0–100 IP Risk Audit',
    seoDescription:
      'Check your IP fraud score (0–100) free with no CAPTCHA. Audit residential vs. datacenter ASN, live DNSBLs, /24 neighbor abuse, and transparent risk triggers.',
    keywords: [
      'IP fraud score',
      'IP fraud score check',
      'fraud score IP',
      'IP risk score',
      'my IP fraud score',
      'IPQC',
    ] as const,
    group: 'address',
    intro:
      'Check any public IPv4 or IPv6 address on a 0–100 IP fraud score scale (0 = cleanest, 100 = highest risk, equal to 100 minus the IPQC Purity Score). Audit ASN role, live DNSBLs, /24 neighbors, and every risk trigger with no login or CAPTCHA.',
    question: 'What is considered a good IP fraud score?',
    answer:
      'A score of 0–10 (Minimal Risk) shows no negative public signals, while 11–20 (Low Risk) is standard for clean enterprise cloud servers or compliant private relays. Scores of 21–35 often reflect public VPS ranges, cross-region broadcasts, or mild subnet variance, so inspect the trigger ledger instead of relying on one cutoff.',
    related: ['en/ip-blacklist-check', 'en/residential-ip-check', 'en/ip-leak-test', 'en/ipv6-test'],
  },
  'en/tiktok-ip-check': {
    name: 'TikTok IP check',
    title: 'TikTok IP Check',
    seoTitle: 'TikTok IP Check – Proxy, Residential & Risk Audit',
    seoDescription:
      'Check your IP or any proxy IP for TikTok & TikTok Shop, no login or CAPTCHA. Audit residential ASN, native geo, /24 neighbors, leaks, and timezone fit.',
    keywords: [
      'TikTok IP check',
      'TikTok IP',
      'TikTok IP checker',
      'TikTok proxy check',
      'TikTok residential IP check',
      'TikTok Shop IP check',
      'IPQC',
    ] as const,
    group: 'address',
    intro:
      'Audit your live connection or paste any public proxy IP before buying. Check residential ASN, native geo, /24 neighbors, leaks, and timezone fit with redacted reports.',
    question: 'Why am I still getting 0 views on TikTok with a 100% check score?',
    answer:
      'No third-party IP score grants reach or distribution. A clean check only rules out obvious network flags (datacenter ASN, proxy/VPN, blacklists, leaks, timezone gap). SIM/device history, virtual signup numbers, app cache, account behavior, and content originality or review status are checked independently by TikTok.',
    related: [
      'en/residential-ip-check',
      'en/ip-blacklist-check',
      'en/ip-fraud-score',
      'en/ip-leak-test',
      'en/ipv6-test',
    ],
  },
} as const;

export type ToolId = keyof typeof tools;
export const toolIds = Object.keys(tools) as ToolId[];
export const localizedTools: Partial<Record<ToolId, ToolId>> = {
  'residential-ip-check': 'en/residential-ip-check',
  'en/residential-ip-check': 'residential-ip-check',
  'ip-blacklist-check': 'en/ip-blacklist-check',
  'en/ip-blacklist-check': 'ip-blacklist-check',
  'ipv6-test': 'en/ipv6-test',
  'en/ipv6-test': 'ipv6-test',
  'tiktok-ip-check': 'en/tiktok-ip-check',
  'en/tiktok-ip-check': 'tiktok-ip-check',
};
export const toolPages = [...toolIds, 'tools', 'compare', 'benchmarks', 'en/benchmarks'] as const;
