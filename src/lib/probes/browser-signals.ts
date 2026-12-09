/**
 * 浏览器真实性与硬件/平台一致性信号采集器
 *
 * 设计原则：
 * - 纯零依赖浏览器端采集，SSR（typeof window === 'undefined'）、jsdom 与高隐私加固浏览器均安全降级；
 * - 所有异步权限/UA-CH 探测均设 300ms 超时与 try/catch，绝不阻塞主检测流；
 * - 正确放行正常组合（如 Apple Silicon 的 MacIntel + macOS UA、Windows 64 位的 Win32 + Windows UA、Android 的 Linux armv8l）。
 */

export interface BrowserAuthenticitySignals {
  geolocationPermission: 'denied' | 'prompt' | 'granted' | 'unsupported';
  webdriver: boolean;
  headlessHints: string[];
  platformConsistency: 'consistent' | 'mismatch' | 'unknown';
  platformMismatchDetail: string | null;
  osLabel: string;
  browserLabel: string;
  cookieEnabled: boolean;
  hardwareConcurrency: number | null;
  deviceMemory: number | null;
  webglRenderer: string | null;
  canvasHash: string | null;
  webglHash: string | null;
}

type OsCategory = 'windows' | 'macos' | 'ios' | 'android' | 'cros' | 'linux' | 'unknown';

interface NavigatorUserAgentDataLike {
  platform?: string;
  getHighEntropyValues?: (hints: string[]) => Promise<{ platform?: string }>;
}

interface ExtendedNavigator extends Navigator {
  deviceMemory?: number;
  userAgentData?: NavigatorUserAgentDataLike;
}

const ASYNC_PROBE_TIMEOUT_MS = 300;

/**
 * 确定性 32 位 FNV-1a 哈希，输出固定 8 位小写十六进制字符串。
 */
export function fnv1aHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function classifyUaOs(userAgent: string): OsCategory {
  if (!userAgent) return 'unknown';
  if (/iPhone|iPad|iPod/i.test(userAgent)) return 'ios';
  if (/Android/i.test(userAgent)) return 'android';
  if (/CrOS/i.test(userAgent)) return 'cros';
  if (/Windows/i.test(userAgent)) return 'windows';
  if (/Macintosh|Mac OS X/i.test(userAgent)) return 'macos';
  if (/Linux|X11|FreeBSD|OpenBSD/i.test(userAgent)) return 'linux';
  return 'unknown';
}

function classifyNavPlatform(navPlatform: string): OsCategory {
  const trimmed = navPlatform.trim();
  if (!trimmed) return 'unknown';
  if (/^(iPhone|iPad|iPod)/i.test(trimmed)) return 'ios';
  if (/^win/i.test(trimmed)) return 'windows';
  if (/^(mac|darwin)/i.test(trimmed)) return 'macos';
  if (/^android/i.test(trimmed)) return 'android';
  if (/^(cros|chrome\s*os)/i.test(trimmed)) return 'cros';
  if (/^(linux|x11|freebsd|openbsd|sunos)/i.test(trimmed)) return 'linux';
  return 'unknown';
}

function classifyUaDataPlatform(uaDataPlatform: string | null | undefined): OsCategory {
  if (!uaDataPlatform || typeof uaDataPlatform !== 'string') return 'unknown';
  const trimmed = uaDataPlatform.trim();
  if (!trimmed) return 'unknown';
  if (/^(ios|iphone|ipad|ipod)/i.test(trimmed)) return 'ios';
  if (/^win/i.test(trimmed)) return 'windows';
  if (/^mac/i.test(trimmed)) return 'macos';
  if (/^android/i.test(trimmed)) return 'android';
  if (/^(chrome\s*os|chromium\s*os|cros)/i.test(trimmed)) return 'cros';
  if (/^linux/i.test(trimmed)) return 'linux';
  return 'unknown';
}

function osCategoryToDisplayName(category: OsCategory): string {
  switch (category) {
    case 'windows':
      return 'Windows';
    case 'macos':
      return 'macOS';
    case 'ios':
      return 'iOS';
    case 'android':
      return 'Android';
    case 'cros':
      return 'ChromeOS';
    case 'linux':
      return 'Linux';
    default:
      return 'Unknown';
  }
}

