/**
 * IPQC「网络体检与提速」5 套示例报告、4 OS 操作指引、双模式脱敏 AI 提示词与网管记录构造器
 *
 * 与 docs/网络体检与提速-v0.8-2026-12-14.md 及 mockups/网络体检与提速-v0.8.html 100% 对齐。
 * 严格遵守去黑话红线与脱敏红线：绝不输出公网 IP、SSID、精确位置或内部研发代号。
 */

import {
  BOOST_DIMENSIONS,
  BOOST_SAFETY_BOUNDARY_NOTE,
  aggregateSafetyOverall,
  buildSafetyBlindSpots,
  buildSafetyRetestSummary,
  classifyRetestOutcome,
  computeBlendedPercentile,
  computeWeightedSummary,
  evaluateManualBandwidth,
  formatSafetyLevelLabel,
  formatSafetyOverallBadge,
  getScoreTier,
  summarizeSafetyCounts,
} from '@/lib/scoring/network-boost-rules';
import type {
  BoostAdminNoteInput,
  BoostAiPromptInput,
  BoostBottleneckKind,
  BoostChartBar,
  BoostDimensionKey,
  BoostDimensionResult,
  BoostEnvId,
  BoostEnvOption,
  BoostManualBandwidthInput,
  BoostOs,
  BoostOsGuide,
  BoostPresetMeta,
  BoostReport,
  BoostReportChart,
  BoostRetestComparison,
  BoostSafetyCheckItem,
  BoostSafetyOsGuide,
  BoostSafetyReport,
  BoostScenarioId,
  BoostScanMetrics,
  BoostSimRetestMode,
  BoostStepItem,
  BoostStepPart,
  BoostSymptomId,
  BoostSymptomOption,
} from '@/lib/tools/network-boost-types';

export const BOOST_ALL_OS: readonly BoostOs[] = ['macOS', 'Windows', 'iOS', 'Android'] as const;

export const BOOST_ENV_OPTIONS: readonly BoostEnvOption[] = [
  {
    id: 'home',
    label: '家里宽带',
    note: '家里宽带：若改完本机仍偏慢，可顺便检查是否连在 5GHz 频段，或登录路由器查看 DNS 与 IPv6 设置。',
    aiContext: '家里宽带（个人可控网络，本机排查后也可进一步检查 5GHz 频段与路由器配置）',
    aiRule:
      '由于处于家里宽带，若本机排查后瓶颈在网关侧，可给出路由器 5GHz 频段、DNS 或 IPv6 检查建议。',
  },
  {
    id: 'hotel',
    label: '酒店 / 公共 Wi-Fi',
    note: '酒店网络：先完成网页登录认证再改；改完打不开登录页就还原。',
    aiContext:
      '酒店 / 公共 Wi-Fi（路由器不可控，需保留网页登录认证、离店随时还原，必要时整理记录给前台）',
    aiRule:
      '由于处于酒店或公共 Wi-Fi，严禁建议重启或登录路由器；确保不影响网页登录认证，并在需要时整理给前台的简明记录。',
  },
  {
    id: 'corp',
    label: '公司 / 学校',
    note: '公司 / 学校网络：受管电脑可能锁定了网络设置，请勿私改受限策略，优先只读排查或整理记录发给网管。',
    aiContext:
      '公司 / 学校网络（可能存在受管策略与内网私有解析，优先只读排查，勿强行覆盖受限设置）',
    aiRule:
      '由于处于公司或学校网络，优先只读排查并留意内网私有域名；切勿强行覆盖受管策略，必要时生成发给网管的排查记录。',
  },
  {
    id: 'hotspot',
    label: '手机热点',
    note: '手机热点：优先将热点切至 5GHz 频段，或改用数据线 USB 共享减少无线干扰。',
    aiContext: '手机热点（经蜂窝网络共享，重点关注热点频段干扰、USB 共享对比与蜂窝侧解析）',
    aiRule:
      '由于使用手机热点，优先对比 5GHz 热点频段或 USB 共享，不要给出路由器管理页步骤。',
  },
] as const;

export const BOOST_SYMPTOM_OPTIONS: readonly BoostSymptomOption[] = [
  {
    id: 'web',
    label: '打开网页',
    aiContext: '打开网页慢（重点查网址解析、IPv6 超时回退与代理分流）',
  },
  {
    id: 'meeting',
    label: '开会通话',
    aiContext: '开会通话卡（重点查连续采样波动、丢包、上行拥堵与无线信号）',
  },
  {
    id: 'download',
    label: '下载传文件',
    aiContext: '下载或传文件慢（重点查可用带宽上限、中转限速与上行挤占）',
  },
  {
    id: 'single-app',
    label: 'AI 或某个软件',
    aiContext: 'AI 或某个软件慢（重点查分流规则、多站出口归属与该应用独立设置）',
  },
] as const;

export function getEnvOption(id: BoostEnvId | '' | undefined): BoostEnvOption | null {
  if (!id) return null;
  return BOOST_ENV_OPTIONS.find((item) => item.id === id) ?? null;
}

export function getSymptomOption(id: BoostSymptomId | '' | undefined): BoostSymptomOption | null {
  if (!id) return null;
  return BOOST_SYMPTOM_OPTIONS.find((item) => item.id === id) ?? null;
}

const t = (value: string): BoostStepPart => ({ type: 'text', value });
const b = (value: string): BoostStepPart => ({ type: 'bold', value });
const c = (value: string, label?: string): BoostStepPart =>
  label ? { type: 'copy', value, label } : { type: 'copy', value };
const step = (...parts: BoostStepPart[]): BoostStepItem => ({ parts });

export const BOOST_OS_GUIDES: Readonly<Record<BoostScenarioId, BoostOsGuide>> = {
  'hotel-dns': {
    id: 'hotel-dns',
    bottleneck: 'dns',
    shortAction: '临时换一个公共 DNS',
    title: '① 临时换一个公共 DNS',
    meta: '收益最大 · 约 1 分钟 · 可还原',
    desc: '只改当前 Wi-Fi 的 DNS，不影响其他网络。',
    rollback:
      '回到同一设置页，删除刚添加的公共 DNS，恢复为「自动获取」或刚才截图记下的原地址即可。',
    moreTip:
      '如果换完 DNS 仍偏慢，可先用浏览器的无痕窗口打开同一网站，排除浏览器扩展或安全软件拦截。',
    steps: {
      macOS: [
        step(
          t('打开 '),
          b('系统设置 → 网络 → Wi-Fi → 详细信息 → DNS'),
          t('，先截图记下原来的地址。'),
        ),
        step(
          t('点左下角 '),
          b('＋'),
          t('，添加 '),
          c('119.29.29.29'),
          t(' 或 '),
          c('223.5.5.5'),
          t('，点 '),
          b('好'),
          t(' 保存。'),
        ),
        step(t('打开两个平时常用的网站感受一下，再回来复测。')),
      ],
      Windows: [
        step(
          t('打开 '),
          b('设置 → 网络和 Internet → WLAN → 硬件属性'),
          t('，记下当前 DNS 分配方式。'),
        ),
        step(
          t('点 '),
          b('DNS 服务器分配 → 编辑'),
          t('，改为 '),
          b('手动 → 开启 IPv4'),
          t('，首选填 '),
          c('223.5.5.5'),
          t('，备用填 '),
          c('119.29.29.29'),
          t(' 并保存。'),
        ),
        step(t('刷新两个常用网站感受起手速度，再回来复测。')),
      ],
      iOS: [
        step(
          t('打开 '),
          b('设置 → 无线局域网'),
          t('，点当前 Wi-Fi 右侧的 '),
          b('ⓘ → 配置 DNS'),
          t('，先截图记下原配置。'),
        ),
        step(
          t('切为 '),
          b('手动'),
          t('，移除偏慢旧项，点 '),
          b('添加服务器'),
          t(' 填入 '),
          c('119.29.29.29'),
          t(' 或 '),
          c('223.5.5.5'),
          t('，点 '),
          b('存储'),
          t('。'),
        ),
        step(t('返回浏览器打开两个常用网站体验一下，再回来复测。')),
      ],
      Android: [
        step(t('打开 '), b('设置 → 网络和互联网 → 互联网'), t('，点当前 Wi-Fi 齿轮记下原配置。')),
        step(
          t('在 '),
          b('设置 → 更多连接 / 网络 → 私人 DNS'),
          t(' 中选指定主机名，输入 '),
          c('dns.alidns.com'),
          t(' 并保存。'),
        ),
        step(t('重新打开慢网页测试加载速度，再回来复测。')),
      ],
    },
    readonlyCmd: {
      macOS:
        'scutil --dns | grep -E "nameserver\\[|domain" | head -n 12 && dig +stats qq.com | grep "Query time"',
      Windows: 'ipconfig /all | findstr /C:"DNS" && nslookup qq.com',
    },
  },

  'proxy-detour': {
    id: 'proxy-detour',
    bottleneck: 'proxy',
    shortAction: '把国内站点切回规则分流直连',
    title: '① 把国内常用站点切回规则分流直连',
    meta: '收益最大 · 约 1 分钟 · 可还原',
    desc: '关闭全局代理或改为规则分流，国内延迟通常立刻回到 30–40 ms。',
    rollback: '若切换后有常用海外工具打不开，在代理软件里一键切回原模式或原配置即可。',
    moreTip:
      '如果代理客户端已切到规则模式却仍绕行，检查系统代理或浏览器扩展里是否残留旧的代理脚本。',
    steps: {
      macOS: [
        step(
          t('点击顶部菜单栏代理图标，确认当前是否为 '),
          b('全局（Global）'),
          t('，记下原模式与配置名。'),
        ),
        step(
          t('切换为 '),
          b('规则分流（Rule）'),
          t('，并核对 '),
          b('系统设置 → 网络 → 代理'),
          t(' 没有残留旧的代理地址。'),
        ),
        step(t('刷新国内常用网站确认变快，再回来点击复测。')),
      ],
      Windows: [
        step(
          t('右键任务栏右下角代理图标，先记录当前模式（是否开启了 '),
          b('全局'),
          t(' 或 '),
          b('全流量接管'),
          t('）。'),
        ),
        step(
          t('将代理模式切为 '),
          b('规则分流（Rule）'),
          t('，并检查 '),
          b('设置 → 网络和 Internet → 代理'),
          t(' 有无残留脚本。'),
        ),
        step(t('刷新国内常用网页验证延迟回落，再回来复测。')),
      ],
      iOS: [
        step(t('打开当前代理 App，先记下现在的全局路由设置。')),
        step(t('将全局路由从 '), b('代理'), t(' 改为 '), b('配置 / 规则分流'), t('，让国内网站直接连接。')),
        step(t('返回浏览器验证国内站点速度，再回来复测。')),
      ],
      Android: [
        step(t('打开当前代理客户端，记录原本的分流模式。')),
        step(
          t('切换为 '),
          b('规则模式（绕过局域网与大陆地址）'),
          t('，或将国内常用软件加入直连名单。'),
        ),
        step(t('保存后重新加载国内网页，再回来复测。')),
      ],
    },
    readonlyCmd: {
      macOS:
        'scutil --proxy && curl -o /dev/null -s -w "dns:%{time_namelookup}s ttfb:%{time_starttransfer}s\\n" https://www.baidu.com',
      Windows:
        'netsh winhttp show proxy && curl.exe -o NUL -s -w "dns:%{time_namelookup}s ttfb:%{time_starttransfer}s\\n" https://www.baidu.com',
    },
  },

  'ipv6-blackhole': {
    id: 'ipv6-blackhole',
    bottleneck: 'ipv6',
    shortAction: '把当前网络临时改为 IPv4 优先',
    title: '① 临时规避当前网络的异常 IPv6',
    meta: '收益最大 · 约 1 分钟 · 可还原',
    desc: 'IPv4 通道本身很稳，改为 IPv4 优先即可消除打开网页先转圈 2 秒的卡顿。',
    rollback: '离开当前网络或确认宽带修复 IPv6 后，将 IPv6 选项改回「自动」即可。',
    moreTip:
      '如果是家里自有路由器，也可以在路由器后台检查 IPv6 前缀下发是否完整，避免全屋设备都先卡 2 秒。',
    steps: {
      macOS: [
        step(
          t('打开 '),
          b('系统设置 → 网络 → Wi-Fi → 详细信息 → TCP/IP'),
          t('，记下当前「配置 IPv6」状态。'),
        ),
        step(t('将 '), b('配置 IPv6'), t(' 改为 '), b('仅本地链路'), t('，点击 '), b('好'), t(' 保存。')),
        step(t('打开先前先转圈 2 秒再加载的网站试一下，再回来复测。')),
      ],
      Windows: [
        step(
          t('按 '),
          b('Win + R'),
          t(' 输入 '),
          c('ncpa.cpl'),
          t(' 打开网络连接，右键当前 WLAN 选择 '),
          b('属性'),
          t('。'),
        ),
        step(
          t('记下原勾选状态，取消勾选 '),
          b('Internet 协议版本 6 (TCP/IPv6)'),
          t('，点 '),
          b('确定'),
          t(' 保存。'),
        ),
        step(t('重新打开慢网页确认不再停顿，再回来复测。')),
      ],
      iOS: [
        step(t('iOS 无法按单个 Wi-Fi 关闭 IPv6；先点当前 Wi-Fi 右侧 '), b('ⓘ'), t(' 检查是否挂了异常代理。')),
        step(
          t('若在家里可控路由器，可在路由器管理页暂关 '),
          b('IPv6'),
          t('（记下原状态）；公共网络可开启支持 IPv4 优先的工具。'),
        ),
        step(t('重新打开网页确认不再先等 2 秒，再回来复测。')),
      ],
      Android: [
        step(t('打开 '), b('设置 → 网络和互联网 → 当前 Wi-Fi 详情'), t(' 确认是否拿到了异常 IPv6 地址。')),
        step(
          t('自有路由器可在后台暂关 '),
          b('IPv6'),
          t('；移动网络可在 '),
          b('APN 协议'),
          t(' 中暂改为 '),
          b('IPv4'),
          t(' 并保存。'),
        ),
        step(t('重新加载常用网页，再回来点击复测。')),
      ],
    },
    readonlyCmd: {
      macOS: 'networksetup -getinfo Wi-Fi | grep -i ipv6 && curl -6 -m 3 -I https://cloudflare.com',
      Windows: 'netsh interface ipv6 show addresses && curl.exe -6 -m 3 -I https://cloudflare.com',
    },
  },

  'upload-bloat': {
    id: 'upload-bloat',
    bottleneck: 'stability',
    shortAction: '先暂停正在占满上传的后台同步',
    title: '① 暂停正在占满上传的后台同步',
    meta: '收益最大 · 约 1 分钟 · 可还原',
    desc: '只暂停网盘或相册同步 1 分钟验证效果，不要强退系统进程。',
    rollback: '会议结束或验证完后，在原应用里点「继续同步」，并可在设置中把上传限速到带宽的 50%。',
    moreTip:
      '如果本机没有任何上传任务仍在抖动，可能是同一 Wi-Fi 下其他手机或电脑正在备份视频或更新系统。',
    steps: {
      macOS: [
        step(
          t('按 '),
          b('⌘ 空格'),
          t(' 打开 '),
          b('活动监视器 → 网络'),
          t('，按「已发送字节」观察 10 秒看谁在持续飙升。'),
        ),
        step(t('找到网盘、云相册、iCloud 或备份软件，点击 '), b('暂停同步'), t('。')),
        step(t('保持同一个 Wi-Fi 不改其他设置，立即回来复测。')),
      ],
      Windows: [
        step(
          t('按 '),
          b('Ctrl + Shift + Esc'),
          t(' 打开 '),
          b('任务管理器 → 进程'),
          t('，按 '),
          b('网络'),
          t(' 列排序找持续占网的应用。'),
        ),
        step(t('在 OneDrive、网盘或云备份托盘图标里点 '), b('暂停同步'), t('。')),
        step(t('保持当前网络不变，立即回来复测并听听会议语音是否顺畅。')),
      ],
      iOS: [
        step(t('打开 '), b('照片 App'), t(' 滑到底部查看是否正在同步 iCloud，或核对网盘 App 的上传队列。')),
        step(t('点击 '), b('暂停同步'), t('，并暂缓大文件云盘后台备份。')),
        step(t('回到本页点击复测，观察延迟波动是否回落。')),
      ],
      Android: [
        step(t('下拉通知栏检查是否有相册云备份、网盘上传或系统更新正在运行。')),
        step(t('进入对应应用点击 '), b('暂停上传 / 仅在空闲时备份'), t('。')),
        step(t('保持当前 Wi-Fi 连接，回来点击复测。')),
      ],
    },
    readonlyCmd: {
      macOS: 'nettop -P -L 1 -t wifi -k rx_bytes,tx_bytes | head -n 15',
      Windows:
        'powershell -Command "Get-NetAdapterStatistics | Format-Table Name,SentBytes,ReceivedBytes"',
    },
  },

  healthy: {
    id: 'healthy',
    bottleneck: 'healthy',
    shortAction: '',
    title: '',
    meta: '',
    desc: '',
    rollback: '本次未修改任何系统设置，无需还原。',
    moreTip: '',
    steps: {
      macOS: [],
      Windows: [],
      iOS: [],
      Android: [],
    },
    readonlyCmd: {
      macOS: 'networkQuality -s',
      Windows: 'ping -n 5 223.5.5.5',
    },
  },
} as const;

