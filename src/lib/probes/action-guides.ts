/**
 * 全站极简分步操作指引（中 / 英）
 *
 * 写作铁律：
 * 1. 面向不懂技术的普通用户：先给结论（开/关/换），每步 ≤ 1 句人话，不写说明书长段落；
 * 2. 所有路径和开关均为真实官方入口，绝不编造不存在的设置；
 * 3. 严守全站合规红线：仅讲浏览器与系统常规设置，不提代理客户端名称，不写违规承诺用语。
 */

import type { ActionGuide } from '@/types/ipqc';

/* ============================================================================
 * 中文极简指引
 * ========================================================================== */

/** DNS 解析器问题（全受限 / 混合分流 / 跨区） */
export function buildDnsActionGuide(
  variant: 'all_cn' | 'mixed_split' | 'cross_region',
): ActionGuide {
  const plainSummary =
    variant === 'mixed_split'
      ? '部分测试走了海外、部分走了国内（常见于按域名分流），日常正常可不管；想统一按下面 2 种情况试。'
      : variant === 'cross_region'
        ? '当前 DNS 地区和出口不一致。让浏览器改用公共加密 DNS，或交回系统统一管理即可。'
        : '选哪种取决于你的上网方式：先试「情况 1」，如果网页打不开再切「情况 2」。';

  return {
    plainSummary,
    effort: '1 分钟',
    branches: [
      {
        id: 'doh-custom-on',
        label: '情况 1：浏览器直接改（先试）',
        when: '平时没折腾过系统 DNS，想最快搞定',
        verdictBadge: { label: '开启 + 选自定义', tone: 'on' },
        steps: [
          {
            title: '打开「安全 DNS」设置',
            path: ['设置', '隐私和安全', '安全', '使用安全 DNS'],
            code: 'chrome://settings/security',
            detail: 'Chrome 复制上方地址粘贴打开；Edge 进 edge://settings/privacy；Firefox 找「基于 HTTPS 的 DNS」。',
          },
          {
            title: '保持开启，改选下方「自定义」',
            detail:
              '别选默认的「使用当前服务提供商」（它仍走电信/联通），改选 Cloudflare (1.1.1.1) 或 Google。',
          },
          {
            title: '回来点「重新检测」',
            detail: '如果改完后网页打不开，切到「情况 2」把开关关掉即可。',
          },
        ],
      },
      {
        id: 'doh-off-system',
        label: '情况 2：系统已接管 / 打不开网页',
        when: '系统工具已统一管 DNS，或按情况 1 改完打不开网页',
        verdictBadge: { label: '直接关闭', tone: 'off' },
        steps: [
          {
            title: '打开「安全 DNS」设置',
            path: ['设置', '隐私和安全', '安全', '使用安全 DNS'],
            code: 'chrome://settings/security',
            detail: 'Edge 进 edge://settings/privacy；Firefox 进「隐私与安全 → 基于 HTTPS 的 DNS」。',
          },
          {
            title: '把「使用安全 DNS」设为关闭',
            detail: '关闭后交回给系统网络统一处理，避免浏览器自己发请求绕开系统设置。',
          },
          {
            title: '确认系统里没写死国内 DNS，再点「重新检测」',
            path: ['系统设置', '网络', 'DNS'],
            detail: '若改完这两种方式依然只显示国内运营商，说明网络出口本身把测试域名交给了本地解析，不用反复开关浏览器。',
          },
        ],
      },
    ],
    doneWhen: '重新检测后，跨区非公共解析提示消失，或已识别为预期公共解析器（如 Cloudflare / Google）即可。',
  };
}

/** WebRTC 泄露 */
export function buildWebRtcActionGuide(
  variant: 'global_leak' | 'domestic_unproven' = 'global_leak',
): ActionGuide {
  return {
    plainSummary:
      variant === 'domestic_unproven'
        ? '仅国内节点看到另一地址，如果是预期的国内直连可以不管；想限制按你的浏览器操作：'
        : '网页能通过 WebRTC 读到另一个公网地址。按你正在用的浏览器设置，1 分钟搞定：',
    effort: '1 分钟',
    branches: [
      {
        id: 'webrtc-chrome-edge',
        label: 'Chrome / Edge',
        matchDevice: { browsers: ['chrome', 'edge'] },
        when: 'Chrome 和 Edge 没有自带开关，装 1 个 Google 官方扩展就行',
        verdictBadge: { label: '装官方扩展并选第 2 项', tone: 'change' },
        steps: [
          {
            title: '安装 Google 官方扩展',
            code: 'WebRTC Network Limiter',
            detail: '别去浏览器设置里翻，没有这个开关。在应用商店搜上方名称安装。',
          },
          {
            title: '在扩展选项里选第 2 项',
            path: ['扩展图标', '选项', 'Use only my default public IP address'],
            detail: '若极少用网页视频通话，可选最底部的 Disable non-proxied UDP 更彻底。',
          },
          {
            title: '回来点「重新检测」',
            detail: '如果以后开在线会议没声音，改回第 2 项或临时关掉扩展即可。',
          },
        ],
      },
      {
        id: 'webrtc-firefox',
        label: 'Firefox',
        matchDevice: { browsers: ['firefox'] },
        when: 'Firefox 自带参数，不用装扩展',
        verdictBadge: { label: '把参数改为 true', tone: 'on' },
        steps: [
          {
            title: '地址栏打开高级配置',
            code: 'about:config',
            detail: '粘贴进地址栏回车，点「接受风险并继续」。',
          },
          {
            title: '搜索下方参数并切换为 true',
            code: 'media.peerconnection.ice.default_address_only',
            detail: '点右侧切换按钮把 false 改成 true，立即生效。',
          },
          {
            title: '回来点「重新检测」',
            detail: '无需重启浏览器。',
          },
        ],
      },
      {
        id: 'webrtc-safari',
        label: 'Safari',
        matchDevice: { browsers: ['safari'] },
        when: '收回无关站点的音视频权限后再复测',
        verdictBadge: { label: '设为询问或拒绝', tone: 'off' },
        steps: [
          {
            title: '收回不必要的音视频权限',
            path: ['Safari 设置', '网站', '摄像头 / 麦克风'],
            detail: '把无关站点改为「询问」或「拒绝」；收回不必要的音视频权限后复测，仍以 STUN 实测为准。',
          },
          {
            title: '回来点「重新检测」',
            detail: '刷新页面确认 STUN 实测状态更新，结果仍以实测为准。',
          },
        ],
      },
    ],
    doneWhen: '重新检测后，WebRTC 不再出现额外公网地址（或仅显示 mDNS）即可。',
  };
}