function isNavPlatformCompatible(uaOs: OsCategory, navOs: OsCategory): boolean {
  if (uaOs === navOs) return true;
  // Android 与 ChromeOS 浏览器在 navigator.platform 上通常报告 Linux armv8l / Linux x86_64
  if ((uaOs === 'android' || uaOs === 'cros') && navOs === 'linux') return true;
  return false;
}

function isUaDataPlatformCompatible(uaOs: OsCategory, uaDataOs: OsCategory): boolean {
  return uaOs === uaDataOs;
}

/**
 * 交叉校验 User-Agent、navigator.platform 与 userAgentData.platform 的操作系统一致性。
 *
 * 正确兼容常见合法组合：
 * - Apple Silicon / Intel macOS：`MacIntel` + `Macintosh; Intel Mac OS X`
 * - 64 位 Windows：`Win32` + `Windows NT 10.0; Win64; x64`
 * - Android：`Linux armv8l` / `Linux aarch64` + `Android`
 */
export function detectPlatformConsistency(
  userAgent: string,
  navPlatform: string,
  uaDataPlatform?: string | null,
): { status: 'consistent' | 'mismatch' | 'unknown'; detail: string | null } {
  const uaOs = classifyUaOs(userAgent || '');
  const navOs = classifyNavPlatform(navPlatform || '');
  const uaDataOs = classifyUaDataPlatform(uaDataPlatform);

  if (uaOs === 'unknown' || (navOs === 'unknown' && uaDataOs === 'unknown')) {
    return { status: 'unknown', detail: null };
  }

  const mismatches: string[] = [];

  if (navOs !== 'unknown' && !isNavPlatformCompatible(uaOs, navOs)) {
    mismatches.push(
      `User-Agent 声明为 ${osCategoryToDisplayName(uaOs)}，但 navigator.platform 为 ${navPlatform.trim()}`,
    );
  }

  if (uaDataOs !== 'unknown' && !isUaDataPlatformCompatible(uaOs, uaDataOs)) {
    mismatches.push(
      `User-Agent 声明为 ${osCategoryToDisplayName(uaOs)}，但 userAgentData.platform 为 ${uaDataPlatform?.trim()}`,
    );
  }

  if (
    mismatches.length === 0 &&
    navOs !== 'unknown' &&
    uaDataOs !== 'unknown' &&
    !isNavPlatformCompatible(uaDataOs, navOs)
  ) {
    mismatches.push(
      `navigator.platform（${navPlatform.trim()}）与 userAgentData.platform（${uaDataPlatform?.trim()}）不一致`,
    );
  }

  if (mismatches.length > 0) {
    return {
      status: 'mismatch',
      detail: mismatches.join('；'),
    };
  }

  return { status: 'consistent', detail: null };
}

/**
 * 从 User-Agent 解析可读的操作系统与浏览器标签。
 */
export function parseOsAndBrowser(userAgent: string): {
  osLabel: string;
  browserLabel: string;
} {
  const ua = userAgent || '';
  const osLabel = osCategoryToDisplayName(classifyUaOs(ua));

  if (!ua) {
    return { osLabel, browserLabel: 'Unknown' };
  }

  const edgeMatch = ua.match(/Edg(?:e|A|iOS)?\/(\d+)/i);
  if (edgeMatch) {
    return { osLabel, browserLabel: `Edge ${edgeMatch[1]}` };
  }

  const operaMatch = ua.match(/(?:OPR|Opera)\/(\d+)/i);
  if (operaMatch) {
    return { osLabel, browserLabel: `Opera ${operaMatch[1]}` };
  }

  const firefoxMatch = ua.match(/(?:Firefox|FxiOS)\/(\d+)/i);
  if (firefoxMatch) {
    return { osLabel, browserLabel: `Firefox ${firefoxMatch[1]}` };
  }

  const headlessChromeMatch = ua.match(/HeadlessChrome\/(\d+)/i);
  if (headlessChromeMatch) {
    return { osLabel, browserLabel: `HeadlessChrome ${headlessChromeMatch[1]}` };
  }

  const chromeMatch = ua.match(/(?:Chrome|CriOS)\/(\d+)/i);
  if (chromeMatch) {
    return { osLabel, browserLabel: `Chrome ${chromeMatch[1]}` };
  }

  if (/Safari\//i.test(ua)) {
    const safariVersion = ua.match(/Version\/(\d+(?:\.\d+)?)/i);
    if (safariVersion) {
      return { osLabel, browserLabel: `Safari ${safariVersion[1]}` };
    }
    const webkitSafari = ua.match(/Safari\/(\d+)/i);
    return {
      osLabel,
      browserLabel: webkitSafari ? `Safari ${webkitSafari[1]}` : 'Safari',
    };
  }

  return { osLabel, browserLabel: 'Unknown' };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, timeoutMs);

    promise
      .then((value) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(value);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallback);
        }
      });
  });
}