export const BOOST_SAFETY_CORP_NOTE =
  '公司/学校受管设备请勿私改受限策略或删除企业证书，个人敏感操作建议改用手机流量。';

export const BOOST_SAFETY_OS_GUIDE: BoostSafetyOsGuide = {
  title: '1 分钟基础安全加固',
  meta: '低风险 · 约 1 分钟 · 随时可还原',
  rollback:
    '以上选项均为系统或浏览器自带开关，随时可按原路径关闭或改回「自动」；在酒店或公共 Wi-Fi 若打不开网页登录认证页，先临时关闭加密 DNS，登录通过后再重新打开。',
  steps: {
    macOS: [
      step(
        t('打开 '),
        b('系统设置 → 通用 → 隔空投送与接力'),
        t('，将隔空投送设为 '),
        b('仅限联系人'),
        t(' 或 '),
        b('接收关闭'),
        t('；并在 '),
        b('系统设置 → 网络 → 防火墙'),
        t(' 确认已开启防火墙。'),
      ),
      step(
        t('在浏览器（Chrome / Edge）打开 '),
        b('设置 → 隐私和安全 → 安全 → 使用安全 DNS'),
        t('，开启并选用主流加密解析（如 '),
        c('https://dns.alidns.com/dns-query'),
        t(' 或 '),
        c('https://doh.pub/dns-query'),
        t('；酒店需先完成网页登录认证后再开）。'),
      ),
      step(
        t('打开 '),
        b('系统设置 → 网络 → Wi-Fi → 详细信息'),
        t('，公共网络建议关闭 '),
        b('自动加入此网络'),
        t('，并在 '),
        b('代理'),
        t(' 页确认无陌生代理开关。'),
      ),
    ],
    Windows: [
      step(
        t('打开 '),
        b('设置 → 网络和 Internet → WLAN → 当前 Wi-Fi 属性'),
        t('，公共或陌生网络设为 '),
        b('公用网络（推荐）'),
        t('，并确认 '),
        b('Windows 安全中心 → 防火墙和网络保护'),
        t(' 处于开启状态。'),
      ),
      step(
        t('在 Edge / Chrome 打开 '),
        b('设置 → 隐私与安全 → 使用安全 DNS'),
        t(' 开启加密解析（填入 '),
        c('https://dns.alidns.com/dns-query'),
        t(' 或 '),
        c('https://doh.pub/dns-query'),
        t('；Windows 11 也可在 Wi-Fi 属性中为手动 DNS 开启「仅限加密」）。'),
      ),
      step(
        t('打开 '),
        b('设置 → 网络和 Internet → 代理'),
        t('，核对「自动检测设置」与「手动代理」无异常地址，并在公共 Wi-Fi 中取消勾选 '),
        b('自动连接'),
        t('。'),
      ),
    ],
    iOS: [
      step(
        t('打开 '),
        b('设置 → 无线局域网 → 当前 Wi-Fi 右侧 ⓘ'),
        t('，确认开启 '),
        b('专用无线局域网地址'),
        t('，公共 Wi-Fi 关闭 '),
        b('自动加入'),
        t('；并在 '),
        b('设置 → 通用 → 隔空投送'),
        t(' 设为 '),
        b('接收关闭'),
        t(' 或 '),
        b('仅限联系人'),
        t('。'),
      ),
      step(
        t('在当前 Wi-Fi 详情页底部核对 '),
        b('配置代理'),
        t(' 应为 '),
        b('关闭'),
        t('；在 '),
        b('设置 → 通用 → VPN 与设备管理'),
        t(' 确认无陌生描述文件。'),
      ),
      step(
        t('公共 Wi-Fi 下涉及支付、网银或重要账号登录时，直接暂时关闭 Wi-Fi 切回 '),
        b('蜂窝移动网络'),
        t(' 最稳妥。'),
      ),
    ],
    Android: [
      step(
        t('打开 '),
        b('设置 → 网络和互联网 / 更多连接 → 私人 DNS'),
        t('，选择「指定主机名」并输入 '),
        c('dns.alidns.com'),
        t(' 或 '),
        c('dns.pub'),
        t(' 保存（酒店需先完成网页登录认证后再开启）。'),
      ),
      step(
        t('打开当前 Wi-Fi 详情，确认 '),
        b('隐私'),
        t(' 为 '),
        b('使用随机 MAC'),
        t('、'),
        b('代理'),
        t(' 为 '),
        b('无'),
        t('，公共 Wi-Fi 关闭 '),
        b('自动重新连接'),
        t('。'),
      ),
      step(
        t('在快捷面板将「快速分享 / 附近分享」设为仅联系人或关闭；处理支付或重要登录时优先切回 '),
        b('移动数据'),
        t('。'),
      ),
    ],
  },
  readonlyCmd: {
    macOS: [
      'echo "=== 1. Wi-Fi 加密方式 ==="; system_profiler SPAirPortDataType 2>/dev/null | grep -E "Security:|PHY Mode:|Channel:" | head -n 6',
      'echo "=== 2. 系统代理与 DNS ==="; scutil --proxy; scutil --dns | grep -E "nameserver\\[|domain" | head -n 10',
      'echo "=== 3. 默认网关与局域网 ARP 表 ==="; route -n get default 2>/dev/null | grep -E "gateway|interface"; arp -an | head -n 15',
      'echo "=== 4. 本机对外监听端口 ==="; lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null | head -n 15',
      'echo "=== 5. 用户/管理员额外信任根证书 ==="; security dump-trust-settings -d 2>/dev/null | grep -E "Cert [0-9]+:" | head -n 15; security dump-trust-settings 2>/dev/null | grep -E "Cert [0-9]+:" | head -n 15',
    ].join('\n'),
    Windows: [
      'Write-Output "=== 1. Wi-Fi 认证与加密（不含密码） ==="; netsh wlan show interfaces | Select-String -Pattern "Authentication|Cipher|Radio|Channel|Signal|身份验证|密码|无线电|频道|信号"',
      'Write-Output "=== 2. 系统代理（WinHTTP 与浏览器代理） ==="; netsh winhttp show proxy; Get-ItemProperty "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings" | Select-Object ProxyEnable,ProxyServer,AutoConfigURL',
      'Write-Output "=== 3. 局域网 ARP 映射表 ==="; arp -a | Select-Object -First 25',
      'Write-Output "=== 4. 本机监听 TCP 端口 ==="; Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Select-Object -First 20 LocalAddress,LocalPort,OwningProcess | Format-Table -AutoSize',
      'Write-Output "=== 5. 自装与近期新增根证书 ==="; Get-ChildItem Cert:\\CurrentUser\\Root -ErrorAction SilentlyContinue | Select-Object Subject,NotBefore; Get-ChildItem Cert:\\LocalMachine\\Root -ErrorAction SilentlyContinue | Sort-Object NotBefore -Descending | Select-Object -First 10 Subject,NotBefore',
    ].join('\n'),
  },
};

export const BOTTLENECK_TO_SCENARIO: Readonly<Record<BoostBottleneckKind, BoostScenarioId>> = {
  dns: 'hotel-dns',
  proxy: 'proxy-detour',
  ipv6: 'ipv6-blackhole',
  stability: 'upload-bloat',
  healthy: 'healthy',
} as const;

export function getGuideForReport(
  reportOrId: BoostReport | BoostScenarioId | BoostBottleneckKind,
): BoostOsGuide {
  if (typeof reportOrId !== 'string') {
    return BOOST_OS_GUIDES[reportOrId.scenarioId] ?? BOOST_OS_GUIDES[BOTTLENECK_TO_SCENARIO[reportOrId.bottleneck]];
  }
  if (reportOrId in BOOST_OS_GUIDES) {
    return BOOST_OS_GUIDES[reportOrId as BoostScenarioId];
  }
  return BOOST_OS_GUIDES[BOTTLENECK_TO_SCENARIO[reportOrId as BoostBottleneckKind] ?? 'hotel-dns'];
}

// ============================================================================
// 5 套内置演示场景定义（精确分值 100% 对齐 v0.8 规格表 + 安全与隐私体检样例）
// ============================================================================

const PRESET_SAFETY_BOUNDARIES = {
  transport_integrity:
    '网页观测边界：可核对当前页面加密协议与同源只读校验完整性，但无法判断本机是否已信任第三方代理根证书。',
  proxy_interception:
    '网页观测边界：已剔除本站自身与常规托管边缘反代，仅检出外部中间代理与异常代答；浏览器静默拦截的自签证书劫持或纯明文劫持网页看不到。',
  dns_privacy:
    '网页观测边界：可识别实际替你查网址的递归解析服务商与地区归属，但看不到本机或路由器是否启用了加密 DNS 传输。',
  webrtc_exposure:
    '网页观测边界：仅检测浏览器实时通讯接口是否会向外部暴露额外公网地址，无法替代系统防火墙，也看不到桌面独立软件的直连流量。',
  exit_reputation:
    '网页观测边界：基于本站离线公开信誉库只读核对，反映出口历史风控记录，不等同于本机病毒扫描。',
} as const;