/** IPv6 跨区出口 */
export function buildIpv6ActionGuide(): ActionGuide {
  return {
    plainSummary:
      '你的 IPv4 和 IPv6 落在不同国家，浏览器常会优先走 IPv6。最快办法是在系统里关掉公网 IPv6（随时可恢复）：',
    effort: '1 分钟',
    branches: [
      {
        id: 'ipv6-macos',
        label: 'macOS（推荐）',
        matchDevice: { oses: ['macos'] },
        when: '改 1 个下拉菜单，不影响隔空投送和局域网',
        verdictBadge: { label: '改为「仅本地链接」', tone: 'off' },
        steps: [
          {
            title: '打开当前网络详情',
            path: ['系统设置', '网络', '当前 Wi-Fi / 以太网', '详细信息'],
            detail: '点正在使用的绿色网络右侧的「详细信息」。',
          },
          {
            title: '把 IPv6 改为「仅本地链接」',
            path: ['TCP/IP', '配置 IPv6', '仅本地链接'],
            detail: '点右下角「好」保存，随时可改回「自动」。',
          },
          {
            title: '等 2 秒，回来点「重新检测」',
            detail: '不用重启电脑。',
          },
        ],
      },
      {
        id: 'ipv6-windows',
        label: 'Windows（推荐）',
        matchDevice: { oses: ['windows'] },
        when: '取消 1 个勾选框，随时可重新勾回',
        verdictBadge: { label: '取消勾选 TCP/IPv6', tone: 'off' },
        steps: [
          {
            title: '按 Win + R 打开网络连接',
            code: 'ncpa.cpl',
            detail: '输入上方命令回车，直接打开网卡列表。',
          },
          {
            title: '取消勾选 IPv6 并确定',
            path: ['右键当前网络', '属性', 'Internet 协议版本 6 (TCP/IPv6)'],
            detail: '把这一项前面的勾取消，点「确定」保存。',
          },
          {
            title: '回来点「重新检测」',
            detail: '刷新确认变为纯 IPv4 出口。',
          },
        ],
      },
      {
        id: 'ipv6-align',
        label: '保留 IPv6（双栈对齐）',
        when: '你的业务必须用 IPv6，不想关闭',
        verdictBadge: { label: '让 IPv6 与 IPv4 同国', tone: 'change' },
        steps: [
          {
            title: '让网络通道同时接管 IPv6',
            detail: '确保国际 IPv6 和 IPv4 从同一个国家出口发出，而不是本地宽带直出 IPv6。',
          },
          {
            title: '回来点「重新检测」',
            detail: '确认 IPv4 与 IPv6 国家一致。',
          },
        ],
      },
    ],
    doneWhen: '重新检测后，IPv6 显示「纯 IPv4」或与 IPv4 位于同一国家即可。',
  };
}