async function queryGeolocationPermission(): Promise<
  BrowserAuthenticitySignals['geolocationPermission']
> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.permissions ||
    typeof navigator.permissions.query !== 'function'
  ) {
    return 'unsupported';
  }

  try {
    const result = await withTimeout(
      navigator.permissions.query({ name: 'geolocation' as PermissionName }),
      ASYNC_PROBE_TIMEOUT_MS,
      null,
    );
    const state = result?.state;
    if (state === 'denied' || state === 'prompt' || state === 'granted') {
      return state;
    }
    return 'unsupported';
  } catch {
    return 'unsupported';
  }
}

async function readUaDataPlatform(nav: ExtendedNavigator): Promise<string | null> {
  try {
    const uaData = nav.userAgentData;
    if (!uaData) return null;
    if (typeof uaData.platform === 'string' && uaData.platform.trim()) {
      return uaData.platform.trim();
    }
    if (typeof uaData.getHighEntropyValues === 'function') {
      const high = await withTimeout(
        uaData.getHighEntropyValues(['platform']),
        ASYNC_PROBE_TIMEOUT_MS,
        null,
      );
      if (high && typeof high.platform === 'string' && high.platform.trim()) {
        return high.platform.trim();
      }
    }
    return null;
  } catch {
    return null;
  }
}

function detectHeadlessHints(userAgent: string): string[] {
  const hints = new Set<string>();
  const uaPatterns: Array<[RegExp, string]> = [
    [/HeadlessChrome/i, 'HeadlessChrome'],
    [/PhantomJS/i, 'PhantomJS'],
    [/Playwright/i, 'Playwright'],
    [/Puppeteer/i, 'Puppeteer'],
    [/Selenium/i, 'Selenium'],
  ];

  for (const [pattern, label] of uaPatterns) {
    if (pattern.test(userAgent)) {
      hints.add(label);
    }
  }

  if (typeof window !== 'undefined') {
    try {
      const win = window as unknown as Record<string, unknown>;
      if ('__playwright' in win || '__pw_manual' in win) {
        hints.add('Playwright');
      }
      if ('__puppeteer_evaluation_script__' in win) {
        hints.add('Puppeteer');
      }
      if ('_phantom' in win || 'callPhantom' in win) {
        hints.add('PhantomJS');
      }
      if (
        '__selenium_unwrapped' in win ||
        '_selenium' in win ||
        'cdc_adoQpoasnfa76pfcZLmcfl_Array' in win
      ) {
        hints.add('Selenium');
      }
    } catch {
      // 忽略受限上下文异常
    }
  }

  return Array.from(hints);
}

function collectCanvasHash(): string | null {
  if (typeof document === 'undefined') return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 240;
    canvas.height = 60;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.textBaseline = 'top';
    ctx.fillStyle = '#f3f4f6';
    ctx.fillRect(0, 0, 240, 60);
    ctx.fillStyle = '#111827';
    ctx.font = '14px sans-serif';
    ctx.fillText('ipqc-canvas-fp-v1 0123456789', 8, 12);
    ctx.fillStyle = '#2563eb';
    ctx.beginPath();
    ctx.arc(200, 30, 14, 0, Math.PI * 2);
    ctx.fill();

    if (typeof canvas.toDataURL !== 'function') return null;
    const dataUrl = canvas.toDataURL();
    if (!dataUrl || typeof dataUrl !== 'string' || dataUrl.length < 32) {
      return null;
    }
    return fnv1aHash(dataUrl);
  } catch {
    return null;
  }
}