function makeOkSafetyChecks(
  overrides: Partial<Record<BoostSafetyCheckItem['key'], Partial<BoostSafetyCheckItem>>> = {},
): readonly BoostSafetyCheckItem[] {
  const base: BoostSafetyCheckItem[] = [
    {
      key: 'transport_integrity',
      label: '连接传输加密与防篡改',
      level: 'ok',
      shortReadout: 'HTTPS 加密正常（TLSv1.3）· 校验一致',
      detail:
        '当前页面运行在浏览器安全上下文中，同源随机校验串回显严格一致，且边缘加密握手为 TLSv1.3，未见异常跳转或内容改写迹象。',
      boundary: PRESET_SAFETY_BOUNDARIES.transport_integrity,
    },
    {
      key: 'proxy_interception',
      label: '中间代理与异常代答',
      level: 'ok',
      shortReadout: '未检出外部中间代理或异常代答',
      detail:
        '已过滤常规托管反代，未在请求中检出外部透明代理或企业网关转发特征，无记录测试域名亦正常拒绝、未见异常代答。',
      boundary: PRESET_SAFETY_BOUNDARIES.proxy_interception,
    },
    {
      key: 'dns_privacy',
      label: '网址解析隐私与归属',
      level: 'ok',
      shortReadout: '使用主流公共解析，未见异常泄露',
      detail:
        '当前观测到的网址解析服务商与出口归属一致，未发现跨区异常解析或本地网关改写迹象。',
      boundary: PRESET_SAFETY_BOUNDARIES.dns_privacy,
    },
    {
      key: 'webrtc_exposure',
      label: '实时通讯地址防泄露',
      level: 'ok',
      shortReadout: '实时通讯地址与当前网页主出口一致',
      detail:
        '浏览器实时通讯探测返回的公网地址与当前网页主出口一致，未发现额外地址泄露。',
      boundary: PRESET_SAFETY_BOUNDARIES.webrtc_exposure,
    },
    {
      key: 'exit_reputation',
      label: '当前网络出口风险记录',
      level: 'ok',
      shortReadout: '当前网络出口未命中离线风险黑名单',
      detail:
        '当前网络出口在离线公开风险名单中未见高危恶意或频繁滥用记录。',
      boundary: PRESET_SAFETY_BOUNDARIES.exit_reputation,
    },
  ];
  return base.map((item) => {
    const patch = overrides[item.key];
    return patch ? { ...item, ...patch } : item;
  });
}

function buildPresetSafetyReport(
  checks: readonly BoostSafetyCheckItem[],
  env?: BoostEnvId | '',
): BoostSafetyReport {
  const counts = summarizeSafetyCounts(checks);
  const overall = aggregateSafetyOverall(counts);
  const firstRisk = checks.find((item) => item.level === 'risk');
  const firstWarn = checks.find((item) => item.level === 'warn');

  let headline: string;
  let shortSummary: string;
  if (overall === 'risk') {
    headline = `发现 ${counts.risk} 项安全风险${counts.warn > 0 ? `（另有 ${counts.warn} 项提醒）` : ''}，建议先核查加固`;
    shortSummary = firstRisk?.shortReadout ?? '发现需要注意的网络安全风险';
  } else if (overall === 'warn') {
    headline = `发现 ${counts.warn} 项安全提醒，建议按下方指引核对`;
    shortSummary = firstWarn?.shortReadout ?? '存在需要留意的网络隐私提醒';
  } else if (overall === 'ok') {
    headline = '网页可测项未见明显异常';
    shortSummary = '网页可测项正常 · 仍需留意本机与 Wi-Fi 项';
  } else {
    headline = '部分安全项无法判定，建议按系统做本机自查';
    shortSummary = '受浏览器或网络限制，建议按系统做本机自查';
  }

  return {
    overall,
    headline,
    shortSummary,
    boundaryNote: BOOST_SAFETY_BOUNDARY_NOTE,
    counts,
    checks,
    blindSpots: buildSafetyBlindSpots(env),
    checkedAt: new Date().toISOString(),
  };
}

const HOTEL_DNS_BEFORE_SAFETY_CHECKS = makeOkSafetyChecks({
  dns_privacy: {
    level: 'risk',
    shortReadout: '当前网络网址解析存在异常改写或拦截特征',
    detail:
      '测试域名在酒店默认解析环境下出现了异常改写与劫持拦截特征，浏览未加密页面或错误网址时容易被跳转至未知页面；完成酒店网页登录认证后，建议改用主流加密 DNS。',
    actionHint: '完成酒店网页登录认证后，在系统或浏览器设置中切换为主流公共加密 DNS。',
  },
  webrtc_exposure: {
    level: 'warn',
    shortReadout: '公共 Wi-Fi 下实时通讯暴露了局域网地址，建议留意隐私设置',
    detail:
      '当前浏览器在公共 Wi-Fi 环境下对外返回了局域网侧实时通讯候选信息；建议在浏览器隐私设置中收紧实时通讯暴露策略，并关闭隔空投送与文件共享。',
    actionHint: '在浏览器隐私设置中限制实时通讯地址暴露，并关闭公共网络共享开关。',
  },
});

const HOTEL_DNS_IMPROVED_SAFETY_CHECKS = makeOkSafetyChecks({
  dns_privacy: {
    level: 'ok',
    shortReadout: '已切至公共加密 DNS（阿里公共 DNS），未见异常改写',
    detail:
      '切换为公共加密 DNS 后，测试域名解析归属清晰、未再观察到酒店网关改写或拦截特征。',
  },
  webrtc_exposure: {
    level: 'warn',
    shortReadout: '公共 Wi-Fi 下实时通讯仍暴露局域网地址，建议按需收紧',
    detail:
      '换完 DNS 已消除网址解析风险，但浏览器实时通讯仍保留局域网地址提醒；如在意局域网隐私，可在浏览器设置中进一步限制。',
    actionHint: '按需在浏览器隐私设置中隐藏实时通讯本地地址。',
  },
});

const PROXY_DETOUR_BEFORE_SAFETY_CHECKS = makeOkSafetyChecks({
  dns_privacy: {
    level: 'warn',
    shortReadout: '网页出口与网址解析服务商地区不一致',
    detail:
      '当前网页出口位于海外代理节点，但部分网址解析仍落到了其他地区非公共解析服务器，可能带来分流错乱与查询路径不一致。',
    actionHint: '将代理切回规则分流并核对加密 DNS 配置。',
  },
  webrtc_exposure: {
    level: 'warn',
    shortReadout: '实时通讯通道可能绕过代理暴露另一出口地址',
    detail:
      '代理全局绕行期间，实时通讯探测观察到了与网页出口不同的另一地址，部分站点可能借此读到额外出口信息。',
    actionHint: '切换回规则分流，或在浏览器隐私设置中限制实时通讯直连。',
  },
  exit_reputation: {
    level: 'ok',
    shortReadout: '当前为加密中继或代理出口，未命中滥用黑名单',
    detail:
      '当前出口属于加密中继或代理线路，在离线公开风险名单中未见高危恶意记录。',
  },
});

const PROXY_DETOUR_IMPROVED_SAFETY_CHECKS = makeOkSafetyChecks({
  dns_privacy: {
    level: 'ok',
    shortReadout: '国内外分流各自解析，未见跨区泄露',
    detail: '切回规则分流后，国内与海外解析各归其位，未见跨区异常。',
  },
  webrtc_exposure: {
    level: 'ok',
    shortReadout: '按预期国内外分流，海外通道与主出口一致',
    detail: '海外实时通讯通道与当前网页主出口完全一致，仅国内通道按规则直连。',
  },
});

const IPV6_BLACKHOLE_BEFORE_SAFETY_CHECKS = makeOkSafetyChecks({
  dns_privacy: {
    level: 'unknown',
    shortReadout: 'IPv6 侧解析探测超时，暂无法完整判定',
    detail:
      '由于当前网络 IPv6 通道超时回退，部分双栈解析探测未在限定时间内返回，按诚实口径记为无法判定。',
  },
  webrtc_exposure: {
    level: 'warn',
    shortReadout: '双栈超时回退可能导致部分连接绕过仅 IPv4 的过滤规则',
    detail:
      '网络同时下发了异常 IPv6 与正常 IPv4，实时通讯探测中出现协议版本不一致，可能导致部分工具绕过仅针对 IPv4 的规则。',
    actionHint: '先临时切至 IPv4 优先消除回退，再复测确认。',
  },
});

const ALL_OK_SAFETY_CHECKS = makeOkSafetyChecks();

/** 供 QA 审阅条（?review=1）快速模拟不同安全等级边界态（含 95 分健康网速 + 高安全风险组合） */
export function buildPresetSafetyOverride(
  level: 'ok' | 'warn' | 'risk',
  env?: BoostEnvId | '',
): BoostSafetyReport {
  if (level === 'risk') {
    return buildPresetSafetyReport(HOTEL_DNS_BEFORE_SAFETY_CHECKS, env);
  }
  if (level === 'warn') {
    return buildPresetSafetyReport(PROXY_DETOUR_BEFORE_SAFETY_CHECKS, env);
  }
  return buildPresetSafetyReport(ALL_OK_SAFETY_CHECKS, env);
}

interface PresetPhaseCopy {
  scores: readonly [number, number, number, number, number];
  shortReadouts: readonly [string, string, string, string, string];
  summaries: readonly [string, string, string, string, string];
  headline: string;
  summary: (includesSpeedTest: boolean, env?: BoostEnvId | '') => string;
  chart: (includesSpeedTest: boolean) => BoostReportChart;
  shareRows: (includesSpeedTest: boolean) => ReadonlyArray<readonly [string, string]>;
  metrics: BoostScanMetrics;
  safetyChecks: readonly BoostSafetyCheckItem[];
}

interface PresetScenarioSpec {
  meta: BoostPresetMeta;
  bottleneckLabel: string;
  details: readonly [
    { body: string; boundary: string },
    { body: string; boundary: string },
    { body: string; boundary: string },
    { body: string; boundary: string },
    { body: string; boundary: string },
  ];
  before: PresetPhaseCopy;
  after: Record<BoostSimRetestMode, PresetPhaseCopy>;
}

function makeMetrics(partial: Partial<BoostScanMetrics>): BoostScanMetrics {
  return {
    dnsMs: null,
    dnsExactTiming: true,
    connectMs: null,
    ttfbMs: null,
    firstByteSamplesMs: [],
    resolverNames: [],
    pingSamplesMs: [],
    pingMedianMs: null,
    pingP95Ms: null,
    pingJitterMs: null,
    pingSpikes: 0,
    pingTimeouts: 0,
    hasIpv4: true,
    hasIntlIpv6: true,
    hasDomesticIpv6: true,
    ipv6TimeoutMs: null,
    ipv6CrossRegion: false,
    domesticLatencyMs: null,
    intlLatencyMs: null,
    domesticDetourSuspected: false,
    splitRoutingNormal: true,
    reachableEndpoints: 6,
    downMbps: null,
    upMbps: null,
    loadDeltaMs: null,
    speedIdleMs: null,
    downloadLoadedMs: null,
    uploadLoadedMs: null,
    downloadDeltaMs: null,
    uploadDeltaMs: null,
    speedDownBytes: 0,
    speedUpBytes: 0,
    speedColo: null,
    ...partial,
  };
}

function makeCompareChart(
  title: string,
  highlight: string,
  bars: readonly BoostChartBar[],
): BoostReportChart {
  return {
    kind: 'compare',
    title,
    highlight,
    bars,
  };
}

