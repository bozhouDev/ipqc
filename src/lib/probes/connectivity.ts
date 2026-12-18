/**
 * 首页「网络连通性」纯前端探测与配置管理模块
 *
 * 原则：
 * 1. 纯浏览器直连探测，列表与偏好仅存 localStorage，绝不回传服务器。
 * 2. 双引擎探测：
 *    - 内置精选站优先走 /cdn-cgi/trace（顺带读出口国家、节点与是否分流）或经实测的 CORS / generate_204 资源；
 *    - 用户自定义站走 fetch(url, { mode: 'no-cors', cache: 'no-store' }) + 超时控制，避免被墙/RST 时 Image.onerror 假阳性。
 * 3. 严守站内文案红线：只用「可达 / 偏慢 / 超时 / 不可达」，绝不出现「能用」。
 * 4. 防内网扫描：自定义输入拒绝私网/回环 IP 与非 http(s) 协议。
 */

import type { EgressReport } from '@/types/ipqc';
import {
  fetchWithTimeout,
  isPublicIp,
  isValidIp,
  normalizeCountryCode,
  parseCloudflareTrace,
  perfNow,
} from './utils';

export type ConnectivityProbeMethod = 'cf-trace' | 'cors' | 'no-cors';
export type ConnectivityItemStatus = 'idle' | 'testing' | 'ok' | 'slow' | 'error';

export type ConnectivityPackId =
  | 'ai'
  | 'dev'
  | 'media'
  | 'commerce'
  | 'work'
  | 'cn'
  | 'jp'
  | 'global';

export interface ConnectivitySiteConfig {
  id: string;
  name: string;
  host: string;
  probeUrl: string;
  method: ConnectivityProbeMethod;
  category: ConnectivityPackId | 'custom';
  /** 可选站内深度检测跳转（如 /claude、/chatgpt、/gemini） */
  deepLinkHref?: string;
  /** 内置 SVG 图标键 */
  iconKey?: string;
  /** 仅标记是否为中国大陆直连参考站（用于区分预期分流） */
  isDomestic?: boolean;
}

export interface ConnectivityPack {
  id: ConnectivityPackId;
  name: string;
  description: string;
  badge: string;
  sites: readonly ConnectivitySiteConfig[];
}

export interface ConnectivitySample {
  ok: boolean;
  latencyMs: number | null;
  at: number;
  exitIp?: string | null;
  exitCountry?: string | null;
  exitColo?: string | null;
}

export interface ConnectivitySiteState {
  status: ConnectivityItemStatus;
  latencyMs: number | null;
  history: ConnectivitySample[];
  exitIp: string | null;
  exitCountry: string | null;
  exitColo: string | null;
  errorNote: string | null;
  fromEgressReuse?: boolean;
  /** 是否正在连续采样补满 10 格（首包已出结果时保持状态可见，同时显示采样进度） */
  bursting?: boolean;
}

export interface ConnectivityPrefs {
  /** 跳过首次建连预热（先发一次建连不计时，再测真实 RTT） */
  skipFirstHandshake: boolean;
}

export const CONNECTIVITY_SITES_STORAGE_KEY = 'ipqc:connectivity:sites:v1';
export const CONNECTIVITY_PREFS_STORAGE_KEY = 'ipqc:connectivity:prefs:v1';
export const MAX_CONNECTIVITY_SITES = 36;
export const MAX_HISTORY_SAMPLES = 10;
export const BURST_SAMPLE_COUNT = MAX_HISTORY_SAMPLES;
export const FAST_LATENCY_THRESHOLD_MS = 300;
export const SLOW_LATENCY_THRESHOLD_MS = 800;

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

/* ============================================================================
 * 内置站点目录与默认 7 站（AI + 通用高频混合）
 * ========================================================================== */

