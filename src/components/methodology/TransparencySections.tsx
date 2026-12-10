import Link from 'next/link';

const WEBRTC_BOUNDARY_ROWS: ReadonlyArray<{
  scenario: string;
  probeStatus: string;
  displayLabel: string;
  rule: string;
}> = [
  {
    scenario: '出口已知，国外节点（Google、Cloudflare）有返回且均与出口一致，仅国内节点看到另一公网地址',
    probeStatus: 'notice（不计分）',
    displayLabel: '国内 STUN 观察到另一公网地址（不计分）',
    rule: '如实注明本次测试的国外节点未观察到该地址；同时说明网站可自选 STUN 服务器，理论上其他站点仍可能读取，这也是有的检测工具将其报为泄露的原因。本站仅作提示，不计入 AI 综合分。',
  },
  {
    scenario: '出口已知，国内节点看到另一公网地址，但国外节点全部无返回',
    probeStatus: 'notice（不计分）',
    displayLabel: '国内 STUN 观察到另一公网地址；缺少国外对照',
    rule: '明确写明「国外节点无返回，无法对照」，绝不自相矛盾地写成“国外 STUN 与主出口一致”。',
  },
  {
    scenario: '扫描结束时 HTTP 出口列表仍为空',
    probeStatus: 'notice（不计分）',
    displayLabel: '本次尚无可比对的 HTTP 出口地址',
    rule: '如实说明缺少 HTTP 出口对照基准，绝不误报为“国内 STUN 直连”。',
  },
  {
    scenario: '出口位于中国大陆（CN），且国内 STUN 看到另一公网地址',
    probeStatus: 'ok（不计分）',
    displayLabel: '出口在中国大陆，不做国内外分流比对',
    rule: '不扣分且明确说明未做国内外分流比对，绝不误写成“与出口一致”。',
  },
  {
    scenario: '出口与 STUN 候选协议族不同（如仅有 IPv4 出口，但 STUN 返回 IPv6）',
    probeStatus: '维持原判断',
    displayLabel: '附加「协议族不同，未直接比对」说明',
    rule: '按 IPv4 对 IPv4、IPv6 对 IPv6 分族比对；无同协议族出口时不宣称已完成同族一致比对。',
  },
  {
    scenario: '浏览器禁用 WebRTC / 仅返回 mDNS / 仅返回内网地址 / STUN 全部超时',
    probeStatus: 'unknown（不计分）',
    displayLabel: '按实际原因分别写出具体状态',
    rule: '明确区分「浏览器已禁用 WebRTC」「仅返回 mDNS 匿名地址」「仅返回内网地址」「STUN 探测全部超时」，不再合并为一句笼统的“暂未返回有效结果”。',
  },
];

const BROWSER_SIGNAL_ROWS: ReadonlyArray<{
  item: string;
  method: string;
  limitation: string;
}> = [
  {
    item: '候选中文字体',
    method: '对预设候选字体清单逐一做 Canvas 2D 文本测宽，与基准字宽差值大于 0.5px 记为匹配项并列出名称。',
    limitation: '仅代表候选清单内的字宽差异推断，不代表系统完整字体库，也不证明用户肉眼可见字形。',
  },
  {
    item: '浏览器语音列表',
    method: '读取标准语音合成接口返回的语音条目（优先检查本地语音，缺失时回退全部返回列表），检查是否包含中文语音。',
    limitation: '受浏览器权限策略与系统语音包安装状态影响，不同浏览器或无头环境可能返回空列表。',
  },
  {
    item: '货币格式样例（CNY / USD）',
    method: '主动使用 Intl.NumberFormat 格式化 100 CNY 与 100 USD，展示本机区域下的格式样例（如 ¥100.00 / US$100.00）。',
    limitation: '属于主动构造的格式样例，不代表操作系统默认币种，也不代表用户所在国家或支付方式。',
  },
  {
    item: '国旗 Emoji 字宽比对',
    method: '在 Canvas 中比对美国国旗 Emoji 与基准笑脸字符的字形宽度（容差 35%），据此推测呈现形态（彩色国旗或双字母代码）。',
    limitation: '受操作系统字库版本与浏览器渲染引擎影响，仅作渲染形态推断，并非系统区域事实。',
  },
];