/** 终端与浏览器出口不一致 */
export function buildCliMismatchActionGuide(): ActionGuide {
  return {
    plainSummary:
      '命令行终端默认不跟随浏览器走同一出口。把终端的出口环境变量对齐，就能消除双端不同 IP：',
    effort: '1 分钟',
    branches: [
      {
        id: 'cli-unix',
        label: 'macOS / Linux',
        matchDevice: { oses: ['macos', 'linux'] },
        when: '使用系统终端、iTerm2 或 Linux Shell',
        verdictBadge: { label: '对齐终端出口', tone: 'change' },
        steps: [
          {
            title: '查看当前终端有哪些代理变量名（只读）',
            code: "printenv | cut -d= -f1 | grep -iE '^(https?|all|no)_proxy$'",
            detail: '这里只显示相关变量名，实际出口请回多端核对重测。',
          },
          {
            title: '把终端和浏览器统一到同一出口',
            detail: '配置与浏览器一致的 HTTP_PROXY / HTTPS_PROXY，并让 NO_PROXY 包含 localhost,127.0.0.1。',
          },
          {
            title: '回本页「多端核对」重跑只读命令',
            detail: '确认两端显示的出口地址一致。',
          },
        ],
      },
      {
        id: 'cli-win',
        label: 'Windows PowerShell',
        matchDevice: { oses: ['windows'] },
        when: '使用 Windows Terminal / PowerShell',
        verdictBadge: { label: '对齐终端出口', tone: 'change' },
        steps: [
          {
            title: '查看当前代理变量名（只读）',
            code: "Get-ChildItem Env: | Where-Object { $_.Name -match '^(https?|all|no)_proxy$' } | Select-Object -ExpandProperty Name",
            detail: '这里只显示相关变量名，实际出口请回多端核对重测。',
          },
          {
            title: '统一出口变量或重开终端窗口',
            detail: '配置一致的 HTTP_PROXY / HTTPS_PROXY，并在 NO_PROXY 保留 localhost,127.0.0.1。',
          },
          {
            title: '回本页「多端核对」重跑只读命令',
            detail: '确认网页与终端出口一致。',
          },
        ],
      },
    ],
    doneWhen: '重新执行「多端核对」后，终端显示「与浏览器一致」即可。',
  };
}

/** Date 与 Intl 时钟矛盾 */
export function buildClockContradictionActionGuide(): ActionGuide {
  return {
    plainSummary:
      '系统时间和浏览器时区对不上，几乎都是「只改一半时区」的插件引起的——关掉它就行，不用改电脑时间。',
    effort: '1 分钟',
    branches: [
      {
        id: 'clock-ext',
        label: '关闭冲突扩展',
        when: '排查改时区 / 防指纹扩展',
        verdictBadge: { label: '停用冲突扩展', tone: 'off' },
        steps: [
          {
            title: '打开浏览器扩展页',
            code: 'chrome://extensions',
            detail: 'Edge 用 edge://extensions，Firefox 用 about:addons。',
          },
          {
            title: '关闭改时区或防指纹伪装插件',
            detail: '不确定是哪一个？先用无痕窗口测一下，无痕正常就肯定是某个扩展导致的。',
          },
          {
            title: '回来点「重新检测」',
            detail: '无需修改电脑系统时区，保持真实自洽最稳妥。',
          },
        ],
      },
    ],
    doneWhen: '刷新后不再提示「Date/Intl 时钟冲突」即可。',
  };
}

/** 地理定位权限已授予 */
export function buildGeolocationActionGuide(): ActionGuide {
  return {
    plainSummary: '浏览器已允许网页读你的实际定位，与海外出口不在同国时容易冲突，收回权限就行。',
    effort: '30 秒',
    branches: [
      {
        id: 'geo-site',
        label: '收回定位权限',
        when: '修改当前网站的位置权限',
        verdictBadge: { label: '改为「询问」或「禁止」', tone: 'off' },
        steps: [
          {
            title: '收回当前网站的位置权限',
            path: ['当前网站权限', '位置', '询问 / 禁止'],
            detail: '在当前网站权限中把位置改为「询问」或「禁止」，再刷新本页。',
          },
          {
            title: '刷新本页复测',
            detail: '仅需修改当前网站权限，改完刷新即生效。',
          },
        ],
      },
    ],
    doneWhen: '刷新后「定位权限已授予」扣分消失即可。',
  };
}

/** UA 与底层系统冲突 */
export function buildPlatformMismatchActionGuide(): ActionGuide {
  return {
    plainSummary: '浏览器伪装成了别的系统，但底层参数对不上，关掉 UA 插件或开发者工具手机模拟就行。',
    effort: '1 分钟',
    branches: [
      {
        id: 'ua-ext',
        label: '恢复真实 UA',
        when: '停用 UA 伪装扩展或手机模拟',
        verdictBadge: { label: '关闭 UA 改写', tone: 'off' },
        steps: [
          {
            title: '关闭 User-Agent 切换类扩展',
            code: 'chrome://extensions',
            detail: '停用名称含 User-Agent / UA Switcher / Fingerprint 的扩展。',
          },
          {
            title: '关闭 F12 里的手机/设备模拟，再刷新复测',
            path: ['F12 开发者工具', '关闭设备模拟图标'],
            detail: '恢复正常桌面模式后刷新页面即可。',
          },
        ],
      },
    ],
    doneWhen: '刷新后不再提示「UA/OS 平台冲突」即可。',
  };
}

/** 自动化 / 无头浏览器特征 */
export function buildWebdriverActionGuide(): ActionGuide {
  return {
    plainSummary: '当前窗口带自动化调试标记（webdriver），反机器人防线会直接拦截。换普通浏览器打开就行。',
    effort: '30 秒',
    branches: [
      {
        id: 'webdriver-normal',
        label: '换普通浏览器',
        when: '登录重要账号时',
        verdictBadge: { label: '用常规桌面浏览器', tone: 'change' },
        steps: [
          {
            title: '不要在自动化或远程调试窗口登录账号',
            detail: '关闭由脚本或带 --remote-debugging-port 启动的浏览器窗口。',
          },
          {
            title: '直接打开普通 Chrome / Edge / Safari 重测',
            detail: '正常桌面窗口不会携带自动化标记。',
          },
        ],
      },
    ],
    doneWhen: '用普通浏览器打开后无自动化扣分即可。',
  };
}