const BUILTIN_SITES: Record<string, ConnectivitySiteConfig> = {
  google: {
    id: 'google',
    name: 'Google',
    host: 'google.com',
    probeUrl: 'https://www.google.com/generate_204',
    method: 'no-cors',
    category: 'global',
    iconKey: 'google',
  },
  youtube: {
    id: 'youtube',
    name: 'YouTube',
    host: 'youtube.com',
    probeUrl: 'https://www.youtube.com/generate_204',
    method: 'no-cors',
    category: 'media',
    iconKey: 'youtube',
  },
  github: {
    id: 'github',
    name: 'GitHub',
    host: 'github.com',
    probeUrl: 'https://github.githubassets.com/favicons/favicon.svg',
    method: 'cors',
    category: 'dev',
    iconKey: 'github',
  },
  cloudflare: {
    id: 'cloudflare',
    name: 'Cloudflare',
    host: 'cloudflare.com',
    probeUrl: 'https://www.cloudflare.com/cdn-cgi/trace',
    method: 'cf-trace',
    category: 'dev',
    iconKey: 'cloudflare',
  },
  claude: {
    id: 'claude',
    name: 'Claude',
    host: 'claude.ai',
    probeUrl: 'https://claude.ai/cdn-cgi/trace',
    method: 'cf-trace',
    category: 'ai',
    deepLinkHref: '/claude',
    iconKey: 'claude',
  },
  chatgpt: {
    id: 'chatgpt',
    name: 'ChatGPT',
    host: 'chatgpt.com',
    probeUrl: 'https://chatgpt.com/cdn-cgi/trace',
    method: 'cf-trace',
    category: 'ai',
    deepLinkHref: '/chatgpt',
    iconKey: 'chatgpt',
  },
  wechat: {
    id: 'wechat',
    name: '微信',
    host: 'weixin.qq.com',
    probeUrl: 'https://res.wx.qq.com/a/wx_fed/assets/res/NTI4MWU5.ico',
    method: 'no-cors',
    category: 'cn',
    iconKey: 'wechat',
    isDomestic: true,
  },

  // AI 平台包补充
  gemini: {
    id: 'gemini',
    name: 'Gemini',
    host: 'gemini.google.com',
    probeUrl: 'https://gemini.google.com/robots.txt',
    method: 'no-cors',
    category: 'ai',
    deepLinkHref: '/gemini',
    iconKey: 'gemini',
  },
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic',
    host: 'anthropic.com',
    probeUrl: 'https://www.anthropic.com/cdn-cgi/trace',
    method: 'cf-trace',
    category: 'ai',
    deepLinkHref: '/claude',
    iconKey: 'claude',
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    host: 'openai.com',
    probeUrl: 'https://openai.com/cdn-cgi/trace',
    method: 'cf-trace',
    category: 'ai',
    deepLinkHref: '/chatgpt',
    iconKey: 'chatgpt',
  },
  perplexity: {
    id: 'perplexity',
    name: 'Perplexity',
    host: 'perplexity.ai',
    probeUrl: 'https://www.perplexity.ai/cdn-cgi/trace',
    method: 'cf-trace',
    category: 'ai',
    iconKey: 'perplexity',
  },

  // 开发者与云服务
  gitlab: {
    id: 'gitlab',
    name: 'GitLab',
    host: 'gitlab.com',
    probeUrl: 'https://gitlab.com/cdn-cgi/trace',
    method: 'cf-trace',
    category: 'dev',
    iconKey: 'gitlab',
  },
  npm: {
    id: 'npm',
    name: 'npm Registry',
    host: 'registry.npmjs.org',
    probeUrl: 'https://registry.npmjs.org/cdn-cgi/trace',
    method: 'cf-trace',
    category: 'dev',
    iconKey: 'npm',
  },
  stackoverflow: {
    id: 'stackoverflow',
    name: 'Stack Overflow',
    host: 'stackoverflow.com',
    probeUrl: 'https://stackoverflow.com/cdn-cgi/trace',
    method: 'cf-trace',
    category: 'dev',
    iconKey: 'stackoverflow',
  },
  digitalocean: {
    id: 'digitalocean',
    name: 'DigitalOcean',
    host: 'digitalocean.com',
    probeUrl: 'https://www.digitalocean.com/cdn-cgi/trace',
    method: 'cf-trace',
    category: 'dev',
    iconKey: 'digitalocean',
  },
  vercel: {
    id: 'vercel',
    name: 'Vercel',
    host: 'vercel.com',
    probeUrl: 'https://vercel.com/favicon.ico',
    method: 'no-cors',
    category: 'dev',
    iconKey: 'vercel',
  },
  docker: {
    id: 'docker',
    name: 'Docker Hub',
    host: 'hub.docker.com',
    probeUrl: 'https://hub.docker.com/favicon.ico',
    method: 'no-cors',
    category: 'dev',
    iconKey: 'docker',
  },

  // 流媒体与社交
  x: {
    id: 'x',
    name: 'X (Twitter)',
    host: 'x.com',
    probeUrl: 'https://x.com/cdn-cgi/trace',
    method: 'cf-trace',
    category: 'media',
    iconKey: 'x',
  },
  reddit: {
    id: 'reddit',
    name: 'Reddit',
    host: 'reddit.com',
    probeUrl: 'https://www.redditstatic.com/desktop2x/img/favicon/favicon-32x32.png',
    method: 'cors',
    category: 'media',
    iconKey: 'reddit',
  },
  discord: {
    id: 'discord',
    name: 'Discord',
    host: 'discord.com',
    probeUrl: 'https://cdn.discordapp.com/embed/avatars/0.png',
    method: 'cors',
    category: 'media',
    iconKey: 'discord',
  },
  netflix: {
    id: 'netflix',
    name: 'Netflix',
    host: 'netflix.com',
    probeUrl: 'https://www.netflix.com/favicon.ico',
    method: 'no-cors',
    category: 'media',
    iconKey: 'netflix',
  },
  tiktok: {
    id: 'tiktok',
    name: 'TikTok',
    host: 'tiktok.com',
    probeUrl: 'https://www.tiktok.com/robots.txt',
    method: 'no-cors',
    category: 'media',
    iconKey: 'tiktok',
  },
  instagram: {
    id: 'instagram',
    name: 'Instagram',
    host: 'instagram.com',
    probeUrl: 'https://static.cdninstagram.com/favicon.ico',
    method: 'no-cors',
    category: 'media',
    iconKey: 'instagram',
  },
  medium: {
    id: 'medium',
    name: 'Medium',
    host: 'medium.com',
    probeUrl: 'https://medium.com/cdn-cgi/trace',
    method: 'cf-trace',
    category: 'media',
    iconKey: 'medium',
  },

  // 跨境电商与支付
  shopify: {
    id: 'shopify',
    name: 'Shopify',
    host: 'shopify.com',
    probeUrl: 'https://www.shopify.com/cdn-cgi/trace',
    method: 'cf-trace',
    category: 'commerce',
    iconKey: 'shopify',
  },
  amazon: {
    id: 'amazon',
    name: 'Amazon',
    host: 'amazon.com',
    probeUrl:
      'https://images-na.ssl-images-amazon.com/images/G/01/x-locale/common/transparent-pixel._CB485935036_.gif',
    method: 'cors',
    category: 'commerce',
    iconKey: 'amazon',
  },
  stripe: {
    id: 'stripe',
    name: 'Stripe',
    host: 'stripe.com',
    probeUrl: 'https://stripe.com/favicon.ico',
    method: 'no-cors',
    category: 'commerce',
    iconKey: 'stripe',
  },
  paypal: {
    id: 'paypal',
    name: 'PayPal',
    host: 'paypal.com',
    probeUrl: 'https://www.paypal.com/robots.txt',
    method: 'no-cors',
    category: 'commerce',
    iconKey: 'paypal',
  },
  ebay: {
    id: 'ebay',
    name: 'eBay',
    host: 'ebay.com',
    probeUrl: 'https://www.ebay.com/favicon.ico',
    method: 'no-cors',
    category: 'commerce',
    iconKey: 'ebay',
  },
  shein: {
    id: 'shein',
    name: 'SHEIN',
    host: 'shein.com',
    probeUrl: 'https://www.shein.com/cdn-cgi/trace',
    method: 'cf-trace',
    category: 'commerce',
    iconKey: 'shein',
  },

  // 办公与效率
  notion: {
    id: 'notion',
    name: 'Notion',
    host: 'notion.so',
    probeUrl: 'https://www.notion.so/cdn-cgi/trace',
    method: 'cf-trace',
    category: 'work',
    iconKey: 'notion',
  },
  canva: {
    id: 'canva',
    name: 'Canva',
    host: 'canva.com',
    probeUrl: 'https://www.canva.com/cdn-cgi/trace',
    method: 'cf-trace',
    category: 'work',
    iconKey: 'canva',
  },
  zoom: {
    id: 'zoom',
    name: 'Zoom',
    host: 'zoom.us',
    probeUrl: 'https://zoom.us/cdn-cgi/trace',
    method: 'cf-trace',
    category: 'work',
    iconKey: 'zoom',
  },
  figma: {
    id: 'figma',
    name: 'Figma',
    host: 'figma.com',
    probeUrl: 'https://www.figma.com/favicon.ico',
    method: 'no-cors',
    category: 'work',
    iconKey: 'figma',
  },
  upwork: {
    id: 'upwork',
    name: 'Upwork',
    host: 'upwork.com',
    probeUrl: 'https://www.upwork.com/cdn-cgi/trace',
    method: 'cf-trace',
    category: 'work',
    iconKey: 'upwork',
  },

  // 中国大陆常用（直连参考）
  baidu: {
    id: 'baidu',
    name: '百度',
    host: 'baidu.com',
    probeUrl: 'https://www.baidu.com/favicon.ico',
    method: 'no-cors',
    category: 'cn',
    iconKey: 'baidu',
    isDomestic: true,
  },
  bilibili: {
    id: 'bilibili',
    name: '哔哩哔哩',
    host: 'bilibili.com',
    probeUrl: 'https://www.bilibili.com/favicon.ico',
    method: 'no-cors',
    category: 'cn',
    iconKey: 'bilibili',
    isDomestic: true,
  },
  taobao: {
    id: 'taobao',
    name: '淘宝',
    host: 'taobao.com',
    probeUrl: 'https://www.taobao.com/favicon.ico',
    method: 'no-cors',
    category: 'cn',
    iconKey: 'taobao',
    isDomestic: true,
  },
  jd: {
    id: 'jd',
    name: '京东',
    host: 'jd.com',
    probeUrl: 'https://www.jd.com/favicon.ico',
    method: 'no-cors',
    category: 'cn',
    iconKey: 'jd',
    isDomestic: true,
  },

  // 日本常用
  yahoo_jp: {
    id: 'yahoo_jp',
    name: 'Yahoo! JAPAN',
    host: 'yahoo.co.jp',
    probeUrl: 'https://www.yahoo.co.jp/favicon.ico',
    method: 'no-cors',
    category: 'jp',
    iconKey: 'yahoo',
  },
  line: {
    id: 'line',
    name: 'LINE',
    host: 'line.me',
    probeUrl: 'https://line.me/favicon.ico',
    method: 'no-cors',
    category: 'jp',
    iconKey: 'line',
  },

  // 欧美综合
  wikipedia: {
    id: 'wikipedia',
    name: 'Wikipedia',
    host: 'wikipedia.org',
    probeUrl: 'https://www.wikipedia.org/static/favicon/wikipedia.ico',
    method: 'no-cors',
    category: 'global',
    iconKey: 'wikipedia',
  },
  producthunt: {
    id: 'producthunt',
    name: 'Product Hunt',
    host: 'producthunt.com',
    probeUrl: 'https://www.producthunt.com/cdn-cgi/trace',
    method: 'cf-trace',
    category: 'global',
    iconKey: 'producthunt',
  },
  coinbase: {
    id: 'coinbase',
    name: 'Coinbase',
    host: 'coinbase.com',
    probeUrl: 'https://www.coinbase.com/cdn-cgi/trace',
    method: 'cf-trace',
    category: 'commerce',
    iconKey: 'coinbase',
  },
  facebook: {
    id: 'facebook',
    name: 'Facebook',
    host: 'facebook.com',
    probeUrl: 'https://www.facebook.com/images/fb_icon_325x325.png',
    method: 'cors',
    category: 'media',
    iconKey: 'facebook',
  },
};