const PROXYCHECK_MAPPING_ROWS: ReadonlyArray<{
  rawResponse: string;
  display: string;
  typing: string;
  scoring: string;
  notes: string;
}> = [
  {
    rawResponse: 'proxy: yes · type: VPN · 带厂商名（operator.name）',
    display: '外部来源行：proxycheck 标为 VPN（厂商名）',
    typing: '参与（VPN）',
    scoring: '计分（-26，封顶 ≤ 58）',
    notes: '语义标为「外部来源标注的 VPN」；明确写明由 proxycheck 标注，因外部源厂商名偶有归属偏差，不写成站方独立结论。',
  },
  {
    rawResponse: 'proxy: yes · type: VPN · 无厂商名（泛标）',
    display: '仅来源详情：proxycheck：VPN/机房类泛标',
    typing: '不参与',
    scoring: '不计分',
    notes: '不打 vpn / proxy / hosting / abuser 标记，也不并入在线布尔值，防止常见云机房被误判为代理或强机房反证。',
  },
  {
    rawResponse: 'type 为 SOCKS / HTTP / Compromised Server 等代理标记',
    display: '外部来源行：proxycheck 标为代理（具体类型）',
    typing: '不参与',
    scoring: '首月不计分（仅提示）',
    notes: '写入独立提示字段，绝不进入 proxy 投票或布尔值（避免触发 -22 / 封顶 50），经月度评估后再决定是否赋权。',
  },
  {
    rawResponse: 'type: TOR',
    display: '外部来源行：proxycheck 标为 Tor 出口',
    typing: '参与（Tor）',
    scoring: '按既有 Tor 规则',
    notes: '接入 Tor 判定链路，保留 Anycast 等既有保护条件，并与离线/实时 DNSBL Tor 名单去重不重复扣分。',
  },
  {
    rawResponse: 'WireGuard / OpenVPN / 其他未知 type',
    display: '来源详情保留原始 type 文本',
    typing: '不参与',
    scoring: '不计分',
    notes: '仅作透明记录展示，不触发扣分或类型改判。',
  },
  {
    rawResponse: 'proxy: no（含 Residential / Wireless / Business）',
    display: '不展示命中',
    typing: '不参与',
    scoring: '不计分',
    notes: '记为该来源「查完未命中」。',
  },
  {
    rawResponse: 'risk 分值',
    display: '不展示',
    typing: '不映射',
    scoring: '不映射',
    notes: '外部源自带风险数值与本站透明评分体系口径不同，绝不透出或换算为纯净度扣分。',
  },
];

const OWN_LIBRARY_EXPIRY_ROWS: ReadonlyArray<{
  category: string;
  ttl: string;
  rule: string;
}> = [
  {
    category: '公开代理（open_proxy）',
    ttl: '7 天',
    rule: '仅收录许可与验证授权均明确、且经本站自有回显接口验证连通与实际出口的记录。',
  },
  {
    category: '动态住宅出口 / 未知类型（unknown）',
    ttl: '14 天',
    rule: '住宅或动态出口复用快，逾期未再观测即自动过期；不向同 /24 或整 ASN 扩散。',
  },
  {
    category: 'VPN 服务器入口（entry）',
    ttl: '30 天',
    rule: '经 DoH 解析 VPN 厂商公开主机名得到，展示为「VPN 服务器入口」，与已验证出口严格区分。',
  },
  {
    category: '静态 ISP / 机房出口',
    ttl: '60 天',
    rule: '单 IP 观测仍严格禁止自动扩散至整个 /24 网段或整个 ASN；IPv6 按 /64 聚合独立评估。',
  },
  {
    category: '人工复核名单（curated_ranges）',
    ttl: '按复核截止日期（review_due）',
    rule: '每条必须附独立原始证据、许可与复核人；逾期未复核自动降为「待复核」不再参与判型，撤销时保留审计记录。',
  },
];

export const SUPPLEMENTAL_COMPLIANT_SOURCES: ReadonlyArray<{
  id: string;
  dedupeNeedle: string;
  name: string;
  purpose: string;
  license: string;
}> = [
  {
    id: 'proxycheck',
    dedupeNeedle: 'proxycheck',
    name: 'proxycheck.io（在线多源 VPN / 代理 / Tor 核验）',
    purpose:
      '仅作多源交叉核验之一：带厂商名 VPN 参与计分并标明来源，无厂商名泛标不计分，SOCKS/HTTP 等代理标记首月仅提示不计分，Tor 接入 Tor 规则，risk 分值不展示不映射；自上游观测时间起最长 72 小时两层共用到期，不回写自有库。',
    license: '合规商用查询 · 精简字段展示',
  },
  {
    id: 'avastel-1d',
    dedupeNeedle: '1 天名单',
    name: 'antoinevastel/avastel-bot-ips-lists（1 天名单）',
    purpose:
      '过去 24 小时经验证代理 IP 样本，保留最近 7 天并集并按上游快照日期记录最后观测时间（重复下载不续期）；采用独立非计分提示字段，与 5 天名单 BOT_PROXY 彻底隔离。',
    license: 'MIT（外部来源）',
  },
  {
    id: 'claude-status',
    dedupeNeedle: 'status.claude.com',
    name: 'status.claude.com/api/v2/summary.json（Claude 官方状态）',
    purpose:
      '仅 /claude 专页由本站服务端拉取并在进程内存缓存（单实例每 60 秒最多一次上游请求，含失败冷却）；浏览器不直连、不转发访客信息、不进入任何评分。',
    license: '官方公开 Statuspage 接口',
  },
  {
    id: 'own-library',
    dedupeNeedle: '自有独立公开证据库',
    name: 'IPQC 自有独立公开证据库',
    purpose:
      '仅收录独立获得的公开证据（VPN 公开主机名 DoH 解析、许可明确的公开代理回显验证、附带注册局证据与复核期限的人工名单）；严格隔离商业接口短期缓存，绝不依赖或记录用户查询流量。',
    license: '独立验证公开证据 · 派生发布',
  },
];