const PRESET_SCENARIOS: Readonly<Record<BoostScenarioId, PresetScenarioSpec>> = {
  'hotel-dns': {
    meta: {
      id: 'hotel-dns',
      name: '酒店 Wi-Fi · DNS 慢',
      defaultEnvLabel: '酒店 / 公共 Wi-Fi',
      bottleneck: 'dns',
      primaryKey: 'page_start',
    },
    bottleneckLabel: '核心瓶颈 · 网页起手',
    details: [
      {
        body: '在 3 组未缓存新测试网址上，查网址耗时 390 / 420 / 460 ms（中位 420 ms），建立连接 56 ms，等待回应 84 ms，总首包 560 ms。主要扣分在查网址过慢。',
        boundary:
          '网页观测边界：可看到解析结果来自当前网络下发的 DNS，但无法直接判断系统里是自动获取还是手动填的。',
      },
      {
        body: '连续向国内探测点高频采样，中位延迟 32 ms，没有明显突增抖动，说明底层 Wi-Fi 链路本身较稳。',
        boundary: '网页观测边界：反映当前浏览器到探测点的稳定度，不等同于所有游戏或视频服务器。',
      },
      {
        body: '国内与境外探测点均正常响应，IPv4 与 IPv6 均可连通，未发现代理绕路或双栈超时。',
        boundary: '网页观测边界：桌面软件若自带独立代理规则，可能另走其他出口。',
      },
      {
        body: '实测下载 5.0 Mbps（下 100 MB 文件约 2 分 40 秒），上传 2.3 Mbps。大文件下载偏慢，多受当前网络限速影响。',
        boundary: '网页观测边界：反映到测速点的可用速率，无法反推总出口带宽或同时在线人数。',
      },
      {
        body: '满载上传时延迟仅从 32 ms 升至 43 ms（+11 ms），高负载下响应仍然克制。',
        boundary: '网页观测边界：高负载延迟需与测速同步测量，不能由空闲延迟推算。',
      },
    ],
    before: {
      scores: [20, 90, 90, 35, 85],
      shortReadouts: ['查网址 420 ms', '32 ms · 零突增', '双栈正常', '5.0 / 2.3 Mbps', '上传 +11 ms'],
      summaries: [
        '查网址 420 ms · 建立连接 56 ms · 首包 560 ms',
        '日常延迟 32 ms · 连续采样 0 次突增',
        '国内/境外均可达 · IPv4/IPv6 正常',
        '下载 5.0 Mbps · 上传 2.3 Mbps',
        '满载上传时仅 +11 ms（32 → 43 ms）',
      ],
      headline: '打开网页慢，时间主要花在查网址（DNS）',
      summary: (inc, env) =>
        inc
          ? `连测 3 个新网址，查地址中位 420 ms、占首包 75%；下载 5.0 Mbps 偏慢多为${
              env === 'corp'
                ? '公司/学校限速'
                : env === 'home'
                  ? '当前宽带或频段限制'
                  : '酒店限速'
            }，和起手慢是两回事。`
          : '连测 3 个新网址，查地址中位 420 ms、占首包 75%。通道本身其实很稳，先试换一个公共 DNS 收益最大。',
      chart: () => ({
        kind: 'breakdown',
        title: '打开一个新网页的 560 ms 花在哪',
        highlight: '总计 560 ms',
        segments: [
          { label: '查网址', value: 420, unit: 'ms', tone: 'warn' },
          { label: '建立连接', value: 56, unit: 'ms', tone: 'ok' },
          { label: '等回应', value: 84, unit: 'ms', tone: 'good' },
        ],
      }),
      shareRows: (inc) => [
        ['查网址耗时', '420 ms（占首包 75%）'],
        ['连接稳定', '32 ms · 零突增'],
        ['下载速率', inc ? '5.0 / 2.3 Mbps' : '未测速'],
      ],
      metrics: makeMetrics({
        dnsMs: 420,
        connectMs: 56,
        ttfbMs: 560,
        firstByteSamplesMs: [390, 420, 460],
        pingMedianMs: 32,
        pingP95Ms: 38,
        pingJitterMs: 4,
        downMbps: 5.0,
        upMbps: 2.3,
        loadDeltaMs: 11,
      }),
      safetyChecks: HOTEL_DNS_BEFORE_SAFETY_CHECKS,
    },
    after: {
      improved: {
        scores: [92, 90, 90, 36, 85],
        shortReadouts: ['420→38 ms', '32 ms · 零突增', '双栈正常', '5.1 / 2.3 Mbps', '上传 +11 ms'],
        summaries: [
          '查网址 420 → 38 ms · 首包 560 → 179 ms',
          '日常延迟 32 ms · 连续采样 0 次突增',
          '国内/境外均可达 · IPv4/IPv6 正常',
          '下载 5.0 → 5.1 Mbps · 上传 2.3 Mbps',
          '满载上传时仅 +11 ms（32 → 43 ms）',
        ],
        headline: '改动有效 · 换完 DNS，查网址少等了 382 毫秒',
        summary: (inc, env) =>
          `网站首包从 560 ms 降到 179 ms，起手已明显变快；${
            inc
              ? `下载 5.1 Mbps 是${
                  env === 'corp' ? '办公网限速' : env === 'home' ? '当前宽带上限' : '酒店限速'
                }，网页这边改不了。`
              : '本轮未开启自动测速。'
          }`,
        chart: () =>
          makeCompareChart('复测核心指标变化（越短越好）', '改善明显', [
            { label: '改前查网址', value: 420, unit: 'ms', tone: 'warn', percent: 100 },
            { label: '改后查网址', value: 38, unit: 'ms', tone: 'ok', percent: 9 },
          ]),
        shareRows: (inc) => [
          ['查网址耗时', '420 → 38 ms'],
          ['网页首包', '560 → 179 ms'],
          ['下载速率', inc ? '5.0 → 5.1 Mbps' : '未测速'],
        ],
        metrics: makeMetrics({
          dnsMs: 38,
          connectMs: 55,
          ttfbMs: 179,
          pingMedianMs: 32,
          pingP95Ms: 38,
          pingJitterMs: 4,
          downMbps: 5.1,
          upMbps: 2.3,
          loadDeltaMs: 11,
        }),
        safetyChecks: HOTEL_DNS_IMPROVED_SAFETY_CHECKS,
      },
      no_change: {
        scores: [22, 90, 90, 35, 85],
        shortReadouts: ['420→414 ms', '32 ms · 零突增', '双栈正常', '5.0 / 2.3 Mbps', '上传 +11 ms'],
        summaries: [
          '查网址 420 → 414 ms · 首包 560 → 553 ms',
          '日常延迟 32 ms · 连续采样 0 次突增',
          '国内/境外均可达 · IPv4/IPv6 正常',
          '下载 5.0 Mbps · 上传 2.3 Mbps',
          '满载上传时仅 +11 ms（32 → 43 ms）',
        ],
        headline: '这次改动没起作用：查网址仍要 414 ms',
        summary: () =>
          '查网址仍为 414 ms，可能是网络拦截了 DNS 或上联拥堵。先还原设置，再交给 AI 深查。',
        chart: () =>
          makeCompareChart('复测核心指标几乎无变化', '变化微弱', [
            { label: '改前查网址', value: 420, unit: 'ms', tone: 'warn', percent: 100 },
            { label: '改后查网址', value: 414, unit: 'ms', tone: 'bad', percent: 99 },
          ]),
        shareRows: () => [
          ['查网址耗时', '420 → 414 ms'],
          ['网页首包', '560 → 553 ms'],
          ['复测结论', '变化微弱，建议还原'],
        ],
        metrics: makeMetrics({
          dnsMs: 414,
          connectMs: 56,
          ttfbMs: 553,
          pingMedianMs: 32,
          downMbps: 5.0,
          upMbps: 2.3,
          loadDeltaMs: 11,
        }),
        safetyChecks: HOTEL_DNS_BEFORE_SAFETY_CHECKS,
      },
      worse: {
        scores: [10, 76, 90, 35, 85],
        shortReadouts: ['420→580 ms', '32→58 ms', '双栈正常', '5.0 / 2.3 Mbps', '上传 +11 ms'],
        summaries: [
          '查网址 420 → 580 ms · 首包 560 → 728 ms',
          '日常延迟 32 → 58 ms · 出现轻微抖动',
          '国内/境外均可达 · IPv4/IPv6 正常',
          '下载 5.0 Mbps · 上传 2.3 Mbps',
          '满载上传时 +11 ms',
        ],
        headline: '改完反而更慢了，建议立刻还原',
        summary: () =>
          '查网址从 420 ms 拖慢到 580 ms，说明新填的 DNS 在当前网络下不兼容或被限流。请先恢复原设置。',
        chart: () =>
          makeCompareChart('复测核心指标变慢了', '出现退化', [
            { label: '改前查网址', value: 420, unit: 'ms', tone: 'warn', percent: 72 },
            { label: '改后查网址', value: 580, unit: 'ms', tone: 'bad', percent: 100 },
          ]),
        shareRows: () => [
          ['查网址耗时', '420 → 580 ms'],
          ['网页首包', '560 → 728 ms'],
          ['建议动作', '立刻还原设置'],
        ],
        metrics: makeMetrics({
          dnsMs: 580,
          connectMs: 62,
          ttfbMs: 728,
          pingMedianMs: 58,
          downMbps: 5.0,
          upMbps: 2.3,
          loadDeltaMs: 11,
        }),
        safetyChecks: HOTEL_DNS_BEFORE_SAFETY_CHECKS,
      },
    },
  },

  'proxy-detour': {
    meta: {
      id: 'proxy-detour',
      name: '代理分流绕路',
      defaultEnvLabel: '代理分流环境',
      bottleneck: 'proxy',
      primaryKey: 'route_health',
    },
    bottleneckLabel: '核心瓶颈 · 线路健康',
    details: [
      {
        body: '请求先发往远程代理再绕回国内，握手往返翻倍，首包拉长到 310 ms。',
        boundary: '网页观测边界：可观测出口归属与首包耗时，但看不到本机装了哪款代理软件。',
      },
      {
        body: '连续采样国内探测点中位延迟 245 ms，远高于正常直连参考（34 ms）。',
        boundary: '网页观测边界：以浏览器发往国内探测点的真实往返耗时为准。',
      },
      {
        body: '访问国内探测点时观测出口位于海外机房，典型特征是全局代理或国内直连规则未生效。',
        boundary: '网页观测边界：仅判断浏览器当前出口，不读取本机代理配置文件。',
      },
      {
        body: '经跨境中转后可用下载 28 Mbps、上传 12 Mbps，受代理线路上限制约。',
        boundary: '网页观测边界：反映当前中转出口吞吐，不代表本地宽带真实上限。',
      },
      {
        body: '满载传输时额外增加 68 ms，叠加绕行基础延迟后交互体感偏迟钝。',
        boundary: '网页观测边界：反映并发传输时的响应增幅。',
      },
    ],
    before: {
      scores: [65, 45, 25, 60, 70],
      shortReadouts: ['首包 310 ms', '国内 245 ms', '经海外绕行', '28 / 12 Mbps', '负载 +68 ms'],
      summaries: [
        '查网址 110 ms · 首包 310 ms',
        '国内经代理 245 ms · 跨境波动偏高',
        '国内站点走海外出口（疑似全局代理）',
        '下载 28 Mbps · 上传 12 Mbps',
        '满载时额外延迟 +68 ms',
      ],
      headline: '国内常用站经境外代理绕行，延迟高达 245 ms',
      summary: (inc) =>
        inc
          ? '国内探测点出口在海外，原本 34 ms 的直连被拉长到 245 ms，带宽也被中转压至 28/12 Mbps。'
          : '国内探测点出口在海外，原本 34 ms 的直连被拉长到 245 ms，切回规则分流直连通常立刻见效。',
      chart: () =>
        makeCompareChart('国内站点延迟对照（本机 → 境外代理 → 国内站）', '多绕 211 ms', [
          { label: '经代理绕行', value: 245, unit: 'ms', tone: 'warn', percent: 100 },
          { label: '正常直连参考', value: 34, unit: 'ms', tone: 'ok', percent: 14 },
        ]),
      shareRows: (inc) => [
        ['国内延迟', '245 ms（经海外绕行）'],
        ['网页首包', '310 ms'],
        ['下载速率', inc ? '28 / 12 Mbps' : '未测速'],
      ],
      metrics: makeMetrics({
        dnsMs: 110,
        ttfbMs: 310,
        pingMedianMs: 245,
        domesticLatencyMs: 245,
        domesticDetourSuspected: true,
        splitRoutingNormal: false,
        downMbps: 28,
        upMbps: 12,
        loadDeltaMs: 68,
      }),
      safetyChecks: PROXY_DETOUR_BEFORE_SAFETY_CHECKS,
    },
    after: {
      improved: {
        scores: [90, 92, 95, 88, 88],
        shortReadouts: ['首包 124 ms', '245→34 ms', '本地直连', '112 / 28 Mbps', '负载 +14 ms'],
        summaries: [
          '查网址 26 ms · 首包 310 → 124 ms',
          '国内直连 245 → 34 ms · 稳定无突增',
          '国内直连 / 境外按规则分流正常',
          '下载 28 → 112 Mbps · 上传 28 Mbps',
          '满载时额外延迟 +14 ms',
        ],
        headline: '改动有效 · 国内延迟从 245 ms 降到 34 ms',
        summary: (inc) =>
          `国内站点出口已恢复本地直连，起手和稳定性同步拉回优秀区间。${
            inc ? '可用下载从 28 Mbps 提升至 112 Mbps。' : '本轮未开启自动测速。'
          }`,
        chart: () =>
          makeCompareChart('复测核心指标变化（越短越好）', '改善明显', [
            { label: '改前国内延迟', value: 245, unit: 'ms', tone: 'warn', percent: 100 },
            { label: '改后国内延迟', value: 34, unit: 'ms', tone: 'ok', percent: 14 },
          ]),
        shareRows: (inc) => [
          ['国内延迟', '245 → 34 ms'],
          ['网页首包', '310 → 124 ms'],
          ['下载速率', inc ? '28 → 112 Mbps' : '未测速'],
        ],
        metrics: makeMetrics({
          dnsMs: 26,
          ttfbMs: 124,
          pingMedianMs: 34,
          domesticLatencyMs: 34,
          domesticDetourSuspected: false,
          splitRoutingNormal: true,
          downMbps: 112,
          upMbps: 28,
          loadDeltaMs: 14,
        }),
        safetyChecks: PROXY_DETOUR_IMPROVED_SAFETY_CHECKS,
      },
      no_change: {
        scores: [66, 46, 25, 60, 70],
        shortReadouts: ['首包 302 ms', '245→238 ms', '仍在绕行', '28 / 12 Mbps', '负载 +65 ms'],
        summaries: [
          '查网址 106 ms · 首包 302 ms',
          '国内仍绕行 238 ms · 波动偏高',
          '国内出口仍命中海外节点',
          '下载 28 Mbps · 上传 12 Mbps',
          '满载时额外延迟 +65 ms',
        ],
        headline: '这次改动没起作用：国内站点仍在绕行（238 ms）',
        summary: () =>
          '国内延迟仍为 238 ms，可能是代理全流量接管或扩展叠加了旧代理。先还原再交 AI 深查。',
        chart: () =>
          makeCompareChart('复测核心指标几乎无变化', '变化微弱', [
            { label: '改前国内延迟', value: 245, unit: 'ms', tone: 'warn', percent: 100 },
            { label: '改后国内延迟', value: 238, unit: 'ms', tone: 'bad', percent: 97 },
          ]),
        shareRows: () => [
          ['国内延迟', '245 → 238 ms'],
          ['出口路径', '仍在海外绕行'],
          ['复测结论', '变化微弱，建议还原'],
        ],
        metrics: makeMetrics({
          dnsMs: 106,
          ttfbMs: 302,
          pingMedianMs: 238,
          domesticLatencyMs: 238,
          domesticDetourSuspected: true,
          splitRoutingNormal: false,
          downMbps: 28,
          upMbps: 12,
          loadDeltaMs: 65,
        }),
        safetyChecks: PROXY_DETOUR_BEFORE_SAFETY_CHECKS,
      },
      worse: {
        scores: [52, 34, 20, 48, 56],
        shortReadouts: ['首包 410 ms', '245→320 ms', '节点更慢', '16 / 8 Mbps', '负载 +112 ms'],
        summaries: [
          '查网址 150 ms · 首包 410 ms',
          '国内延迟升至 320 ms · 明显抖动',
          '国内出口仍走远程高延迟节点',
          '下载 16 Mbps · 上传 8 Mbps',
          '满载时额外延迟 +112 ms',
        ],
        headline: '改完反而更慢了，建议立刻还原',
        summary: () =>
          '国内延迟进一步升至 320 ms 且波动加剧，可能是误切到了更慢的远程节点。请立刻切回原配置。',
        chart: () =>
          makeCompareChart('复测核心指标变慢了', '出现退化', [
            { label: '改前国内延迟', value: 245, unit: 'ms', tone: 'warn', percent: 77 },
            { label: '改后国内延迟', value: 320, unit: 'ms', tone: 'bad', percent: 100 },
          ]),
        shareRows: () => [
          ['国内延迟', '245 → 320 ms'],
          ['网页首包', '310 → 410 ms'],
          ['建议动作', '立刻还原设置'],
        ],
        metrics: makeMetrics({
          dnsMs: 150,
          ttfbMs: 410,
          pingMedianMs: 320,
          domesticLatencyMs: 320,
          domesticDetourSuspected: true,
          splitRoutingNormal: false,
          downMbps: 16,
          upMbps: 8,
          loadDeltaMs: 112,
        }),
        safetyChecks: PROXY_DETOUR_BEFORE_SAFETY_CHECKS,
      },
    },
  },

  'ipv6-blackhole': {
    meta: {
      id: 'ipv6-blackhole',
      name: 'IPv6 半残黑洞',
      defaultEnvLabel: '双栈网络',
      bottleneck: 'ipv6',
      primaryKey: 'route_health',
    },
    bottleneckLabel: '核心瓶颈 · 线路健康',
    details: [
      {
        body: '支持双栈的网站起手阶段需等待约 2100 ms 才收到首包，与 IPv6 连接超时再回退 IPv4 高度吻合。',
        boundary: '网页观测边界：通过对比纯 IPv4、纯 IPv6 与双栈探测点耗时识别超时回退。',
      },
      {
        body: '纯 IPv4 通道连续采样中位延迟仅 35 ms，几乎零抖动，说明基础宽带非常健康。',
        boundary: '网页观测边界：IPv4 稳定说明不是 Wi-Fi 弱信号或宽带降速。',
      },
      {
        body: '纯 IPv4 探测点 35 ms 正常返回，但纯 IPv6 探测点持续超时，属于典型的异常 IPv6 下发。',
        boundary: '网页观测边界：网页无法区分故障点在光猫、路由器还是运营商上联口。',
      },
      {
        body: '回退到 IPv4 建立传输后下载 95 Mbps、上传 24 Mbps，实际带宽非常充裕。',
        boundary: '网页观测边界：这就是为什么下文件挺快，但点开新网页总先转 2 秒圈。',
      },
      {
        body: '满载传输时延迟仅增加 16 ms，通道抗压表现良好。',
        boundary: '网页观测边界：反映建立连接后的并发传输表现。',
      },
    ],
    before: {
      scores: [42, 88, 20, 85, 85],
      shortReadouts: ['回退多等 2.1s', 'IPv4 35 ms', 'IPv6 超时', '95 / 24 Mbps', '负载 +16 ms'],
      summaries: [
        'IPv6 握手超时回退多等 2100 ms',
        'IPv4 日常延迟 35 ms · 0 次突增',
        '国际 IPv6 超时无回应 · IPv4 正常',
        '下载 95 Mbps · 上传 24 Mbps',
        '满载时额外延迟 +16 ms',
      ],
      headline: 'IPv6 通道异常，打开网页先等 2 秒再加载',
      summary: (inc) =>
        inc
          ? 'IPv4 通道很快（35 ms，95/24 Mbps），但异常 IPv6 让浏览器每次都要等 2100 ms 超时回退。'
          : 'IPv4 通道很稳（35 ms），但网络下发了异常 IPv6，浏览器每次都要等 2100 ms 超时才切回 IPv4。',
      chart: () =>
        makeCompareChart('IPv4 与 IPv6 握手对比（超时回退多等 2.1 秒）', '回退 2100 ms', [
          { label: 'IPv6 回退超时', value: 2100, unit: 'ms', tone: 'bad', percent: 100 },
          { label: 'IPv4 正常响应', value: 35, unit: 'ms', tone: 'ok', percent: 4 },
        ]),
      shareRows: () => [
        ['起手回退', '2100 ms（IPv6 超时）'],
        ['IPv4 延迟', '35 ms · 稳定'],
        ['线路诊断', '建议 IPv4 优先'],
      ],
      metrics: makeMetrics({
        ttfbMs: 2100,
        pingMedianMs: 35,
        hasIpv4: true,
        hasIntlIpv6: false,
        hasDomesticIpv6: false,
        ipv6TimeoutMs: 2100,
        downMbps: 95,
        upMbps: 24,
        loadDeltaMs: 16,
      }),
      safetyChecks: IPV6_BLACKHOLE_BEFORE_SAFETY_CHECKS,
    },
    after: {
      improved: {
        scores: [90, 90, 85, 86, 86],
        shortReadouts: ['首包 128 ms', 'IPv4 35 ms', 'IPv4 直通', '96 / 24 Mbps', '负载 +15 ms'],
        summaries: [
          '2100 ms 等待已消除 · 首包 128 ms',
          'IPv4 日常延迟 35 ms · 0 次突增',
          '已切至 IPv4 优先直通 · 无超时',
          '下载 96 Mbps · 上传 24 Mbps',
          '满载时额外延迟 +15 ms',
        ],
        headline: '改动有效 · 2.1 秒起手卡顿已经消除',
        summary: () => '新网站不再等待 IPv6 超时回退，直接走 35 ms 的健康 IPv4 通道，点开即响应。',
        chart: () =>
          makeCompareChart('复测核心指标变化（越短越好）', '改善明显', [
            { label: '改前首包等待', value: 2100, unit: 'ms', tone: 'bad', percent: 100 },
            { label: '改后首包响应', value: 128, unit: 'ms', tone: 'ok', percent: 6 },
          ]),
        shareRows: () => [
          ['起手回退', '2100 → 128 ms'],
          ['通道策略', 'IPv4 优先直通'],
          ['网页起手', '42 → 90 分'],
        ],
        metrics: makeMetrics({
          ttfbMs: 128,
          pingMedianMs: 35,
          hasIpv4: true,
          hasIntlIpv6: false,
          hasDomesticIpv6: false,
          ipv6TimeoutMs: null,
          downMbps: 96,
          upMbps: 24,
          loadDeltaMs: 15,
        }),
        safetyChecks: ALL_OK_SAFETY_CHECKS,
      },
      no_change: {
        scores: [44, 88, 20, 85, 85],
        shortReadouts: ['仍等 1.96s', 'IPv4 35 ms', 'IPv6 超时', '95 / 24 Mbps', '负载 +16 ms'],
        summaries: [
          '仍有约 1960 ms 起手回退停顿',
          'IPv4 日常延迟 35 ms · 0 次突增',
          'IPv6 探测仍超时异常',
          '下载 95 Mbps · 上传 24 Mbps',
          '满载时额外延迟 +16 ms',
        ],
        headline: '这次改动没起作用：打开网页仍先卡近 2 秒',
        summary: () =>
          '首包仍需等待约 1960 ms，可能是光猫或路由器仍在广播异常前缀。先还原设置，再交给 AI 排查双栈连通性。',
        chart: () =>
          makeCompareChart('复测核心指标几乎无变化', '变化微弱', [
            { label: '改前首包等待', value: 2100, unit: 'ms', tone: 'bad', percent: 100 },
            { label: '改后首包等待', value: 1960, unit: 'ms', tone: 'warn', percent: 93 },
          ]),
        shareRows: () => [
          ['起手等待', '2100 → 1960 ms'],
          ['双栈状态', '仍有回退'],
          ['复测结论', '变化微弱，建议还原'],
        ],
        metrics: makeMetrics({
          ttfbMs: 1960,
          pingMedianMs: 35,
          hasIpv4: true,
          hasIntlIpv6: false,
          ipv6TimeoutMs: 1960,
          downMbps: 95,
          upMbps: 24,
          loadDeltaMs: 16,
        }),
        safetyChecks: IPV6_BLACKHOLE_BEFORE_SAFETY_CHECKS,
      },
      worse: {
        scores: [32, 76, 18, 80, 80],
        shortReadouts: ['回退 2.6s', '35→64 ms', '双栈异常', '80 / 20 Mbps', '负载 +28 ms'],
        summaries: [
          '起手停顿拉长至 2600 ms',
          '日常延迟升至 64 ms',
          '双栈通道异常未恢复',
          '下载 80 Mbps · 上传 20 Mbps',
          '满载时额外延迟 +28 ms',
        ],
        headline: '改完反而更慢了，建议立刻还原',
        summary: () =>
          '调整后首包等待进一步拉长且日常延迟升高，说明改动触发了连接异常。请立刻把 IPv6 改回「自动」。',
        chart: () =>
          makeCompareChart('复测核心指标变慢了', '出现退化', [
            { label: '改前首包等待', value: 2100, unit: 'ms', tone: 'warn', percent: 81 },
            { label: '改后首包等待', value: 2600, unit: 'ms', tone: 'bad', percent: 100 },
          ]),
        shareRows: () => [
          ['起手回退', '2100 → 2600 ms'],
          ['日常延迟', '35 → 64 ms'],
          ['建议动作', '立刻还原设置'],
        ],
        metrics: makeMetrics({
          ttfbMs: 2600,
          pingMedianMs: 64,
          hasIpv4: true,
          hasIntlIpv6: false,
          ipv6TimeoutMs: 2600,
          downMbps: 80,
          upMbps: 20,
          loadDeltaMs: 28,
        }),
        safetyChecks: IPV6_BLACKHOLE_BEFORE_SAFETY_CHECKS,
      },
    },
  },

  'upload-bloat': {
    meta: {
      id: 'upload-bloat',
      name: '后台上传抢网',
      defaultEnvLabel: '当前 Wi-Fi',
      bottleneck: 'stability',
      primaryKey: 'stability',
    },
    bottleneckLabel: '核心瓶颈 · 连接稳定与抗压',
    details: [
      {
        body: '查网址仅 23 ms，网页起手环节正常，不需要折腾 DNS。',
        boundary: '网页观测边界：排除了域名解析导致卡顿的可能。',
      },
      {
        body: '在连续采样中，国内探测点中位延迟高达 186 ms 并出现 14 次明显突增，视频会议语音最怕这种剧烈抖动。',
        boundary: '网页观测边界：浏览器无法直接列出电脑或局域网里哪个应用正在上传，需在系统里核对。',
      },
      {
        body: '国内外节点均正常可达，双栈无超时、无绕路。',
        boundary: '网页观测边界：排除了代理绕路与双栈故障。',
      },
      {
        body: '下载 75 Mbps 相对充裕，但上传仅剩 3.2 Mbps，符合后台大文件上传占满上行的典型表现。',
        boundary: '网页观测边界：测的是当前剩余可用速率，暂停上传任务后常会明显回升。',
      },
      {
        body: '主动上传期间延迟从 186 ms 飙升到 620 ms（额外等待 +434 ms），上行队列积压严重。',
        boundary: '网页观测边界：反映满载上传对并发交互延迟的挤压程度。',
      },
    ],
    before: {
      scores: [86, 38, 90, 52, 18],
      shortReadouts: ['DNS 23 ms', '186 ms · 14次突增', '双栈正常', '75 / 3.2 Mbps', '上传 +434 ms'],
      summaries: [
        '查网址 23 ms · 连接起手正常',
        '日常延迟 186 ms · 连续采样 14 次突增',
        '国内/境外与双栈均正常',
        '下载 75 Mbps · 上传仅 3.2 Mbps',
        '满载上传飙升至 620 ms（额外 +434 ms）',
      ],
      headline: '上行拥堵导致延迟波动，一上传飙到 620 ms',
      summary: (inc) =>
        inc
          ? '日常延迟 186 ms 且 1 分钟 14 次突增；满载上传飙到 620 ms（+434 ms），极易导致会议掉字。'
          : '日常延迟已达 186 ms 且 1 分钟 14 次突增，高度疑似后台网盘、照片或云备份正在占满上传。',
      chart: (inc) =>
        inc
          ? makeCompareChart('空闲与满载上传延迟对比（额外多等 434 ms）', '+434 ms', [
              { label: '平时日常延迟', value: 186, unit: 'ms', tone: 'good', percent: 30 },
              { label: '满载上传延迟', value: 620, unit: 'ms', tone: 'bad', percent: 100 },
            ])
          : makeCompareChart('日常延迟与平稳宽带参考对照（14 次突增）', '186 ms', [
              { label: '当前日常延迟', value: 186, unit: 'ms', tone: 'warn', percent: 100 },
              { label: '平稳宽带参考', value: 35, unit: 'ms', tone: 'ok', percent: 19 },
            ]),
      shareRows: (inc) => [
        ['日常延迟', '186 ms · 14 次突增'],
        ['上传速率', inc ? '仅剩 3.2 Mbps' : '未测速'],
        ['高负载抗压', inc ? '满载 +434 ms' : '未测速'],
      ],
      metrics: makeMetrics({
        dnsMs: 23,
        ttfbMs: 120,
        pingMedianMs: 186,
        pingP95Ms: 410,
        pingJitterMs: 132,
        pingSpikes: 14,
        downMbps: 75,
        upMbps: 3.2,
        loadDeltaMs: 434,
      }),
      safetyChecks: ALL_OK_SAFETY_CHECKS,
    },
    after: {
      improved: {
        scores: [90, 88, 90, 68, 76],
        shortReadouts: ['DNS 22 ms', '186→46 ms', '双栈正常', '82 / 9.5 Mbps', '上传 +58 ms'],
        summaries: [
          '查网址 22 ms · 连接起手正常',
          '日常延迟 186 → 46 ms · 突增 14 → 2 次',
          '国内/境外与双栈均正常',
          '下载 82 Mbps · 上传 3.2 → 9.5 Mbps',
          '满载上传额外延迟 +434 → +58 ms',
        ],
        headline: '改动有效 · 延迟从 186 ms 降到 46 ms',
        summary: (inc) =>
          `连续采样突增从 14 次降到 2 次，通道恢复平稳。${
            inc
              ? '满载上传额外延迟从 +434 ms 收敛到 +58 ms，剩余上传回到 9.5 Mbps。'
              : '可以回到视频会议确认语音是否顺畅。'
          }`,
        chart: () =>
          makeCompareChart('复测核心指标变化（越短越好）', '改善明显', [
            { label: '改前日常延迟', value: 186, unit: 'ms', tone: 'warn', percent: 100 },
            { label: '改后日常延迟', value: 46, unit: 'ms', tone: 'ok', percent: 25 },
          ]),
        shareRows: (inc) => [
          ['日常延迟', '186 → 46 ms'],
          ['突增次数', '14 → 2 次'],
          ['上传额外延迟', inc ? '+434 → +58 ms' : '未测速'],
        ],
        metrics: makeMetrics({
          dnsMs: 22,
          ttfbMs: 112,
          pingMedianMs: 46,
          pingP95Ms: 74,
          pingJitterMs: 14,
          pingSpikes: 2,
          downMbps: 82,
          upMbps: 9.5,
          loadDeltaMs: 58,
        }),
        safetyChecks: ALL_OK_SAFETY_CHECKS,
      },
      no_change: {
        scores: [86, 40, 90, 52, 20],
        shortReadouts: ['DNS 23 ms', '186→174 ms', '双栈正常', '75 / 3.4 Mbps', '上传 +410 ms'],
        summaries: [
          '查网址 23 ms · 连接起手正常',
          '日常延迟 186 → 174 ms · 突增 12 次',
          '国内/境外与双栈均正常',
          '下载 75 Mbps · 上传 3.4 Mbps',
          '满载上传仍额外增加 +410 ms',
        ],
        headline: '这次改动没起作用：延迟仍在 174 ms 上下波动',
        summary: () =>
          '暂停本机同步后仍有 12 次突增，占网源可能在局域网其他设备，或无线信号干扰。建议恢复同步，交给 AI 查网关延迟。',
        chart: () =>
          makeCompareChart('复测核心指标几乎无变化', '变化微弱', [
            { label: '改前日常延迟', value: 186, unit: 'ms', tone: 'warn', percent: 100 },
            { label: '改后日常延迟', value: 174, unit: 'ms', tone: 'bad', percent: 94 },
          ]),
        shareRows: () => [
          ['日常延迟', '186 → 174 ms'],
          ['突增次数', '14 → 12 次'],
          ['复测结论', '变化微弱，建议查网关'],
        ],
        metrics: makeMetrics({
          dnsMs: 23,
          ttfbMs: 120,
          pingMedianMs: 174,
          pingSpikes: 12,
          downMbps: 75,
          upMbps: 3.4,
          loadDeltaMs: 410,
        }),
        safetyChecks: ALL_OK_SAFETY_CHECKS,
      },
      worse: {
        scores: [82, 28, 90, 44, 14],
        shortReadouts: ['DNS 28 ms', '186→240 ms', '双栈正常', '62 / 1.8 Mbps', '上传 +540 ms'],
        summaries: [
          '查网址 28 ms · 起手正常',
          '日常延迟升至 240 ms · 突增 19 次',
          '国内/境外与双栈均正常',
          '下载 62 Mbps · 上传仅 1.8 Mbps',
          '满载上传额外增加 +540 ms',
        ],
        headline: '改完反而更慢了，建议立刻还原',
        summary: () =>
          '日常延迟升至 240 ms 且突增更频繁。请恢复原设置，再交给 AI 排查高占网进程与无线信道。',
        chart: () =>
          makeCompareChart('复测核心指标变慢了', '出现退化', [
            { label: '改前日常延迟', value: 186, unit: 'ms', tone: 'warn', percent: 78 },
            { label: '改后日常延迟', value: 240, unit: 'ms', tone: 'bad', percent: 100 },
          ]),
        shareRows: () => [
          ['日常延迟', '186 → 240 ms'],
          ['突增次数', '14 → 19 次'],
          ['建议动作', '立刻还原设置'],
        ],
        metrics: makeMetrics({
          dnsMs: 28,
          ttfbMs: 132,
          pingMedianMs: 240,
          pingSpikes: 19,
          downMbps: 62,
          upMbps: 1.8,
          loadDeltaMs: 540,
        }),
        safetyChecks: ALL_OK_SAFETY_CHECKS,
      },
    },
  },

  healthy: {
    meta: {
      id: 'healthy',
      name: '网络流畅',
      defaultEnvLabel: '当前网络',
      bottleneck: 'healthy',
      primaryKey: 'page_start',
    },
    bottleneckLabel: '检测结论 · 全部健康',
    details: [
      {
        body: '3 组新域名查网址中位 21 ms，首包 118 ms，起手响应利落。',
        boundary: '网页观测边界：反映当前探测样本，冷门站点仍受对端服务器影响。',
      },
      {
        body: '连续采样中位 28 ms，零突增零丢包，会议与互动体验优秀。',
        boundary: '网页观测边界：若只在晚高峰变卡，建议卡顿当下再来复测。',
      },
      {
        body: '国内外探测点响应均正常，IPv4 与 IPv6 双栈直通无超时、无绕行。',
        boundary: '网页观测边界：独立软件若自建代理可能走不同链路。',
      },
      {
        body: '实测下载 156 Mbps、上传 31 Mbps，高清视频与大文件协作均游刃有余。',
        boundary: '网页观测边界：网盘单线程限速仍可能低于宽带上限。',
      },
      {
        body: '满载上传时仅增加 11 ms（28 → 39 ms），并发传输调度健康。',
        boundary: '网页观测边界：局域网新增多台高负载设备时表现可能变化。',
      },
    ],
    before: {
      scores: [95, 96, 95, 92, 92],
      shortReadouts: ['查网址 21 ms', '28 ms · 零突增', '双栈直通', '156 / 31 Mbps', '上传 +11 ms'],
      summaries: [
        '查网址 21 ms · 首包 118 ms',
        '日常延迟 28 ms · 连续采样 0 次突增',
        '国内/境外直通 · IPv4/IPv6 均健康',
        '下载 156 Mbps · 上传 31 Mbps',
        '满载上传仅 +11 ms（28 → 39 ms）',
      ],
      headline: '当前网络流畅，未发现明显瓶颈',
      summary: (inc) =>
        inc
          ? '查网址仅 21 ms，连续采样 28 ms 零突增，双栈与线路健康，156/31 Mbps 带宽及高负载抗压均优秀。'
          : '查网址仅 21 ms，连续采样 28 ms 零突增，双栈与国内外线路均健康，可直接放心使用。',
      chart: () =>
        makeCompareChart('关键链路响应耗时', '全项优秀', [
          { label: '查网址起手', value: 21, unit: 'ms', tone: 'ok', percent: 14 },
          { label: '日常连接延迟', value: 28, unit: 'ms', tone: 'ok', percent: 18 },
        ]),
      shareRows: (inc) => [
        ['网页起手', '查网址 21 ms'],
        ['连接稳定', '28 ms · 零突增'],
        ['可用带宽', inc ? '156 / 31 Mbps' : '未测速'],
      ],
      metrics: makeMetrics({
        dnsMs: 21,
        ttfbMs: 118,
        pingMedianMs: 28,
        pingP95Ms: 33,
        pingJitterMs: 3,
        downMbps: 156,
        upMbps: 31,
        loadDeltaMs: 11,
      }),
      safetyChecks: ALL_OK_SAFETY_CHECKS,
    },
    after: {
      improved: {
        scores: [95, 96, 95, 92, 92],
        shortReadouts: ['查网址 21 ms', '28 ms · 零突增', '双栈直通', '156 / 31 Mbps', '上传 +11 ms'],
        summaries: [
          '查网址 21 ms · 首包 118 ms',
          '日常延迟 28 ms · 连续采样 0 次突增',
          '国内/境外直通 · IPv4/IPv6 均健康',
          '下载 156 Mbps · 上传 31 Mbps',
          '满载上传仅 +11 ms（28 → 39 ms）',
        ],
        headline: '复测确认 · 网络依然保持流畅优秀',
        summary: () =>
          '各项核心指标与刚才一致，链路持续平稳。如果仅某个网站或软件慢，通常是对端服务或该应用自身设置问题。',
        chart: () =>
          makeCompareChart('关键链路响应耗时', '全项优秀', [
            { label: '查网址起手', value: 21, unit: 'ms', tone: 'ok', percent: 14 },
            { label: '日常连接延迟', value: 28, unit: 'ms', tone: 'ok', percent: 18 },
          ]),
        shareRows: (inc) => [
          ['网页起手', '查网址 21 ms'],
          ['连接稳定', '28 ms · 零突增'],
          ['可用带宽', inc ? '156 / 31 Mbps' : '未测速'],
        ],
        metrics: makeMetrics({
          dnsMs: 21,
          ttfbMs: 118,
          pingMedianMs: 28,
          downMbps: 156,
          upMbps: 31,
          loadDeltaMs: 11,
        }),
        safetyChecks: ALL_OK_SAFETY_CHECKS,
      },
      no_change: {
        scores: [95, 96, 95, 92, 92],
        shortReadouts: ['查网址 21 ms', '28 ms · 零突增', '双栈直通', '156 / 31 Mbps', '上传 +11 ms'],
        summaries: [
          '查网址 21 ms · 首包 118 ms',
          '日常延迟 28 ms · 连续采样 0 次突增',
          '国内/境外直通 · IPv4/IPv6 均健康',
          '下载 156 Mbps · 上传 31 Mbps',
          '满载上传仅 +11 ms（28 → 39 ms）',
        ],
        headline: '复测确认 · 网络依然保持流畅优秀',
        summary: () => '各项核心指标与刚才一致，链路持续平稳。',
        chart: () =>
          makeCompareChart('关键链路响应耗时', '全项优秀', [
            { label: '查网址起手', value: 21, unit: 'ms', tone: 'ok', percent: 14 },
            { label: '日常连接延迟', value: 28, unit: 'ms', tone: 'ok', percent: 18 },
          ]),
        shareRows: (inc) => [
          ['网页起手', '查网址 21 ms'],
          ['连接稳定', '28 ms · 零突增'],
          ['可用带宽', inc ? '156 / 31 Mbps' : '未测速'],
        ],
        metrics: makeMetrics({
          dnsMs: 21,
          ttfbMs: 118,
          pingMedianMs: 28,
          downMbps: 156,
          upMbps: 31,
          loadDeltaMs: 11,
        }),
        safetyChecks: ALL_OK_SAFETY_CHECKS,
      },
      worse: {
        scores: [95, 96, 95, 92, 92],
        shortReadouts: ['查网址 21 ms', '28 ms · 零突增', '双栈直通', '156 / 31 Mbps', '上传 +11 ms'],
        summaries: [
          '查网址 21 ms · 首包 118 ms',
          '日常延迟 28 ms · 连续采样 0 次突增',
          '国内/境外直通 · IPv4/IPv6 均健康',
          '下载 156 Mbps · 上传 31 Mbps',
          '满载上传仅 +11 ms（28 → 39 ms）',
        ],
        headline: '复测确认 · 网络依然保持流畅优秀',
        summary: () => '各项核心指标与刚才一致，链路持续平稳。',
        chart: () =>
          makeCompareChart('关键链路响应耗时', '全项优秀', [
            { label: '查网址起手', value: 21, unit: 'ms', tone: 'ok', percent: 14 },
            { label: '日常连接延迟', value: 28, unit: 'ms', tone: 'ok', percent: 18 },
          ]),
        shareRows: (inc) => [
          ['网页起手', '查网址 21 ms'],
          ['连接稳定', '28 ms · 零突增'],
          ['可用带宽', inc ? '156 / 31 Mbps' : '未测速'],
        ],
        metrics: makeMetrics({
          dnsMs: 21,
          ttfbMs: 118,
          pingMedianMs: 28,
          downMbps: 156,
          upMbps: 31,
          loadDeltaMs: 11,
        }),
        safetyChecks: ALL_OK_SAFETY_CHECKS,
      },
    },
  },
};