/** 首页默认 7 站（AI + 通用高频混合） */
export const DEFAULT_CONNECTIVITY_SITES: readonly ConnectivitySiteConfig[] = [
  BUILTIN_SITES.google,
  BUILTIN_SITES.youtube,
  BUILTIN_SITES.github,
  BUILTIN_SITES.cloudflare,
  BUILTIN_SITES.claude,
  BUILTIN_SITES.chatgpt,
  BUILTIN_SITES.wechat,
];

/** 场景与地区导入包 */
export const CONNECTIVITY_PACKS: readonly ConnectivityPack[] = [
  {
    id: 'ai',
    name: 'AI 平台常用',
    description: '支持 trace 的平台同时回显出口地区',
    badge: 'AI',
    sites: [
      BUILTIN_SITES.claude,
      BUILTIN_SITES.chatgpt,
      BUILTIN_SITES.gemini,
      BUILTIN_SITES.anthropic,
      BUILTIN_SITES.openai,
      BUILTIN_SITES.perplexity,
    ],
  },
  {
    id: 'dev',
    name: '开发者与云服务',
    description: '代码托管、包源、边缘节点与部署平台',
    badge: 'DEV',
    sites: [
      BUILTIN_SITES.github,
      BUILTIN_SITES.gitlab,
      BUILTIN_SITES.cloudflare,
      BUILTIN_SITES.npm,
      BUILTIN_SITES.stackoverflow,
      BUILTIN_SITES.digitalocean,
      BUILTIN_SITES.vercel,
      BUILTIN_SITES.docker,
    ],
  },
  {
    id: 'media',
    name: '流媒体与社交',
    description: '视频、社区与主流国际社交站点',
    badge: 'MEDIA',
    sites: [
      BUILTIN_SITES.youtube,
      BUILTIN_SITES.x,
      BUILTIN_SITES.reddit,
      BUILTIN_SITES.discord,
      BUILTIN_SITES.netflix,
      BUILTIN_SITES.tiktok,
      BUILTIN_SITES.instagram,
      BUILTIN_SITES.medium,
    ],
  },
  {
    id: 'commerce',
    name: '跨境电商与支付',
    description: '独立站、跨境平台与海外收款风控参考',
    badge: 'BIZ',
    sites: [
      BUILTIN_SITES.shopify,
      BUILTIN_SITES.amazon,
      BUILTIN_SITES.stripe,
      BUILTIN_SITES.paypal,
      BUILTIN_SITES.ebay,
      BUILTIN_SITES.shein,
      BUILTIN_SITES.coinbase,
    ],
  },
  {
    id: 'work',
    name: '海外办公与协作',
    description: '文档、设计、视频会议与远程协作',
    badge: 'WORK',
    sites: [
      BUILTIN_SITES.notion,
      BUILTIN_SITES.canva,
      BUILTIN_SITES.zoom,
      BUILTIN_SITES.figma,
      BUILTIN_SITES.upwork,
    ],
  },
  {
    id: 'cn',
    name: '中国大陆常用',
    description: '核对国内直连分流是否低延迟',
    badge: 'CN',
    sites: [
      BUILTIN_SITES.wechat,
      BUILTIN_SITES.baidu,
      BUILTIN_SITES.bilibili,
      BUILTIN_SITES.taobao,
      BUILTIN_SITES.jd,
    ],
  },
  {
    id: 'jp',
    name: '日本常用',
    description: '日本地区入口与主流本地服务',
    badge: 'JP',
    sites: [BUILTIN_SITES.yahoo_jp, BUILTIN_SITES.line],
  },
  {
    id: 'global',
    name: '欧美综合与社区',
    description: '搜索、百科与产品社区',
    badge: 'GLOBAL',
    sites: [
      BUILTIN_SITES.google,
      BUILTIN_SITES.wikipedia,
      BUILTIN_SITES.producthunt,
      BUILTIN_SITES.facebook,
    ],
  },
];

