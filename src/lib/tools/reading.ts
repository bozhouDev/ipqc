import type { ToolId } from './catalog';
import benchmark from './benchmark.json';

export type ReadingId = ToolId | 'compare' | 'benchmarks';

interface Reading {
  heading: string;
  steps: [string, string, string];
  example: { title: string; observation: string; interpretation: string };
  questions: [question: string, answer: string][];
  reference: [label: string, url: string];
}

// Results of separate, dated checks. Keep these explanations server-rendered and
// independent of the visitor's live report, browser storage and analytics.
export const examplesDate = '2026-12-13';

export const readings: Record<ReadingId, Reading> = {
  'residential-ip-check': {
    heading: '验收家宽时，四项证据怎么读？',
    steps: [
      '先看网络角色。运营商可能同时经营家庭宽带、企业专线和骨干网络，光凭品牌名称很难分辨。',
      '再看网段归属和登记内容。若报告缺少登记信息，可选择“补查注册局”。对照网段实际登记主体、用途与商家描述，查不到时保留未确认。',
      '最后看反向解析。主机名需要能正向解析回原地址，并有可信的运营商归属。把冲突项和缺失项分开，再向商家核对。',
    ],
    example: {
      title: '85 分，登记和定位都在美国，为什么仍有冲突？',
      observation:
        'NTT America 的 AS2914 样例得到 85 分。网络角色显示骨干转接，补查登记后仍缺少终端接入信息。',
      interpretation:
        '这个分数反映地址信誉。若订单写的是家庭宽带，应请商家解释骨干网段与实际接入线路的关系。',
    },
    questions: [
      [
        '双 ISP 是两条家庭宽带吗？',
        '商家常用这个说法描述不同资料中的运营商标记。即使两项一致，也不能据此数出物理线路，更不能证明独享。',
      ],
      [
        '显示“未确认”应该退货吗？',
        '先看缺的是登记信息、运营商归属还是反向解析。缺失本身不能证明虚假交付，可请商家提供不含客户个人资料的接入类型说明。',
      ],
      [
        '怎样把结果交给商家复查？',
        '展开脱敏报告，确认四项结果后复制。摘要不会附上查询地址。若对方需要定位订单，请通过双方已有的私密工单核对。',
      ],
    ],
    reference: ['假家宽与骨干网络的样本对照', '/guides/fake-residential-backbone-ip'],
  },
  'native-ip-check': {
    heading: '怎么区分原生 IP、广播 IP 和定位分歧？',
    steps: [
      '先读注册记录里的国家代码。它对应地址资源登记，不能直接当作设备所在地。',
      '逐行比较定位来源。国家一致而城市不同，属于城市级分歧。若国家也不同，先保留每个来源的判断。',
      '本站用“广播 IP”提示登记国与定位国不一致。仅靠这项对照，无法还原一条网络的路由历史或证明地址被转租。',
    ],
    example: {
      title: '同一个 NTT 地址，一个库显示芝加哥，另一个显示华盛顿',
      observation:
        'AS2914 样例的登记国为 US。DB-IP Lite 指向 Chicago，ipwho.is 指向 Washington，三个定位来源都返回 US。',
      interpretation:
        '此次结果支持国家一致，城市位置仍有分歧。验收指定城市时，需要额外的机房或接入资料。',
    },
    questions: [
      [
        '同国就一定是原生住宅 IP 吗？',
        '登记地与定位地一致，只回答地理资料能否对上。住宅属性还要单独核对网络角色、登记用途和反向解析。',
      ],
      [
        '为什么公共 DNS 会显示“无法判定”？',
        '同一个 Anycast 地址可由多地节点提供服务。把某个定位库的城市当作唯一落地点，会误导对连接位置的判断。',
      ],
      [
        '不同服务显示的国家不一样，先查什么？',
        '先确认两个服务看到的是否为同一个公网地址。如果出口不同，应分别查两个地址。出口相同时，再比较同一时间的定位库记录。',
      ],
    ],
    reference: ['Cloudflare 公共 DNS 的多地节点说明', 'https://developers.cloudflare.com/1.1.1.1/'],
  },
  'ip-blacklist-check': {
    heading: '黑名单查询先看覆盖，再看命中',
    steps: [
      '确认要查的是当前公网出口还是指定服务器。排查邮件退信时，应查实际发信服务器的出口地址。',
      '在实时 DNSBL 里分别看有效回复、命中和未响应。没有回复、不支持该协议和明确未命中是三种结果。',
      '打开“只看命中”核对名单名称与用途。邮件投递策略、代理滥用记录与网段级风险需要分开判断，离线库也有自己的更新时间。',
    ],
    example: {
      title: '0 项命中，仍有 3 项没查清',
      observation:
        '用 Cloudflare 公共 DNS 地址 1.1.1.1 测试时，9 项适用查询中有 6 项返回有效结果，未见命中，另 3 项没有有效回复。',
      interpretation:
        '只能写“6 项已回复，0 项命中”。这次测试不能替其他名单下结论，也不能用来判断个人账号状态。',
    },
    questions: [
      [
        'DNSBL 和 DNS 泄露检测有什么区别？',
        'DNSBL 查询某个 IP 是否出现在名单中。DNS 泄露检测观察浏览器使用哪些递归解析器。两者的查询对象和结果都不同。',
      ],
      [
        '为什么命中名单却没有扣分？',
        '部分记录用于规范直接投递邮件的地址范围。先读名单用途，再到评分方法里核对适用范围和豁免条件。',
      ],
      [
        '复测后记录消失，说明已经移除了吗？',
        '请确认复测时同一张名单确实成功回复。若本次查询失败，就没有足够信息证明记录已变更。最终以名单维护方的查询结果为准。',
      ],
    ],
    reference: [
      'Spamhaus 对邮件策略名单 PBL 的解释',
      'https://www.spamhaus.org/blocklists/policy-blocklist/',
    ],
  },
  'vps-ip-check': {
    heading: '拿到新 VPS 后，怎样检查交付质量？',
    steps: [
      '从云控制台复制分配给实例的公网 IP。直接在个人电脑打开本页，默认检测的是这台电脑的浏览器出口。',
      '把云厂商、定位国家和反向解析逐项与订单核对。机房属于正常的 VPS 网络类型，地址信誉需要另外查看。',
      '分开检查当前 IP 的名单记录和同网段背景。结果有冲突时，保存检测时间与脱敏验收摘要，向供应商核实具体差异。',
    ],
    example: {
      title: 'Vultr 样例是机房地址，为什么仍值得区分名单结果？',
      observation:
        '本次 AS20473 样例的纯净度为 77 分。登记国和三个定位来源均为 US，9 个实时名单都有回复，命中 0 项，同一 /24 中有 0 个地址被标记。',
      interpretation:
        '机房属性与名单记录回答不同问题。这份结果可用于核对交付信息，无法说明服务器带宽、线路延迟或过往全部使用历史。',
    },
    questions: [
      [
        '为什么浏览器查到的 IP 和服务器面板不同？',
        '浏览器请求通常从你当前上网的网络发出。请在上方输入面板中的公网地址，结果栏会标为指定查询。',
      ],
      [
        '服务器有 IPv4 和 IPv6，查一个够吗？',
        '分别查询两个地址。不同协议的网段、路由和名单支持范围可能不同，不能把 IPv4 的检查结果直接沿用到 IPv6。',
      ],
      [
        '可以把邻居命中数当作这台机器的风险次数吗？',
        '不可以。这里统计的是同一 IPv4 网段中被标记的地址数量。需要判断这台机器时，请查看当前 IP 的逐项名单记录。',
      ],
    ],
    reference: ['查看各类网络的评分样本', '/guides/ip-purity-score-levels'],
  },
  'ip-outbound-test': {
    heading: '如何找出走了不同线路的网站？',
    steps: [
      '先选自己的预期。希望所有站点走相同路径时，选择统一出口。如果国内流量本就单独路由，选择国内分流。',
      '查看每个出口下的站点数量。点击数量较少的一组，直接定位使用这条线路的站点，再核对 IPv4 或 IPv6。',
      '取消“仅看有地址的站点”，区分只确认连通的目标和没有回复的目标。缺少地址时，无法据此推断出口一致。',
    ],
    example: {
      title: '26 个站点返回两个地址，差异只在一个站点',
      observation:
        '同一次浏览器测试中，25 个回显归到出口 A，国内站出口单独落在 B。选择统一出口时出现差异，切换为国内分流后，组内可比出口一致。',
      interpretation:
        '切换的是比较方式，原始回显没有改变。B 组只有一个站点，单凭它无法验证其他国内站点的路径。',
    },
    questions: [
      [
        '切换“预期国内分流”会修改网络设置吗？',
        '不会。它只决定哪些回显放在一起比较。网络设置改变后，需要点重新检测才能取得新结果。',
      ],
      [
        '同时看到 IPv4 和 IPv6 算两个冲突吗？',
        '两个协议族使用不同的地址格式。本站把 IPv4 与 IPv4 比、IPv6 与 IPv6 比，只有同组有多个可比较地址时才提示差异。',
      ],
      [
        '能看出终端程序走哪个出口吗？',
        '这个页面观察当前浏览器。终端可能使用单独的系统或应用设置，可到终端对比页做一次同目标核对。',
      ],
    ],
    reference: ['对照终端与浏览器的出口', '/cli'],
  },
  'webrtc-leak-test': {
    heading: '对照网页和 WebRTC 的公网地址',
    steps: [
      '先记下网页通过 HTTP 看到的出口。WebRTC 会尝试向 STUN 服务获取从网络外部观察到的地址。',
      '分别看国内与国外节点的返回。优先比较同一协议族。只有 IPv4 网页回显时，出现 IPv6 候选需要另查双栈路径。',
      '结合自己的分流预期判断。若国外节点看到额外公网地址，先核对浏览器隐私设置和实际线路，再在同一浏览器复测。',
    ],
    example: {
      title: '国内 STUN 多出一个地址，国外节点与网页一致',
      observation:
        '5 个探测节点中有 3 个返回公网地址。国外 STUN 与 HTTP IPv4 一致，国内 STUN 显示另一个地址，网页没有测得 IPv6。',
      interpretation:
        '这符合国内单独分流的一种表现。若你预期所有流量走同一路径，仍值得核查。没有回复的两个节点不参与一致性判断。',
    },
    questions: [
      [
        '只看到 .local 名称代表什么？',
        '这是浏览器可能使用的本地候选标识。仅凭这个名称无法判断外部 STUN 服务能看到哪些公网地址。',
      ],
      [
        '网页与 STUN 一致，其他应用也一样吗？',
        '本次结果只覆盖当前浏览器成功返回的探测。桌面应用、手机应用和终端可能分别选择不同的网络路径。',
      ],
      [
        '重复检测的回显节点数量变了怎么办？',
        '先比较两轮都成功的节点和协议族，再看地址是否改变。单次超时减少的是观测范围，不能直接当作公网地址变化。',
      ],
    ],
    reference: [
      'STUN 协议的地址观测原理（RFC 8489）',
      'https://www.rfc-editor.org/rfc/rfc8489.html',
    ],
  },
  'dns-leak-test': {
    heading: '怎样看 DNS 解析器和出口地区？',
    steps: [
      '先确认浏览器当前的网页出口。页面通过第三方回显服务观察本次域名查询经过的递归解析器，结果可能只覆盖其中一部分。',
      '先比较服务商，再比较地区。公共 DNS 可以在多个城市提供服务。同一家服务商返回多个解析地址时，逐个地址的变化未必意味着换了网络。',
      '若出现预期外的服务商，可先检查浏览器的安全 DNS 和系统 DNS 设置。每次只改一项，重新检测后对照结果。',
    ],
    example: {
      title: '出现了 7 个解析器，是否有 7 条线路？',
      observation:
        '一次浏览器自检返回了 7 个解析地址，服务商都识别为 Cloudflare DNS，网页出口和已识别的解析器地区同为美国。',
      interpretation:
        '列表记录的是参与解析的服务器。这次观测没有发现服务商差异，也不能用解析器数量推算用户的出口数量。',
    },
    questions: [
      [
        '为什么开启安全 DNS 后还能看到解析器？',
        '加密传输和解析器身份是两件事。域名仍需由服务器处理查询，看到服务商名称本身无法说明传输是否加密。',
      ],
      [
        '解析器显示异地就一定有问题吗？',
        '先查是否为公共解析服务，以及定位信息是否完整。如果你原本指定了某个服务商，实际观察到另一家，优先核对配置与网络切换情况。',
      ],
      [
        '为什么页面提示“未获得有效 DNS 回显”？',
        '第三方探测服务可能超时或被当前网络阻止。没有有效样本时无法判断解析路径，可在连接稳定后再试。',
      ],
    ],
    reference: ['递归解析器如何处理查询', 'https://www.cloudflare.com/learning/dns/what-is-dns/'],
  },
  'ipv6-test': {
    heading: 'IPv6 检测要看哪几条路径？',
    steps: [
      '先看 IPv4 回显，确认本次浏览器测试至少能取得一条公网路径。再单独查看只提供 IPv6 的测试目标。',
      '核对国内双栈站点是否观察到 IPv6。只有这一项返回时，说明在某条路径上测到了 IPv6，其他路径的连通性仍然未知。',
      '同一设备切换到其他 Wi-Fi 或蜂窝网络后可以重新测。比较时分别记录对应站点、协议族和是否回显。',
    ],
    example: {
      title: 'IPv4 有结果，两个 IPv6 栏位都为空',
      observation:
        '本次测试取得了公网 IPv4。IPv6 专用站点和国内双栈站点均未返回 IPv6 地址，页面显示“本次未测得”。',
      interpretation:
        '只能确认该轮没有观测到公网 IPv6。单次结果无法区分设备设置、上游网络能力和目标服务不可达。',
    },
    questions: [
      [
        '浏览器能打开网站，为什么 IPv6 仍然未测得？',
        '双栈网站在 IPv6 路径不通时仍可能通过 IPv4 打开。网页可访问本身不足以确认使用了 IPv6。',
      ],
      [
        '系统里已经有 IPv6 地址，为什么这里没显示？',
        '设备接口上的地址和目标站点实际看到的公网地址是两种观测。请检查当前网络的 IPv6 连通性，并区分本地链路地址和公网地址。',
      ],
      [
        'IPv4 和 IPv6 的地区不一样，下一步查什么？',
        '如果两边都有地址，分别查询两个地址的定位来源。再查看实际访问的站点回显了哪种地址，避免拿两个协议族的地址直接比较。',
      ],
    ],
    reference: [
      '双栈客户端如何选择连接路径（RFC 8305）',
      'https://www.rfc-editor.org/rfc/rfc8305.html',
    ],
  },
  'en/residential-ip-check': {
    heading: 'How to verify a residential IP claim',
    steps: [
      'Start with the network role. A carrier can operate a backbone, enterprise links and home broadband under different network numbers.',
      'Compare the allocation and registry record with the provider named in your order. When the record is missing, the optional registry lookup sends the address directly to the registry.',
      'Review reverse DNS alongside the other checks. A hostname alone cannot confirm the subscriber type. Save the redacted summary before contacting the provider.',
    ],
    example: {
      title: 'A reputation score of 85 on a backbone network',
      observation:
        'An address announced by NTT America on AS2914 scored 85 out of 100. The network role conflicted with a residential claim. The registry response did not establish the type of last-mile access.',
      interpretation:
        'Ask the provider for evidence of the access product it delivered. The reputation score alone cannot settle that question.',
    },
    questions: [
      [
        'What does an unconfirmed result mean?',
        'The available checks do not establish the connection type. Look for missing registry information or an unverified reverse DNS record before drawing a conclusion.',
      ],
      [
        'Can I test an address other than my own?',
        'Enter a public IPv4 or IPv6 address in the lookup field. That checks the address itself. It cannot test the browser, DNS or WebRTC behavior of a remote device.',
      ],
      [
        'Does a matching organization prove exclusive use?',
        'A matching organization is evidence about allocation. It cannot establish how many customers share an exit or whether a provider has assigned an address exclusively to you.',
      ],
    ],
    reference: [
      'How IANA maps IPv4 ranges to registry services',
      'https://www.iana.org/assignments/rdap-ipv4',
    ],
  },
  'en/ip-leak-test': {
    heading: 'How to read a browser IP leak test',
    steps: [
      'Start with the HTTP address visible to a website. Check whether IPv4 and IPv6 each produced a public address before comparing routes.',
      'Compare STUN observations with HTTP addresses from the same family. Check whether a regional difference matches your intended routing.',
      'Read DNS results separately. A resolver handles DNS queries on your behalf. Its address can differ from the public address of your browser.',
    ],
    example: {
      title: 'Three STUN replies and two different paths',
      observation:
        'In a browser run, three of five STUN endpoints returned public addresses. Global STUN matched the HTTP IPv4 exit. A mainland China endpoint returned a different address. The test observed no IPv6 address.',
      interpretation:
        'Regional routing could account for this pattern. Verify it against your intended configuration. The two endpoints that did not reply leave a gap in coverage.',
    },
    questions: [
      [
        'Does a missing STUN response mean there is no leak?',
        'No. A browser policy, a network restriction or a timeout can prevent a useful response. The result stays inconclusive until a comparable public address is available.',
      ],
      [
        'Can a DNS provider have more than one address?',
        'Yes. Compare the provider names and the networks you expect to use. A changing resolver count alone is weak evidence of a route change.',
      ],
      [
        'Will the test also verify my desktop apps?',
        'It covers this browser only. Applications can have separate network settings. Confirm the affected app on the same device before attributing an error to a network change.',
      ],
    ],
    reference: [
      'How STUN observes a mapped address (RFC 8489)',
      'https://www.rfc-editor.org/rfc/rfc8489.html',
    ],
  },
  compare: {
    heading: '怎样把一次正常连接留作对照？',
    steps: [
      '确认目标服务正常后，在首页点“固定正常状态”，或在本页固定本次检测。浏览器只保留一份固定记录，重新固定会替换它。',
      '换网后主动点“重新检测”，再勾选“只看变化”。先比较公网出口、地区和网络归属，再看分流、WebRTC 与 DNS 服务商。',
      '如果两次使用不同评分版本，分数行会标为不可比。先看双方都有观测的字段，缺项不算改善，也不算恶化。',
    ],
    example: {
      title: '解析器从 12 个变成 11 个，线路变了吗？',
      observation:
        '连续两次本机自检中，DNS 回显数量相差 1 个。两轮都观察到 Cloudflare DNS 和 Google Public DNS，网页出口与网络归属相同。',
      interpretation:
        '工具按服务商去重后比较，单纯的地址轮换不会被记成服务商变化。若只有某个应用报错，还需要到该应用的专项页核对。',
    },
    questions: [
      [
        '固定记录和最近一次检测有什么区别？',
        '最近一次检测会随复测而变化。固定记录由你选定，即使又测了多次，仍可回到当时正常的那条记录。',
      ],
      [
        '为什么两边地址看起来一样，却提示变化？',
        '打码会隐藏部分数字。比较使用完整地址，在适合查看的环境中可以点“显示地址”核对，分享前请恢复打码。',
      ],
      [
        '换了浏览器还能找到同一份记录吗？',
        '不能自动同步。记录只保存在原浏览器的本地存储中，清空历史会一并删除。仅取消固定时，普通历史记录仍可保留。',
      ],
    ],
    reference: ['查看当前网络的多站出口', '/ip-outbound-test'],
  },
  benchmarks: {
    heading: '怎样读 IP 评分的回归测试结果？',
    steps: [
      '先看数据日期、规则版本和样本版本。即使使用同一批地址，不同日期的离线名单也可能不同。',
      '分类列统计落在允许类型集合内的样本，分数列统计符合预设区间的样本。两列分别计算，分母都是这一组的样本数。',
      '复查争议结果时，先找对应网络类型，再看这组有多少样本。固定样本用于发现规则回退，无法代表所有新出现的地址。',
    ],
    example: {
      title: '小样本通过，能说明多少问题？',
      observation: `本版移动网络组有 ${benchmark.groups.mobile.total} 条样本，其中 ${benchmark.groups.mobile.type} 条分类符合预期。住宅宽带组有 ${benchmark.groups.residential.total} 条样本，其中 ${benchmark.groups.residential.type} 条分类符合预期。`,
      interpretation:
        '比较两个类别时要保留各自的分母。只看通过比例会掩盖样本数量和覆盖范围的差异。',
    },
    questions: [
      [
        '为什么没有全网准确率？',
        '这些地址参与过规则校准。估计真实误报率和漏判率还需要独立、已核实、没有参与校准的样本，并单独报告未知项。',
      ],
      [
        '为什么我实时查到的分数有差异？',
        '这份快照只使用指定日期的离线数据。实时查询还可能获得在线名单和登记信息。先核对报告时间与扣分来源。',
      ],
      [
        '发现分类与实际线路不符，应该反馈什么？',
        '请提供检测时间、当前分类、你认为不一致的字段和可核验的公开依据。提交前请去掉订单号、账号、凭据和其他个人资料。',
      ],
    ],
    reference: ['查看 IPQC 的评分规则与数据来源', '/methodology'],
  },
};