/** 多域名分流 */
export function buildSplitRoutingActionGuide(
  platformName: string,
  kind: 'cross_country' | 'same_country',
): ActionGuide {
  return {
    plainSummary:
      kind === 'cross_country'
        ? `${platformName} 的网页和接口走了不同国家，容易登录循环或报错。把同平台域名归到同一出口即可：`
        : `${platformName} 的不同子域名走了多个出口 IP，统一成 1 个固定出口更稳：`,
    effort: '2 分钟',
    branches: [
      {
        id: 'split-unify',
        label: '统一平台出口',
        when: '消除网页与接口跨区/多 IP 切换',
        verdictBadge: { label: '统一到同一出口', tone: 'change' },
        steps: [
          {
            title: '看本页「域名实测」表，找出走偏的域名',
            detail: '哪一行的国家或出口 IP 和别的不一样，就是它走了别的线路。',
          },
          {
            title: '把这些域名统一到同一固定出口',
            detail: '不要开启按请求随机轮换出口；改完新开标签页避免旧连接缓存。',
          },
          {
            title: '回来点「重新检测」',
            detail: '确认所有核心域名显示同一地区和出口。',
          },
        ],
      },
    ],
    doneWhen: '下方域名实测表里所有核心域名都归属同一国家与同一 IP 即可。',
  };
}

export type RegionUnsupportedGuideMode =
  | 'unsupported'
  | 'single_track'
  | 'single_track_api_only'
  | 'list_restricted_api_ok'
  | 'list_ok_api_restricted'
  | 'unknown_country_api_restricted';

/** 地区不支持 / Gemini 双轨名单与 API 实测冲突 */
export function buildRegionUnsupportedActionGuide(
  platformName: string,
  mode: boolean | RegionUnsupportedGuideMode = false,
): ActionGuide {
  const resolvedMode: RegionUnsupportedGuideMode =
    mode === true
      ? 'single_track'
      : mode === false
        ? 'unsupported'
        : mode;

  const plainSummary =
    resolvedMode === 'list_restricted_api_ok'
      ? `当前出口地区在 ${platformName} 双轨受限名单内，但 API 实测已响应；若网页或 App 仍提示不可用，建议改用明确支持的地区出口。`
      : resolvedMode === 'list_ok_api_restricted'
        ? `当前出口地区未列为受限，但 ${platformName} API 实测返回地区受限（可能受跨区广播或入口策略影响），建议更换目标地区原生出口。`
        : resolvedMode === 'unknown_country_api_restricted'
          ? `当前出口地区暂未确认，但 ${platformName} API 实测返回地区受限。改浏览器没用，请更换明确支持的地区出口后再复测。`
          : resolvedMode === 'single_track_api_only'
            ? `当前出口仅 ${platformName} API 受限（网页/App 未列为受限名单，仅有名单参考）。改浏览器没用，如需使用 API 请更换双轨都支持的地区出口。`
            : resolvedMode === 'single_track'
              ? `当前地区只支持 ${platformName} 网页或 API 的其中一侧。改浏览器没用，换个双轨都支持的地区出口就行。`
              : `当前出口所在国家不在 ${platformName} 支持名单内。改浏览器没用，直接换到支持地区出口即可。`;

  const stepOneDetail =
    resolvedMode === 'list_ok_api_restricted'
      ? '优先换用登记国与定位国一致的原生支持地区出口（避开跨区广播段），例如美、日、英、新等常见支持地区。'
      : '例如美、日、英、新、欧等常见明确支持地区，避开受限地区。';

  return {
    plainSummary,
    effort: '1 分钟',
    branches: [
      {
        id: 'region-switch',
        label: '换到支持地区出口',
        when: '别在浏览器里白折腾，直接切地区',
        verdictBadge: { label: '更换支持地区出口', tone: 'change' },
        steps: [
          {
            title: '把网络出口换到官方支持地区',
            detail: stepOneDetail,
          },
          {
            title: '等 3 秒新开标签页，点「重新检测」',
            detail: '避免浏览器缓存之前的地区拒绝页面。',
          },
        ],
      },
    ],
    doneWhen: '重新检测后，「地区支持」变绿且接口实测正常响应即可。',
  };
}