export const BOOST_PRESET_LIST: readonly BoostPresetMeta[] = [
  PRESET_SCENARIOS['hotel-dns'].meta,
  PRESET_SCENARIOS['proxy-detour'].meta,
  PRESET_SCENARIOS['ipv6-blackhole'].meta,
  PRESET_SCENARIOS['upload-bloat'].meta,
  PRESET_SCENARIOS.healthy.meta,
] as const;

function buildPresetReportFromPhase(
  spec: PresetScenarioSpec,
  phase: PresetPhaseCopy,
  options: {
    includesSpeedTest: boolean;
    env?: BoostEnvId | '';
    manualBandwidth?: BoostManualBandwidthInput | null;
    idSuffix?: string;
  },
): BoostReport {
  const manual =
    !options.includesSpeedTest && options.manualBandwidth
      ? evaluateManualBandwidth(options.manualBandwidth)
      : null;

  const dimensions: BoostDimensionResult[] = BOOST_DIMENSIONS.map((meta, idx) => {
    const isSpeedDim = idx >= 3;
    if (!isSpeedDim || options.includesSpeedTest) {
      return {
        key: meta.key,
        label: meta.label,
        weight: meta.weight,
        measured: true,
        score: phase.scores[idx],
        source: 'auto',
        shortReadout: phase.shortReadouts[idx],
        summary: phase.summaries[idx],
        detail: spec.details[idx].body,
        boundary: spec.details[idx].boundary,
      };
    }
    if (idx === 3 && manual) {
      return {
        key: meta.key,
        label: meta.label,
        weight: meta.weight,
        measured: true,
        score: manual.score,
        source: 'manual',
        shortReadout: `手填 ${manual.downMbps.toFixed(1)} Mbps`,
        summary: `手填下载 ${manual.downMbps.toFixed(1)} Mbps${
          manual.upMbps != null ? ` · 上传 ${manual.upMbps.toFixed(1)} Mbps` : ''
        }（原填 ${manual.rawDown}${manual.rawUp != null ? `/${manual.rawUp}` : ''} ${manual.unit}）`,
        detail: `已按你手填的测速结果自动统一换算为 Mbps 并按带宽梯度打分（记 ${manual.score} 分），已并入总分。`,
        boundary: spec.details[idx].boundary,
      };
    }
    return {
      key: meta.key,
      label: meta.label,
      weight: meta.weight,
      measured: false,
      score: null,
      source: 'skip',
      shortReadout: idx === 3 ? '填测速结果 →' : '未测 · 不计分',
      summary: idx === 3 ? '未测 · 不计入总分（可手填换算）' : '未测 · 不计入总分',
      detail:
        '本轮未开启自动测速，因此该项记为未测，不填默认值也不扣分；总分只按其余已测项权重折算。',
      boundary: spec.details[idx].boundary,
    };
  });

  const weighted = computeWeightedSummary(dimensions);
  const metrics: BoostScanMetrics = {
    ...phase.metrics,
    downMbps: options.includesSpeedTest ? phase.metrics.downMbps : (manual?.downMbps ?? null),
    upMbps: options.includesSpeedTest ? phase.metrics.upMbps : (manual?.upMbps ?? null),
    loadDeltaMs: options.includesSpeedTest ? phase.metrics.loadDeltaMs : null,
  };

  return {
    id: `preset-${spec.meta.id}${options.idSuffix ? `-${options.idSuffix}` : ''}`,
    createdAt: new Date().toISOString(),
    origin: 'preset',
    scenarioId: spec.meta.id,
    bottleneck: spec.meta.bottleneck,
    primaryKey: spec.meta.primaryKey,
    bottleneckLabel: spec.bottleneckLabel,
    headline: phase.headline,
    summary: phase.summary(options.includesSpeedTest, options.env),
    totalScore: weighted.totalScore,
    tier: weighted.tier,
    percentile:
      weighted.totalScore !== null ? computeBlendedPercentile(weighted.totalScore, [], 0) : null,
    measuredCount: weighted.measuredCount,
    measuredWeight: weighted.measuredWeight,
    dimensions,
    chart: phase.chart(options.includesSpeedTest),
    shareRows: phase.shareRows(options.includesSpeedTest),
    includesSpeedTest: options.includesSpeedTest,
    speedTestSkipped: !options.includesSpeedTest,
    speedTestFailed: false,
    speedNodeLabel: options.includesSpeedTest ? '示例测速节点' : null,
    manualBandwidth: manual,
    defaultEnvLabel: spec.meta.defaultEnvLabel,
    metrics,
    safety: buildPresetSafetyReport(
      phase.safetyChecks,
      options.env || (spec.meta.id === 'hotel-dns' ? 'hotel' : ''),
    ),
  };
}