function collectWebglInfo(): { webglRenderer: string | null; webglHash: string | null } {
  if (typeof document === 'undefined') {
    return { webglRenderer: null, webglHash: null };
  }
  try {
    const canvas = document.createElement('canvas');
    const gl = (canvas.getContext('webgl') ||
      canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    if (!gl || typeof gl.getParameter !== 'function') {
      return { webglRenderer: null, webglHash: null };
    }

    let renderer: string | null = null;
    let vendor: string | null = null;

    try {
      const debugExt = gl.getExtension('WEBGL_debug_renderer_info');
      if (debugExt) {
        const unmaskedRenderer = gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL);
        const unmaskedVendor = gl.getParameter(debugExt.UNMASKED_VENDOR_WEBGL);
        if (typeof unmaskedRenderer === 'string' && unmaskedRenderer.trim()) {
          renderer = unmaskedRenderer.trim();
        }
        if (typeof unmaskedVendor === 'string' && unmaskedVendor.trim()) {
          vendor = unmaskedVendor.trim();
        }
      }
    } catch {
      // 隐私浏览器可能拦截 WEBGL_debug_renderer_info，回退到标准 RENDERER
    }

    if (!renderer) {
      const fallbackRenderer = gl.getParameter(gl.RENDERER);
      if (typeof fallbackRenderer === 'string' && fallbackRenderer.trim()) {
        renderer = fallbackRenderer.trim();
      }
    }
    if (!vendor) {
      const fallbackVendor = gl.getParameter(gl.VENDOR);
      if (typeof fallbackVendor === 'string' && fallbackVendor.trim()) {
        vendor = fallbackVendor.trim();
      }
    }

    const version = gl.getParameter(gl.VERSION);
    const shadingVersion = gl.getParameter(gl.SHADING_LANGUAGE_VERSION);
    const parts = [
      vendor,
      renderer,
      typeof version === 'string' ? version.trim() : null,
      typeof shadingVersion === 'string' ? shadingVersion.trim() : null,
    ].filter((item): item is string => Boolean(item));

    return {
      webglRenderer: renderer,
      webglHash: parts.length > 0 ? fnv1aHash(parts.join('|')) : null,
    };
  } catch {
    return { webglRenderer: null, webglHash: null };
  }
}

/**
 * 采集浏览器真实性与软硬件一致性信号。
 * SSR / Node 环境下返回安全默认值，绝不抛错。
 */
export async function collectBrowserAuthenticitySignals(): Promise<BrowserAuthenticitySignals> {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      geolocationPermission: 'unsupported',
      webdriver: false,
      headlessHints: [],
      platformConsistency: 'unknown',
      platformMismatchDetail: null,
      osLabel: 'Unknown',
      browserLabel: 'Unknown',
      cookieEnabled: false,
      hardwareConcurrency: null,
      deviceMemory: null,
      webglRenderer: null,
      canvasHash: null,
      webglHash: null,
    };
  }

  const nav = navigator as ExtendedNavigator;
  const userAgent = typeof nav.userAgent === 'string' ? nav.userAgent : '';
  const navPlatform = typeof nav.platform === 'string' ? nav.platform : '';

  const [geolocationPermission, uaDataPlatform] = await Promise.all([
    queryGeolocationPermission(),
    readUaDataPlatform(nav),
  ]);

  const webdriver = nav.webdriver === true;
  const headlessHints = detectHeadlessHints(userAgent);
  const consistency = detectPlatformConsistency(userAgent, navPlatform, uaDataPlatform);
  const { osLabel, browserLabel } = parseOsAndBrowser(userAgent);

  let cookieEnabled = false;
  try {
    cookieEnabled = Boolean(nav.cookieEnabled);
  } catch {
    cookieEnabled = false;
  }

  const hardwareConcurrency =
    typeof nav.hardwareConcurrency === 'number' &&
    Number.isFinite(nav.hardwareConcurrency) &&
    nav.hardwareConcurrency > 0
      ? nav.hardwareConcurrency
      : null;

  const deviceMemory =
    typeof nav.deviceMemory === 'number' &&
    Number.isFinite(nav.deviceMemory) &&
    nav.deviceMemory > 0
      ? nav.deviceMemory
      : null;

  const canvasHash = collectCanvasHash();
  const { webglRenderer, webglHash } = collectWebglInfo();

  return {
    geolocationPermission,
    webdriver,
    headlessHints,
    platformConsistency: consistency.status,
    platformMismatchDetail: consistency.detail,
    osLabel,
    browserLabel,
    cookieEnabled,
    hardwareConcurrency,
    deviceMemory,
    webglRenderer,
    canvasHash,
    webglHash,
  };
}