/** 接口返回 403 / 非预期状态码（按平台与实际 HTTP 状态码精准定制排查与验收步骤） */
export function buildApiBlockedActionGuide(
  platformName: string,
  options?: { countryKnown?: boolean; httpStatus?: number | null },
): ActionGuide {
  const countryKnown = options?.countryKnown !== false;
  const httpStatus =
    typeof options?.httpStatus === 'number' && Number.isFinite(options.httpStatus)
      ? options.httpStatus
      : null;
  const statusPhrase =
    httpStatus === 403
      ? '拦截（403）'
      : httpStatus !== null
        ? `未预期的状态（HTTP ${httpStatus}）`
        : '拦截或异常响应';

  const normalized = platformName.trim().toLowerCase();
  const isClaude = normalized.includes('claude');
  const isChatGpt = normalized.includes('chatgpt') || normalized.includes('openai');
  const isGemini = normalized.includes('gemini');

  const statusStep = isClaude
    ? {
        title: '先看本页顶部 Claude 官方状态条',
        detail: '官方服务出现波动时等待恢复即可，无需折腾本机。',
      }
    : isChatGpt
      ? {
          title: '先核对 OpenAI 官方服务状态（status.openai.com）',
          detail: '确认 OpenAI 官方接口无服务波动后，再排查当前出口。',
        }
      : isGemini
        ? {
            title: '先确认 Google 服务可用性',
            detail: '确认 Google 与 Gemini 接口无官方波动后，再排查当前出口。',
          }
        : {
            title: `先确认 ${platformName} 官方服务无波动`,
            detail: '官方侧出现临时故障时等待恢复即可，无需改动本机设置。',
          };

  const verifyDetail = isClaude
    ? '看 api.anthropic.com 是否从异常恢复为到达鉴权或正常响应（返回 HTTP 401 或 200 即代表网络层已放行）。'
    : isChatGpt
      ? '看 api.openai.com 合规探测是否从异常恢复为正常返回。'
      : isGemini
        ? '看 generativelanguage.googleapis.com 是否从异常恢复为到达鉴权或正常响应（返回 400 API_KEY_INVALID 或 HTTP 200 即代表网络层已放行）。'
        : '看接口是否从异常恢复为正常响应。';

  const doneWhen = isClaude
    ? '重新检测后，api.anthropic.com 到达鉴权或正常响应（HTTP 401 或 200）且无拦截提示即可。'
    : isChatGpt
      ? '重新检测后，api.openai.com 合规探测正常返回即可。'
      : isGemini
        ? '重新检测后，generativelanguage.googleapis.com 到达鉴权或正常响应（400 API_KEY_INVALID 或 HTTP 200）且无拦截提示即可。'
        : '接口实测恢复正常响应且无异常拦截提示即可。';

  return {
    plainSummary: countryKnown
      ? `出口地区未列为受限，但 ${platformName} 接口实测返回${statusPhrase}。按下面 3 步 1 分钟定位原因：`
      : `出口地区暂未确认，且 ${platformName} 接口实测返回${statusPhrase}。按下面 3 步 1 分钟定位原因：`,
    effort: '1 分钟',
    branches: [
      {
        id: 'api-403-triage',
        label: '3 步快速定位',
        when: countryKnown
          ? `地区未列为受限但接口返回${statusPhrase}`
          : `地区未确认且接口返回${statusPhrase}`,
        verdictBadge: { label: '先看官方，再换出口', tone: 'check' },
        steps: [
          statusStep,
          {
            title: '看本页有没有命中黑名单或跨区 IPv6',
            detail: '有的话先处理 IPv6 跨区，或换一条干净独立的出口再试。',
          },
          {
            title: '换出口后点「重新检测」',
            detail: verifyDetail,
          },
        ],
      },
    ],
    doneWhen,
  };
}

