import {
  CLEAN_BACKBONE_SCORE,
  SCORING_CONSTANTS,
  SCORING_TIERS,
} from '@/lib/scoring/rules-metadata';
import type { ToolId } from './catalog';
import benchmark from './benchmark.json';

export type ReadingId = ToolId | 'compare' | 'benchmarks' | 'en/benchmarks';

export interface ReadingMatrix {
  title: string;
  headers: [string, string, string];
  rows: [string, string, string][];
}

export interface Reading {
  heading: string;
  steps: [string, string, string];
  matrix?: ReadingMatrix;
  example: { title: string; observation: string; interpretation: string };
  questions: [question: string, answer: string][];
  reference: [label: string, url: string];
}

// Results of separate, dated checks. Keep these explanations server-rendered and
// independent of the visitor's live report, browser storage and analytics.
export const examplesDate = '2026-12-13';

export const readings: Record<ReadingId, Reading> = {
  'residential-ip-check': {
    heading: '住宅 IP 怎么核验？看懂网络角色和接入证据',
    steps: [
      '先看第一关「网络角色」与 ASN。同一运营商常同时运营家庭宽带、政企专线和骨干转接网（如 NTT 下属宽带接入 ASN 与骨干转接网 AS2914 角色完全不同），不能只看品牌名就判为家宽。',
      '再看第二关「网段归属」与第三关「登记内容」。若缺少细粒度 RDAP 记录，可点「补查注册局」由浏览器直连官方 RIR 核对网段描述；若表层是宽带 ASN 而子网转租给主机或租赁商，系统会标为冲突或未确认。',
      '最后看第四关「反向解析（PTR）」与正向回验（FCrDNS）。家庭宽带常见接入域名样式并能正向解析回原公网地址；任意一项冲突或缺失时保留未确认，可补查注册局或保存脱敏报告记录时间、结论与依据。',
    ],
    matrix: {
      title: '四关证据对照与家宽验收判断',
      headers: ['核验维度', '支持住宅接入的常见特征', '常见冲突或需复核信号'],
      rows: [
        [
          '网络角色（ASN）',
          '标注为家庭或接入宽带运营商，无数据中心与骨干转接标签',
          '命中商业机房、骨干转接、教育网、移动蜂窝或共享隧道',
        ],
        [
          '网段归属（前缀与转租）',
          '网段分配主体与宣称宽带商一致，未见租赁商或主机商转挂',
          '出现已知云托管组织或地址租赁机构转租该子网段的公开记录',
        ],
        [
          'RDAP 登记内容',
          '注册局记录中的组织名称与接入用途描述指向本地宽带业务',
          '登记描述指向托管机房、商业代理池，或补查注册局后仍缺明细',
        ],
        [
          '反向解析与 FCrDNS',
          '存在符合宽带接入特征的主机名，且正向解析能回到该公网 IP',
          '无 PTR 记录、仅见服务器命名格式，或指向机房与公共基础设施后缀',
        ],
        [
          '同段背景与纯净度分',
          '90–100 分且同 /24 邻居干净，仅作为信誉背景辅助参考',
          `骨干网也可得 ${CLEAN_BACKBONE_SCORE} 分，仍需单独核实家庭接入证据`,
        ],
      ],
    },
    example: {
      title: '美国骨干网的 IP 纯净度很高，住宅接入为什么还要核实？',
      observation:
        '2026 年 12 月 13 日复测的 NTT America 样本由 AS2914 宣告。登记和多家定位库都指向美国，公开记录可确认运营商和骨干网络角色，未说明该地址分配给了哪类用户。',
      interpretation:
        `按现行规则，仅有骨干网属性扣分时，IP 纯净度为 ${CLEAN_BACKBONE_SCORE} 分，属于极度纯净。要核实家宽，可查看运营商对这个子网段的用途说明，例如是否明确用于家庭宽带用户。`,
    },
    questions: [
      [
        '商家宣传的“双 ISP”到底指什么？',
        '商家常用这个说法描述不同商业资料库或路由记录中都显示消费类运营商标记。即使两项资料一致，也不能据此数出物理线路数量，更无法替代四关证据证明真实家庭接入或独享属性。',
      ],
      [
        '四关结果出现“还不能确认是住宅宽带”应该怎么看？',
        '先看哪一项缺少公开证据。如果只是在线缓存缺少注册局明细，可先点击“补查注册局”；若官方 RDAP 仍缺细粒度用途描述或无 PTR 记录，缺失本身不能直接证明接入类型不符，缺证据时保留未确认，可补查注册局或保存脱敏报告。',
      ],
      [
        '怎样保存或分享脱敏验收结果而不泄露隐私？',
        '展开页面底部的脱敏验收单即可复制文本摘要。摘要仅保留四项结论、网络角色与排查边界，不会附带查询地址，便于留档复查。',
      ],
      [
        'IPv6 地址也可以使用四关规则验真家宽吗？',
        '可以输入公网 IPv6 核对网络角色、网段归属与 RDAP 登记内容，但 IPv6 不套用 IPv4 的 /24 邻居统计，且部分运营商只为整段分配做粗粒度登记，因此出现未确认的比例往往高于 IPv4。',
      ],
      [
        '为什么挂在电信运营商 ASN 下的网段仍会被判为转租冲突？',
        '部分托管商或地址租赁机构会从大型电信运营商租用子网段并单独广播。此时表层 ASN 看似消费宽带，但直连 RDAP 的细分网段登记与主机名规律已指向托管主体，第二关与第三关会提示冲突。',
      ],
      [
        '四关全部显示“支持”后，能证明全网只有我一个人使用吗？',
        '不能。公网观测无法识别运营商内部是否存在 NAT 共享、多人合租、动态拨号轮换或后端转发结构，四关全通过仅说明公开网络层线索与家庭接入特征不冲突。',
      ],
    ],
    reference: ['假家宽与骨干网络的样本对照', '/guides/fake-residential-backbone-ip'],
  },
  'native-ip-check': {
    heading: '怎么区分原生 IP、广播 IP 和多地理库定位分歧？',
    steps: [
      '先读区域互联网注册管理机构（RIR）记录里的国家代码。ARIN、RIPE NCC、APNIC、LACNIC 或 AFRINIC 中的登记国描述地址资源的合法分配归属，本身不能直接当作设备当前的物理机房位置。',
      '再逐行比较多个独立地理定位库的国家与城市字段。若登记国与全部定位库国家相同但城市不同，属于常见的城市级分歧；若国家字段本身也不一致，应保留每家来源的原始结论。',
      '本站用“广播 IP”标注登记国与实际定位国不一致的跨区路由现象。仅靠跨区对照无法还原一条前缀的历次搬迁或转租历史，验收指定城市线路时仍需补充机房与接入资料。',
    ],
    matrix: {
      title: '登记国与地理库对比常见组合解读',
      headers: ['核对组合状态', '页面标注结论', '常见技术成因与核查动作'],
      rows: [
        [
          'RIR 登记国与全部地理库国家、城市一致',
          '同国 · 定位一致',
          '资源登记与路由使用地吻合，可继续核对网络角色是否为机房或宽带接入',
        ],
        [
          'RIR 登记国与地理库国家一致、城市不同',
          '同国 · 城市有分歧',
          '各定位库对骨干汇聚点与末梢城市更新节奏不同，验收指定城市需额外核验',
        ],
        [
          'RIR 登记国不同于地理库一致定位国',
          '跨国广播 IP',
          '常见于跨国托管商调拨或海外转租前缀，按登记国校验地区的平台可能出现偏差',
        ],
        [
          '多家地理定位库返回不同国家代码',
          '不同定位库的国家记录有分歧',
          '网段近期跨区迁移或部分数据库更新滞后，需结合登记分配日期确认当前归属',
        ],
        [
          'Anycast 公共基础设施（如 1.1.1.1）',
          '多地服务 · 暂无法单区判定',
          '同一地址由全球多个边缘节点同时公告，单一城市定位不能代表固定所在位置',
        ],
      ],
    },
    example: {
      title: '同一个 AS2914 地址，为什么一个库显示芝加哥、另一个显示华盛顿？',
      observation:
        '在 2026-12-13 的公开样例测试中，AS2914 地址的 RIR 登记国为 US，DB-IP Lite 指向 Chicago，ipwho.is 指向 Washington，三个独立定位来源返回的国家代码均为 US。',
      interpretation:
        '该结果支持“登记国与定位国同属美国”，但城市层面仍存在定位库分歧。若接入要求明确限定具体城市而非仅限国家，单凭其中某一个定位库的城市名不足以完成验收。',
    },
    questions: [
      [
        '同国原生 IP 就一定是住宅宽带吗？',
        '不是。原生与广播只比较登记地和定位地是否同国；许多大型云厂商（如 AWS 本土机房）也是登记国与使用国一致的原生机房 IP，住宅属性必须另外查看网络角色与四关证据。',
      ],
      [
        '为什么公共 DNS 或 CDN 节点在原生检测中会显示“无法判定”？',
        '像 1.1.1.1 这类 Anycast 地址在全球多个区域同时由不同机房提供服务，强行将某个定位库的城市当作唯一物理落地点会误导对实际连接位置的判断。',
      ],
      [
        '不同检测网站显示的国家不一样，先排查哪一步？',
        '先确认两个网站收到的公网出口地址是否完全相同，排除浏览器分流导致对照对象不同的情况；确认地址一致后，再区分哪一方读取的是 RIR 登记国、哪一方读取的是商业定位库。',
      ],
      [
        '为什么部分主机商的 VPS 经常显示为跨国广播 IP？',
        '跨国主机商往往在注册地申请整段地址资源，再把其中一部分子前缀调拨到其他国家的机房公告。这种做法在路由上合规，但会使 RIR 登记国与实际定位国出现差异。',
      ],
      [
        'IPv6 地址支持原生 IP 与广播 IP 查询吗？',
        '支持。页面会同时读取 IPv6 前缀的 RIR 登记国与多地理库记录，但部分商用地理库对 IPv6 的城市级细分覆写不如 IPv4 密集，城市字段缺失更为常见。',
      ],
      [
        '遇到数据库把刚迁入的新网段标错国家，应该如何核实？',
        '可先比对结果页不同定位来源的更新时间与 RIR 分配记录，查看是否属于新近变更引起的同步延迟；若掌握公开可查的注册局证据，也可参考本站纠错通道反馈。',
      ],
    ],
    reference: ['Cloudflare 公共 DNS 的多地节点说明', 'https://developers.cloudflare.com/1.1.1.1/'],
  },
  'ip-blacklist-check': {
    heading: 'IP 黑名单查询先看有效回复数，再区分策略名单与滥用记录',
    steps: [
      '先确认待查地址是当前浏览器的公网出口，还是输入框指定的服务器 IP。排查邮局退信或 API 拒信时，必须查询真正发起出站连接的服务器地址，而不是本地管理电脑的出口。',
      '在实时 DNSBL 板块分别核对有效回复、命中与未响应数量。明确未命中、对方节点拒绝查询、以及超时无回复代表三种完全不同的结果，未响应的名单绝不能视作已通过验证。',
      '勾选“只看命中”逐项核对名单名称与类别。限制家庭宽带直接投递邮件的策略提示、记录攻击与僵尸网络的恶意清单、以及 IPsum 等离线情报需要拆开评估，不可混为一谈。',
    ],
    matrix: {
      title: '黑名单命中类别与实际风险优先级',
      headers: ['名单类别或来源', '代表记录示例', '实际含义与核查建议'],
      rows: [
        [
          '邮件策略名单（Mail Policy）',
          'Spamhaus PBL / 动态接入提示',
          '提示该网段不宜直接自建邮件服务器发信，不代表网页浏览或普通访问存在滥用',
        ],
        [
          '垃圾邮件与退信黑名单',
          'SpamCop / UCEPROTECT',
          '近期观测到垃圾邮件或异常群发行为；自建发信服务需先排查日志再申请移除',
        ],
        [
          '主机攻击与恶意扫描名单',
          'Blocklist.de / DroneBL',
          '记录过暴力破解、Web 攻击、僵尸网络或开放代理转发，通常会带来较高信誉扣分',
        ],
        [
          '离线聚合威胁情报',
          'IPsum / Bitwire / Spamhaus DROP',
          '多份公开恶意情报定期汇总的离线名单，命中多个来源说明近期或同网段滥用频发',
        ],
        [
          '查询失败或拒绝响应',
          'refused / error（无有效回复）',
          '部分公开节点限制递归速率或暂时超时，不计入已核验项，建议稍后复测确认',
        ],
      ],
    },
    example: {
      title: '0 项命中，为什么 9 项适用查询里仍有 3 项没查清？',
      observation:
        '在 2026-12-13 使用公共 DNS 地址 1.1.1.1 实测时，9 项适用实时 DNSBL 中共有 6 项返回有效未命中结果，离线名单命中 0 项，另有 3 项实时列表未返回有效应答。',
      interpretation:
        '严谨表述只能写为“6 项已回复且未见命中，另有 3 项未查清”。单次测试既不能替未回复的名单背书，也无法对外部平台的账号安全作任何担保。',
    },
    questions: [
      [
        'DNSBL 黑名单检测和 DNS 泄露检测有什么区别？',
        'DNSBL 查询一个公网 IP 是否被安全或反垃圾机构列为异常源；DNS 泄露检测则观察当前浏览器解析域名时使用了哪些递归解析器。两者的测试对象、协议方向与用途完全不同。',
      ],
      [
        '为什么某些 IP 命中了名单却没有在总分里扣分？',
        '部分记录（如 Spamhaus PBL）仅用于标明家庭动态宽带不适合直接向外部邮局投递邮件。在接入网段上单命中这类邮件策略提示时不会当成恶意攻击扣分，避免误伤正常家宽。',
      ],
      [
        '复测时原本命中的黑名单消失了，说明已经被正式移除吗？',
        '请核对明细表中那张名单的状态究竟是明确“未命中”，还是变成了“无有效回复”或“拒绝查询”。只有成功返回未命中应答，才可说明公开列表已更新；最终以名单官网查询为准。',
      ],
      [
        '为什么 IPv6 地址在很多实时黑名单里显示“不适用”？',
        '大量传统反垃圾与攻击黑名单主要按 IPv4 地址建立反查区，对 IPv6 前缀的支持度尚不完整。因此检查双栈主机时，需要把 IPv4 与 IPv6 分别查询且留意各自支持项数量。',
      ],
      [
        '干净 IP 未来还会重新进入黑名单吗？',
        '会。黑名单按小时或按天持续刷新；只要同一主机或同段出口出现开放代理、弱口令爆破或自动化恶意请求，很快就会被 Blocklist.de、DroneBL 或 IPsum 重新收录。',
      ],
      [
        '确认命中滥用名单后，应该去哪里查看具体触发原因和申诉入口？',
        '可根据命中项名称前往 Spamhaus、Blocklist.de 或 DroneBL 等维护机构的官方查询页，输入公网 IP 查看具体返回码与入库时间，在修补安全隐患后再按官方指引申请除名。',
      ],
    ],
    reference: [
      'Spamhaus 对邮件策略名单 PBL 的解释',
      'https://www.spamhaus.org/blocklists/policy-blocklist/',
    ],
  },
  'vps-ip-check': {
    heading: '拿到新 VPS 后，怎样按步骤完成交付质量验收？',
    steps: [
      '从云服务商控制台复制刚分配给实例的公网 IPv4 或 IPv6 并填入上方查询框。若直接在个人电脑打开本页而不输入地址，默认测的是你本地电脑的浏览器出口，而非新开通的远端主机。',
      '核对交付云厂商、定位国家、RIR 登记国与反向解析（PTR）。云服务器识别为“数据中心/机房”属正常属性，此时重点排查机房地区是否与下单机房一致、是否跨国广播及是否支持设置 PTR。',
      '将“当前 IP 名单记录”与“同 /24 邻居背景”拆开评估。若本机干净但同段邻居已有大量地址被标记，说明网段历史环境偏杂；可展开脱敏验收单保存检测时间、名单来源与记录。',
    ],
    matrix: {
      title: '新购 VPS 验收四维度检查表',
      headers: ['验收维度', '理想新机交付状态', '遇到异常时的对应处理'],
      rows: [
        [
          '交付地区与原生/广播',
          'RIR 登记国与多地理库定位均与选购机房所在国家一致',
          '若出现跨国广播并影响业务地区判断，可对照登记记录与多地理库差异评估是否切换至本土分配网段',
        ],
        [
          '云厂商与网络归属',
          '明确归属目标云商或主机商 ASN，无商业匿名隧道标记',
          '若被历史库标为 VPN 或共享代理出口，评估是否更换同区其他实例',
        ],
        [
          '当前 IP 黑名单命中',
          '已回复的实时 DNSBL 与离线威胁名单命中数均为 0',
          '若开机即命中攻击或代理滥用记录，核对名单来源与记录时间，无法据此判断责任人',
        ],
        [
          '同 /24 邻居污染背景',
          '同网段 256 个地址中被离线威胁库标记的邻居数量为 0 或极低',
          '若同 /24 邻居大量命中，部分按网段风控的服务可能连带收紧验证',
        ],
        [
          '反向解析（PTR）',
          '存在规范机房 PTR 记录，或确认控制面板支持自助修改',
          '需搭建邮局或验证主机名时，先检查控制面板是否已配置规范的 PTR 反向解析与正向回验',
        ],
      ],
    },
    example: {
      title: 'Vultr AS20473 样例同属机房段，为什么仍然值得做一次完整验收？',
      observation:
        '在 2026-12-13 对 Vultr（AS20473）公开样例复测时，IP 纯净度为 77 分，登记国与三个地理库定位均为 US，9 项实时名单全部有效回复且命中 0 项，同 /24 网段内被标记的邻居数为 0。',
      interpretation:
        '同为云机房，干净机房与高滥用机房在实际表现上差异显著。该报告可用于核对交付地区、黑名单清白度与邻居环境，但本页不检测实例带宽、路由丢包率、端口开放或 SSH 登录状态。',
    },
    questions: [
      [
        '新购 VPS 分数只有 75–85 分，是不是买到了脏 IP？',
        '不是。干净云主机与常规 VPS 仅因数据中心 ASN 属性就会扣去机房基础分，通常落在 75–85 分。只要当前 IP 没有命中恶意黑名单且同 /24 邻居干净，就属于正常干净机房水平。',
      ],
      [
        '为什么在个人电脑打开页面看到的 IP 和云面板里的不一样？',
        '网页默认探测当前浏览器的上网出口。请在上方输入框粘贴云控制台中的服务器公网地址后点查询，此时结果栏会标明“指定查询”；也可在服务器上通过命令行对比核实。',
      ],
      [
        '服务器同时分到了 IPv4 和 IPv6，只查 IPv4 够吗？',
        '不够。IPv4 与 IPv6 往往隶属不同的路由前缀、地理库记录与名单支持范围，分别核对两个地址才能确认双栈交付地区与反向解析是否都符合预期。',
      ],
      [
        '为什么刚开的机器啥也没装就命中了黑名单？',
        '公有云和 VPS 供应商会回收旧用户释放的 IPv4 地址并重新分配。如果上一任租户曾把该地址用于扫描、弱口令爆破或开放代理，黑名单与离线情报库可能需要数天到数周才会过期淘汰。',
      ],
      [
        '同 /24 邻居被标记很多，一定代表这台机器本身发过恶意流量吗？',
        '不代表。邻居数统计的是同网段内其他地址在离线情报中的记录，本机是否被滥用仍以当前 IP 的逐项名单与四关详情为准；但高污染网段在面对按网段加权的风控时更易遇到额外验证。',
      ],
      [
        'IPv6 VPS 为什么不展示同 /24 邻居统计？',
        'IPv4 的 /24 网段只有 256 个地址，适合做邻近主机风险评估；而 IPv6 单一标准子网通常为 /64，地址数量极其庞大，不能直接沿用 IPv4 的 /24 统计口径。',
      ],
      [
        '新购 VPS 能在 Linux 终端直接做 IP 纯净度检测吗？需要下载第三方 IP 检测脚本吗？',
        '不需要下载或执行第三方远程脚本。SSH 登录服务器后直接运行 curl -4 https://ipqc.cc 与 curl -6 https://ipqc.cc，即可通过单次只读 HTTP 请求获取当前主机的纯净度分值、机房归属、RIR 原生/广播状态与黑名单摘要，零依赖且不改动服务器任何文件；需要核对浏览器与终端出口差异时也可前往 /cli 页面对比。',
      ],
    ],
    reference: ['查看各类网络的评分样本', '/guides/ip-purity-score-levels'],
  },
  'tiktok-ip-check': {
    heading: 'TikTok IP 检测与环境自查怎么看？三步区分网络事实与平台风控',
    steps: [
      `先看网络角色、4 关住宅核验与有效源覆盖数。若有效独立数据源少于 ${SCORING_CONSTANTS.minEvidenceCount} 个，本页显示「证据不足」而不会强行打分；同时区分邮件策略名单（如 Spamhaus PBL 计 0 分）与真实攻击或代理滥用记录。`,
      '再查原生/广播、同 /24 邻居污染与公开扣分硬上限账单，逐项摊开云机房、公共 VPS、子段外租与商业 VPN 的真实扣分，避免把常规企业云机房与共享匿名出口混为一谈。',
      '建议在新设备安装客户端前先用本机模式核对，确认稳定出口后固定使用，查看 WebRTC、DNS、IPv6 双栈分流、目标市场时区差与本地指纹自洽（0 字节指纹上传）。若排查直播低画质或断流，需另测上行带宽与抖动；指定 IP 验货模式可导出脱敏验收单留存退换凭证。',
    ],
    matrix: {
      title: '纯净度与风险分档（含证据不足第 7 态，对齐公开规则真源）',
      headers: ['风险/纯净分档（纯净分）', '典型网络与触发特征', 'TikTok 运营核验要点'],
      rows: [
        [
          `${SCORING_TIERS[0].range} ${SCORING_TIERS[0].shortLabel}（风险 ${SCORING_TIERS[0].riskRange}）`,
          `住宅宽带（0）、未确认运营商（${SCORING_CONSTANTS.ispUnverified.delta}）、移动 CGNAT（${SCORING_CONSTANTS.mobileCgnat.delta}）或骨干网（${SCORING_CONSTANTS.backboneTransit.delta}）；PBL 豁免计 0`,
          '信誉背景良好；仍需结合 4 关住宅核验与设备、账号环境排查',
        ],
        [
          `${SCORING_TIERS[1].range} ${SCORING_TIERS[1].shortLabel}（风险 ${SCORING_TIERS[1].riskRange}）`,
          `干净企业云或 Anycast（${SCORING_CONSTANTS.datacenter.delta}）或私密中继（固定 ${SCORING_CONSTANTS.applePrivateRelay.fixedScore} 分），0 黑名单`,
          '机房本身干净但非住宅宽带，慎作本土住宅宣称',
        ],
        [
          `${SCORING_TIERS[2].range} ${SCORING_TIERS[2].shortLabel}（风险 ${SCORING_TIERS[2].riskRange}）`,
          `公共 VPS（${SCORING_CONSTANTS.datacenter.delta} 叠 ${SCORING_CONSTANTS.dirtyVps.delta}，上限 ≤${SCORING_CONSTANTS.dirtyVps.cap}）、子段外租（≤${SCORING_CONSTANTS.subleasedHosting.cap}）、跨区广播（${SCORING_CONSTANTS.broadcastIp.delta}）或轻度邻居波动`,
          '重点核查外租子段与原生地区差，留存脱敏单核对退换条款',
        ],
        [
          `${SCORING_TIERS[3].range} ${SCORING_TIERS[3].shortLabel}（风险 ${SCORING_TIERS[3].riskRange}）`,
          `商业 VPN（${SCORING_CONSTANTS.vpnConfirmed.delta}，上限 ≤${SCORING_CONSTANTS.vpnConfirmed.cap}）、单源 DNSBL（≤${SCORING_CONSTANTS.dnsbl.capSingle}）、ASN 机器比 ≥${Math.round(SCORING_CONSTANTS.asnHighBotTraffic.minBotRatio * 100)}%（${SCORING_CONSTANTS.asnHighBotTraffic.delta}）`,
          '共享匿名出口特征明显，登录前复核账单与验证循环',
        ],
        [
          `${SCORING_TIERS[4].range} ${SCORING_TIERS[4].shortLabel}（风险 ${SCORING_TIERS[4].riskRange}）`,
          `开放/Bot 代理（${SCORING_CONSTANTS.proxyConfirmed.delta}，上限 ≤${SCORING_CONSTANTS.proxyConfirmed.cap}）、多源 DNSBL、ASN-DROP 或重度 /24 污染`,
          '代理滥用或连坐信号较重，购前宜核对命中项后申请更换',
        ],
        [
          `${SCORING_TIERS[5].range} ${SCORING_TIERS[5].shortLabel}（风险 ${SCORING_TIERS[5].riskRange}）`,
          `Tor 出口（${SCORING_CONSTANTS.torExit.delta}，上限 ≤${SCORING_CONSTANTS.torExit.cap}）、Spamhaus DROP（${SCORING_CONSTANTS.spamhausDrop.delta}，上限 ≤${SCORING_CONSTANTS.spamhausDrop.cap}）或 IPsum ≥${SCORING_CONSTANTS.ipsum.extreme.minHits} 源`,
          '极高危恶意网段，勿用于正式运营；缺源另标「证据不足」',
        ],
      ],
    },
    example: {
      title: '同样 0 黑名单，AWS 52.95.110.1 与 VPN 146.70.116.1 为何相差 31 分？',
      observation:
        '参照 68 条公开基准样本：AWS 52.95.110.1 命中 0 项黑名单、0 异常 /24 邻居，仅扣机房 -15，纯净分 85（风险 15）；M247/Mullvad VPN 146.70.116.1 触发商业 VPN -26（含 ≤58 硬上限规则，实算 100-26-15-5=54）、机房 -15 与广播 -5，纯净分 54（风险 46）。',
      interpretation:
        '对比部分黑箱站（如 ipok 压至 2 星风险、cleanip 给出 73 B），公开扣分账单可直判「常规企业云」与「共享商业 VPN」，避免仅看单分误判质量。',
    },
    questions: [
      [
        '用 Chrome 查看 TikTok 源码里的 locationCreated 能判断当前 IP 地区或风控吗？',
        '不能。实地解析 TikTok 公开网页结构确认，locationCreated 位于预加载推荐视频对象（itemList）内，反映的是某条视频创建地区，并非当前请求 IP 地区（后者为 app-context.region），更不反映纯净度、欺诈分或限流状态。',
      ],
      [
        '如何区分真住宅与商家宣传的伪双 ISP 静态住宅 IP？',
        '双 ISP 不是官方认证标准，也无法证明独享或真住宅。部分商家会用机房段或外租子段冒充住宅，应结合本页 4 关核验（网络角色、网段归属、RDAP、PTR）及多地理库交叉核对，并导出脱敏验收单在退换窗口内复核。',
      ],
      [
        '检测出现 Spamhaus PBL 命中，是不是说明 IP 被 TikTok 拉黑了？',
        '不是。Spamhaus PBL 是限制动态宽带直接发 SMTP 邮件的策略名单，大量正常家庭宽带与移动网络也会命中。本页对其计 0 扣分；真正需要警惕的是 XBL、DROP、商业 VPN/代理与多源实时黑名单命中。',
      ],
      [
        '多账号或店铺使用同一 /24 网段的 IP，一定会导致连坐封号吗？',
        '不一定，真实小区宽带也会共享同一 /24 网段。但若同段邻居密集命中威胁名单，或批量账号叠加相似设备指纹、操作节奏与主体资料，风险会显著上升；本页单独展示 /24 邻居背景（IPv6 不套用 /24）。',
      ],
      [
        '这个工具能通过 TikTok 用户名反查别人的真实 IP 地址吗？',
        '不能。TikTok 流量经由官方服务器中转，用户之间不发生 P2P 直连，宣称输入用户名可查他人 IP 的网站多为钓鱼或骗局。本页仅检测你当前出口或你主动输入的公网 IPv4/IPv6 地址。',
      ],
    ],
    reference: ['查看 68 条公开基准样本', '/benchmarks'],
  },
  muse: {
    heading: 'Muse IP 检测与开放地区自查怎么看？三步区分网络环境与账号门槛',
    steps: [
      `先查开放地区快照、网络角色与有效数据源覆盖数（不足 ${SCORING_CONSTANTS.minEvidenceCount} 个独立源标「证据不足」，区分 Spamhaus PBL 邮件策略 +0 与真实滥用命中）。`,
      '再看 4 关住宅核验、子段外租警告、原生/广播多库分歧与 /24 邻居污染，并摊开公开扣分与硬上限账单，分清干净企业云、公共 VPS、商业 VPN 与真住宅宽带。',
      '本机模式下复核 WebRTC、DNS、IPv6 双栈分流、时钟/时区自洽与 muse.ai/favicon.ico 连通耗时；切手机 App 易触发二次校验者可在桌面扫码同口径核对；Muse Code CLI 异常请直连 /cli 对比双端出口；指定 IP 验货模式下导出脱敏单留存退换凭证。',
    ],
    matrix: {
      title: '纯净度与风险分档（含证据不足第 7 态，对齐公开规则真源）',
      headers: ['纯净分档（风险分）', '典型网络与触发特征', 'Muse 注册与日常使用核验要点'],
      rows: [
        [
          `${SCORING_TIERS[0].range} ${SCORING_TIERS[0].shortLabel}（风险 ${SCORING_TIERS[0].riskRange}）`,
          `住宅宽带（0）、未确认运营商（${SCORING_CONSTANTS.ispUnverified.delta}）、移动 CGNAT（${SCORING_CONSTANTS.mobileCgnat.delta}）或骨干网（${SCORING_CONSTANTS.backboneTransit.delta}）；PBL 豁免计 0`,
          '信誉背景良好；仍需对照开放地区快照并确认 4 关住宅证据',
        ],
        [
          `${SCORING_TIERS[1].range} ${SCORING_TIERS[1].shortLabel}（风险 ${SCORING_TIERS[1].riskRange}）`,
          `干净企业云或 Anycast（${SCORING_CONSTANTS.datacenter.delta}）或私密中继（固定 ${SCORING_CONSTANTS.applePrivateRelay.fixedScore} 分），0 黑名单`,
          '机房本身干净但非住宅宽带，在 Muse 场景易遇地区误判或视频受限',
        ],
        [
          `${SCORING_TIERS[2].range} ${SCORING_TIERS[2].shortLabel}（风险 ${SCORING_TIERS[2].riskRange}）`,
          `公共 VPS（${SCORING_CONSTANTS.datacenter.delta} 叠 ${SCORING_CONSTANTS.dirtyVps.delta}，上限 ≤${SCORING_CONSTANTS.dirtyVps.cap}）、子段外租（≤${SCORING_CONSTANTS.subleasedHosting.cap}）、跨区广播（${SCORING_CONSTANTS.broadcastIp.delta}）或多库国家分歧（${SCORING_CONSTANTS.geoCountrySplit.delta}）`,
          '重点核查外租子段与登记国偏差，留存脱敏单核对退换条款',
        ],
        [
          `${SCORING_TIERS[3].range} ${SCORING_TIERS[3].shortLabel}（风险 ${SCORING_TIERS[3].riskRange}）`,
          `商业 VPN（${SCORING_CONSTANTS.vpnConfirmed.delta}，上限 ≤${SCORING_CONSTANTS.vpnConfirmed.cap}）、单源 DNSBL（≤${SCORING_CONSTANTS.dnsbl.capSingle}）、ASN 机器比 ≥${Math.round(SCORING_CONSTANTS.asnHighBotTraffic.minBotRatio * 100)}%（${SCORING_CONSTANTS.asnHighBotTraffic.delta}）`,
          '共享匿名出口特征明显，登录前复核账单与地区快照',
        ],
        [
          `${SCORING_TIERS[4].range} ${SCORING_TIERS[4].shortLabel}（风险 ${SCORING_TIERS[4].riskRange}）`,
          `开放/Bot 代理（${SCORING_CONSTANTS.proxyConfirmed.delta}，上限 ≤${SCORING_CONSTANTS.proxyConfirmed.cap}）、多源 DNSBL、ASN-DROP 或重度 /24 污染`,
          '代理滥用或同段连坐信号较重，购前宜申请更换',
        ],
        [
          `${SCORING_TIERS[5].range} ${SCORING_TIERS[5].shortLabel}（风险 ${SCORING_TIERS[5].riskRange}）`,
          `Tor 出口（${SCORING_CONSTANTS.torExit.delta}，上限 ≤${SCORING_CONSTANTS.torExit.cap}）、Spamhaus DROP（${SCORING_CONSTANTS.spamhausDrop.delta}，上限 ≤${SCORING_CONSTANTS.spamhausDrop.cap}）或 IPsum ≥${SCORING_CONSTANTS.ipsum.extreme.minHits} 源`,
          '极高危恶意网段，勿用于正式账号；缺源另标「证据不足」',
        ],
      ],
    },
    example: {
      title: '同样未命中黑名单，真家宽 73.158.x.x（100 分）与机房段 52.95.110.1（85 分）在 Muse 场景差在哪？',
      observation:
        '参照 68 条公开基准样本：Comcast 住宅宽带 73.158.x.x（0 黑名单、0 机房扣分，Spamhaus ZEN 仅作邮件策略提示不扣分）纯净分 100（风险 0）；AWS 干净云 52.95.110.1 同样 0 黑名单、0 异常 /24 邻居，仅扣机房 -15，纯净分 85（风险 15）。',
      interpretation:
        '单纯看「未命中黑名单」或「85 分纯净」容易误判。在风控较严的平台里，数据中心 ASN 本身就是重点审查信号；结合 4 关住宅核验与公开扣分账单，才能把干净机房段与真实住宅宽带彻底分开。',
    },
    questions: [
      [
        '为什么工具里测得出 muse.ai 连通耗时，却读不到 muse.ai 服务端看到的真实 IP？',
        '实测 muse.ai 运行在 Vercel 与 Meta Proxygen 边缘架构上，没有公开的 /cdn-cgi/trace 回显接口（请求返回 HTTP 401），浏览器跨域也无法读取对方日志。因此本页用 favicon.ico（带跨域允许头）测量冷连接首请求与复用连接耗时，并用国内参照加海外参考站推断分流状态，绝不伪造服务端实测 IP。',
      ],
      [
        '机房 VPS 纯净分有 85 分，为什么跑 Meta Muse 还是容易卡注册或视频功能受限？',
        'IP 纯净分衡量的是黑名单与恶意滥用记录，不等于住宅接入属性。干净云厂商段没有攻击历史所以能拿 85 分，但仍带明显数据中心 ASN 标签；面向个人消费者的 AI 智能体对机房与共享段更敏感，需要同时核查本页 4 关住宅核验与子段外租警告。',
      ],
      [
        '注册 Muse 弹出年龄验证或银行卡验证，换一条住宅 IP 能跳过吗？',
        '不能。年龄确认（18+）、绑定已有社交账号或小额信用卡预授权属于 Meta 账号体系的合规身份核验门槛，任何 IP 或代理都无法跳过，反复切换线路反而容易加重异常环境标记。',
      ],
      [
        'Muse Code CLI 报 403 或登录失败，网页端却能打开，怎么排查出口差异？',
        '浏览器遵循系统网络设置，终端 CLI 进程则仅识别当前 Shell 环境变量与双栈路由，两者可能走向完全不同的地区或机房出口。先在本页核对出口地区与纯净度，再点击前往 /cli 运行 2 分钟有效的只读对比命令，确认网页端与终端出口是否一致。',
      ],
      [
        '提示「Muse 已解除关联」或在云浏览器登录主力邮箱被风控，和本地 IP 检测有关吗？',
        '「Muse 已解除关联」多与高频调用、多端异地频繁跳 IP、非官方逆向转接或账号安全保护有关，需优先查看官方通知与申诉入口；而 Muse 内置云浏览器运行在公共海外机房环境中，在其内直接输入主力邮箱密码极易触发第三方平台异常登录保护，与本机浏览器出口是两套独立网络。',
      ],
    ],
    reference: ['查看 68 条公开基准样本', '/benchmarks'],
  },
  'en/tiktok-ip-check': {
    heading: 'How to audit a TikTok IP or proxy in three transparent steps',
    steps: [
      `Verify network role, the four-gate residential check, and live source coverage first. When fewer than ${SCORING_CONSTANTS.minEvidenceCount} independent public sources reply, IPQC marks the lookup Not Scored instead of guessing, and clearly separates mail-policy notices (Spamhaus PBL = 0) from real abuse hits.`,
      'Inspect native vs. broadcast status, /24 neighbor abuse density, and the itemized rulebook ledger. Separate routine cloud ASNs, public VPS pools, subleased hosting ranges, and commercial VPN exits instead of relying on opaque black-box ratings.',
      'Before installing the app on a phone, run self-check mode there to review WebRTC, DNS, IPv6 parity, timezone fit, and local browser integrity (zero fingerprint bytes uploaded); keep one stable exit and test LIVE uplink jitter separately. In lookup mode, export a redacted Markdown report for vendor reviews.',
    ],
    matrix: {
      title: 'Purity & Risk Tiers (Plus Not Scored State)',
      headers: [
        'Purity / Risk Tier',
        'Typical Verified Triggers',
        'Action Before Login or Purchase',
      ],
      rows: [
        [
          '90–100 (Risk 0–10)',
          `Residential (0), unverified ISP (${SCORING_CONSTANTS.ispUnverified.delta}), mobile CGNAT (${SCORING_CONSTANTS.mobileCgnat.delta}), backbone (${SCORING_CONSTANTS.backboneTransit.delta}); PBL = 0`,
          'Strong hygiene baseline; verify four-gate residential clues and device state',
        ],
        [
          '80–89 (Risk 11–20)',
          `Clean cloud or Anycast (${SCORING_CONSTANTS.datacenter.delta}), Private Relay (fixed ${SCORING_CONSTANTS.applePrivateRelay.fixedScore}); 0 blacklists`,
          'Clean hosting, not residential broadband; review before local-shop use',
        ],
        [
          '65–79 (Risk 21–35)',
          `Public VPS (${SCORING_CONSTANTS.datacenter.delta}/${SCORING_CONSTANTS.dirtyVps.delta}, cap <=${SCORING_CONSTANTS.dirtyVps.cap}), subleased (<=${SCORING_CONSTANTS.subleasedHosting.cap}), broadcast (${SCORING_CONSTANTS.broadcastIp.delta})`,
          'Audit sublease and geo gaps; keep redacted notes for swap requests',
        ],
        [
          '50–64 (Risk 36–50)',
          `Commercial VPN (${SCORING_CONSTANTS.vpnConfirmed.delta}, cap <=${SCORING_CONSTANTS.vpnConfirmed.cap}), single DNSBL (<=${SCORING_CONSTANTS.dnsbl.capSingle}), bot ASN >=${Math.round(SCORING_CONSTANTS.asnHighBotTraffic.minBotRatio * 100)}%`,
          'Shared anonymizer traits; expect extra checks and confirm vendor claims',
        ],
        [
          '30–49 (Risk 51–70)',
          `Open/bot proxy (${SCORING_CONSTANTS.proxyConfirmed.delta}, cap <=${SCORING_CONSTANTS.proxyConfirmed.cap}), multi-DNSBL, ASN-DROP, heavy /24 abuse`,
          'Elevated abuse or subnet risk; request a replacement inside refund windows',
        ],
        [
          '0–29 (Risk 71–100)',
          `Tor (${SCORING_CONSTANTS.torExit.delta}, cap <=${SCORING_CONSTANTS.torExit.cap}), Spamhaus DROP (${SCORING_CONSTANTS.spamhausDrop.delta}, cap <=${SCORING_CONSTANTS.spamhausDrop.cap}), IPsum >=${SCORING_CONSTANTS.ipsum.extreme.minHits} feeds`,
          'Critical threat range; avoid for active accounts (missing feeds = Not Scored)',
        ],
      ],
    },
    example: {
      title: 'AWS 52.95.110.1 (85/15) vs. Mullvad VPN 146.70.116.1 (54/46)',
      observation:
        'In our 68-IP open benchmark, AWS 52.95.110.1 logs 0 live blacklists and 0 flagged /24 neighbors, scoring 85 purity / 15 risk (-15 datacenter). M247/Mullvad exit 146.70.116.1 scores 54 purity / 46 risk (VPN -26 with <=58 cap rule, actual 100-26-15-5=54, plus -15 datacenter and -5 cross-region broadcast).',
      interpretation:
        'Publishing every rule prevents black-box extremes (such as 2-star risk on ipok or 73 B on cleanip) so buyers distinguish clean cloud IPs from shared commercial VPN exits before deployment.',
    },
    questions: [
      [
        "Can a TikTok IP checker find someone's IP address from their username?",
        'No. TikTok routes all user traffic through official servers with no peer-to-peer exposure. Third-party sites claiming to trace a handle are scams or phishing traps; this tool checks only your own connection or a pasted public IPv4/IPv6 address.',
      ],
      [
        'How do I spot a spoofed datacenter IP sold as a dual-ISP TikTok proxy?',
        'Surface GeoIP tags are easy to mimic and "dual-ISP" is not an official guarantee of exclusive home broadband. Check our four-gate residential verdict (ASN role, prefix owner, RDAP registry text, and PTR reverse DNS), sublease flags, cross-library geo agreement, and /24 neighbors before trusting vendor claims.',
      ],
      [
        'Should I reject a TikTok proxy after one high score on another checker?',
        'Not automatically. Mobile CGNAT pools and recycled ISP blocks often draw harsh heuristic scores on opaque tools. Review the itemized ledger, ASN type, and live DNSBL abuse hits (ignoring mail-policy lists like Spamhaus PBL) before requesting a replacement inside the refund window.',
      ],
      [
        'Can sharing a /24 proxy subnet link multiple TikTok Shop accounts?',
        'Sharing a /24 block alone does not guarantee suspension, because real consumer neighborhoods share subnets too. Still, concentrated neighbor abuse plus overlapping devices, browsers, emails, bank details, or business records sharply raises linkage risk across shops; keep shop infrastructure cleanly separated.',
      ],
      [
        'Do cross-border sellers logging into Seller Center from home trigger a mismatch?',
        'No. Cross-border Seller Center access from a seller home region is expected for registered cross-border shops. Strict target-market and timezone alignment mainly applies to local-market shops and creator accounts; use the market selector above to compare your exit country without re-running probes.',
      ],
    ],
    reference: ['Inspect 68-IP open scoring benchmarks', '/en/benchmarks'],
  },
  'ip-outbound-test': {
    heading: '如何用多站出口对比找出走了不同线路的网站？',
    steps: [
      '先在面板顶部选定网络预期。若希望浏览器访问所有国内外网站都走同一出口，选择「预期统一出口」；若配置了国内直连与国际分流，切换为「预期国内分流」，使国内外站点各自在组内对比。',
      '查看自动汇总的出口分组卡片。当同协议族出现两个以上出口地址时，点击站点数量较少的那一组卡片即可一键筛选，立刻定位具体哪些站点走在了不同线路上。',
      '取消勾选「仅看有地址的站点」，分辨“仅确认连通”与“未取得回显”的目标。缺乏明确地址回显的站点只反映页面可达，无法用来断定其出口与主路径完全相同。',
    ],
    matrix: {
      title: '多站出口分组结果解读矩阵',
      headers: ['分组与对比状态', '常见网络含义', '推荐排查顺序'],
      rows: [
        [
          '统一出口预期 · 组内全部一致',
          '所有已回显站点在同一协议族下共用同一公网出口',
          '继续检查是否有只确认连通的站点，以及是否存在 IPv6 额外出口',
        ],
        [
          '统一出口预期 · 存在多个 IPv4',
          '部分目标走了直连规则、备用通道或受局部解析影响',
          '点击站点较少的出口卡片，确认偏差集中在国内站还是个别海外站',
        ],
        [
          '国内分流预期 · 国内外各自一致',
          '国内站点走本地宽带、国际站点走预期海外出口',
          '重点核查国际分组里是否混入本地宽带地址，防止关键站点回退直连',
        ],
        [
          '同时回显 IPv4 与 IPv6',
          '双栈浏览器根据目标支持情况同时启用两个协议族',
          '按 IPv4 与 IPv6 各自比对同族地址，不把跨协议族当作同一冲突',
        ],
        [
          '大量站点提示“未取得回显”',
          '目标超时、拦截跨域请求或基础连接尚不稳定',
          '先排查网络连通状态再点击重新检测，缺项不得计入出口一致',
        ],
      ],
    },
    example: {
      title: '26 个探测站点返回 2 个地址，差异到底发生在哪个站？',
      observation:
        '在 2026-12-13 的同一次浏览器探测中，25 个探测站点统一归到出口 A，仅国内站点单独落在出口 B。选择「预期统一出口」时出现分歧提示；切换为「预期国内分流」后，两组各自内部可比出口一致。',
      interpretation:
        '切换预期模式只改变对比分组规则，并没有改动任何实际网络连接。此外需要注意，当国内分组仅拿到 1 个回显地址时，单靠这 1 个站点无法推导其他国内网站是否也走在同一条路径上。',
    },
    questions: [
      [
        '点击“预期国内分流”会修改我的系统或浏览器设置吗？',
        '不会。页面工具没有任何权限修改本地路由配置，按钮仅用于切换前端对同批观测结果的分组比较口径；如果你修改了外部网络规则，请点“重新检测”取得最新数据。',
      ],
      [
        '同时看到一个 IPv4 和一个 IPv6 地址，算出现出口泄露吗？',
        '两个协议族使用互不相同的地址空间。工具把 IPv4 与 IPv4 比对、IPv6 与 IPv6 比对，只有在同一个协议族组内出现多个不同地址时才会标示差异。',
      ],
      [
        '为什么部分探测站只显示“仅确认连通”而不显示我的 IP？',
        '部分公共接口只开放匿名连通探针，返回状态码而不把来访者公网 IP 回显给浏览器。这类目标可以验证浏览能否连上该站，但不能证明该站看到的出口地址是谁。',
      ],
      [
        '浏览器页面测出来全部一致，能说明终端命令行也走同一出口吗？',
        '不能。命令行终端、开发脚手架和桌面应用常常使用独立于浏览器的环境变量或系统套接字行为，可到终端对比页做一次同目标核对。',
      ],
      [
        '点击某个出口卡片筛选后，怎样恢复查看所有站点明细？',
        '再次点击同一张已选中的出口卡片（按钮文字会变为“取消筛选”），或重新勾选“仅看有地址的站点”，即可恢复完整清单查看所有目标的状态与耗时。',
      ],
      [
        '列表里显示的毫秒延迟适合评价线路好坏吗？',
        '不能直接当作测速成绩。该数字受浏览器并发排队、DNS 解析、TLS 握手与目标探针所在地区影响，仅反映本次网页探测的大致响应耗时。',
      ],
    ],
    reference: ['对照终端与浏览器的出口', '/cli'],
  },
  'webrtc-leak-test': {
    heading: '如何对照浏览器网页出口与 WebRTC STUN 公网地址？',
    steps: [
      '先记下浏览器通过 HTTP 看到的公网 IPv4 和 IPv6 出口。WebRTC 在建立点对点连接前会尝试向外部 STUN 服务器发送 UDP 探测包，以此获知从网络外部观察到的候选公网地址。',
      '分别比对“国外 STUN”与“国内 STUN”的回显，严格保持在同一协议族内比较。若 HTTP 只有 IPv4 回显而 STUN 额外出现了公网 IPv6，协议族不同，暂不能判断是否为额外出口，可到 IPv6 检测页复测。',
      '结合自己的分流预期判断结论。如果只有国内 STUN 返回本地地址而国外 STUN 与网页出口一致，属于国内直连常见表现；若国外 STUN 暴露了额外公网 IP，请排查浏览器隐私策略和 UDP 转发配置后再复测。',
    ],
    matrix: {
      title: 'WebRTC STUN 回显状态判断矩阵',
      headers: ['STUN 与 HTTP 对比现象', '当前判断含义', '建议排查方向'],
      rows: [
        [
          '全部有效 STUN 与同族 HTTP 出口一致',
          '当前浏览器未见额外公网出口暴露',
          '仅代表本次浏览器测试结果，独立桌面与移动应用仍需分别核查',
        ],
        [
          '仅国内 STUN 为本地 IP，国外 STUN 一致',
          '符合国内分流直连的常见表现',
          '若原意国内直连且海外 STUN 与主出口吻合，可根据预期保留现状',
        ],
        [
          '国外 STUN 返回不同于网页的公网地址',
          '观察到额外公网出口',
          '常见于 UDP 流量未走主出口或浏览器开启直连候选，需核查链路策略',
        ],
        [
          'STUN 出现 IPv6 而网页无 IPv6 回显',
          '存在跨协议族 IPv6 直连可能',
          '检查本地网络是否直接通公网 IPv6 而主通道仅承载了 IPv4 流量',
        ],
        [
          '仅返回 .local 名称或全部节点无回复',
          '本次 WebRTC 证据不足',
          'mDNS 隐藏内网或浏览器拦截 UDP 探测都会导致无回显，不可当作无泄露保证',
        ],
      ],
    },
    example: {
      title: '国内 STUN 多出一个公网地址，国外节点与网页一致，算泄露吗？',
      observation:
        '在 2026-12-13 的浏览器测试中，5 个 STUN 探测节点里有 3 个返回了公网地址：国外 STUN 与 HTTP IPv4 一致，国内 STUN 返回了另一条本地公网地址，网页没有测得 IPv6，其余 2 个节点超时未回复。',
      interpretation:
        '如果当前网络本来配置为国内地址直连、国际站点走主出口，这一表现符合国内分流特征；若预期所有流量都走统一出口，则需要继续排查为何国内 STUN 走了直连，且未回复的 2 个节点不计入一致性证明。',
    },
    questions: [
      [
        '候选地址里只看到 .local 名称代表绝对没有泄露吗？',
        '不是。.local 是现代浏览器用 mDNS 替代局域网私网 IP 的隐私做法，只能说明内网地址被隐藏，不能证明外部 STUN 看不到公网地址；缺少公网应答时只能计为证据不足。',
      ],
      [
        '网页与国外 STUN 完全一致，其他桌面软件也一定不会暴露吗？',
        '不一定。WebRTC 检测只调用当前浏览器接口并覆盖本次返回成功的探测节点，独立的桌面应用、命令行工具与移动端软件可以走完全不同的网卡和 UDP 路径。',
      ],
      [
        '连续测两次，返回公网地址的 STUN 节点数不一样怎么办？',
        'UDP 探测容易受跨境丢包或瞬时超时影响。复测时应先比对两轮都返回有效结果的那几个共同节点与同协议族地址是否变化，不要单凭回复数量少了一个就认为出口变了。',
      ],
      [
        '为什么在浏览器禁用 WebRTC 后，页面不显示绿色的“安全”提示？',
        '当浏览器彻底阻断 ICE 或 UDP 探测时，STUN 服务器根本无法观察到任何公网地址，工具遵循“无观测即无法判断”的原则，只提示证据不足，而不会虚构“未泄露”的结论。',
      ],
      [
        '普通浏览窗口和无痕隐私窗口测出的结果会有差异吗？',
        '可能会。部分扩展程序仅在普通窗口生效，或者用户在不同配置文件中开启了不同的实验性网络策略。若怀疑扩展干扰 STUN 探测，可在无痕窗口对比验证一次。',
      ],
      [
        '遇到网页只有 IPv4、STUN 却回显了公网 IPv6 该怎么处理？',
        '这通常说明本地设备与路由具备公网 IPv6 能力，但主出口路径只处理了 IPv4 流量，导致浏览器向双栈 STUN 服务器直接发出 IPv6 UDP 包。可结合 IPv6 检测页检查并统一双栈路径。',
      ],
    ],
    reference: [
      'STUN 协议的地址观测原理（RFC 8489）',
      'https://www.rfc-editor.org/rfc/rfc8489.html',
    ],
  },
  'dns-leak-test': {
    heading: '怎样核对 DNS 解析器的服务商、地区和观测来源？',
    steps: [
      '先看网页出口和 IPQC 权威节点的观测结果。每次测试使用新的随机子域名，记录来查询它的递归解析器，再与第三方返回的地址去重对照。',
      '优先对比「DNS 服务商」与「地区」，不必紧盯解析器 IP 个数。公共 DNS 常用多台节点并行负载，同厂商出现多个解析地址属正常情况。',
      '若出现预期外的本地运营商或陌生地区服务商，请逐项核对浏览器安全 DNS、系统 DNS 与路由规则；每次只改一项后再点击「重新检测」。',
    ],
    matrix: {
      title: 'DNS 解析器回显常见状态解读',
      headers: ['解析器回显特征', '常见技术解释', '建议复核步骤'],
      rows: [
        [
          '服务商符合预期且地区接近出口',
          '当前 DNS 路径与预期一致',
          '同服务商返回多台节点属集群负载均衡，无需担心数量微调',
        ],
        [
          '出现本地宽带运营商默认 DNS',
          '部分或全部查询走本地解析',
          '核对浏览器安全 DNS 开关及系统网卡默认 DNS 配置',
        ],
        [
          '大型公共 DNS 显示相邻其他地区',
          'Anycast 就近接入特性',
          '异地公共解析器仅提示复核，不能单独证明出口变动',
        ],
        [
          '提示“未获得有效 DNS 回显”',
          '本次探测超时或被拦截',
          '缺失样本无法判断解析归属，排查拦截后重新测试',
        ],
      ],
    },
    example: {
      title: '出现了 7 个解析器 IP，是否说明浏览器同时有 7 条出口线路？',
      observation:
        '在 2026-12-13 的一次浏览器自检中，DNS 列表返回 7 个解析地址，服务商均为 Cloudflare DNS，网页出口与已识别解析器同为 US。',
      interpretation:
        '列表记录的是代为查询域名的递归集群节点，而不是用户的出口数量。本轮未见服务商偏差，无法按解析器个数推算分流条数。',
    },
    questions: [
      [
        '为什么开启浏览器安全 DNS（DoH）后，列表里仍然能看到解析器地址？',
        '加密传输和解析器身份是两回事。DoH 只加密客户端到递归服务器一段，外部回显端看到的仍是该服务商的递归出口 IP；仅凭服务商名称无法确认查询是否加密。',
      ],
      [
        '为什么 IPQC 权威节点与第三方回显的数量不同？',
        '不同的测试域名可能经过不同的解析器，负载均衡、浏览器缓存和网络超时也会影响数量。自建节点未收到有效查询时，页面会注明仅有第三方回显。两边都没有结果时，无法判断解析路径。',
      ],
      [
        '解析器显示在另一个国家，一定会导致网络访问出现地区异常吗？',
        '不一定。大型公共 DNS 常通过 Anycast 把查询路由到邻近节点处理，实际服务地区判定通常仍以浏览器 HTTP 出口 IP 与目标站策略为准。',
      ],
      [
        '页面提示“未获得有效 DNS 回显”时应该检查什么？',
        '检查随机子域名是否被浏览器扩展拦截，或当前连接是否出现解析超时。排除拦截并保持网络稳定后，点“重新检测”复查。',
      ],
      [
        '两次检测里服务商名称完全相同，只是解析器 IP 少了一个算泄露吗？',
        '不算。递归集群每次分配到不同负载节点很常见；只要“网络变化对比”里去重后的 DNS 服务商集合不变，就不会记为异常。',
      ],
    ],
    reference: ['递归解析器如何处理查询', 'https://www.cloudflare.com/learning/dns/what-is-dns/'],
  },
  'ipv6-test': {
    heading: 'IPv6 检测为什么要同时看 IPv6 专用站和国内双栈站？',
    steps: [
      '先看页首的 IPv4 回显，确认当前浏览器至少有一条稳定的公网 HTTP 路径；再单独查看「IPv6 专用站（ipv6.icanhazip.com / api6.ipify.org）」是否返回了公网 IPv6 地址。',
      '同步核对「国内双栈站 IPv6（www.cloudflare-cn.com）」栏位。很多家庭宽带和手机网络只具备国内 IPv6 连通性而海外出口仅支持 IPv4，于是就会出现“国内双栈站测到 IPv6、国际 IPv6 专用站未测得”的半双栈情况。',
      '需要在 Wi-Fi、蜂窝热点或不同网络配置间对比时，务必分别记录 IPv4、国际 IPv6 专用站与国内双栈站三栏的观测结果；不要把不同协议族的地址放在一起比较。',
    ],
    matrix: {
      title: '双栈出口三栏组合排查表',
      headers: ['三栏回显组合状态', '网络双栈现状', '排查重点与使用提示'],
      rows: [
        [
          'IPv4 有 + 国际 IPv6 有 + 国内 IPv6 有',
          '完整双栈可达',
          '分别核对 IPv4 与国际 IPv6 的所在地区，避免两协议族落在不同国家',
        ],
        [
          'IPv4 有 + 国际 IPv6 无 + 国内 IPv6 有',
          '仅局部或国内 IPv6 可达',
          '说明本地网络通 IPv6 但国际路径走 IPv4；若希望双栈全由海外承载需重点核对',
        ],
        [
          'IPv4 有 + 国际 IPv6 有 + 国内 IPv6 无',
          '海外 IPv6 可达但国内回退',
          '国内目标可能因解析策略或链路原因走了 IPv4，可到多站出口对比页复核',
        ],
        [
          'IPv4 有 + 两个 IPv6 栏均为未测得',
          '本次未观测到公网 IPv6',
          '常见于纯 IPv4 链路、路由器关闭 IPv6 下发或浏览器禁用 IPv6 解析',
        ],
        [
          'IPv4 无 + 国际 IPv6 有',
          '纯 IPv6 环境（少见）',
          '访问传统纯 IPv4 服务可能受限，需依赖网络侧 NAT64 / DNS64 转换机制',
        ],
      ],
    },
    example: {
      title: 'IPv4 有正常结果，为什么国际和国内两个 IPv6 栏位都为空？',
      observation:
        '在 2026-12-13 的浏览器检测中，HTTP IPv4 成功取得公网地址，而 IPv6 专用站点（ipv6.icanhazip.com / api6.ipify.org）与国内双栈站点（www.cloudflare-cn.com）均未返回公网 IPv6，状态显示为“本次未测得”。',
      interpretation:
        '该结果只能确认“本轮浏览器测试未获得公网 IPv6 出口”。单凭无回显无法区分究竟是网卡没有全球单播 IPv6、系统关闭了 IPv6 协议栈，还是上行路由器未转发 IPv6 数据包。',
    },
    questions: [
      [
        '浏览器能正常打开支持 IPv6 的网站，为什么页面还是提示 IPv6 未测得？',
        '现代双栈浏览器遵循 RFC 8305（Happy Eyeballs）规范，会并行尝试 IPv6 与 IPv4 连接；一旦 IPv6 路径不通或握手过慢，浏览器会在几百毫秒内自动回退到 IPv4，所以网页能打开不代表用的是 IPv6。',
      ],
      [
        '系统网络信息里明明看到了 fe80:: 开头的 IPv6 地址，为什么这里没显示？',
        'fe80::/10 是仅在局域网二层链路内有效的本地链路（Link-Local）地址，无法路由到公共互联网；同理 fc00::/fd00:: 属于内网唯一本地地址（ULA）。只有全球单播公网 IPv6 才能被外部站点看到。',
      ],
      [
        'IPv4 和 IPv6 检测到的国家地区不一致，下一步应该排查什么？',
        '应先把 IPv4 与 IPv6 地址分别输入“原生 IP 检测”或“住宅 IP 检测”核对各自的归属国与 ASN；在同时启用双栈时，确保两个协议族落点都在你的预期地区内，避免因浏览器优先选路造成地区跳变。',
      ],
      [
        '为什么只在国内双栈站测出 IPv6 时，有时需要引起注意？',
        '当国际通道只接管 IPv4 而本地宽带具备公网 IPv6 时，访问同时拥有 A 记录和 AAAA 记录的海外服务时，浏览器如果优先拨号直连了本地 IPv6，就会让对端同时看到两个不同国家的地址。',
      ],
      [
        '刚在系统或路由器调整完 IPv6 开关，为什么刷新后结果没立刻变？',
        '操作系统和浏览器会缓存连接池与历史 DNS AAAA 记录。建议修改配置后等待数十秒或重启浏览器标签页，再点击页面内的“重新检测”获取实时观测。',
      ],
      [
        '如果我有服务器的具体 IPv6 地址，应该用本页还是其他工具核查？',
        '本页专门测试当前浏览器的公网出口双栈行为。如果你已经拿到某个固定的服务器 IPv6 地址并想看它的 ASN、登记国和黑名单记录，请前往“VPS IP 验收”或“原生 IP 检测”直接输入该 IPv6 地址查询。',
      ],
    ],
    reference: [
      '双栈客户端如何选择连接路径（RFC 8305）',
      'https://www.rfc-editor.org/rfc/rfc8305.html',
    ],
  },
  'en/residential-ip-check': {
    heading: 'How to verify a residential IP claim with four independent checks',
    steps: [
      'Start with Network Role and ASN context. Telecom operators frequently manage consumer home broadband, enterprise circuits, and Tier-1 backbone transit under separate autonomous system numbers. A familiar ISP brand name alone does not confirm residential service, so check whether the origin ASN acts as an access provider, datacenter host, mobile gateway, or backbone transit network.',
      'Compare Subnet Allocation and the official Registry Record (RDAP). When cached records lack fine-grained sub-allocation detail, click Check public registry so your browser queries the authoritative Regional Internet Registry directly. If BGP shows a consumer broadband ASN while direct RDAP inetnum registration names a cloud operator or IP-leasing broker, treat the subnet as subleased rather than genuine residential access.',
      'Inspect Reverse DNS (PTR) together with forward-confirmed resolution (FCrDNS). Residential subscriber pools commonly carry dynamic hostnames pointing back to the ISP domain that resolve consistently in both directions. Missing PTR entries or server-style hostnames keep the check unconfirmed or conflicting; run the optional registry lookup or save the redacted summary.',
    ],
    matrix: {
      title: 'Four-Gate Residential Evidence Matrix',
      headers: [
        'Verification Layer',
        'Typical Residential Support Signal',
        'Conflict or Unconfirmed Trigger',
      ],
      rows: [
        [
          'Network Role (ASN)',
          'Classified as residential ISP or access provider without hosting tags',
          'Tagged as datacenter, Tier-1 backbone transit, mobile cellular, VPN, or Tor',
        ],
        [
          'Subnet Allocation',
          'Sub-allocation holder matches the consumer broadband operator',
          'Prefix exhibits known cloud host or IP-leasing broker sublease clues',
        ],
        [
          'Registry Record (RDAP)',
          'RIR description reflects broadband subscriber pools or ISP operations',
          'RDAP points to hosting colocation, proxy service, or stays incomplete',
        ],
        [
          'Reverse DNS (FCrDNS)',
          'Subscriber PTR pattern confirmed by matching forward lookup',
          'Missing PTR record, generic cloud hostname, or infrastructure naming',
        ],
        [
          'Reputation Score (0-100)',
          '90-100 confirms clean blacklist history as helpful context',
          `A backbone IP can score ${CLEAN_BACKBONE_SCORE} without any evidence of residential access`,
        ],
      ],
    },
    example: {
      title: 'Why a high-scoring US backbone IP can fail a residential check',
      observation:
        'In a December 13, 2026 check, an address announced by NTT America on AS2914 scored 85 under the rules in effect at the time, with matching US registration and geolocation records. However, the network role gate identified backbone transit, and the direct registry response did not establish consumer last-mile broadband access.',
      interpretation:
        `With only the backbone deduction, the current score is ${CLEAN_BACKBONE_SCORE}. Public records identify backbone transit only, so residential access remains unverified without further allocation evidence.`,
    },
    questions: [
      [
        'Does a "dual ISP" marketing label verify home broadband access?',
        'No. Providers often use dual ISP to mean two commercial geolocation or WHOIS feeds classify the ASN as an ISP. Even when multiple feeds agree on the operator name, database labels alone cannot confirm physical installation, count separate subscriber lines, or replace four-gate RDAP and reverse DNS checks.',
      ],
      [
        'What does an unconfirmed residential result mean?',
        'One or more gates lacked sufficient public evidence to confirm or refute broadband access. Run the optional browser registry lookup if RDAP details were missing; missing clues keep the result unconfirmed rather than proving access type either way, and you can save the redacted summary for reference.',
      ],
      [
        'Can I check a server or proxy exit address instead of my own browser IP?',
        'Yes. Enter any public IPv4 or IPv6 address into the lookup field and click Check. The tool inspects that public address across role, allocation, registry records, and reverse DNS while keeping manually entered targets out of your URL bar and redacted summaries.',
      ],
      [
        'Does a matching organization prove exclusive single-user assignment?',
        'No. Public allocation and DNS telemetry cannot establish how many subscribers share an exit behind carrier-grade NAT, whether the address rotates dynamically, or how a vendor routes traffic internally. Passing all four checks only shows that public evidence aligns with broadband access.',
      ],
      [
        'How does IPv6 affect residential verification compared to IPv4?',
        'Public IPv6 addresses work across network role, allocation, and RDAP checks, although IPv4 /24 neighbor abuse metrics do not apply to IPv6 subnets. Because ISPs frequently register broad IPv6 prefixes without per-subscriber PTR records, unconfirmed outcomes happen more often on IPv6.',
      ],
      [
        'How can I save or share verification evidence without exposing the raw IP?',
        'Expand the redacted report below the gate breakdown and copy the plain-text summary. It preserves the four gate verdicts, network role notes, and verification boundaries while omitting the raw IP address.',
      ],
    ],
    reference: [
      'How IANA maps IPv4 ranges to registry services',
      'https://www.iana.org/assignments/rdap-ipv4',
    ],
  },
  'en/ip-leak-test': {
    heading: 'How to interpret WebRTC, DNS resolver, and dual-stack IPv6 leak checks',
    steps: [
      'Start with the public HTTP IPv4 and IPv6 addresses visible to a standard web server from this browser. Confirm whether both address families returned a public exit before comparing any STUN or resolver entries, because missing protocol families cannot be treated as identical.',
      'Compare WebRTC STUN observations strictly within the same address family as your HTTP exit. Under intentional split routing, a regional STUN endpoint may reflect local broadband while global STUN servers match your primary overseas HTTP exit; an IPv6 STUN candidate alongside an IPv4-only HTTP exit signals cross-family dual-stack bypass.',
      'Read DNS resolver results separately from your browser HTTP IP. Recursive resolvers query authoritative DNS endpoints on your behalf, so seeing multiple IP addresses operated by the same Anycast DNS provider (such as Cloudflare or Google Public DNS) in your expected region is normal cluster behavior rather than a leak.',
    ],
    matrix: {
      title: 'Browser Leak and Dual-Stack Observation Matrix',
      headers: ['Observed Signal Pattern', 'Diagnostic Meaning', 'Recommended Verification Step'],
      rows: [
        [
          'Global STUN matches HTTP IPv4 exit',
          'Consistent overseas browser exit',
          'Check whether regional STUN differs intentionally or unified routing was expected',
        ],
        [
          'STUN exposes IPv6 while HTTP is IPv4-only',
          'Cross-family dual-stack bypass',
          'Review local IPv6 routing or disable unmanaged IPv6 before retesting',
        ],
        [
          'Only .local mDNS tokens or STUN timeouts',
          'Inconclusive WebRTC visibility',
          'Browser privacy masks or UDP restrictions silenced STUN; silence is not proof',
        ],
        [
          'Multiple resolver IPs under one DNS provider',
          'Normal Anycast cluster rotation',
          'Compare provider names and regions against your configured DoH or system DNS',
        ],
        [
          'Regional IPv6 detected without IPv6-only exit',
          'Partial dual-stack reachability',
          'Local IPv6 connects regionally while international traffic falls back to IPv4',
        ],
      ],
    },
    example: {
      title: 'Three STUN replies across two paths with two silent endpoints',
      observation:
        'In a December 13, 2026 browser run, three of five STUN endpoints returned public IPv4 addresses: global STUN matched the primary HTTP IPv4 exit, a mainland China endpoint returned a different broadband address, two endpoints timed out, and no public IPv6 exit was observed.',
      interpretation:
        'Regional split-routing rules that send domestic requests directly over local broadband while routing global traffic through the primary exit explain this pattern. Verify it against your intended setup, and note that the two silent STUN endpoints leave a gap in coverage.',
    },
    questions: [
      [
        'Does a missing STUN response mean there is no WebRTC leak?',
        'No. Browser privacy policies, network UDP filtering, or packet timeouts can prevent a useful STUN response without proving which address another path might expose. IPQC keeps the result inconclusive until a comparable public address is observed.',
      ],
      [
        'Can a single DNS provider return five or more different resolver IP addresses?',
        'Yes. Public recursive DNS providers operate distributed Anycast clusters with pools of outbound resolver servers. Compare the identified provider names and regions against the networks you expect to use; a changing resolver IP count alone is weak evidence of a leak.',
      ],
      [
        'Does encrypted DNS over HTTPS (DoH) still show resolvers in this test?',
        'Yes. DoH encrypts queries between your browser and the recursive server, while authoritative test domains still observe the outbound IP of that recursive resolver. Seeing your configured DoH provider name confirms queries are flowing through that service.',
      ],
      [
        'Why does the IPv6 section probe both an IPv6-only host and a regional dual-stack host?',
        'Many access networks carry IPv6 only to domestic peers while sending international traffic strictly over IPv4. Checking both endpoints distinguishes full international dual-stack connectivity from partial regional IPv6 reachability that behaves differently across sites.',
      ],
      [
        'Will this browser check also verify my desktop apps and terminal tools?',
        'No. It evaluates this browser session only. Desktop apps, terminal utilities, and mobile clients can follow separate socket or DNS preferences, so confirm affected applications directly on the same host before blaming a browser route.',
      ],
      [
        'What do .local hostnames in WebRTC candidates represent?',
        'Modern browsers obfuscate raw LAN IPv4 addresses with .local mDNS identifiers to protect internal subnet details. Those local labels cannot establish whether external STUN servers still observe an unintended public exit address.',
      ],
    ],
    reference: [
      'How STUN observes a mapped address (RFC 8489)',
      'https://www.rfc-editor.org/rfc/rfc8489.html',
    ],
  },
  'en/ipv6-test': {
    heading: 'How to read IPv4-only, IPv6-only, and dual-stack IPv6 test results',
    steps: [
      'Check the HTTP IPv4 row first to confirm that this browser has a working public IPv4 exit, then inspect the international IPv6-only row (ipv6.icanhazip.com / api6.ipify.org). Pure AAAA-only endpoints force the browser to connect over IPv6 without falling back to IPv4.',
      'Compare the regional dual-stack row (www.cloudflare-cn.com) against the international IPv6-only row. Many broadband and mobile networks route IPv6 only to domestic peers while keeping international traffic on IPv4, producing partial regional IPv6 visibility rather than global dual-stack reachability.',
      'Review both address families separately when running an IPv6 leak test or verifying dual-stack routing. If IPv4 and IPv6 resolve to different countries or autonomous systems, inspect each public exit individually and retest after changing Wi-Fi networks, interfaces, or browser profiles.',
    ],
    matrix: {
      title: 'Dual-Stack IPv4 and IPv6 Outcome Matrix',
      headers: [
        'Observed Probe Combination',
        'Protocol State',
        'Meaning and Next Verification Step',
      ],
      rows: [
        [
          'IPv4 + International IPv6 + Regional IPv6',
          'Full dual-stack active',
          'Both address families reach public endpoints; verify that IPv4 and IPv6 exits land in the same expected region',
        ],
        [
          'IPv4 + Regional IPv6 only (no IPv6-only reply)',
          'Partial regional IPv6',
          'Local access carries IPv6 regionally while international traffic stays on IPv4; watch for direct IPv6 paths on dual-stack sites',
        ],
        [
          'IPv4 + International IPv6 (no regional IPv6)',
          'International dual-stack only',
          'Global IPv6-only endpoints succeed while regional dual-stack fell back to IPv4 or timed out',
        ],
        [
          'IPv4 only (both IPv6 rows not observed)',
          'IPv4-only in this browser',
          'Common when an ISP, router, or browser disables global IPv6; does not rule out IPv6 on other local applications',
        ],
        [
          'International IPv6 only (no IPv4 observed)',
          'IPv6-only connectivity',
          'Traffic reaches IPv6 destinations directly; legacy IPv4-only hosts rely on network-side NAT64 and DNS64 translation',
        ],
      ],
    },
    example: {
      title: 'IPv4 succeeds while both IPv6 rows report Not observed',
      observation:
        'In a December 13, 2026 browser check, the HTTP IPv4 probe returned a public address, while both the international IPv6-only endpoints (ipv6.icanhazip.com / api6.ipify.org) and the regional dual-stack host (www.cloudflare-cn.com) returned no public IPv6 exit.',
      interpretation:
        'This output confirms only that the current browser session observed an IPv4-only path during that run. Silence alone cannot distinguish missing global unicast assignment from disabled OS IPv6 or upstream router filtering.',
    },
    questions: [
      [
        'Why can I open dual-stack websites when this IPv6 test shows no IPv6?',
        'Modern browsers implement Happy Eyeballs (RFC 8305) and race IPv6 against IPv4. When an IPv6 route fails or responds slowly, the browser silently falls back to IPv4 within hundreds of milliseconds, so normal page loads do not prove IPv6 transport is active.',
      ],
      [
        'Why is my fe80:: local IPv6 address not shown in the result?',
        'Addresses in fe80::/10 are link-local addresses valid only on your immediate LAN segment, and fc00::/7 addresses are private Unique Local Addresses (ULA). Neither is routable on the public internet, so external endpoints only observe global unicast IPv6 prefixes.',
      ],
      [
        'What does an IPv6 leak mean on a dual-stack connection?',
        'An IPv6 leak occurs when IPv4 traffic leaves through one expected exit while unrouted IPv6 traffic connects directly through a different ISP or region. Because dual-stack browsers often prefer IPv6, remote dual-stack servers can observe a second public address alongside IPv4.',
      ],
      [
        'What are the limitations of a browser-based IPv6 test?',
        'This tool measures only the current browser session against a fixed set of HTTP endpoints with no CAPTCHA and no server-side raw IP logging. It cannot inspect command-line tools, background desktop apps, non-HTTP UDP traffic, or whether an ISP assigns a static versus dynamic prefix.',
      ],
      [
        'Why did the result not update immediately after I changed router or OS IPv6 settings?',
        'Operating systems and browsers cache DNS AAAA records, neighbor discovery state, and keep-alive sockets. Wait roughly thirty seconds or open a fresh browser tab after changing network settings, then click Retest for a fresh observation.',
      ],
    ],
    reference: [
      'Happy Eyeballs dual-stack connection selection (RFC 8305)',
      'https://www.rfc-editor.org/rfc/rfc8305.html',
    ],
  },
  'en/ip-blacklist-check': {
    heading: 'How to read live DNSBL results, offline threat lists, and lookup failures',
    steps: [
      'Confirm you are checking the actual outbound IPv4 or IPv6 address of your server, VPS, or browser exit. This tool focuses on general public, VPS, and residential IP reputation using 9 core live DoH DNSBLs (SpamCop, Barracuda, Blocklist.de, UCEPROTECT L1, S5H, DroneBL, 0spam, dan.me.uk Tor Exit, and JustSpam), plus Spamhaus ZEN and SpamRATS Auth when the Unbound recursive resolver is active, alongside 4 offline open-source feeds (IPsum, Bitwire, Spamhaus DROP, and Spamhaus ASN-DROP) rather than acting as a 60-200+ SMTP-only mail-server RBL aggregator.',
      'Check data freshness and response counts before drawing conclusions. Live DNSBL zones are queried on demand for IPv4, whereas offline datasets are rebuilt daily at 02:00 UTC with public build timestamps and record counts exposed at /api/version. Any zone returning Refused or No valid reply is explicitly flagged as failed and never counted as clean.',
      'Toggle Listed only to separate mail policy signals from real abuse. Dynamic residential ranges listed on Spamhaus PBL (127.0.0.10-11) reflect ISP direct-mail policy rather than web blocks or host infection. For active spam, brute-force, botnet, or DROP hits, verify PTR/rDNS, inspect server logs for unauthorized outbound traffic, resolve the root cause, and check official delisting instructions on the operator portal (such as check.spamhaus.org).',
    ],
    matrix: {
      title: 'Blacklist Category, Data Source & Action Matrix',
      headers: [
        'List Category & Sources',
        'What a Listing Means',
        'Recommended Verification Step',
      ],
      rows: [
        [
          'Mail Policy (Spamhaus PBL 127.0.0.10-11)',
          'ISP policy against direct unauthenticated SMTP from dynamic or residential pools; zero score penalty here',
          'No action needed for normal browsing; use your ISP or provider SMTP relay if sending email',
        ],
        [
          'Mail Spam Lists (SpamCop, Barracuda, UCEPROTECT L1, S5H, 0spam, JustSpam)',
          'Recent spam reports or bulk-mail policy triggers observed on the IPv4 address',
          'Audit mail server queues, SPF/DKIM/PTR records, and outbound scripts before requesting delisting',
        ],
        [
          'Attack, Proxy & Tor (Blocklist.de, DroneBL, Spamhaus XBL/SBL, SpamRATS Auth, dan.me.uk)',
          'Observed brute-force logins, web attacks, open proxies, compromised hosts, or Tor exit traffic',
          'Check host security, close open relays or proxies, and inspect exact return codes at the list operator',
        ],
        [
          'Daily Offline Feeds (IPsum, Bitwire, Spamhaus DROP / DROPv6, ASN-DROP)',
          'Aggregated open-source threat lists and hijacked prefixes synced daily at 02:00 UTC (/api/version)',
          'Review multi-source hits, feed timestamps, and hijacked range status directly; listings alone cannot attribute past responsibility',
        ],
        [
          'Failed or Refused Lookup (Refused / No valid reply)',
          'Rate limit, timeout, or upstream DNS error; never treated as clean or not listed',
          'Retry later or verify the IP directly on the specific blocklist operator lookup page',
        ],
      ],
    },
    example: {
      title: 'Zero listings found, yet 3 of 9 applicable live DNSBLs did not answer',
      observation:
        'In a December 13, 2026 lookup of public DNS address 1.1.1.1, 6 of 9 applicable live DNSBL zones returned an explicit Not listed response, 0 offline threat lists matched, and 3 live zones returned no valid reply due to upstream timeout or refusal.',
      interpretation:
        'The accurate reading is that 6 responding live lists and all offline feeds showed no hit, while 3 zones remain unverified. A clean result on responding lists never vouches for unanswered zones or guarantees third-party service eligibility.',
    },
    questions: [
      [
        'Why does IPQC check 9-11 core live DNSBLs instead of 100+ email RBLs?',
        'Traditional 60-200+ RBL checkers target SMTP mail delivery servers and include many niche or redundant mail zones. IPQC focuses on core IPv4 live DNSBLs plus daily offline threat feeds (IPsum, Bitwire, Spamhaus DROP, and ASN-DROP) to evaluate general public, VPS, and residential IP reputation with open scoring, no CAPTCHA, and no commercial score manipulation.',
      ],
      [
        'How fresh are live DNSBL results compared to offline blacklist feeds?',
        'Live DNSBL lookups query upstream zones on demand for IPv4 addresses, while offline open-source blocklists are rebuilt daily at 02:00 UTC via automated jobs. You can inspect the exact dataset build timestamp and source counts anytime at /api/version.',
      ],
      [
        'Why is a failed or refused DNSBL lookup never shown as clean?',
        'Public DNSBL responders occasionally throttle or time out. Counting an unanswered query as Not listed creates false-clean results, so IPQC separates Refused and No valid reply statuses from verified clean responses.',
      ],
      [
        'Why do most live DNSBL rows show Not applicable for an IPv6 address?',
        'Most public DNSBL zones only publish IPv4 reverse-lookup records. When you check a public IPv6 address, live IPv4-only zones show Not applicable while offline IPv6-capable feeds such as Spamhaus DROPv6 and ASN-DROP are still evaluated.',
      ],
      [
        'How should I handle a confirmed abuse listing and request delisting?',
        'First confirm PTR/rDNS ownership and audit your server or network for open relays, weak credentials, or unexpected outbound traffic. After fixing the root cause, look up the IP on the specific operator portal (for example, check.spamhaus.org for Spamhaus) to review return codes and follow official delisting steps.',
      ],
    ],
    reference: [
      'Check Spamhaus IP reputation and official delisting lookup',
      'https://check.spamhaus.org/',
    ],
  },
  'en/ip-fraud-score': {
    heading: 'How to read a 0–100 IP fraud score without black-box guesswork',
    steps: [
      `Confirm the scale direction and evidence coverage first. On this IP fraud score check, 0 is cleanest and 100 is highest risk (100 minus the IPQC Purity Score). When fewer than ${SCORING_CONSTANTS.minEvidenceCount} independent public sources return data, IPQC labels the lookup Not Scored instead of guessing 0 from missing feeds.`,
      `Separate network role from active abuse in the itemized trigger ledger. A clean enterprise cloud ASN adds +${Math.abs(SCORING_CONSTANTS.datacenter.delta)} risk, high-turnover public VPS blocks add +${Math.abs(SCORING_CONSTANTS.dirtyVps.delta)} (floor >= ${100 - SCORING_CONSTANTS.dirtyVps.cap}), and mobile carrier CGNAT adds +${Math.abs(SCORING_CONSTANTS.mobileCgnat.delta)}. By contrast, Spamhaus PBL dynamic mail notices and single access-network mail-policy hits carry +0 risk.`,
      'Cross-check RIR registration, /24 neighbor density, and reverse DNS before replacing an IP. A broadcast prefix (+5 risk), a subleased hosting subnet (floor >= 25), or heavy /24 neighbor abuse explains sudden verification prompts even when single-IP blacklists show zero hits.',
    ],
    matrix: {
      title: '0–100 IP Fraud Score Tiers & Verified Network Triggers',
      headers: [
        'Fraud Score Range',
        'Risk Tier (Purity)',
        'Typical Verified Triggers',
      ],
      rows: [
        [
          '0–10',
          'Minimal Risk (90–100)',
          `Clean home broadband (0), unverified ISP (+${Math.abs(SCORING_CONSTANTS.ispUnverified.delta)}), mobile CGNAT (+${Math.abs(SCORING_CONSTANTS.mobileCgnat.delta)}), or backbone (+${Math.abs(SCORING_CONSTANTS.backboneTransit.delta)}); Spamhaus PBL stays +0`,
        ],
        [
          '11–20',
          'Low Risk (80–89)',
          `Clean enterprise cloud or Anycast (+${Math.abs(SCORING_CONSTANTS.datacenter.delta)}, e.g. AWS 52.95.110.1, 1.1.1.1) or Apple Private Relay (${100 - SCORING_CONSTANTS.applePrivateRelay.fixedScore}); 0 blacklist hits`,
        ],
        [
          '21–35',
          'Mild Risk (65–79)',
          `Public VPS hosting (+${Math.abs(SCORING_CONSTANTS.datacenter.delta)} + ${Math.abs(SCORING_CONSTANTS.dirtyVps.delta)}, floor >= ${100 - SCORING_CONSTANTS.dirtyVps.cap}), subleased hosting (floor >= ${100 - SCORING_CONSTANTS.subleasedHosting.cap}), broadcast (+${Math.abs(SCORING_CONSTANTS.broadcastIp.delta)}), or mild /24 noise`,
        ],
        [
          '36–50',
          'Moderate Risk (50–64)',
          `Commercial VPN (+${Math.abs(SCORING_CONSTANTS.vpnConfirmed.delta)}, floor >= ${100 - SCORING_CONSTANTS.vpnConfirmed.cap}), WARP (+${Math.abs(SCORING_CONSTANTS.cloudflareWarp.delta)}), single live DNSBL (floor >= ${100 - SCORING_CONSTANTS.dnsbl.capSingle}), or low IPsum/Bitwire hit`,
        ],
        [
          '51–70',
          'High Risk (30–49)',
          `Open or bot proxy (+${Math.abs(SCORING_CONSTANTS.proxyConfirmed.delta)}, floor >= ${100 - SCORING_CONSTANTS.proxyConfirmed.cap}), Spamhaus XBL (floor >= ${100 - SCORING_CONSTANTS.dnsbl.capXbl}), multi-DNSBL, ASN-DROP, or heavy /24 abuse`,
        ],
        [
          '71–100',
          'Critical Risk (0–29)',
          `Tor exit (+${Math.abs(SCORING_CONSTANTS.torExit.delta)}, floor >= ${100 - SCORING_CONSTANTS.torExit.cap}), Spamhaus DROP (+${Math.abs(SCORING_CONSTANTS.spamhausDrop.delta)}, floor >= ${100 - SCORING_CONSTANTS.spamhausDrop.cap}), IPsum >= ${SCORING_CONSTANTS.ipsum.extreme.minHits} feeds, or severe /24 abuse`,
        ],
      ],
    },
    example: {
      title: 'Why AWS 52.95.110.1 scores 15 while Mullvad on M247 (146.70.116.1) scores 46',
      observation:
        'In our public benchmark checks, AWS 52.95.110.1 shows zero live DNSBL listings and zero /24 flagged neighbors, triggering only the +15 commercial datacenter ASN rule for a 15/100 Low Risk score. By contrast, M247 commercial VPN exit 146.70.116.1 triggers +26 commercial VPN (minimum risk floor >= 42), +15 datacenter, and +5 cross-region broadcast for a 46/100 Moderate Risk score.',
      interpretation:
        'Both addresses sit on hosting networks with zero external blacklist hits, yet their operational risk profiles differ sharply. Itemized risk triggers show immediately whether a score reflects routine cloud ownership or shared anonymizer infrastructure.',
    },
    questions: [
      [
        'Why do different IP fraud score checkers give wildly different scores for the same IP?',
        'Each vendor weights different private signals: some focus on historical web-fraud complaints, while others apply aggressive proxy heuristics or penalize entire cloud and mobile subnets. IPQC publishes exact rulebook points and hard risk floors so you can inspect every factor behind the total.',
      ],
      [
        'Why does a clean cloud VPS or mobile carrier IP not score 0?',
        `Commercial cloud ASNs carry a +${Math.abs(SCORING_CONSTANTS.datacenter.delta)} infrastructure baseline (plus +${Math.abs(SCORING_CONSTANTS.dirtyVps.delta)} for high-turnover public VPS blocks), and mobile carrier gateways carry +${Math.abs(SCORING_CONSTANTS.mobileCgnat.delta)} for shared CGNAT concurrency. Those points identify network class rather than malware, while dynamic ISP ranges listed on Spamhaus PBL keep a +0 exemption.`,
      ],
      [
        'What is the difference between an IP fraud score and IP reputation or blacklists?',
        'IP blacklists and DNSBLs record specific historical events such as spam, brute-force logins, or open proxies. An IP fraud score combines those blacklist hits with network ownership, VPN or Tor flags, RIR broadcast status, and /24 neighbor abuse into one 0–100 risk snapshot.',
      ],
      [
        'How can I lower a high IP fraud score on my connection or server?',
        'Start with the itemized trigger ledger. Home or mobile users should disconnect shared tunnels, check local devices for bandwidth-sharing apps, and reconnect for a fresh dynamic lease. Server operators should inspect exact DNSBL return codes, stop unauthorized outbound traffic, and follow official delisting instructions.',
      ],
      [
        'Does a 0–10 IP fraud score guarantee I will not face CAPTCHAs or blocks?',
        'No. An IP fraud score reflects public network-layer signals only; websites also evaluate account history, billing details, request velocity, and browser transport leaks. Pair this lookup with our browser leak test when diagnosing unexpected security prompts.',
      ],
    ],
    reference: ['Inspect 68-IP open scoring benchmarks', '/en/benchmarks'],
  },
  compare: {
    heading: '换网后怎样对比两次检测的差异？',
    steps: [
      '在同一个浏览器完成本机自检，默认自动保留最近 30 次有效记录。下次复测会和上一次比较。如需长期对比同一条线路，打开顶部「历史对比」，在「历史记录」里固定对应的检测结果。',
      '更换 Wi-Fi、调整路由规则或遇到访问报错后，在本页点“重新检测”获取当前状态，再勾选“只看变化”快速筛出变动行，按公网出口、归属与协议泄露信号依次排查。',
      '若对比表格里某一行显示“不可比”或横杠“—”，表示其中一方缺少观测或两次跨越了不同规则口径，系统不会拿残缺项或不可比分数充当改善或恶化结论。',
    ],
    matrix: {
      title: '网络变化对比每一行的排错指向',
      headers: ['发生变化的对比项', '优先含义判断', '下一步建议核对页'],
      rows: [
        [
          '公网出口 / 地区 / 网络归属',
          '实际出口地址、所在国或承载 ASN 已经更换',
          '使用住宅 IP 检测或原生 IP 检测核对新出口身份与地区',
        ],
        [
          'IPv6 回显（有 ↔ 未见）',
          '切换网络后当前双栈协议可达状态发生改变',
          '打开 IPv6 检测页确认是国际 IPv6 消失还是仅剩国内双栈回显',
        ],
        [
          '多站分流 / WebRTC',
          '分流范围变动或 STUN 通道出现了额外公网出口',
          '前往多站出口对比页与 WebRTC 泄露检测页核查具体目标',
        ],
        [
          'DNS 服务商（已去重）',
          '承担域名解析的递归 DNS 服务商集合发生变化',
          '到 DNS 泄露检测页确认新增服务商名称与安全 DNS 设置',
        ],
      ],
    },
    example: {
      title: 'DNS 解析器从 12 个变成 11 个，线路真的变了吗？',
      observation:
        '在 2026-12-13 的前后两次本机对比中，原始 DNS 回显节点数量相差 1 个；两轮去重后都只包含 Cloudflare DNS 与 Google Public DNS，且公网出口、地区与网络归属保持一致。',
      interpretation:
        '对比工具按服务商名称去重并排序后再比较，单纯的集群节点轮换不会被标为服务商改变。若此时只有单个桌面客户端报错，建议再到终端对比页核对终端出口。',
    },
    questions: [
      [
        '固定记录和最近一次普通检测有什么区别？',
        '默认和上一次有效自检比较。固定一份结果后，每次复测都优先和它比，直至取消、替换或清空。',
      ],
      [
        '为什么两条记录打码后看似相同，系统却标出公网出口变化？',
        '前端为了隐私默认对地址打码展示，但底层按完整公网 IP 比较。同段动态分配换到相邻地址时打码外观相近，在私密环境下点“显示地址”即可核对，截图分享前记得恢复打码。',
      ],
      [
        '换用其他浏览器或无痕窗口还能读到同一份固定基线吗？',
        '不能自动同步。为了保护隐私，固定记录与历史列表只保存在原浏览器的本地存储中，清空浏览器数据或执行清空历史时会一并删除。',
      ],
      [
        '取消固定后，之前的普通历史记录会被删掉吗？',
        '不会。取消固定只会解除基准锁定，普通检测历史仍保留在本地存储中，可以重新固定一份保留的记录。',
      ],
      [
        '所有对比行都没有变化，但某个应用仍报地区或网络错误怎么办？',
        '本页仅对比当前浏览器的网络状态。部分桌面程序、终端 CLI 或移动端软件拥有独立的连接策略，建议再到终端对比页排查命令行与客户端路径。',
      ],
    ],
    reference: ['查看当前网络的多站出口', '/ip-outbound-test'],
  },
  benchmarks: {
    heading: '怎样读懂 68 条固定样本的分类与预期区间基准测试？',
    steps: [
      '先看页首的测试日期、离线数据日期与样本总数。即使地址样本保持同一批 68 个固定条目，不同日期更新的开源黑名单、商业 VPN 库与 ASN 角色数据也会影响当次统计输出。',
      '「分类符合」统计网络类型落在样本允许集合内的条目数，「分数在预期区间」统计计算分落在预设红线范围内的条目数。两列分别计算，分母均对应这一分组的样本数。',
      '复查争议结果时，先核对对应网络类别的样本基数，再对照下方的脱敏典型样例与公开评分方法。固定样本专门用来防范规则回退，不能直接等同于全网未知地址准确率。',
    ],
    matrix: {
      title: '基准样本核心分组的区间设计目标',
      headers: ['核心样本分组', '预期得分区间', '重点防范的规则偏差'],
      rows: [
        [
          '住宅宽带 / 受限区住宅宽带（14 条）',
          '90–100 分（极度纯净）',
          '确保受限地区干净家宽不被地域限制拉低基础信誉分',
        ],
        [
          '干净云机房（9 条）',
          '58–86 分（各样本区间不同）',
          '保留机房属性扣分',
        ],
        [
          '骨干转接网（6 条）',
          '90–94 分，叠加广播和国家分歧时为 80–89 分',
          '即使纯净度很高，仍须识别为骨干网',
        ],
        [
          '商业 VPN / 有滥用记录机房（14 条）',
          '30–65 分（风险偏高至偏杂）',
          '让命中商业 VPN 库或多源恶意情报的地址稳定低于干净机房',
        ],
        [
          'Tor 出口 / 高风险黑名单（6 条）',
          '0–35 分（极高风险）',
          '保证已知匿名出口与重度恶意扫描节点触发硬上限降档',
        ],
      ],
    },
    example: {
      title: '小样本组全部通过，能按百分比直接和十条样本组横向比吗？',
      observation: `在 ${benchmark.runDate} 的测试结果中，移动网络组共有 ${benchmark.groups.mobile.total} 条样本且 ${benchmark.groups.mobile.type} 条分类符合预期；住宅宽带组共有 ${benchmark.groups.residential.total} 条样本且 ${benchmark.groups.residential.type} 条分类符合预期。`,
      interpretation:
        '比较两组结果时必须同时保留各自的分母。1/1 与 10/10 换算成百分比虽同为 100%，但小样本只覆盖了单个典型边界，无法代表更大规模运营商的多样性。',
    },
    questions: [
      [
        '为什么基准页不直接给出一个“全网识别准确率”数字？',
        '这批地址参与了评分规则校准与红线验证。拿着已校准样本直接算全网准确率会制造虚高假象；估算真实误报率与漏判率必须使用未参与校准的独立盲测集，并单独报告未知项比例。',
      ],
      [
        '为什么在工具页实时查询，分数和同类别基准样例略有出入？',
        '基准脚本只使用指定日期的离线数据库运行，而网站实时查询还会叠加在线实时 DNSBL 查询、多地理库最新回显以及浏览器直连 RDAP 补查结果，扣分细节会随实时情报更新。',
      ],
      [
        '为什么公开页面只统计总数、对住宅和移动样例做脱敏处理？',
        '出于保护普通家庭宽带与个人服务器地址的隐私考量，公开页面与样例表对住宅和移动地址统一按 a.b.x.x 脱敏展示，避免直接暴露个人接入端信息。',
      ],
      [
        '受限地区的家庭宽带在基准评分里会不会因为地区直接扣分？',
        '不会。处于特定服务受限地区的干净住宅宽带在基础纯净度评估中仍维持 90–100 分区间，地域支持差异仅在对应 AI 平台专项页的地区可用性栏目中单独提示。',
      ],
      [
        '如果发现某个地址的分类或分数明显不符，应该如何提交核对？',
        '请整理检测时间、当前分类与分数、冲突的具体字段以及公开可核验的登记依据，去除订单号、账号和节点凭据后通过纠错页提交。',
      ],
    ],
    reference: ['查看 IPQC 的评分规则与数据来源', '/methodology'],
  },
  'en/benchmarks': {
    heading: 'How to read the 68-IP open scoring benchmark audit',
    steps: [
      'Check the test date, offline data date, and total sample count at the top of the table. Even with the same 68 reference addresses, updated threat feeds, VPN lists, or ASN role tables can shift cohort results.',
      'Read Classification Match and Score in Range as independent checks against each group denominator: type verification confirms allowed network roles, while score verification checks redline bounds.',
      'Compare live results with the masked examples and published rules. This benchmark checks for regressions on fixed samples. It cannot measure global accuracy.',
    ],
    matrix: {
      title: 'Benchmark Tier Guardrails Across Core Sample Cohorts',
      headers: ['Benchmark Cohort', 'Expected Score Guardrail', 'Rulebook Behavior Verified'],
      rows: [
        [
          'Residential & Restricted Residential (14 IPs)',
          '90-100 (Ultra Clean)',
          'Clean broadband scores high regardless of regional service blocks',
        ],
        [
          'Clean Datacenter (9 IPs)',
          '58–86 across samples',
          'Datacenter deductions still apply',
        ],
        [
          'Tier-1 Backbone (6 IPs)',
          '90–94, or 80–89 with geographic discrepancies',
          'Keep the backbone label',
        ],
        [
          'Commercial VPN & Abused Datacenter (14 IPs)',
          '30-65 (Mixed to High Risk)',
          'VPN and multi-source abuse tags always score below clean cloud ranges',
        ],
        [
          'Tor Exits & High-Risk Blacklists (6 IPs)',
          '0-35 (Critical Risk)',
          'Severe anonymizer and multi-feed attack lists trigger hard score caps',
        ],
        [
          'Public Anycast DNS / CDN & Mobile (7 IPs)',
          '65-95 (Context-Aware)',
          'Global Anycast DNS exempt from false VPN caps; mobile reflects CGNAT weight',
        ],
      ],
    },
    example: {
      title: 'Why denominator size matters when comparing benchmark cohorts',
      observation: `In the ${benchmark.runDate} benchmark run, Mobile Cellular has ${benchmark.groups.mobile.total} sample (${benchmark.groups.mobile.type} matching type and ${benchmark.groups.mobile.score} in range), while Residential Broadband has ${benchmark.groups.residential.total} samples (${benchmark.groups.residential.type} matching type and ${benchmark.groups.residential.score} in range).`,
      interpretation:
        'Both cohorts pass at 100%, yet the denominators differ tenfold. Weigh single-sample boundary checks alongside larger cohorts before generalizing worldwide.',
    },
    questions: [
      [
        'Why does IPQC publish group denominators instead of a single overall accuracy percentage?',
        'These 68 addresses are curated calibration and regression cases rather than an uncalibrated blind internet sample. Reporting one headline accuracy percentage from calibration cases would be misleading.',
      ],
      [
        'Why can a live lookup differ slightly from an offline benchmark snapshot?',
        'The benchmark script evaluates all 68 addresses strictly against offline snapshots built on the stated data date, whereas live checks also combine real-time DNSBLs, multi-source geolocation, and optional browser RDAP lookups.',
      ],
      [
        'Why are residential and mobile IPs masked in the representative samples table?',
        'Subscriber and private endpoints are masked as a.b.x.x on public pages, while public infrastructure like AWS (52.95.110.1), AS2914, Mullvad on M247 (146.70.116.1), and Cloudflare Anycast (1.1.1.1) illustrate documented network traits.',
      ],
      [
        'How are residential IPs in service-restricted countries handled in the benchmark?',
        'Clean residential subnets in regions unsupported by certain AI platforms retain 90-100 network purity. Platform availability restrictions are shown separately in regional checks rather than lowering hygiene scores.',
      ],
      [
        'Can anyone reproduce the 68-IP summary table from source?',
        'Yes. Running scripts/benchmark-summary.ts against the public fixture and offline manifest regenerates the aggregate group counts in src/lib/tools/benchmark.json without publishing raw residential addresses.',
      ],
    ],
    reference: ['Run a live IP purity audit on your connection', '/en'],
  },
};
