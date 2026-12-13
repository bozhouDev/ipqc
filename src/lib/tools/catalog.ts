export const tools = {
  'residential-ip-check': {
    name: '住宅 IP 检测',
    title: '住宅 IP 检测与家宽验收',
    group: 'address',
    intro: '核对运营商、网段登记和反向解析，看看“住宅宽带”的说法有多少证据支持。',
    question: '高分或双 ISP 就能证明是家宽吗？',
    answer:
      '分数衡量 IP 信誉。运营商也经营企业和骨干网络。验收时需要把网络角色、网段分配主体、登记内容和反向解析放在一起看。即使四项支持，也无法远程证明物理安装地点或是否独享。',
    related: ['native-ip-check', 'vps-ip-check'],
  },
  'native-ip-check': {
    name: '原生 IP 检测',
    title: '原生 IP 检测与登记地核对',
    group: 'address',
    intro: '对比网段登记国和多个定位库，查看差异出在哪个来源。',
    question: '为什么同一地址可能显示好几个城市？',
    answer:
      '登记记录描述地址资源的分配，定位库则各自估计使用地点。网络搬迁、转租和全球分布的服务都可能带来差异。同国只能说明资料一致，不能证明住宅接入或物理位置。',
    related: ['residential-ip-check', 'ip-outbound-test'],
  },
  'ip-blacklist-check': {
    name: 'IP 黑名单检测',
    title: 'IP 黑名单查询与 DNSBL 检测',
    group: 'address',
    intro: '逐项核对实时名单与离线风险库，分清邮件策略、实际命中和查询失败。',
    question: '邮件策略名单命中后，需要更换线路吗？',
    answer:
      '先看名单用途。限制动态地址直接投递邮件的策略记录，不足以证明网页访问有异常。需要发信时，先找邮件服务商核对退信原因。未响应的名单不计入已核验项。',
    related: ['vps-ip-check', 'residential-ip-check'],
  },
  'vps-ip-check': {
    name: 'VPS IP 验收',
    title: 'VPS IP 验收与网段信誉检查',
    group: 'address',
    intro: '拿到服务器后，核对交付地区、云厂商、黑名单和网段邻居，生成验收摘要。',
    question: '同段地址有记录，代表我的 VPS 被滥用过吗？',
    answer:
      '邻居记录只反映网段背景。先看当前地址的名单和记录类型，再核对机房与交付约定。这里不测服务器带宽、端口或登录状态。IPv6 地址不套用 IPv4 的 /24 统计。',
    related: ['ip-blacklist-check', 'native-ip-check'],
  },
  'ip-outbound-test': {
    name: '多站出口对比',
    title: 'IP 出口与分流检测',
    group: 'network',
    intro: '从当前浏览器访问不同站点，看哪些服务拿到了相同的公网地址。',
    question: '多个出口就代表泄露吗？',
    answer:
      '分流网络可以有意让不同站点走不同路径。只比较同一协议族，先选中你预期的路径，再核对例外。只能验证连通的站点无法确认其看到的 IP。',
    related: ['ipv6-test', 'webrtc-leak-test'],
  },
  'webrtc-leak-test': {
    name: 'WebRTC 泄露检测',
    title: 'WebRTC 泄露检测与出口核对',
    group: 'network',
    intro: '对照 HTTP 与国内外 STUN 观测，区分预期分流、额外公网地址和没有回显。',
    question: '没有回显就代表没有泄露吗？',
    answer:
      '浏览器策略、UDP 受限和超时都可能没有回显。仅看到局域网地址或 mDNS 名称也无法判断公网出口。应当使用同一协议族的公网观测进行对比。',
    related: ['ip-outbound-test', 'dns-leak-test'],
  },
  'dns-leak-test': {
    name: 'DNS 泄露检测',
    title: 'DNS 泄露检测与解析器查询',
    group: 'network',
    intro: '实验性检测。查看第三方回显观察到的递归解析器，与当前网页出口交叉核对。',
    question: 'DNS 地址和我的公网 IP 不一样，正常吗？',
    answer:
      '解析器替你查询域名，两者的地址通常不同。公共 DNS 还可能在多地接入。按解析服务商和预期网络判断，异地回显仅供复核。第三方观测可能缺失，结果仅代表本次浏览器请求。',
    related: ['webrtc-leak-test', 'ip-outbound-test'],
  },
  'ipv6-test': {
    name: 'IPv6 检测',
    title: 'IPv6 检测与双栈出口对照',
    group: 'network',
    intro: '分别查看 IPv4、IPv6 专用站点与国内双栈站点的实测结果。',
    question: '这次没有 IPv6，代表设备不支持吗？',
    answer:
      '只说明本次探测没有拿到公网 IPv6。网络、浏览器和目标站点都可能影响结果。如果只有国内双栈站回显 IPv6，就不能据此断定国际 IPv6 也已连通。',
    related: ['ip-outbound-test', 'webrtc-leak-test'],
  },
  'en/residential-ip-check': {
    name: 'Residential IP check',
    title: 'Residential or datacenter IP?',
    group: 'address',
    intro:
      'Review the network role, registration, allocation and reverse DNS behind a residential IP claim.',
    question: 'Does a high reputation score prove this is a residential connection?',
    answer:
      'No. A provider can run home broadband, enterprise links and backbone networks. These checks compare independent clues. They cannot establish physical installation, exclusive use or account eligibility.',
    related: ['en/ip-leak-test'],
  },
  'en/ip-leak-test': {
    name: 'IP leak test',
    title: 'IP leak test for WebRTC, DNS and IPv6',
    group: 'network',
    intro:
      'Compare HTTP, STUN and DNS observations in this browser. Check both address families and see what could not be measured.',
    question: 'Does every different address indicate a leak?',
    answer:
      'Split routing can be intentional. Compare public addresses within the same family. A DNS resolver is a separate server. Silence from a probe is inconclusive, and a browser test cannot establish how other apps connect.',
    related: ['en/residential-ip-check'],
  },
} as const;

export type ToolId = keyof typeof tools;
export const toolIds = Object.keys(tools) as ToolId[];
export const localizedTools: Partial<Record<ToolId, ToolId>> = {
  'residential-ip-check': 'en/residential-ip-check',
  'en/residential-ip-check': 'residential-ip-check',
};
export const toolPages = [...toolIds, 'tools', 'compare', 'benchmarks'] as const;