/** 出口 IP 信誉 / 类型 / 稳定性问题 */
export function buildExitReputationActionGuide(
  kind:
    | 'tor'
    | 'blacklist'
    | 'blacklist_low'
    | 'vpn'
    | 'neighbor'
    | 'datacenter'
    | 'hopping'
    | 'broadcast',
): ActionGuide {
  if (kind === 'datacenter') {
    return {
      plainSummary:
        '这是机房网段；机房属性本身不说明是否上榜，黑名单结果另看。若未上榜且平时没老弹验证码，固定用这一个出口就行。',
      effort: '按需调整',
      branches: [
        {
          id: 'dc-keep-or-upgrade',
          label: '使用建议',
          when: '改浏览器消不掉机房属性，结合黑名单结果与实际体验决定',
          verdictBadge: { label: '日常顺畅就固定用', tone: 'check' },
          steps: [
            {
              title: '未上榜且没频繁弹验证码：固定这一个出口，别老换 IP',
              detail: '机房 IP 最怕频繁乱切，长期固定用通常稳得多。',
            },
            {
              title: '老弹验证码再考虑换住宅 / ISP 出口',
              detail: '换完点「重新检测」，确认网络类型更新。',
            },
          ],
        },
      ],
      doneWhen: '保持单一固定出口使用，或更换住宅/ISP 出口后复测分数上升。',
    };
  }

  if (kind === 'blacklist_low') {
    return {
      plainSummary:
        '少量来源有记录，若日常正常可先观察，反复验证再处理；改浏览器消不掉该记录，需要时换干净出口即可。',
      effort: '按需调整 · 无需改浏览器',
      branches: [
        {
          id: 'exit-blacklist-low',
          label: '按实际体验决定',
          when: '仅少量情报源有轻度记录，若反复验证再更换出口',
          verdictBadge: { label: '有验证再换出口', tone: 'check' },
          steps: [
            {
              title: '日常未反复弹验证时可先继续观察',
              detail: '少量来源有记录不代表必然拦截，无需为了轻度记录改动浏览器设置。',
            },
            {
              title: '若反复触发人机验证或受限，更换未上榜出口后点「重新检测」',
              detail: '优先选未命中公开风险名单的独立出口，复测确认黑名单项无命中记录。',
            },
          ],
        },
      ],
      doneWhen: '日常无反复验证，或更换出口复测后黑名单显示「未见命中」即可。',
    };
  }

  if (kind === 'hopping') {
    return {
      plainSummary: '最近 7 天换 IP 太勤了，容易触发风控核验。不用改浏览器，选 1 个出口固定下来用几天就行。',
      effort: '保持固定出口',
      branches: [
        {
          id: 'hop-fix',
          label: '固定 1 个出口',
          when: '停止频繁跨国或自动切节点',
          verdictBadge: { label: '关闭自动轮换', tone: 'off' },
          steps: [
            {
              title: '选定 1 个稳的出口固定使用',
              detail: '关掉定时测速自动切节点，同一账号别在多国间来回跳。',
            },
            {
              title: '稳用几天后自动消除',
              detail: '7 日记录只存在本机浏览器里，保持固定会自动恢复绿色。',
            },
          ],
        },
      ],
      doneWhen: '「7 日出口 IP 稳定性」恢复为绿色「稳定」即可。',
    };
  }

  if (kind === 'broadcast') {
    return {
      plainSummary: '这段 IP 的登记国和定位国不一致，个别平台可能把你识别回原登记国。',
      effort: '按需处理',
      branches: [
        {
          id: 'bcast-check',
          label: '处理建议',
          when: '只有真出现地区误判时才需要换原生段',
          verdictBadge: { label: '有误判再换原生出口', tone: 'check' },
          steps: [
            {
              title: '看目标平台有没有报地区错误',
              detail: '没误判可以不管；若被误判成受限国，换登记与定位同国的原生出口。',
            },
            {
              title: '换完点「重新检测」',
              detail: '确认「原生 / 广播」变为原生且国家一致。',
            },
          ],
        },
      ],
      doneWhen: '目标服务地区识别正常，或切换原生出口后复测无广播标记。',
    };
  }

  const map = {
    tor: '当前是 Tor 匿名出口，几乎会被直接拦截。改浏览器没用，必须换常规干净出口。',
    blacklist: '当前 IP 命中了公开黑名单，极易 403 或无限验证。改浏览器没用，直接换一条干净出口。',
    vpn: '当前属于高复用商业共享段（VPN/代理池），改浏览器消不掉，建议换低复用的独立出口。',
    neighbor: '同 /24 网段里有很多黑名单邻居，容易整段被连坐。改浏览器没用，换前三段不同的新网段。',
  };

  return {
    plainSummary: map[kind],
    effort: '1 分钟 · 无需改浏览器',
    branches: [
      {
        id: 'exit-replace',
        label: '直接更换出口',
        when: '别在浏览器设置里白折腾，换条干净出口最快',
        verdictBadge: { label: '更换干净出口', tone: 'change' },
        steps: [
          {
            title: kind === 'neighbor' ? '换一条前三段不同的新网段出口' : '换一条未中黑名单的独立出口',
            detail:
              kind === 'neighbor'
                ? '确保新 IP 的前三段数字与当前不同，彻底避开这片污染网段。'
                : '优先选低复用、信誉清白的独立出口地址。',
          },
          {
            title: '回来点「重新检测」',
            detail: '确认黑名单、匿名网络与邻居项都变绿。',
          },
        ],
      },
    ],
    doneWhen:
      kind === 'neighbor'
        ? '复测后同 /24 异常邻居降至 0–3 个以内即可。'
        : '复测后黑名单与匿名网络均显示「未见命中」即可。',
  };
}

/* ============================================================================
 * English Concise Step-by-Step Guides (zero CJK)
 * ========================================================================== */

export function buildEnDnsActionGuide(
  variant: 'all_cn' | 'mixed_split' | 'cross_region',
): ActionGuide {
  return {
    plainSummary:
      variant === 'mixed_split'
        ? 'Some probes resolved overseas and some locally (common with split routing). Safe to leave as-is, or pick one option below to unify.'
        : variant === 'cross_region'
          ? 'Your DNS resolver sits in a different country from your exit IP. Switch to a custom public DoH provider or let your OS handle DNS.'
          : 'Try Case 1 first. If pages stop loading or your OS already manages DNS, switch to Case 2.',
    effort: '~1 min',
    branches: [
      {
        id: 'en-doh-custom-on',
        label: 'Case 1: Set in browser (Try first)',
        when: 'Quickest fix if you do not manage DNS at the OS level',
        verdictBadge: { label: 'ON + Custom provider', tone: 'on' },
        steps: [
          {
            title: 'Open Secure DNS settings',
            path: ['Settings', 'Privacy and security', 'Security', 'Use secure DNS'],
            code: 'chrome://settings/security',
            detail: 'Edge: edge://settings/privacy; Firefox: Settings → Privacy & Security → DNS over HTTPS.',
          },
          {
            title: 'Keep it ON and select a Custom provider',
            detail:
              'Do not stay on "With your current service provider" (still uses local ISP DNS). Pick Cloudflare (1.1.1.1) or Google.',
          },
          {
            title: 'Click Re-test',
            detail: 'If pages fail to load afterwards, switch to Case 2 and turn it OFF.',
          },
        ],
        tip: 'Chrome enables Secure DNS by default, but its default mode still uses your local ISP until you choose Custom.',
      },
      {
        id: 'en-doh-off-system',
        label: 'Case 2: OS manages DNS / Pages fail',
        when: 'Your OS stack manages DNS, or Case 1 blocks loading',
        verdictBadge: { label: 'Turn OFF', tone: 'off' },
        steps: [
          {
            title: 'Open Secure DNS settings',
            path: ['Settings', 'Privacy and security', 'Security', 'Use secure DNS'],
            code: 'chrome://settings/security',
            detail: 'Edge: edge://settings/privacy; Firefox: DNS over HTTPS.',
          },
          {
            title: 'Turn browser Secure DNS OFF',
            detail: 'Hands DNS resolution back to your OS network stack without browser bypass.',
          },
          {
            title: 'Verify OS DNS and click Re-test',
            path: ['System Settings', 'Network', 'DNS'],
            detail: 'Make sure no restricted-region ISP DNS is hardcoded in OS settings.',
          },
        ],
      },
    ],
    doneWhen:
      'Cross-region non-public resolver warnings disappear, or resolvers are recognized as expected public resolvers (Cloudflare / Google).',
  };
}