export function getPresetReport(
  scenarioId: BoostScenarioId,
  options: {
    includesSpeedTest?: boolean;
    env?: BoostEnvId | '';
    manualBandwidth?: BoostManualBandwidthInput | null;
  } = {},
): BoostReport {
  const spec = PRESET_SCENARIOS[scenarioId] ?? PRESET_SCENARIOS['hotel-dns'];
  return buildPresetReportFromPhase(spec, spec.before, {
    includesSpeedTest: options.includesSpeedTest ?? true,
    env: options.env,
    manualBandwidth: options.manualBandwidth ?? null,
  });
}

export function getPresetRetestComparison(
  scenarioId: BoostScenarioId,
  simMode: BoostSimRetestMode = 'improved',
  options: {
    includesSpeedTest?: boolean;
    env?: BoostEnvId | '';
    manualBandwidth?: BoostManualBandwidthInput | null;
  } = {},
): BoostRetestComparison {
  const spec = PRESET_SCENARIOS[scenarioId] ?? PRESET_SCENARIOS['hotel-dns'];
  const includesSpeedTest = options.includesSpeedTest ?? true;
  const before = buildPresetReportFromPhase(spec, spec.before, {
    includesSpeedTest,
    env: options.env,
    manualBandwidth: options.manualBandwidth ?? null,
    idSuffix: 'before',
  });
  const afterPhase = spec.after[simMode] ?? spec.after.improved;
  const after = buildPresetReportFromPhase(spec, afterPhase, {
    includesSpeedTest,
    env: options.env,
    manualBandwidth: options.manualBandwidth ?? null,
    idSuffix: `after-${simMode}`,
  });

  const outcome = classifyRetestOutcome(before, after, spec.meta.primaryKey);
  const totalDelta = (after.totalScore ?? 0) - (before.totalScore ?? 0);
  const beforePrimary =
    before.dimensions.find((d) => d.key === spec.meta.primaryKey)?.score ?? 0;
  const afterPrimary =
    after.dimensions.find((d) => d.key === spec.meta.primaryKey)?.score ?? 0;
  const primaryDelta = afterPrimary - beforePrimary;
  const guide = BOOST_OS_GUIDES[spec.meta.id];

  const kicker =
    spec.meta.id === 'healthy'
      ? '复测确认 · 全部健康'
      : outcome === 'improved' || outcome === 'partial'
        ? `改动有效 · ${guide.shortAction}`
        : outcome === 'worse'
          ? '复测结果 · 分数下降'
          : '复测结果 · 无明显改善';

  return {
    before,
    after,
    outcome,
    totalDelta,
    primaryDelta,
    beforePercentile: before.percentile?.percentile ?? null,
    afterPercentile: after.percentile?.percentile ?? null,
    kicker,
    headline: afterPhase.headline,
    summary: afterPhase.summary(includesSpeedTest, options.env),
    chart: afterPhase.chart(includesSpeedTest),
    shareRows: afterPhase.shareRows(includesSpeedTest),
    hasExternalLimit: outcome === 'partial',
    safetyDelta: buildSafetyRetestSummary(before.safety, after.safety),
  };
}