/* ============================================================================
 * 自定义站点解析与安全校验
 * ========================================================================== */

const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

function isBlockedLocalHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan')
  ) {
    return true;
  }
  if (IPV4_RE.test(host) || host.includes(':')) {
    if (!isValidIp(host)) return true;
    return !isPublicIp(host);
  }
  // 必须包含合法顶级域分隔点
  if (!host.includes('.')) return true;
  return false;
}

export type ParseCustomSiteResult =
  | { ok: true; site: ConnectivitySiteConfig }
  | { ok: false; error: string };

/**
 * 解析并校验用户输入的自定义站点：
 * - 支持输入 `example.com` 或 `https://example.com/favicon.ico`
 * - 自动规范为探测 URL（裸域名默认探测 `/favicon.ico`，保留显式路径）
 * - 严格拒绝私网/回环地址与非 http(s) 协议
 */
export function parseCustomConnectivityInput(
  rawName: string,
  rawTarget: string,
): ParseCustomSiteResult {
  const trimmedTarget = rawTarget.trim();
  if (!trimmedTarget) {
    return { ok: false, error: '请输入要测试的网站域名或完整网址' };
  }
  if (/^(javascript|data|file|ftp|vbscript):/i.test(trimmedTarget)) {
    return { ok: false, error: '仅支持 http:// 或 https:// 公网网址' };
  }

  const withScheme = /^https?:\/\//i.test(trimmedTarget)
    ? trimmedTarget
    : `https://${trimmedTarget}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, error: '网址格式不正确，请输入例如 example.com' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: '仅支持 http:// 或 https:// 公网网址' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: '请勿包含账号凭据' };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (isBlockedLocalHost(hostname)) {
    return { ok: false, error: '仅支持公网域名或公网地址，不支持内网/本机地址' };
  }

  // 如果用户刚好输入的是内置站点域名且没写自定义路径，直接复用经过核验的探针配置
  const bareHost = hostname.replace(/^www\./, '');
  const hasExplicitPath = parsed.pathname && parsed.pathname !== '/';
  if (!hasExplicitPath) {
    const builtin = Object.values(BUILTIN_SITES).find(
      (item) => item.host === bareHost || item.host === hostname,
    );
    if (builtin) {
      return {
        ok: true,
        site: {
          ...builtin,
          name: rawName.trim() || builtin.name,
        },
      };
    }
  }

  const probePath = hasExplicitPath ? `${parsed.pathname}${parsed.search}` : '/favicon.ico';
  const probeUrl = `${parsed.protocol}//${parsed.host}${probePath}`;
  const cleanName = rawName.trim().slice(0, 28) || bareHost;
  const slug = bareHost.replace(/[^a-z0-9.-]/g, '').slice(0, 40);
  const pathHash = hasExplicitPath
    ? `-${Math.abs(
        Array.from(probePath).reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) | 0, 7),
      ).toString(36)}`
    : '';

  return {
    ok: true,
    site: {
      id: `custom:${slug}${pathHash}`,
      name: cleanName,
      host: bareHost,
      probeUrl,
      method: parsed.pathname === '/cdn-cgi/trace' ? 'cf-trace' : 'no-cors',
      category: 'custom',
    },
  };
}