export function buildEnWebRtcActionGuide(): ActionGuide {
  return {
    plainSummary: 'WebRTC can expose a second public IP over UDP. Follow the quick step for your browser:',
    effort: '~1 min',
    branches: [
      {
        id: 'en-webrtc-chrome-edge',
        label: 'Chrome / Edge',
        matchDevice: { browsers: ['chrome', 'edge'] },
        when: 'No built-in toggle — use Google’s official extension',
        verdictBadge: { label: 'Install extension · Option 2', tone: 'change' },
        steps: [
          {
            title: 'Install Google’s official extension',
            code: 'WebRTC Network Limiter',
            detail: 'Search and add it from the Chrome Web Store (works on Edge too).',
          },
          {
            title: 'Select option 2 in extension settings',
            path: ['Extension icon', 'Options', 'Use only my default public IP address'],
            detail: 'Choose "Disable non-proxied UDP" if you want stricter blocking and rarely use web calls.',
          },
          {
            title: 'Click Re-test',
            detail: 'Verify global STUN no longer exposes an extra public IP.',
          },
        ],
      },
      {
        id: 'en-webrtc-firefox',
        label: 'Firefox',
        matchDevice: { browsers: ['firefox'] },
        when: 'Built-in preference — no extension required',
        verdictBadge: { label: 'Set to true', tone: 'on' },
        steps: [
          {
            title: 'Open advanced config',
            code: 'about:config',
            detail: 'Paste into the address bar and accept the warning.',
          },
          {
            title: 'Toggle this preference to true',
            code: 'media.peerconnection.ice.default_address_only',
            detail: 'Takes effect immediately.',
          },
          {
            title: 'Click Re-test',
            detail: 'Confirm global STUN matches your primary exit or shows mDNS only.',
          },
        ],
      },
      {
        id: 'en-webrtc-safari',
        label: 'Safari',
        matchDevice: { browsers: ['safari'] },
        when: 'Check site camera/mic permissions and verify with a live STUN re-test',
        verdictBadge: { label: 'Set Ask / Deny', tone: 'off' },
        steps: [
          {
            title: 'Revoke unnecessary camera/mic permissions',
            path: ['Safari', 'Settings', 'Websites', 'Camera / Microphone'],
            detail: 'Revoke unnecessary camera/mic permissions and retest; rely on the live STUN result.',
          },
          {
            title: 'Click Re-test',
            detail: 'Confirm the live WebRTC STUN Exposure result updates.',
          },
        ],
      },
    ],
    doneWhen: 'Global STUN matches your HTTP exit or returns only mDNS (.local).',
  };
}

export function buildEnIpv6ActionGuide(): ActionGuide {
  return {
    plainSummary: 'Your IPv4 and IPv6 exit in different countries. The fastest fix is disabling public IPv6 (reversible anytime):',
    effort: '~1 min',
    branches: [
      {
        id: 'en-ipv6-macos',
        label: 'macOS',
        matchDevice: { oses: ['macos'] },
        when: '1-step switch; AirDrop and LAN stay unaffected',
        verdictBadge: { label: 'Link-Local Only', tone: 'off' },
        steps: [
          {
            title: 'Open active network details',
            path: ['System Settings', 'Network', 'Active Wi-Fi / Ethernet', 'Details'],
            detail: 'Click Details next to your connected network.',
          },
          {
            title: 'Set Configure IPv6 to Link-Local Only',
            path: ['TCP/IP', 'Configure IPv6', 'Link-Local Only'],
            detail: 'Click OK to save. Switch back to Automatically anytime.',
          },
          {
            title: 'Wait 2 seconds and click Re-test',
            detail: 'No reboot required.',
          },
        ],
      },
      {
        id: 'en-ipv6-windows',
        label: 'Windows',
        matchDevice: { oses: ['windows'] },
        when: 'Uncheck 1 box; re-check anytime to restore',
        verdictBadge: { label: 'Uncheck TCP/IPv6', tone: 'off' },
        steps: [
          {
            title: 'Press Win + R and open adapters',
            code: 'ncpa.cpl',
            detail: 'Opens Network Connections directly.',
          },
          {
            title: 'Uncheck Internet Protocol Version 6 (TCP/IPv6)',
            path: ['Right-click adapter', 'Properties', 'TCP/IPv6'],
            detail: 'Uncheck the box and click OK.',
          },
          {
            title: 'Click Re-test',
            detail: 'Confirm IPv6 Dual-Stack reports IPv4-only.',
          },
        ],
      },
    ],
    doneWhen: 'IPv6 Dual-Stack reports IPv4-only or same country as IPv4.',
  };
}