// ============================================================================
// 脱敏清洗 + 双模式 AI 提速提示词 + 给前台/网管记录构造器
// ============================================================================

const IPV4_SCRUB_RE =
  /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?:\/\d{1,2})?\b/g;
const IPV6_SCRUB_RE =
  /(?<![0-9a-zA-Z:])(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}(?:\/\d{1,3})?(?![0-9a-zA-Z:])/g;

const JARGON_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/bufferbloat/gi, '高负载延迟'],
  [/captive\s+portal/gi, '网页登录认证'],
  [/权重重归一/g, '按已测权重折算'],
  [/分母/g, '已测总权重'],
  [/双模式/g, '两种模式'],
  [/\bL[123]\b/g, '本层'],
  [/\bD[1-5]\b/g, '该项'],
  [/\bNXDOMAIN\b/gi, '无记录域名'],
  [/\bMITM\b/gi, '中间设备拦截'],
  [/\bEvil\s+Twin\b/gi, '同名钓鱼热点'],
  [/\bARP\s+Spoofing\b/gi, '局域网网关欺骗'],
  [/\bAP\s+Isolation\b/gi, '局域网设备隔离'],
  [/\bSSL\s+Stripping\b/gi, '加密连接降级'],
  [/\bSTUN\b/gi, '实时通讯探测'],
  [/\bICE\s+candidate\w*/gi, '实时通讯候选地址'],
  [/\bDoH\s*\/\s*DoT\b/gi, '加密 DNS'],
  [/安全评分|安全满分|100%\s*安全|绝对安全/g, '未见明显异常'],
];

/**
 * 兜底脱敏清洗：
 * - 直接彻底移除文本中任何 IPv4 / IPv6 字面量（含紧邻中文、括号、标点的写法，替换为 `[已脱敏]`），
 *   绝不让用户公网 IP 或手动输入文本中的 IP 混入 AI 提示词或网管记录；
 * - 替换潜在内部黑话，保证对外文本零黑话。
 */
export function sanitizeBoostText(input: string): string {
  if (!input) return '';
  let text = input
    .replace(IPV4_SCRUB_RE, '[已脱敏]')
    .replace(IPV6_SCRUB_RE, (match) => {
      const body = match.replace(/\/\d{1,3}$/, '');
      if (!/[0-9a-fA-F]/.test(body)) return match;
      // 含 `::` 的压缩 IPv6（如 ::1、2408:8207::1）或 ≥3 个冒号的多段 IPv6，
      // 同时避免误伤 22:30:15 等 HH:MM:SS 时间字符串
      if (body.includes('::') || body.split(':').length >= 4) {
        return '[已脱敏]';
      }
      return match;
    });

  for (const [pattern, replacement] of JARGON_REPLACEMENTS) {
    text = text.replace(pattern, replacement);
  }

  return text;
}

function formatDimensionsForPrompt(report: BoostReport): string {
  return report.dimensions
    .map((dim) => {
      const scorePart = dim.measured && dim.score !== null ? `${dim.score} 分` : '未测';
      const unmeasuredReason = report.speedTestFailed
        ? '测速节点暂不可达（不计分）'
        : report.speedTestSkipped
          ? '省流模式未测（不计分）'
          : '未测（不计分）';
      const summaryPart = dim.measured ? sanitizeBoostText(dim.summary) : unmeasuredReason;
      return `- ${dim.label}（${dim.weight}%）：${scorePart}｜${summaryPart}`;
    })
    .join('\n');
}

function formatSafetyChecksForPrompt(safety: BoostSafetyReport): string {
  return safety.checks
    .map(
      (item) =>
        `- ${item.label}：${formatSafetyLevelLabel(item.level)}｜${sanitizeBoostText(item.shortReadout)}`,
    )
    .join('\n');
}

function formatSafetyBlindSpotsForPrompt(safety: BoostSafetyReport): string {
  return safety.blindSpots
    .map(
      (spot) =>
        `- ${spot.label}${spot.isPrimaryForEnv ? '（当前场景重点）' : ''}：${sanitizeBoostText(spot.envFocus)}`,
    )
    .join('\n');
}

function resolvePromptEnvContext(
  env: BoostEnvId | '' | undefined,
  report: BoostReport,
): { envLine: string; envRule: string } {
  const explicit = getEnvOption(env);
  if (explicit) {
    return {
      envLine: explicit.aiContext,
      envRule: `\n5. 环境专项注意：${explicit.aiRule}`,
    };
  }

  const matchedByLabel =
    BOOST_ENV_OPTIONS.find((opt) => opt.label === report.defaultEnvLabel) ??
    (report.origin === 'preset' && report.scenarioId === 'hotel-dns'
      ? getEnvOption('hotel')
      : null);
  if (matchedByLabel) {
    return {
      envLine: matchedByLabel.aiContext,
      envRule: `\n5. 环境专项注意：${matchedByLabel.aiRule}`,
    };
  }

  const isGenericLabel =
    !report.defaultEnvLabel ||
    report.defaultEnvLabel === '当前网络' ||
    report.defaultEnvLabel === '当前 Wi-Fi';

  if (report.origin === 'preset' && !isGenericLabel) {
    return {
      envLine: `${report.defaultEnvLabel}（示例默认场景，按通用稳妥策略排查）`,
      envRule: '',
    };
  }

  return {
    envLine: `${report.defaultEnvLabel || '当前网络'}（未额外指定，按通用稳妥策略排查）`,
    envRule: '',
  };
}