export function TransparencySections() {
  return (
    <>
      {/* 5. AI Page Supplementary Diagnostics & Non-Scoring Boundaries (Plan A K7) */}
      <section
        id="ai-boundary-details"
        className="panel-surface overflow-hidden"
        aria-label="AI 专页补充诊断口径与非计分边界"
      >
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5"
          style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
        >
          <div>
            <h2 className="font-serif-qc m-0 text-[18px] font-bold">
              五、AI 专页补充诊断口径与非计分边界
            </h2>
            <p className="m-0 mt-1 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
              下列三项补充展示只提供可复核的客观诊断事实与来源边界，不改动三家 AI 综合分、首页环境一致性分或时区语言合并扣分上限，也绝不提供任何规避教学。
            </p>
          </div>
          <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            仅诊断 · 不计分 · 边界公开
          </span>
        </div>

        <div className="divide-y" style={{ borderColor: 'var(--border-default)' }}>
          {/* 5.1 WebRTC domestic STUN */}
          <div id="webrtc-stun" className="p-5 sm:p-6">
            <h3 className="m-0 text-[15px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              5.1 WebRTC 国内 STUN 对比口径与 6 类边界处理
            </h3>
            <p
              className="m-0 mt-2 text-[13px] leading-[1.75]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              WebRTC 探测默认并发使用 2 个国外 STUN 节点（<strong style={{ color: 'var(--ink-primary)' }}>Google、Cloudflare</strong>）与 3 个国内 STUN 节点（<strong style={{ color: 'var(--ink-primary)' }}>Bilibili、小米、芒果 TV</strong>），并与本次扫描收集的 HTTP 出口列表按同一协议族（IPv4 对 IPv4、IPv6 对 IPv6）逐一比对。
            </p>
            <p
              className="m-0 mt-2 text-[13px] leading-[1.75]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <strong style={{ color: 'var(--ink-primary)' }}>为什么本站仅提示不计分，而有的检测工具会报为泄露？</strong>
              当本次测试的国外 STUN 节点（Google、Cloudflare）看到的地址与网页出口一致、只有国内 STUN 节点看到另一公网地址时，常见于国内网站按分流直连。但任何网站都可以自行选择要使用的 STUN 服务器，理论上其他站点仍可能读取到该地址，这也是有的检测工具将此情形报为泄露的原因。本站仅陈述本次测试的国外节点未观察到该地址，不下“所有海外站点均读不到”的绝对结论；同时只作客观提示，
              <strong style={{ color: 'var(--ink-primary)' }}>不计入 AI 综合分</strong>
              （仅当国外 STUN 观察到非出口公网地址时才触发 WebRTC 泄露扣分；若出于浏览器隐私保护需要，可在浏览器隐私设置中自行限制 WebRTC 候选地址暴露）。
            </p>

            <div className="mt-3.5 overflow-x-auto rounded-[10px] border" style={{ borderColor: 'var(--border-default)' }}>
              <table className="w-full border-collapse text-[12px] leading-[1.65]">
                <thead>
                  <tr
                    className="border-b text-left text-[11px]"
                    style={{
                      borderColor: 'var(--border-default)',
                      background: 'var(--bg-subtle)',
                      color: 'var(--ink-muted)',
                    }}
                  >
                    <th className="px-3.5 py-2 font-semibold">探测情形</th>
                    <th className="px-3.5 py-2 font-semibold whitespace-nowrap">状态与计分</th>
                    <th className="px-3.5 py-2 font-semibold">展示口径</th>
                    <th className="px-3.5 py-2 font-semibold">边界处理说明</th>
                  </tr>
                </thead>
                <tbody>
                  {WEBRTC_BOUNDARY_ROWS.map((row) => (
                    <tr
                      key={row.scenario}
                      className="border-t align-top"
                      style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-secondary)' }}
                    >
                      <td className="px-3.5 py-2.5 font-medium" style={{ color: 'var(--ink-primary)' }}>
                        {row.scenario}
                      </td>
                      <td className="font-mono-qc px-3.5 py-2.5 whitespace-nowrap">
                        {row.probeStatus}
                      </td>
                      <td className="px-3.5 py-2.5">{row.displayLabel}</td>
                      <td className="px-3.5 py-2.5">{row.rule}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* 5.2 Timezone neutral label & readable Chinese browser signals */}
          <div id="locale-browser-signals" className="p-5 sm:p-6">
            <h3 className="m-0 text-[15px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              5.2 中国大陆时区中立标注与网页可读中文信号
            </h3>

            <div className="mt-2.5 grid grid-cols-1 gap-3 md:grid-cols-2">
              <div
                className="rounded-[10px] border p-4 text-[12.5px] leading-[1.72]"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
              >
                <div className="font-bold" style={{ color: 'var(--ink-primary)' }}>
                  中国大陆 IANA 时区中立标注（仅 /claude 专页）
                </div>
                <ul className="m-0 mt-1.5 list-disc space-y-1.5 pl-4" style={{ color: 'var(--ink-secondary)' }}>
                  <li>
                    <strong style={{ color: 'var(--ink-primary)' }}>触发边界</strong>：仅在 <code className="font-mono-qc">/claude</code> 页、出口位于支持地区且非中国大陆、且浏览器报告的 IANA 时区明确归属中国大陆（如 <code className="font-mono-qc">Asia/Shanghai</code>、<code className="font-mono-qc">Asia/Urumqi</code>）时追加中立注释「中国大陆时区」。固定偏移标识（如 <code className="font-mono-qc">Etc/GMT-8</code>）、港澳台时区、出口国家未知或受限地区均不标注。
                  </li>
                  <li>
                    <strong style={{ color: 'var(--ink-primary)' }}>不额外扣分、不增留意项</strong>：该标注不改变卡片状态、不计入额外扣分；原有的时区/语言对齐规则保持不变（语言扣分条件为「首选语言与出口地区常用语言不一致」，并非单指中文）。
                  </li>
                  <li>
                    <strong style={{ color: 'var(--ink-primary)' }}>四档偏移与「比对依据」</strong>：三家 AI 页均按「与出口时区一致」「时区名不同，当前 UTC 偏移相差不超过 1 小时」「时区存在偏差」「出口时区未知，未作比对」四档如实描述；展开区参考行统一标注为「比对依据（仅用于比对，无需修改）」。
                  </li>
                  <li>
                    <strong style={{ color: 'var(--ink-primary)' }}>二手报道说明</strong>：<Link href="/claude#faq" className="underline underline-offset-3" style={{ color: 'var(--ink-primary)' }}>/claude 常见问题</Link> 中仅客观转述 2026 年 7 月涉及命令行工具的公开媒体报道背景，并注明官方更新日志全文检索未见记载，不代表网页端行为或当前版本事实。
                  </li>
                </ul>
              </div>

              <div
                className="rounded-[10px] border p-4 text-[12.5px] leading-[1.72]"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
              >
                <div className="font-bold" style={{ color: 'var(--ink-primary)' }}>
                  网页可读的 4 项本机信号（三家 AI 页共用，独立非计分）
                </div>
                <ul className="m-0 mt-1.5 list-disc space-y-1.5 pl-4" style={{ color: 'var(--ink-secondary)' }}>
                  <li>
                    <strong style={{ color: 'var(--ink-primary)' }}>不进 9 维评分矩阵</strong>：作为默认折叠区块「网页能读到的本机信号」位于 9 维矩阵下方，
                    <strong style={{ color: 'var(--ink-primary)' }}>不出总分、不做高中低分档、不计入 AI 综合分、不给修改建议</strong>。
                  </li>
                  <li>
                    <strong style={{ color: 'var(--ink-primary)' }}>严格区分三种探测状态</strong>：每项均明确区分
                    「<strong style={{ color: 'var(--ink-primary)' }}>接口未读到</strong>（浏览器不支持或被拦截）」、
                    「<strong style={{ color: 'var(--ink-primary)' }}>读到了但候选里未发现</strong>」、
                    「<strong style={{ color: 'var(--ink-primary)' }}>读到了且发现</strong>」，绝不把前两种混写为“无”。
                  </li>
                  <li>
                    <strong style={{ color: 'var(--ink-primary)' }}>仅属探测推断、100% 本地处理</strong>：4 项结果全部由浏览器标准接口本地运算得出，绝不上传服务器；本站无法确认目标平台是否使用此类信号，结果绝不等同于用户身份或系统配置事实。
                  </li>
                </ul>
              </div>
            </div>

            <div className="mt-3.5 overflow-x-auto rounded-[10px] border" style={{ borderColor: 'var(--border-default)' }}>
              <table className="w-full border-collapse text-[12px] leading-[1.65]">
                <thead>
                  <tr
                    className="border-b text-left text-[11px]"
                    style={{
                      borderColor: 'var(--border-default)',
                      background: 'var(--bg-subtle)',
                      color: 'var(--ink-muted)',
                    }}
                  >
                    <th className="px-3.5 py-2 font-semibold whitespace-nowrap">本机信号项</th>
                    <th className="px-3.5 py-2 font-semibold">浏览器接口探测方法</th>
                    <th className="px-3.5 py-2 font-semibold">局限性与解释边界</th>
                  </tr>
                </thead>
                <tbody>
                  {BROWSER_SIGNAL_ROWS.map((row) => (
                    <tr
                      key={row.item}
                      className="border-t align-top"
                      style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-secondary)' }}
                    >
                      <td className="px-3.5 py-2.5 font-semibold whitespace-nowrap" style={{ color: 'var(--ink-primary)' }}>
                        {row.item}
                      </td>
                      <td className="px-3.5 py-2.5">{row.method}</td>
                      <td className="px-3.5 py-2.5">{row.limitation}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* 5.3 Claude official service status */}
          <div id="claude-status-source" className="p-5 sm:p-6">
            <h3 className="m-0 text-[15px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              5.3 Claude 官方服务状态数据来源与抓取边界（仅 /claude 专页）
            </h3>
            <ul
              className="m-0 mt-2.5 list-disc space-y-2 pl-5 text-[13px] leading-[1.75]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>固定数据源</strong>：官方公开 Statuspage 接口{' '}
                <code className="font-mono-qc">https://status.claude.com/api/v2/summary.json</code>（不使用官方品牌徽标，卡片明确标注来源链接）。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>服务端拉取与频控规则</strong>：由本站服务端路由（<code className="font-mono-qc">/api/claude-status</code>）统一抓取并在进程内存中缓存与合并并发请求；
                <strong style={{ color: 'var(--ink-primary)' }}>单个持续运行的实例，每 60 秒最多向上游发起一次请求</strong>
                （上游超时、HTTP 429/5xx 或返回非预期结构时同样进入 60 秒错误冷却）。浏览器不直连状态源，服务端绝不转发访客 IP、Cookie、User-Agent 或任何本机信号。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>状态展示与异常兜底</strong>：组件异常时明确点名受影响组件（不笼统标为全局故障），兼容无事故标题的组件异常与维护中状态，遇到未收录组件或未知状态值时原文展示；事故标题保留英文原文并附官方详情链接；分开显示「本站获取时间」与「官方更新时间」（均带日期与时区）。接口获取失败时仅提示「官方状态暂时无法获取」并附官方外链，<strong>绝不误报为官方故障</strong>，也不阻塞检测流程。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>不进评分与解读边界</strong>：官方服务状态<strong>不计入 AI 综合分或纯净度评分</strong>；<strong>官方状态正常仅代表服务端当前没有已知故障，不代表你当前的网络环境一定可以正常使用</strong>。
              </li>
            </ul>
          </div>
        </div>
      </section>

      {/* 6. External Data Sources Compliance, proxycheck Mapping, 4-State Anonymous Network, avastel 1d & D3 */}
      <section
        id="external-sources"
        className="panel-surface overflow-hidden"
        aria-label="外部数据源合规、映射口径与判型微调"
      >
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5"
          style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
        >
          <div>
            <h2 className="font-serif-qc m-0 text-[18px] font-bold">
              六、外部数据源合规、映射口径与匿名网络四态透明展示
            </h2>
            <p className="m-0 mt-1 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
              公开说明外部核验源的准入条款红线、proxycheck 逐字段映射规则、匿名网络按来源分行与四态展示、avastel 1 天名单边界以及两项克制的判型微调。
            </p>
          </div>
          <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            来源 · 规则 · 局限公开
          </span>
        </div>

        <div className="divide-y" style={{ borderColor: 'var(--border-default)' }}>
          {/* 6.1 Compliance & ipapi.is deprecation */}
          <div id="external-sources-compliance" className="p-5 sm:p-6">
            <h3 className="m-0 text-[15px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              6.1 外部数据源合规红线与停用说明
            </h3>
            <p
              className="m-0 mt-2 text-[13px] leading-[1.75]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              IPQC 拒绝接入条款明确禁止面向第三方公开回答单条查询、禁止再展示、或禁止用于对外数据集校验的数据源。基于此原则，
              <strong style={{ color: 'var(--ink-primary)' }}>本站引擎已彻底停用 <code className="font-mono-qc">ipapi.is</code></strong>
              （不再向其发起任何在线请求，也不再读取其旧缓存，报告地理、ASN 与风险字段均不再采纳其数据）。同样不接入仅限内部使用或明文禁止公开展示的第三方商业风险库。
            </p>
          </div>

          {/* 6.2 proxycheck full-pipeline mapping */}
          <div id="proxycheck-mapping" className="p-5 sm:p-6">
            <h3 className="m-0 text-[15px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              6.2 proxycheck.io 完整链路映射口径、三种 VPN 语义与 72 小时共用缓存
            </h3>
            <p
              className="m-0 mt-2 text-[13px] leading-[1.75]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <code className="font-mono-qc">proxycheck.io</code> 仅作为本站多源核验信号之一：遵循上游条款，绝不原样展示整份返回体，仅提取精简类型与厂商名。自有名单已可直接下结论（Tor、名单内带厂商名 VPN、Apple 私密转发、Cloudflare WARP、私网与保留地址）时按策略跳过外部查询；每日配额按上游重置日（UTC−07:00）持久化跨实例计数，额度紧张时按
              <strong style={{ color: 'var(--ink-primary)' }}>本机自查 &gt; 指定 IP 查询 &gt; 工具接口</strong>
              优先保障。缓存采取两层共用绝对到期时间：引擎情报缓存与主站报告缓存共享同一截止点——
              <strong style={{ color: 'var(--ink-primary)' }}>自上游观测时间起最长 72 小时</strong>
              ，绝不累加续期。
            </p>

            <div className="mt-3.5 overflow-x-auto rounded-[10px] border" style={{ borderColor: 'var(--border-default)' }}>
              <table className="w-full border-collapse text-[12px] leading-[1.65]">
                <thead>
                  <tr
                    className="border-b text-left text-[11px]"
                    style={{
                      borderColor: 'var(--border-default)',
                      background: 'var(--bg-subtle)',
                      color: 'var(--ink-muted)',
                    }}
                  >
                    <th className="px-3.5 py-2 font-semibold">proxycheck 返回特征</th>
                    <th className="px-3.5 py-2 font-semibold">页面展示口径</th>
                    <th className="px-3.5 py-2 font-semibold whitespace-nowrap">参与判型</th>
                    <th className="px-3.5 py-2 font-semibold whitespace-nowrap">参与计分</th>
                    <th className="px-3.5 py-2 font-semibold">边界与说明</th>
                  </tr>
                </thead>
                <tbody>
                  {PROXYCHECK_MAPPING_ROWS.map((row) => (
                    <tr
                      key={row.rawResponse}
                      className="border-t align-top"
                      style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-secondary)' }}
                    >
                      <td className="font-mono-qc px-3.5 py-2.5 font-medium" style={{ color: 'var(--ink-primary)' }}>
                        {row.rawResponse}
                      </td>
                      <td className="px-3.5 py-2.5">{row.display}</td>
                      <td className="px-3.5 py-2.5 whitespace-nowrap">{row.typing}</td>
                      <td className="px-3.5 py-2.5 whitespace-nowrap">{row.scoring}</td>
                      <td className="px-3.5 py-2.5">{row.notes}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div
              className="mt-3.5 rounded-[10px] border p-3.5 text-[12.5px] leading-[1.7]"
              style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)', color: 'var(--ink-secondary)' }}
            >
              <strong style={{ color: 'var(--ink-primary)' }}>三种 VPN 标注语义严格区分：</strong>
              报告不再笼统写为同一句“确认商业 VPN 出口”，而是按证据来源精确区分为：
              ① <strong style={{ color: 'var(--ink-primary)' }}>外部来源标注的 VPN</strong>（如 proxycheck 返回带厂商名判定）；
              ② <strong style={{ color: 'var(--ink-primary)' }}>VPN 服务器入口</strong>（通过厂商公开主机名 DoH 解析得到的接入入口 IP，入口与出站出口未必相同）；
              ③ <strong style={{ color: 'var(--ink-primary)' }}>已验证的 VPN 出口</strong>（来自公开验证出口名单的已知共享出口）。
            </div>
          </div>

          {/* 6.3 Anonymous network rows & 4 states */}
          <div id="anonymous-network-display" className="p-5 sm:p-6">
            <h3 className="m-0 text-[15px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              6.3 匿名网络按来源分行与四态透明展示
            </h3>
            <p
              className="m-0 mt-2 text-[13px] leading-[1.75]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              报告中的「匿名网络」栏不再以单行笼统结论覆盖所有来源，而是明确拆分为
              <strong style={{ color: 'var(--ink-primary)' }}>「本站名单」</strong>（现有离线公开名单及自有库中的 VPN 入口、Tor 出口与已验证公开代理）与
              <strong style={{ color: 'var(--ink-primary)' }}>「外部来源」</strong>（如 <code className="font-mono-qc">proxycheck</code>、<code className="font-mono-qc">ipquery</code>、<code className="font-mono-qc">avastel</code> 公开代理名单）；由于商业住宅代理出口主动采集目前暂缓，不展示“本站观测”行。首页、AI 专页、工具接口、导出卡、Markdown 与终端文本共享同一份来源分行结论。
            </p>
            <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              <div
                className="rounded-[10px] border p-3 text-[12px] leading-[1.65]"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
              >
                <div className="font-bold" style={{ color: 'var(--tone-ok)' }}>1. 查完未命中</div>
                <p className="m-0 mt-1" style={{ color: 'var(--ink-secondary)' }}>
                  本次实际完成核验且未命中匿名标签。
                </p>
              </div>
              <div
                className="rounded-[10px] border p-3 text-[12px] leading-[1.65]"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
              >
                <div className="font-bold" style={{ color: 'var(--ink-primary)' }}>2. 使用缓存（标明时间）</div>
                <p className="m-0 mt-1" style={{ color: 'var(--ink-secondary)' }}>
                  命中短期缓存时如实标注对应的观测或缓存时间，不冒充刚实时拉取。
                </p>
              </div>
              <div
                className="rounded-[10px] border p-3 text-[12px] leading-[1.65]"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
              >
                <div className="font-bold" style={{ color: 'var(--ink-secondary)' }}>3. 按策略跳过</div>
                <p className="m-0 mt-1" style={{ color: 'var(--ink-secondary)' }}>
                  例如自有名单已能直接下结论，或目标属于私网/保留地址，按策略跳过外部调用。
                </p>
              </div>
              <div
                className="rounded-[10px] border p-3 text-[12px] leading-[1.65]"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
              >
                <div className="font-bold" style={{ color: 'var(--tone-warn)' }}>4. 本次不可用</div>
                <p className="m-0 mt-1" style={{ color: 'var(--ink-secondary)' }}>
                  细分超时、熔断、报错、无效响应与额度耗尽；仅确认属额度原因时才写「今日额度已用完」，绝不视作干净。
                </p>
              </div>
            </div>
            <p
              className="m-0 mt-2.5 text-[12.5px] leading-[1.7]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <strong style={{ color: 'var(--ink-primary)' }}>“未发现”成立条件：</strong>
              仅当本次<strong style={{ color: 'var(--ink-primary)' }}>全部已启用且适用于当前 IP 的来源</strong>均完成核验且未命中时，总览才标注「未发现 Tor / VPN / 代理」；若任一适用来源本次不可用，则如实提示「部分来源本次未查询」。
            </p>
          </div>

          {/* 6.4 avastel 1d & D3 classification refinements */}
          <div id="avastel-type-refinement" className="p-5 sm:p-6">
            <h3 className="m-0 text-[15px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              6.4 avastel 1 天公开代理名单与两项判型微调
            </h3>
            <div className="mt-2.5 grid grid-cols-1 gap-3 md:grid-cols-2">
              <div
                className="rounded-[10px] border p-4 text-[12.5px] leading-[1.72]"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
              >
                <div className="font-bold" style={{ color: 'var(--ink-primary)' }}>
                  avastel 1 天公开代理名单（MIT · 独立非计分提示）
                </div>
                <ul className="m-0 mt-1.5 list-disc space-y-1.5 pl-4" style={{ color: 'var(--ink-secondary)' }}>
                  <li>
                    <strong style={{ color: 'var(--ink-primary)' }}>样本性质与保留期</strong>：来自 <code className="font-mono-qc">antoinevastel/avastel-bot-ips-lists</code>（MIT 协议）的 1 天代理验证样本，每日构建维护<strong>最近 7 天并集</strong>。
                  </li>
                  <li>
                    <strong style={{ color: 'var(--ink-primary)' }}>不续期原则</strong>：最后观测时间严格按<strong>上游快照日期</strong>记录，同一份快照重复下载绝不续期。
                  </li>
                  <li>
                    <strong style={{ color: 'var(--ink-primary)' }}>独立字段、0 扣分</strong>：与 5 天名单的 <code className="font-mono-qc">BOT_PROXY</code> 标记彻底分离；首月作为独立提示字段展示，不扣纯净度分、不设封顶、不影响 AI 综合分。
                  </li>
                  <li>
                    <strong style={{ color: 'var(--ink-primary)' }}>住宅防误伤提示</strong>：住宅或动态 IP 命中代理观测时一律附带最后观测时间，并注明「住宅代理的出口可能同时存在正常家庭用户」。
                  </li>
                </ul>
              </div>

              <div
                className="rounded-[10px] border p-4 text-[12.5px] leading-[1.72]"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
              >
                <div className="font-bold" style={{ color: 'var(--ink-primary)' }}>
                  两项克制的网络判型微调
                </div>
                <ul className="m-0 mt-1.5 list-disc space-y-1.5 pl-4" style={{ color: 'var(--ink-secondary)' }}>
                  <li>
                    <strong style={{ color: 'var(--ink-primary)' }}>命中 Spamhaus ASN-DROP 时的家宽降级</strong>：当原判定为「住宅家宽」的地址命中 Spamhaus ASN-DROP 时，降级标注为<strong>「运营商网络 · 未确认家宽」</strong>并提示所属 ASN 位于高风险名单，<strong>不改判为机房或代理</strong>（ASN-DROP 仅代表整网信誉风险，不足以反推物理机房属性，但降低了确认家宽的把握）。
                  </li>
                  <li>
                    <strong style={{ color: 'var(--ink-primary)' }}>已核验租赁主体判型</strong>：当 RIR/RDAP 直属登记主体命中附带注册局独立证据的已核验租赁名单（例如 <code className="font-mono-qc">Internet Utilities NA LLC</code>）时，标注为<strong>「运营商网络 · 疑似转租」</strong>；登记主体与所属 ASN 不符不足以单独证明为商业代理，<strong>首月不额外扣分</strong>。
                  </li>
                  <li>
                    <strong style={{ color: 'var(--ink-primary)' }}>弱证据克制</strong>：PTR 关键词与同段邻居模板等弱证据继续维持“只展示、不强行改判”的原则。
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 7. Own-Library Isolation & Independent Verification (Plan B 3.0 & 3.1) */}
      <section
        id="own-library"
        className="panel-surface overflow-hidden"
        aria-label="自有库隔离与独立验证原则"
      >
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5"
          style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
        >
          <div>
            <h2 className="font-serif-qc m-0 text-[18px] font-bold">
              七、自有库隔离、独立验证与防扩散原则
            </h2>
            <p className="m-0 mt-1 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
              严格区分调查线索、独立公开上线证据与封存评估集，禁止商业源回写与用户查询建库，防止单点观测引发网段连坐。
            </p>
          </div>
          <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            零回写 · 零查询留存 · 定时过期
          </span>
        </div>

        <div className="p-5 sm:p-6">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div
              className="rounded-[10px] border p-3.5 text-[12.5px] leading-[1.68]"
              style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
            >
              <strong className="block" style={{ color: 'var(--ink-primary)' }}>
                1. 商业源绝不回写自有库
              </strong>
              <p className="m-0 mt-1" style={{ color: 'var(--ink-secondary)' }}>
                <code className="font-mono-qc">proxycheck</code>、<code className="font-mono-qc">ipquery</code> 等外部接口响应仅作短期缓存（最长 72 小时），绝不写入自有库任何数据表，也不用于校正或生成自有名单；<code className="font-mono-qc">avastel</code> 公开名单标为「外部来源」，不混作自有观测。
              </p>
            </div>
            <div
              className="rounded-[10px] border p-3.5 text-[12.5px] leading-[1.68]"
              style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
            >
              <strong className="block" style={{ color: 'var(--ink-primary)' }}>
                2. 仅收录独立公开证据
              </strong>
              <p className="m-0 mt-1" style={{ color: 'var(--ink-secondary)' }}>
                自有库只收录独立获得的公开证据：VPN 公开主机名 DoH 解析（标记为入口）、许可明确的公开代理经本站 <code className="font-mono-qc">/v1/whoami</code> 回显验证、以及附带注册局证据/许可与复核期限的人工名单；绝不存储用户查询记录，也不生成「共享人数」。
              </p>
            </div>
            <div
              className="rounded-[10px] border p-3.5 text-[12.5px] leading-[1.68]"
              style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
            >
              <strong className="block" style={{ color: 'var(--ink-primary)' }}>
                3. 严禁连坐扩散与安全发布
              </strong>
              <p className="m-0 mt-1" style={{ color: 'var(--ink-secondary)' }}>
                单个出口观测<strong>绝不自动扩散</strong>至整个 <code className="font-mono-qc">/24</code> 网段或整个 ASN；IPv6 观测按 <code className="font-mono-qc">/64</code> 聚合评估。每日发布包仅导出允许公开的派生字段，彻底剥离内部厂商编号、原始证据明细与商业缓存。
              </p>
            </div>
          </div>

          <div className="mt-4 overflow-x-auto rounded-[10px] border" style={{ borderColor: 'var(--border-default)' }}>
            <table className="w-full border-collapse text-[12px] leading-[1.65]">
              <thead>
                <tr
                  className="border-b text-left text-[11px]"
                  style={{
                    borderColor: 'var(--border-default)',
                    background: 'var(--bg-subtle)',
                    color: 'var(--ink-muted)',
                  }}
                >
                  <th className="px-3.5 py-2 font-semibold whitespace-nowrap">自有库观测 / 名单类型</th>
                  <th className="px-3.5 py-2 font-semibold whitespace-nowrap">自动过期周期</th>
                  <th className="px-3.5 py-2 font-semibold">采集与复核规则</th>
                </tr>
              </thead>
              <tbody>
                {OWN_LIBRARY_EXPIRY_ROWS.map((row) => (
                  <tr
                    key={row.category}
                    className="border-t align-top"
                    style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-secondary)' }}
                  >
                    <td className="px-3.5 py-2.5 font-semibold whitespace-nowrap" style={{ color: 'var(--ink-primary)' }}>
                      {row.category}
                    </td>
                    <td className="font-mono-qc px-3.5 py-2.5 font-semibold whitespace-nowrap" style={{ color: 'var(--ink-primary)' }}>
                      {row.ttl}
                    </td>
                    <td className="px-3.5 py-2.5">{row.rule}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p className="m-0 mt-3 text-[12px] leading-[1.68]" style={{ color: 'var(--ink-muted)' }}>
            三类数据物理隔离：调查线索仅提示人工核查，不得直接上线；封存评估集仅用于月度效果对比，一旦用于排查规则即转入回归集并更换新样本。详细数据流与缓存留存时间见{' '}
            <Link href="/privacy" className="font-semibold underline underline-offset-3" style={{ color: 'var(--ink-secondary)' }}>
              隐私政策
            </Link>
            。
          </p>
        </div>
      </section>
    </>
  );
}