/* ============================================================================
 * 本地存储读写（纯浏览器本地，零服务端上传）
 * ========================================================================== */

function resolveBrowserStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isValidStoredSite(raw: unknown): raw is ConnectivitySiteConfig {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.id !== 'string' ||
    typeof obj.name !== 'string' ||
    typeof obj.host !== 'string' ||
    typeof obj.probeUrl !== 'string'
  ) {
    return false;
  }
  if (obj.method !== 'cf-trace' && obj.method !== 'cors' && obj.method !== 'no-cors') {
    return false;
  }
  try {
    const parsed = new URL(obj.probeUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (isBlockedLocalHost(parsed.hostname)) return false;
  } catch {
    return false;
  }
  return true;
}

export function loadConnectivitySites(storage?: StorageLike | null): ConnectivitySiteConfig[] {
  const store = resolveBrowserStorage(storage);
  if (!store) return [...DEFAULT_CONNECTIVITY_SITES];
  try {
    const raw = store.getItem(CONNECTIVITY_SITES_STORAGE_KEY);
    if (!raw) return [...DEFAULT_CONNECTIVITY_SITES];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [...DEFAULT_CONNECTIVITY_SITES];
    const dedup = new Map<string, ConnectivitySiteConfig>();
    for (const item of parsed) {
      if (!isValidStoredSite(item)) continue;
      // 同步内置站点的最新配置（图标/探针 URL 升级时自动跟随）
      const builtin = BUILTIN_SITES[item.id];
      const normalized = builtin ? { ...builtin, name: item.name || builtin.name } : item;
      if (!dedup.has(normalized.id)) {
        dedup.set(normalized.id, normalized);
      }
      if (dedup.size >= MAX_CONNECTIVITY_SITES) break;
    }
    return dedup.size > 0 ? Array.from(dedup.values()) : [...DEFAULT_CONNECTIVITY_SITES];
  } catch {
    return [...DEFAULT_CONNECTIVITY_SITES];
  }
}

export function saveConnectivitySites(
  sites: readonly ConnectivitySiteConfig[],
  storage?: StorageLike | null,
): boolean {
  const store = resolveBrowserStorage(storage);
  if (!store) return false;
  try {
    store.setItem(
      CONNECTIVITY_SITES_STORAGE_KEY,
      JSON.stringify(sites.slice(0, MAX_CONNECTIVITY_SITES)),
    );
    return true;
  } catch {
    return false;
  }
}

export function loadConnectivityPrefs(storage?: StorageLike | null): ConnectivityPrefs {
  const store = resolveBrowserStorage(storage);
  if (!store) return { skipFirstHandshake: false };
  try {
    const raw = store.getItem(CONNECTIVITY_PREFS_STORAGE_KEY);
    if (!raw) return { skipFirstHandshake: false };
    const parsed = JSON.parse(raw) as { skipFirstHandshake?: unknown };
    return {
      skipFirstHandshake: Boolean(parsed?.skipFirstHandshake),
    };
  } catch {
    return { skipFirstHandshake: false };
  }
}

export function saveConnectivityPrefs(
  prefs: ConnectivityPrefs,
  storage?: StorageLike | null,
): boolean {
  const store = resolveBrowserStorage(storage);
  if (!store) return false;
  try {
    store.setItem(CONNECTIVITY_PREFS_STORAGE_KEY, JSON.stringify(prefs));
    return true;
  } catch {
    return false;
  }
}