function buildSecurityAiPrompt(input: BoostAiPromptInput): string {
  const { mode, report, os, browser, retest } = input;
  const activeReport = retest ? retest.after : report;
  const safety = activeReport.safety;
  const isDesktop = os === 'macOS' || os === 'Windows';
  const { envLine, envRule } = resolvePromptEnvContext(input.env, activeReport);
  const originNote =
    activeReport.origin === 'preset' ? '（当前基于示例报告场景生成）' : '';
  const safetyStatusBadge = formatSafetyOverallBadge(safety.overall, safety.counts);
  const safetyChecksLines = formatSafetyChecksForPrompt(safety);
  const blindSpotLines = formatSafetyBlindSpotsForPrompt(safety);
  const retestLine = retest?.safetyDelta
    ? `\n- 复测前后变化：${retest.safetyDelta.badgeText}（${retest.safetyDelta.summary}）`
    : '';
  const cleanAlreadyTried = sanitizeBoostText((input.alreadyTried ?? '').trim());
  const triedLine = cleanAlreadyTried ? `\n- 已做过的加固或排查：${cleanAlreadyTried}` : '';

  if (mode === 'agent') {
    return sanitizeBoostText(
      `你是我的本地网络与 Wi-Fi 安全深查助手。我刚在 IPQC（ipqc.cc/network-boost）完成了一次只读网页安全与隐私体检${originNote}，请先通过只读命令补查网页看不到的本机与无线项，再给我安全可还原的加固建议。

【环境与安全体检摘要（已脱敏）】
- 设备与浏览器：${os} · ${browser}${
        isDesktop
          ? '（本机可执行只读终端命令）'
          : '（移动设备，请给出只读核查思路与手机系统设置路径）'
      }
- 网络环境：${envLine}
- 安全体检结论：${safetyStatusBadge}（${safety.headline}）${retestLine}${triedLine}
- 5 项网页实测明细：
${safetyChecksLines}
- 网页测不到的 3 项盲区（请优先在本机补查）：
${blindSpotLines}
（注：以上报告已脱敏，不含公网地址、Wi-Fi 名称、精确位置或账号凭据。）

【请严格遵守以下 4 条安全护栏】
1. 只读优先，绝不先改配置：第一轮只运行 100% 只读命令，依次核查 Wi-Fi 加密协议、系统与浏览器代理及 DNS、默认网关与局域网硬件地址映射异常（看是否有不同地址共用同一硬件地址）、对外监听所有网卡的本地开放端口、以及用户或管理员额外安装的根证书；未汇报完整证据前严禁修改任何配置或删除证书。
2. 严防误删正常与受管组件：遇到未知根证书、代理或端口时，先核对来源与用途（公司或学校受管电脑严禁私删 IT 受管证书或覆盖受管策略；开发机先区分常用本地开发工具与陌生进程），用通俗中文说明风险高低并征得我同意后再处理。
3. 隐私脱敏与可还原改动：总结与回复中严禁外传或明文复述公网地址、Wi-Fi 名称、账号密码或密钥；每次只改一项、改前备份原值并给出对应的一键回滚命令；酒店或公共 Wi-Fi 须确保不破坏网页登录认证。
4. 改后验证并回 IPQC 复测：改完先确认加密网页与常规访问正常，再提醒我回到 https://ipqc.cc/network-boost 点击「改完了，复测」确认风险是否消除。${envRule}

现在请先执行第 1 步（本机只读安全核查），给我一份通俗清晰的风险清单与证据汇总。`,
    );
  }

  return sanitizeBoostText(
    `请用通俗大白话，帮我解读当前网络与 Wi-Fi 的安全体检结果，并带我做 1 分钟无风险加固。

【我的网络安全体检报告（来自 IPQC，已脱敏）${originNote}】
- 设备系统：${os} · ${browser}
- 所处网络：${envLine}
- 安全体检结论：${safetyStatusBadge}（${safety.headline}）${retestLine}${triedLine}
- 5 项网页实测明细：
${safetyChecksLines}
- 网页测不到的 3 项本机与无线盲区：
${blindSpotLines}
（注：以上信息已脱敏，不含公网地址、Wi-Fi 名称或精确位置。）

【我希望你这样帮我】
1. 用 2–3 句大白话说明上面网页测出的情况以及这 3 项盲区分别意味着什么，尽量少用术语。
2. 按我的 ${os} 系统，给我最安全、1 分钟能做完的图形界面加固步骤，写清「设置」里的准确入口，并提醒切勿安装陌生证书或描述文件。
3. 如果需要我贴本机自查命令的输出给你看，请先提醒我隐去 Wi-Fi 名称和公网地址，绝不索要账号密码。
4. 不要假装你能直接修改我的电脑或手机设置；提醒我改前记下原值与还原方法，加固完我去 https://ipqc.cc/network-boost 点击「改完了，复测」把最新结果发给你确认。${envRule}`,
  );
}

export function buildAiPrompt(input: BoostAiPromptInput): string {
  if (input.focus === 'security') {
    return buildSecurityAiPrompt(input);
  }

  const { mode, report, os, browser, retest, feedback = '', slowTarget = '' } = input;
  const activeReport = retest ? retest.after : report;
  const guide = getGuideForReport(activeReport);
  const symObj = getSymptomOption(input.symptom);

  const curTotal = activeReport.totalScore ?? 0;
  const beforeTotal = retest?.before.totalScore ?? curTotal;
  const tierLabel = activeReport.tier ? getScoreTier(curTotal).label : '未完整评分';
  const cleanSlowTarget = sanitizeBoostText(slowTarget.trim());
  const cleanAlreadyTried = sanitizeBoostText((input.alreadyTried ?? '').trim());

  let attemptText: string;
  if (cleanAlreadyTried) {
    attemptText = cleanAlreadyTried;
  } else if (retest && activeReport.bottleneck !== 'healthy') {
    const actionName = guide.shortAction || '首选优化操作';
    if ((retest.outcome === 'improved' || retest.outcome === 'partial') && feedback === 'slow') {
      attemptText = `已尝试「${actionName}」，复测总分从 ${beforeTotal} 分提升到 ${curTotal} 分（读数已恢复正常），但实际体感仍然偏慢${
        cleanSlowTarget ? `，主要卡在「${cleanSlowTarget}」` : ''
      }，请重点定向排查该应用或网站。`;
    } else if (retest.outcome === 'improved' || retest.outcome === 'partial') {
      const delta = retest.totalDelta >= 0 ? `+${retest.totalDelta}` : `${retest.totalDelta}`;
      attemptText = `已尝试「${actionName}」，复测总分从 ${beforeTotal} 分提升到 ${curTotal} 分（${delta} 分）。`;
    } else if (retest.outcome === 'worse') {
      attemptText = `已尝试「${actionName}」，但复测分数反而下降（${beforeTotal} → ${curTotal} 分）。请优先协助安全还原，再重新排查。`;
    } else {
      attemptText = `已尝试「${actionName}」，但复测无明显改善（${beforeTotal} → ${curTotal} 分，${retest.headline}）。请先确认安全还原，再深查其他根因。`;
    }
  } else if (activeReport.bottleneck === 'healthy') {
    attemptText = cleanSlowTarget
      ? `当前网络各项基础指标健康，尚未修改系统设置；主要觉得「${cleanSlowTarget}」偏慢，请帮我定向排查。`
      : '当前网络各项指标健康，尚未做改动；怀疑是单一网站或软件自身异常。';
  } else {
    attemptText = `尚未修改系统设置（首选方向：${guide.shortAction || '排查主瓶颈'}）。`;
  }

  const isDesktop = os === 'macOS' || os === 'Windows';
  const scoreSummary = retest
    ? `${beforeTotal} → ${curTotal} 分（${tierLabel}，按已测 ${activeReport.measuredCount}/5 项折算）`
    : `${curTotal} 分（${tierLabel}，按已测 ${activeReport.measuredCount}/5 项折算）`;
  const { envLine, envRule } = resolvePromptEnvContext(input.env, activeReport);
  const symLine = symObj ? symObj.aiContext : '未单独指定（按主瓶颈优先排查）';
  const dimLines = formatDimensionsForPrompt(activeReport);
  const headline = sanitizeBoostText(retest ? retest.headline : activeReport.headline);
  const originNote =
    activeReport.origin === 'preset' ? '（当前基于示例报告场景生成）' : '';
  const safetyBriefLine =
    activeReport.safety &&
    (activeReport.safety.overall === 'warn' || activeReport.safety.overall === 'risk')
      ? `\n- 安全体检顺带发现：${formatSafetyOverallBadge(
          activeReport.safety.overall,
          activeReport.safety.counts,
        )}（${sanitizeBoostText(activeReport.safety.shortSummary)}）`
      : '';

  if (mode === 'agent') {
    return sanitizeBoostText(
      `你是我的本地网络排障与提速助手。我刚在 IPQC（ipqc.cc/network-boost）完成了一次只读网页体检${originNote}，请结合下方脱敏数据帮我排查和提速。

【环境与体检摘要（已脱敏）】
- 设备与浏览器：${os} · ${browser}${
        isDesktop
          ? '（本机可执行只读终端命令）'
          : '（移动设备，请给出只读排查思路与手机设置路径）'
      }
- 网络环境：${envLine}
- 主要卡顿体感：${symLine}
- 综合体检分：${scoreSummary}
- 核心判断：${headline}
- 5 项实测摘要：
${dimLines}${safetyBriefLine}
- 已尝试操作：${attemptText}
（注：以上报告已脱敏，不含公网地址、精确位置、Wi-Fi 名称或凭据。）

【请严格遵守以下 4 条安全护栏】
1. 只读优先，绝不直接改配置：第一轮只运行安全的只读命令，检查无线信号与频段、默认网关延迟、当前系统 DNS、路由与代理分流状态以及当前高占网进程；看到完整证据前不改任何配置。
2. 先解释并征得我同意：用通俗中文总结发现，列出最可能的 1–2 个原因、建议改动内容与潜在风险（如影响公司内网或酒店网页登录认证），等我明确同意后再改。
3. 备份原值 + 每次只改一项 + 给一键回滚命令：修改前先打印并保存原始配置值；一次只改一项；执行修改的同时必须给出对应的一键回滚命令。
4. 改后验证连通并提醒回 IPQC 复测：改完先验证基础连通性与域名解析，确认正常后提醒我回到 https://ipqc.cc/network-boost 点击「改完了，复测」对比提分；如无改善，立即带我回滚原值再看下一项。${envRule}

现在请先执行第 1 步（只读诊断），给我一份简明汇总。`,
    );
  }

  return sanitizeBoostText(
    `请用通俗大白话，一步一步带我排查和提速当前网络。

【我的网络体检报告（来自 IPQC，已脱敏）${originNote}】
- 设备系统：${os} · ${browser}
- 所处网络：${envLine}
- 最觉得卡的地方：${symLine}
- 综合体检分：${scoreSummary}
- 主要问题：${headline}
- 5 项明细：
${dimLines}${safetyBriefLine}
- 已做过的尝试：${attemptText}
（注：以上信息已脱敏，不含公网地址、精确位置或 Wi-Fi 名称。）

【我希望你这样帮我】
1. 先用 2–3 句话解释为什么会慢，尽量少用术语。
2. 按我的 ${os} 系统，给我当前收益最大、风险最低的第一步操作，写清「设置」里的具体入口名称。
3. 提醒我改前怎么记下原值，以及万一没变快、打不开酒店登录页或公司内网时怎么一键恢复。
4. 不要假装你能直接修改我的电脑或手机设置；每次只让我改一件事，改完我去 https://ipqc.cc/network-boost 点击「改完了，复测」把新分数发给你，再决定保留、回滚还是下一步。${envRule}`,
  );
}

export function buildAdminNote(input: BoostAdminNoteInput): string {
  const { report, os, browser, env, retest } = input;
  const activeReport = retest ? retest.after : report;
  const envObj = getEnvOption(env);
  const envLabel = envObj?.label ?? activeReport.defaultEnvLabel;
  const curTotal = activeReport.totalScore ?? 0;
  const beforeTotal = retest?.before.totalScore ?? curTotal;

  const safetyNoteLine =
    activeReport.safety &&
    (activeReport.safety.overall === 'warn' || activeReport.safety.overall === 'risk')
      ? `安全体检附注：${formatSafetyOverallBadge(
          activeReport.safety.overall,
          activeReport.safety.counts,
        )}（${activeReport.safety.shortSummary}）`
      : null;

  const lines = [
    '【IPQC 网络体检记录（已脱敏）】',
    `网络环境：${envLabel} ｜ 设备：${os} · ${browser}`,
    `综合体检分：${
      retest ? `${beforeTotal} → ${curTotal} 分` : `${curTotal} 分`
    }（按已测 ${activeReport.measuredCount}/5 项折算）`,
    ...activeReport.dimensions.map(
      (dim) =>
        `- ${dim.label}（${dim.weight}%）：${
          dim.measured && dim.score !== null ? `${dim.score} 分 · ${dim.summary}` : '未测'
        }`,
    ),
    `主要现象：${retest ? retest.headline : activeReport.headline}`,
    ...(safetyNoteLine ? [safetyNoteLine] : []),
    env === 'corp'
      ? '麻烦协助核实办公网是否存在解析偏慢、策略限速或线路异常，感谢！'
      : '麻烦帮忙核实当前网络是否存在限速、网址解析异常或 IPv6 故障，或是否有更稳的备用 Wi-Fi？',
  ];

  return sanitizeBoostText(lines.join('\n'));
}