export function buildEnCliMismatchActionGuide(): ActionGuide {
  return {
    plainSummary: 'Terminal traffic does not automatically share your browser exit. Align shell proxy variables:',
    effort: '~1 min',
    branches: [
      {
        id: 'en-cli-unix',
        label: 'macOS / Linux',
        matchDevice: { oses: ['macos', 'linux'] },
        when: 'Terminal / iTerm2 / Linux Shell',
        verdictBadge: { label: 'Align shell egress', tone: 'change' },
        steps: [
          {
            title: 'Check active proxy variable names (read-only)',
            code: "printenv | cut -d= -f1 | grep -iE '^(https?|all|no)_proxy$'",
            detail: 'This only lists matching variable names; re-run 3-Path Sync to verify the actual egress.',
          },
          {
            title: 'Match HTTP_PROXY / HTTPS_PROXY to your browser exit',
            detail: 'Keep localhost,127.0.0.1 in NO_PROXY for OAuth callbacks.',
          },
          {
            title: 'Re-run 3-Path Sync',
            detail: 'Confirm Browser and Terminal IPs match.',
          },
        ],
      },
      {
        id: 'en-cli-win',
        label: 'PowerShell',
        matchDevice: { oses: ['windows'] },
        when: 'Windows Terminal / PowerShell',
        verdictBadge: { label: 'Align shell egress', tone: 'change' },
        steps: [
          {
            title: 'Check active proxy variable names (read-only)',
            code: "Get-ChildItem Env: | Where-Object { $_.Name -match '^(https?|all|no)_proxy$' } | Select-Object -ExpandProperty Name",
            detail: 'This only lists matching variable names; re-run 3-Path Sync to verify the actual egress.',
          },
          {
            title: 'Align proxy variables and keep localhost in NO_PROXY',
            detail: 'Open a fresh terminal if you enabled system-level routing.',
          },
          {
            title: 'Re-run 3-Path Sync',
            detail: 'Confirm Browser and Terminal IPs match.',
          },
        ],
      },
    ],
    doneWhen: '3-Path Sync reports matching Browser and Terminal exit IPs.',
  };
}

export function buildEnClockContradictionActionGuide(): ActionGuide {
  return {
    plainSummary: 'Usually caused by an extension spoofing only half of browser timezone APIs. Disable it — no need to change OS clock.',
    effort: '~1 min',
    branches: [
      {
        id: 'en-clock-ext',
        label: 'Disable conflicting extension',
        when: 'Check timezone / anti-fingerprint add-ons',
        verdictBadge: { label: 'Turn OFF extension', tone: 'off' },
        steps: [
          {
            title: 'Open extensions page',
            code: 'chrome://extensions',
            detail: 'Edge: edge://extensions; Firefox: about:addons.',
          },
          {
            title: 'Turn off partial timezone spoofing extensions',
            detail: 'Test in Incognito first if unsure — if Incognito passes, an extension is the culprit.',
          },
          {
            title: 'Click Re-test',
            detail: 'Native consistency is always cleaner than partial spoofing.',
          },
        ],
      },
    ],
    doneWhen: 'Browser Runtime Integrity passes with no clock contradiction.',
  };
}

export function buildEnGeolocationActionGuide(): ActionGuide {
  return {
    plainSummary: 'Site geolocation is pre-allowed, which can conflict with your exit country. Reset it in 10 seconds:',
    effort: '30 sec',
    branches: [
      {
        id: 'en-geo-reset',
        label: 'Reset location permission',
        when: 'Update location permission for this site',
        verdictBadge: { label: 'Set Ask or Block', tone: 'off' },
        steps: [
          {
            title: 'Reset location permission for this site',
            path: ['Site permissions', 'Location', 'Ask / Block'],
            detail: "Set Location to Ask or Block in this site's permissions, then reload.",
          },
          {
            title: 'Reload this page',
            detail: 'Only this site needs to be updated; reload to re-test.',
          },
        ],
      },
    ],
    doneWhen: 'Geolocation is no longer reported as granted.',
  };
}

export function buildEnPlatformMismatchActionGuide(): ActionGuide {
  return {
    plainSummary: 'User-Agent claims a different OS than navigator.platform. Turn off UA spoofers or DevTools device mode:',
    effort: '~1 min',
    branches: [
      {
        id: 'en-ua-reset',
        label: 'Restore native UA',
        when: 'Disable UA switcher or DevTools emulation',
        verdictBadge: { label: 'Disable UA override', tone: 'off' },
        steps: [
          {
            title: 'Turn off User-Agent switcher extensions',
            code: 'chrome://extensions',
            detail: 'Disable any UA Switcher or fingerprint spoofing add-on.',
          },
          {
            title: 'Close DevTools device emulation and reload',
            detail: 'Confirm Browser Runtime Integrity passes.',
          },
        ],
      },
    ],
    doneWhen: 'OS and User-Agent signals match.',
  };
}