/** 批量合并导入站点（去重并尊重上限） */
export function mergeConnectivitySites(
  current: readonly ConnectivitySiteConfig[],
  incoming: readonly ConnectivitySiteConfig[],
): { sites: ConnectivitySiteConfig[]; addedCount: number; capped: boolean } {
  const existingIds = new Set(current.map((s) => s.id));
  const next = [...current];
  let addedCount = 0;
  let capped = false;

  for (const item of incoming) {
    if (existingIds.has(item.id)) continue;
    if (next.length >= MAX_CONNECTIVITY_SITES) {
      capped = true;
      break;
    }
    existingIds.add(item.id);
    next.push(item);
    addedCount += 1;
  }

  return { sites: next, addedCount, capped };
}

/* ============================================================================
 * 探测引擎（复用 egress + 实时双引擎探测 + 历史样本管理）
 * ========================================================================== */

export function createEmptySiteState(): ConnectivitySiteState {
  return {
    status: 'idle',
    latencyMs: null,
    history: [],
    exitIp: null,
    exitCountry: null,
    exitColo: null,
    errorNote: null,
  };
}

/** 计算有效样本的稳态中位延迟（≥3 次时剔除首次冷握手尖峰，反映连接复用后的真实 RTT） */
export function computeSteadyLatencyMs(
  history: readonly ConnectivitySample[],
): number | null {
  const valid = history
    .filter((s) => s.ok && typeof s.latencyMs === 'number' && s.latencyMs >= 0)
    .map((s) => s.latencyMs as number);
  if (valid.length === 0) return null;
  if (valid.length === 1) return valid[0];
  const pool = valid.length >= 3 ? valid.slice(1) : valid;
  const sorted = [...pool].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/** 计算稳态样本平均抖动（±ms，需至少 3 次有效采样） */
export function computeConnectivityJitterMs(
  history: readonly ConnectivitySample[],
): number | null {
  const valid = history
    .filter((s) => s.ok && typeof s.latencyMs === 'number' && s.latencyMs >= 0)
    .map((s) => s.latencyMs as number);
  if (valid.length < 3) return null;
  const warm = valid.slice(1);
  if (warm.length < 2) return null;
  const mean = warm.reduce((acc, v) => acc + v, 0) / warm.length;
  const mad = warm.reduce((acc, v) => acc + Math.abs(v - mean), 0) / warm.length;
  return Math.round(mad);
}

export function appendConnectivitySample(
  prev: ConnectivitySiteState | undefined,
  sample: ConnectivitySample,
  errorNote: string | null = null,
  fromEgressReuse = false,
  bursting = false,
): ConnectivitySiteState {
  const history = [...(prev?.history ?? []), sample].slice(-MAX_HISTORY_SAMPLES);
  const steadyMs = computeSteadyLatencyMs(history);
  const effectiveMs = sample.ok ? (steadyMs ?? sample.latencyMs) : (steadyMs ?? sample.latencyMs);
  const hasAnyOk = steadyMs !== null;

  // 单次瞬时失败但历史上稳态仍可达时保留原状态，除非本次即首测失败或全部失败
  const status: ConnectivityItemStatus =
    !sample.ok && !hasAnyOk
      ? 'error'
      : effectiveMs !== null && effectiveMs >= SLOW_LATENCY_THRESHOLD_MS
        ? 'slow'
        : hasAnyOk
          ? 'ok'
          : 'error';

  return {
    status,
    latencyMs: effectiveMs,
    history,
    exitIp: sample.exitIp ?? (sample.ok ? (prev?.exitIp ?? null) : (prev?.exitIp ?? null)),
    exitCountry: sample.exitCountry ?? (sample.ok ? (prev?.exitCountry ?? null) : (prev?.exitCountry ?? null)),
    exitColo: sample.exitColo ?? (sample.ok ? (prev?.exitColo ?? null) : (prev?.exitColo ?? null)),
    errorNote: status === 'error' ? (errorNote || '超时或不可达') : null,
    fromEgressReuse,
    bursting,
  };
}

/**
 * 复用首页首屏已经跑过的 EgressReport 端点，避免首次加载重复请求同一域名
 */
export function seedConnectivityFromEgress(
  sites: readonly ConnectivitySiteConfig[],
  egress: EgressReport | null | undefined,
  now = Date.now(),
): Record<string, ConnectivitySiteState> {
  if (!egress || !Array.isArray(egress.endpoints) || egress.endpoints.length === 0) {
    return {};
  }
  const byId = new Map(egress.endpoints.map((ep) => [ep.id, ep]));
  const seeded: Record<string, ConnectivitySiteState> = {};

  for (const site of sites) {
    const ep = byId.get(site.id);
    if (!ep) continue;
    // 只有真正完成了探测（可达或已判失败）才复用
    if (!ep.reachable && ep.status === 'running') continue;
    const sample: ConnectivitySample = {
      ok: ep.reachable,
      latencyMs: typeof ep.latencyMs === 'number' && ep.latencyMs >= 0 ? Math.round(ep.latencyMs) : null,
      at: now,
      exitIp: ep.ip ?? null,
      exitCountry: normalizeCountryCode(ep.country),
      exitColo: ep.colo ?? null,
    };
    seeded[site.id] = appendConnectivitySample(
      undefined,
      sample,
      ep.reachable ? null : (ep.note || '连接超时'),
      true,
    );
  }
  return seeded;
}

export interface ProbeSiteOptions {
  timeoutMs?: number;
  skipFirstHandshake?: boolean;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

async function executeSingleProbe(
  site: ConnectivitySiteConfig,
  timeoutMs: number,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<{ sample: ConnectivitySample; errorNote: string | null }> {
  const startedAt = perfNow();
  const at = Date.now();

  // 对非 trace / generate_204 的静态资源附加轻量防缓存时间戳（仅当无既有 query 时）
  const shouldBustCache =
    site.method !== 'cf-trace' &&
    !site.probeUrl.includes('generate_204') &&
    !site.probeUrl.includes('?');
  const url = shouldBustCache ? `${site.probeUrl}?_t=${at}` : site.probeUrl;

  try {
    if (site.method === 'cf-trace') {
      const { response, latencyMs } = await fetchWithTimeout(
        url,
        {
          method: 'GET',
          mode: 'cors',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          timeoutMs,
          signal,
        },
        fetchImpl,
      );
      if (!response.ok) {
        return {
          sample: { ok: false, latencyMs, at },
          errorNote: `HTTP ${response.status}`,
        };
      }
      const parsed = parseCloudflareTrace(await response.text());
      return {
        sample: {
          ok: true,
          latencyMs,
          at,
          exitIp: parsed.ip,
          exitCountry: normalizeCountryCode(parsed.loc),
          exitColo: parsed.colo,
        },
        errorNote: null,
      };
    }

    if (site.method === 'cors') {
      const { response, latencyMs } = await fetchWithTimeout(
        url,
        {
          method: 'GET',
          mode: 'cors',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          timeoutMs,
          signal,
        },
        fetchImpl,
      );
      if (!response.ok) {
        return {
          sample: { ok: false, latencyMs, at },
          errorNote: `HTTP ${response.status}`,
        };
      }
      return {
        sample: { ok: true, latencyMs, at },
        errorNote: null,
      };
    }

    // no-cors 探测：可穿透无 CORS 头的公网站点；被墙/DNS 阻断/超时会触发 reject
    const { response, latencyMs } = await fetchWithTimeout(
      url,
      {
        method: 'GET',
        mode: 'no-cors',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        timeoutMs,
        signal,
      },
      fetchImpl,
    );
    if (response.type !== 'opaque' && response.status >= 400) {
      return {
        sample: { ok: false, latencyMs, at },
        errorNote: `HTTP ${response.status}`,
      };
    }
    return {
      sample: { ok: true, latencyMs, at },
      errorNote: null,
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    const elapsed = Math.max(0, Math.round(perfNow() - startedAt));
    return {
      sample: { ok: false, latencyMs: null, at },
      errorNote: isAbort && elapsed >= timeoutMs - 150 ? '请求超时' : '无法连通',
    };
  }
}

export async function probeConnectivitySite(
  site: ConnectivitySiteConfig,
  options: ProbeSiteOptions = {},
): Promise<{ sample: ConnectivitySample; errorNote: string | null }> {
  const timeoutMs = options.timeoutMs ?? 4500;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  if (options.skipFirstHandshake && !options.signal?.aborted) {
    // 预热一次建立 TCP/TLS 连接，不计入历史与耗时
    const warm = await executeSingleProbe(site, Math.min(timeoutMs, 3000), fetchImpl, options.signal);
    if (!warm.sample.ok || options.signal?.aborted) {
      return warm;
    }
  }

  return executeSingleProbe(site, timeoutMs, fetchImpl, options.signal);
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!signal?.aborted);
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface BurstProbeOptions extends ProbeSiteOptions {
  /** 每站总目标样本数（默认 10 格满载） */
  samplesPerSite?: number;
  /** 每次采样间隔（毫秒，默认 110ms，温和不打爆对端） */
  interSampleDelayMs?: number;
  /** 已有的初始样本数（例如首屏复用 egress 已占第 1 格） */
  initialCount?: number;
  onSample?: (
    result: { sample: ConnectivitySample; errorNote: string | null },
    meta: { index: number; total: number; finished: boolean },
  ) => void;
}

/**
 * 对单个站点执行连续轻测（默认补满 10 格）：
 * - 第 1 次可展现真实 TCP/TLS 冷握手，后续复用连接体现稳态 RTT 与抖动
 * - 若首次即超时/拦截或连续 2 次失败，立刻提前收口，避免死站点长时间空等
 */
export async function probeConnectivitySiteBurst(
  site: ConnectivitySiteConfig,
  options: BurstProbeOptions = {},
): Promise<void> {
  const total = Math.max(1, Math.min(MAX_HISTORY_SAMPLES, options.samplesPerSite ?? BURST_SAMPLE_COUNT));
  const initialCount = Math.max(0, Math.min(total, options.initialCount ?? 0));
  const remaining = total - initialCount;
  if (remaining <= 0) return;

  const delayMs = options.interSampleDelayMs ?? 110;
  let consecutiveFailures = 0;

  for (let step = 0; step < remaining; step += 1) {
    if (options.signal?.aborted) return;
    if (step > 0 || initialCount > 0) {
      const ok = await sleepWithSignal(step === 0 ? Math.min(delayMs, 80) : delayMs, options.signal);
      if (!ok) return;
    }

    // 仅在全新站点的第 1 次采样前执行「去首次握手」预热
    const isFreshFirst = initialCount === 0 && step === 0;
    const result = await probeConnectivitySite(site, {
      timeoutMs: options.timeoutMs ?? 4500,
      skipFirstHandshake: isFreshFirst ? Boolean(options.skipFirstHandshake) : false,
      fetchImpl: options.fetchImpl,
      signal: options.signal,
    });
    if (options.signal?.aborted) return;

    if (!result.sample.ok) {
      consecutiveFailures += 1;
    } else {
      consecutiveFailures = 0;
    }

    const doneCount = initialCount + step + 1;
    const shouldStopEarly =
      (!result.sample.ok && isFreshFirst) || consecutiveFailures >= 2;
    const finished = shouldStopEarly || doneCount >= total;

    options.onSample?.(result, { index: doneCount, total, finished });
    if (finished) return;
  }
}

/**
 * 并发池批量连续轻测多个站点，每次采样到达立即回调，支持实时滚动刷新 10 格波动条
 */
export async function runConnectivityBurstBatch(
  sites: readonly ConnectivitySiteConfig[],
  options: Omit<BurstProbeOptions, 'initialCount' | 'onSample'> & {
    concurrency?: number;
    getInitialCount?: (site: ConnectivitySiteConfig) => number;
    onSiteSample?: (
      site: ConnectivitySiteConfig,
      result: { sample: ConnectivitySample; errorNote: string | null },
      meta: { index: number; total: number; finished: boolean },
    ) => void;
    onSiteDone?: (site: ConnectivitySiteConfig) => void;
  } = {},
): Promise<void> {
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 6, sites.length || 1));
  let cursor = 0;

  const worker = async () => {
    while (cursor < sites.length) {
      if (options.signal?.aborted) return;
      const idx = cursor++;
      const site = sites[idx];
      if (!site) continue;
      const initialCount = options.getInitialCount?.(site) ?? 0;
      await probeConnectivitySiteBurst(site, {
        ...options,
        initialCount,
        onSample: (res, meta) => {
          options.onSiteSample?.(site, res, meta);
        },
      });
      if (!options.signal?.aborted) {
        options.onSiteDone?.(site);
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
}

/**
 * 并发池批量探测多个站点，每完成一个立即回调（保留单次探测工具兼容）
 */
export async function runConnectivityBatch(
  sites: readonly ConnectivitySiteConfig[],
  options: ProbeSiteOptions & {
    concurrency?: number;
    onSiteResult?: (
      site: ConnectivitySiteConfig,
      result: { sample: ConnectivitySample; errorNote: string | null },
    ) => void;
  } = {},
): Promise<void> {
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 6, sites.length || 1));
  let cursor = 0;

  const worker = async () => {
    while (cursor < sites.length) {
      if (options.signal?.aborted) return;
      const idx = cursor++;
      const site = sites[idx];
      if (!site) continue;
      const result = await probeConnectivitySite(site, options);
      if (options.signal?.aborted) return;
      options.onSiteResult?.(site, result);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
}

/* ============================================================================
 * 视觉辅助纯函数（统一色阶阈值、点阵高度、顶部汇总）
 * ========================================================================== */

export type LatencyTier = 'fast' | 'good' | 'slow' | 'bad' | 'empty';

/** 与卡片状态严格共享 SLOW_LATENCY_THRESHOLD_MS（800ms），彻底避免上下颜色打架 */
export function classifySampleTier(sample: ConnectivitySample | null): LatencyTier {
  if (!sample) return 'empty';
  if (!sample.ok || sample.latencyMs === null) return 'bad';
  if (sample.latencyMs < FAST_LATENCY_THRESHOLD_MS) return 'fast';
  if (sample.latencyMs < SLOW_LATENCY_THRESHOLD_MS) return 'good';
  return 'slow';
}

/** 将延迟映射为 10 格仪器的柱高百分比（24% – 100%） */
export function computeSparkBarPercent(sample: ConnectivitySample | null): number {
  if (!sample) return 0;
  if (!sample.ok || sample.latencyMs === null) return 100;
  const clamped = Math.max(15, Math.min(1200, sample.latencyMs));
  // 对数压缩，让 20ms vs 160ms vs 800ms 都有清晰视觉落差
  const norm = Math.log10(clamped / 10) / Math.log10(120);
  return Math.round(Math.max(24, Math.min(100, 22 + norm * 78)));
}

export interface ConnectivitySummary {
  total: number;
  tested: number;
  reachable: number;
  failed: number;
  medianMs: number | null;
}

export function summarizeConnectivity(
  sites: readonly ConnectivitySiteConfig[],
  states: Readonly<Record<string, ConnectivitySiteState>>,
): ConnectivitySummary {
  let tested = 0;
  let reachable = 0;
  let failed = 0;
  const latencies: number[] = [];

  for (const site of sites) {
    const st = states[site.id];
    if (!st || st.status === 'idle' || st.status === 'testing') continue;
    tested += 1;
    if (st.status === 'ok' || st.status === 'slow') {
      reachable += 1;
      if (typeof st.latencyMs === 'number' && st.latencyMs >= 0) {
        latencies.push(st.latencyMs);
      }
    } else if (st.status === 'error') {
      failed += 1;
    }
  }

  let medianMs: number | null = null;
  if (latencies.length > 0) {
    latencies.sort((a, b) => a - b);
    const mid = Math.floor(latencies.length / 2);
    medianMs =
      latencies.length % 2 === 1
        ? latencies[mid]
        : Math.round((latencies[mid - 1] + latencies[mid]) / 2);
  }

  return { total: sites.length, tested, reachable, failed, medianMs };
}
