import type { ParsedIp } from '@/lib/datasets/ip-utils';
import type { IpReport, ScoreGrade } from '@/types/ipqc';

export type CardTheme = 'auto' | 'light' | 'dark';
export type CardSize = 'standard' | 'compact';
export type CardMask = '1' | '0';

export interface CardOptions {
  theme: CardTheme;
  size: CardSize;
  mask: CardMask;
}

export const CARD_DIMENSIONS: Record<CardSize, { width: number; height: number }> = {
  standard: { width: 420, height: 120 },
  compact: { width: 320, height: 72 },
};

export const MAX_CARD_ORG_LENGTH = 28;
const FOOTER_ORG_DISPLAY_LIMIT = 18;

/**
 * 严格 XML 字符转义 + 控制字符剥离，彻底杜绝 SVG 注入。
 */
export function escapeXml(raw: string | null | undefined): string {
  if (!raw) return '';
  return String(raw)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function truncateCardText(raw: string | null | undefined, maxLen: number): string {
  if (!raw) return '';
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

/**
 * 卡片专用 IP 脱敏：
 * - IPv4 默认隐藏末两段：203.0.x.x
 * - IPv6 默认仅保留前两组：2606:4700::xxxx
 */
export function formatCardIp(parsed: ParsedIp, mask: CardMask): string {
  if (mask === '0') {
    return parsed.normalized;
  }
  if (parsed.version === 4) {
    const parts = parsed.normalized.split('.');
    if (parts.length === 4) {
      return `${parts[0]}.${parts[1]}.x.x`;
    }
  }
  if (parsed.version === 6 && parsed.ipv6Hi !== null) {
    const g0 = Number((parsed.ipv6Hi >> 48n) & 0xffffn).toString(16);
    const g1 = Number((parsed.ipv6Hi >> 32n) & 0xffffn).toString(16);
    return `${g0}:${g1}::xxxx`;
  }
  return parsed.normalized;
}

/**
 * 解析封闭白名单查询参数；明确忽略 `?ip=` 及所有未知参数。
 */
export function parseCardOptions(searchParams: URLSearchParams): CardOptions {
  const rawTheme = searchParams.get('theme');
  const rawSize = searchParams.get('size');
  const rawMask = searchParams.get('mask');

  const theme: CardTheme =
    rawTheme === 'light' || rawTheme === 'dark' || rawTheme === 'auto' ? rawTheme : 'auto';
  const size: CardSize =
    rawSize === 'compact' || rawSize === 'standard' ? rawSize : 'standard';
  const mask: CardMask = rawMask === '0' ? '0' : '1';

  return { theme, size, mask };
}

interface TierColors {
  lightText: string;
  lightBg: string;
  lightRing: string;
  darkText: string;
  darkBg: string;
  darkRing: string;
}

const TIER_COLORS: Record<ScoreGrade, TierColors> = {
  extremely_clean: {
    lightText: '#047857',
    lightBg: '#ECFDF5',
    lightRing: '#10B981',
    darkText: '#34D399',
    darkBg: 'rgba(52,211,153,0.14)',
    darkRing: '#34D399',
  },
  clean: {
    lightText: '#0F766E',
    lightBg: '#EFFBF9',
    lightRing: '#14B8A6',
    darkText: '#2DD4BF',
    darkBg: 'rgba(45,212,191,0.14)',
    darkRing: '#2DD4BF',
  },
  moderate: {
    lightText: '#0369A1',
    lightBg: '#F0F9FF',
    lightRing: '#0EA5E9',
    darkText: '#38BDF8',
    darkBg: 'rgba(56,189,248,0.15)',
    darkRing: '#38BDF8',
  },
  mild_risk: {
    lightText: '#B45309',
    lightBg: '#FFF8EB',
    lightRing: '#F59E0B',
    darkText: '#FBBF24',
    darkBg: 'rgba(251,191,36,0.14)',
    darkRing: '#FBBF24',
  },
  risky: {
    lightText: '#C2410C',
    lightBg: '#FFF4ED',
    lightRing: '#F97316',
    darkText: '#FB923C',
    darkBg: 'rgba(251,146,60,0.15)',
    darkRing: '#FB923C',
  },
  high_risk: {
    lightText: '#C81E1E',
    lightBg: '#FEF2F2',
    lightRing: '#EF4444',
    darkText: '#F87171',
    darkBg: 'rgba(248,113,113,0.15)',
    darkRing: '#F87171',
  },
  insufficient: {
    lightText: '#475569',
    lightBg: '#F1F5F9',
    lightRing: '#94A3B8',
    darkText: '#94A3B8',
    darkBg: 'rgba(148,163,184,0.14)',
    darkRing: '#94A3B8',
  },
};

function countryCodeToFlagAsciiSafe(code: string | null | undefined): string {
  if (!code || code.length !== 2) return '';
  const upper = code.toUpperCase();
  if (!/^[A-Z]{2}$/.test(upper)) return '';
  const A = 0x1f1e6;
  return String.fromCodePoint(A + (upper.charCodeAt(0) - 65), A + (upper.charCodeAt(1) - 65));
}

function buildThemeCss(theme: CardTheme, tier: TierColors): string {
  const lightVars = [
    '--bg:#FFFFFF',
    '--surface:#F6F7F9',
    '--border:#E2E6EC',
    '--divider:#EEF0F3',
    '--ink:#0B0C0E',
    '--sub:#4B5361',
    '--muted:#6B7280',
    '--chip-bg:#F3F4F6',
    '--chip-ink:#374151',
    '--track:#E5E7EB',
    '--logo-bg:#1A1916',
    '--logo-ring:#F5F2EB',
    `--tier-ink:${tier.lightText}`,
    `--tier-bg:${tier.lightBg}`,
    `--tier-ring:${tier.lightRing}`,
  ].join(';');

  const darkVars = [
    '--bg:#0F1114',
    '--surface:#161A20',
    '--border:#262B33',
    '--divider:#1F242C',
    '--ink:#EDEEF0',
    '--sub:#A3A9B3',
    '--muted:#858D9B',
    '--chip-bg:#1C2128',
    '--chip-ink:#D1D5DB',
    '--track:#232830',
    '--logo-bg:#F4F5F7',
    '--logo-ring:#0B0C0E',
    `--tier-ink:${tier.darkText}`,
    `--tier-bg:${tier.darkBg}`,
    `--tier-ring:${tier.darkRing}`,
  ].join(';');

  const fontRule =
    'text{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Segoe UI",sans-serif}' +
    '.mono{font-family:"SFMono-Regular",ui-monospace,Menlo,Consolas,monospace}';

  if (theme === 'light') {
    return `:root{${lightVars}}${fontRule}`;
  }
  if (theme === 'dark') {
    return `:root{${darkVars}}${fontRule}`;
  }
  return `:root{${lightVars}}@media(prefers-color-scheme:dark){:root{${darkVars}}}${fontRule}`;
}

function formatScoreDisplay(report: IpReport): {
  scoreText: string;
  tierLabel: string;
  grade: ScoreGrade;
  arcRatio: number;
} {
  const raw = report.score.value;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || report.score.insufficientEvidence) {
    return {
      scoreText: '—',
      tierLabel: '证据不足',
      grade: 'insufficient',
      arcRatio: 0,
    };
  }
  const clamped = Math.max(0, Math.min(100, Math.round(raw)));
  const grade: ScoreGrade = report.score.grade in TIER_COLORS ? report.score.grade : 'insufficient';
  const label = report.score.label || '已评估';
  return {
    scoreText: String(clamped),
    tierLabel: label,
    grade,
    arcRatio: clamped / 100,
  };
}

function formatRegionLabel(report: IpReport): string {
  const code = report.geo.primary.countryCode;
  const name = report.geo.primary.countryName || code || '未知地区';
  const flag = countryCodeToFlagAsciiSafe(code);
  return flag ? `${flag} ${name}` : name;
}

function formatShortIpType(report: IpReport): string {
  return report.ipTypeLabel || '未知类型';
}

function formatAsnFooter(report: IpReport): string {
  if (!report.asn.asn) {
    return 'ASN 未知';
  }
  const safeOrg = truncateCardText(report.asn.org, MAX_CARD_ORG_LENGTH);
  const org = truncateCardText(safeOrg, FOOTER_ORG_DISPLAY_LIMIT);
  return org ? `AS${report.asn.asn} · ${org}` : `AS${report.asn.asn}`;
}

/**
 * 渲染访客动态状态 SVG 卡片（标准 420×120 / 紧凑 320×72）。
 */
export function renderVisitorCardSvg(
  report: IpReport,
  parsed: ParsedIp,
  options: CardOptions,
): string {
  const { theme, size, mask } = options;
  const scoreInfo = formatScoreDisplay(report);
  const tierColors = TIER_COLORS[scoreInfo.grade];
  const css = buildThemeCss(theme, tierColors);

  const displayIp = escapeXml(truncateCardText(formatCardIp(parsed, mask), 26));
  const region = escapeXml(truncateCardText(formatRegionLabel(report), 14));
  const shortIpType = formatShortIpType(report);
  const typeLabel = escapeXml(truncateCardText(shortIpType, 16));
  const nativeLabel = escapeXml(report.nativeCheck.label || '无法判定');
  const asnFooter = escapeXml(formatAsnFooter(report));
  const scoreText = escapeXml(scoreInfo.scoreText);
  const tierLabel = escapeXml(scoreInfo.tierLabel);
  const ariaLabel = escapeXml(
    `IPQC 访客 IP 卡片：${formatCardIp(parsed, mask)}，${shortIpType}，${scoreInfo.scoreText} ${scoreInfo.tierLabel}`,
  );

  if (size === 'compact') {
    const r = 18;
    const c = Number((2 * Math.PI * r).toFixed(2));
    const dash = Number((c * scoreInfo.arcRatio).toFixed(2));
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="72" viewBox="0 0 320 72" role="img" aria-label="${ariaLabel}">` +
      `<style>${css}</style>` +
      `<defs><clipPath id="c-left"><rect x="12" y="8" width="214" height="58"/></clipPath></defs>` +
      `<rect x="0.75" y="0.75" width="318.5" height="70.5" rx="12" fill="var(--bg)" stroke="var(--border)" stroke-width="1.5"/>` +
      `<g clip-path="url(#c-left)">` +
      `<g transform="translate(12,12)">` +
      `<rect width="18" height="18" rx="4.5" fill="var(--logo-bg)"/>` +
      `<circle cx="7.9" cy="7.9" r="3.9" fill="none" stroke="var(--logo-ring)" stroke-width="1.9"/>` +
      `<line x1="5.3" y1="5.3" x2="13.8" y2="13.8" stroke="#EF4444" stroke-width="2" stroke-linecap="round"/>` +
      `<text x="24" y="13.5" font-size="11.5" font-weight="700" fill="var(--ink)" class="mono">ipqc.cc</text>` +
      `<text x="76" y="13" font-size="10" font-weight="600" fill="var(--muted)">· ${typeLabel}</text>` +
      `</g>` +
      `<text x="12" y="47" font-size="13.5" font-weight="700" fill="var(--ink)" class="mono">${displayIp}</text>` +
      `<text x="12" y="62" font-size="10.5" font-weight="500" fill="var(--sub)">${region} · ${nativeLabel}</text>` +
      `</g>` +
      `<line x1="232" y1="12" x2="232" y2="60" stroke="var(--divider)" stroke-width="1"/>` +
      `<g transform="translate(276,30)">` +
      `<circle cx="0" cy="0" r="${r}" fill="none" stroke="var(--track)" stroke-width="3.5"/>` +
      (scoreInfo.arcRatio > 0
        ? `<circle cx="0" cy="0" r="${r}" fill="none" stroke="var(--tier-ring)" stroke-width="3.5" stroke-linecap="round" stroke-dasharray="${dash} ${c}" transform="rotate(-90)"/>`
        : '') +
      `<text x="0" y="4.5" text-anchor="middle" font-size="13" font-weight="700" fill="var(--ink)" class="mono">${scoreText}</text>` +
      `</g>` +
      `<text x="276" y="61" text-anchor="middle" font-size="10" font-weight="700" fill="var(--tier-ink)">${tierLabel}</text>` +
      `</svg>`
    );
  }

  // standard 420x120
  const r = 24;
  const c = Number((2 * Math.PI * r).toFixed(2));
  const dash = Number((c * scoreInfo.arcRatio).toFixed(2));

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="120" viewBox="0 0 420 120" role="img" aria-label="${ariaLabel}">` +
    `<style>${css}</style>` +
    `<defs>` +
    `<clipPath id="s-main"><rect x="16" y="38" width="302" height="50"/></clipPath>` +
    `<clipPath id="s-asn"><rect x="16" y="94" width="206" height="20"/></clipPath>` +
    `</defs>` +
    `<rect x="0.75" y="0.75" width="418.5" height="118.5" rx="14" fill="var(--bg)" stroke="var(--border)" stroke-width="1.5"/>` +
    // Top-left brand + neutral pill
    `<g transform="translate(16,14)">` +
    `<rect width="20" height="20" rx="5" fill="var(--logo-bg)"/>` +
    `<circle cx="8.8" cy="8.8" r="4.4" fill="none" stroke="var(--logo-ring)" stroke-width="2.1"/>` +
    `<line x1="5.8" y1="5.8" x2="15.3" y2="15.3" stroke="#EF4444" stroke-width="2.2" stroke-linecap="round"/>` +
    `<text x="26" y="14.5" font-size="13" font-weight="700" fill="var(--ink)" class="mono">ipqc.cc</text>` +
    `<rect x="86" y="2" width="96" height="17" rx="8.5" fill="var(--chip-bg)"/>` +
    `<text x="134" y="13.5" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--chip-ink)">算法公开 · 无广告</text>` +
    `</g>` +
    // Core IP + region + type/native line
    `<g clip-path="url(#s-main)">` +
    `<text x="16" y="59" font-size="17" font-weight="700" fill="var(--ink)" class="mono">${displayIp}</text>` +
    `<text x="16" y="79" font-size="11.5" font-weight="600" fill="var(--sub)">${region} · ${typeLabel} · ${nativeLabel}</text>` +
    `</g>` +
    // Bottom divider + ASN + CTA
    `<line x1="16" y1="92" x2="314" y2="92" stroke="var(--divider)" stroke-width="1"/>` +
    `<g clip-path="url(#s-asn)">` +
    `<text x="16" y="108" font-size="10.5" font-weight="500" fill="var(--muted)" class="mono">${asnFooter}</text>` +
    `</g>` +
    `<text x="312" y="108" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--tier-ink)">点击完整核查 →</text>` +
    // Right score badge column
    `<line x1="326" y1="16" x2="326" y2="104" stroke="var(--divider)" stroke-width="1"/>` +
    `<g transform="translate(373,48)">` +
    `<circle cx="0" cy="0" r="${r}" fill="none" stroke="var(--track)" stroke-width="4.5"/>` +
    (scoreInfo.arcRatio > 0
      ? `<circle cx="0" cy="0" r="${r}" fill="none" stroke="var(--tier-ring)" stroke-width="4.5" stroke-linecap="round" stroke-dasharray="${dash} ${c}" transform="rotate(-90)"/>`
      : '') +
    `<text x="0" y="6" text-anchor="middle" font-size="17" font-weight="700" fill="var(--ink)" class="mono">${scoreText}</text>` +
    `</g>` +
    `<rect x="339" y="82" width="68" height="21" rx="10.5" fill="var(--tier-bg)"/>` +
    `<text x="373" y="96" text-anchor="middle" font-size="11" font-weight="700" fill="var(--tier-ink)">${tierLabel}</text>` +
    `</svg>`
  );
}

/**
 * 本地/内网/保留地址兜底卡片（不报错、不裂图）。
 */
export function renderPrivateIpCardSvg(options: CardOptions): string {
  const { theme, size } = options;
  const css = buildThemeCss(theme, TIER_COLORS.insufficient);

  if (size === 'compact') {
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="72" viewBox="0 0 320 72" role="img" aria-label="IPQC 本地/内网地址提示卡片">` +
      `<style>${css}</style>` +
      `<rect x="0.75" y="0.75" width="318.5" height="70.5" rx="12" fill="var(--bg)" stroke="var(--border)" stroke-width="1.5"/>` +
      `<g transform="translate(12,12)">` +
      `<rect width="18" height="18" rx="4.5" fill="var(--logo-bg)"/>` +
      `<circle cx="7.9" cy="7.9" r="3.9" fill="none" stroke="var(--logo-ring)" stroke-width="1.9"/>` +
      `<line x1="5.3" y1="5.3" x2="13.8" y2="13.8" stroke="#EF4444" stroke-width="2" stroke-linecap="round"/>` +
      `<text x="24" y="13.5" font-size="11.5" font-weight="700" fill="var(--ink)" class="mono">ipqc.cc</text>` +
      `</g>` +
      `<text x="12" y="46" font-size="13" font-weight="700" fill="var(--ink)">本地/内网地址</text>` +
      `<text x="12" y="61" font-size="10.5" font-weight="500" fill="var(--sub)">点击访问 ipqc.cc 查看公网报告 →</text>` +
      `<rect x="244" y="25" width="64" height="22" rx="11" fill="var(--tier-bg)"/>` +
      `<text x="276" y="39.5" text-anchor="middle" font-size="10.5" font-weight="700" fill="var(--tier-ink)">— 内网</text>` +
      `</svg>`
    );
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="120" viewBox="0 0 420 120" role="img" aria-label="IPQC 本地/内网地址提示卡片">` +
    `<style>${css}</style>` +
    `<rect x="0.75" y="0.75" width="418.5" height="118.5" rx="14" fill="var(--bg)" stroke="var(--border)" stroke-width="1.5"/>` +
    `<g transform="translate(16,14)">` +
    `<rect width="20" height="20" rx="5" fill="var(--logo-bg)"/>` +
    `<circle cx="8.8" cy="8.8" r="4.4" fill="none" stroke="var(--logo-ring)" stroke-width="2.1"/>` +
    `<line x1="5.8" y1="5.8" x2="15.3" y2="15.3" stroke="#EF4444" stroke-width="2.2" stroke-linecap="round"/>` +
    `<text x="26" y="14.5" font-size="13" font-weight="700" fill="var(--ink)" class="mono">ipqc.cc</text>` +
    `<rect x="86" y="2" width="96" height="17" rx="8.5" fill="var(--chip-bg)"/>` +
    `<text x="134" y="13.5" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--chip-ink)">算法公开 · 无广告</text>` +
    `</g>` +
    `<text x="16" y="60" font-size="16" font-weight="700" fill="var(--ink)">本地/内网地址</text>` +
    `<text x="16" y="80" font-size="11.5" font-weight="500" fill="var(--sub)">当前请求来自局域网或回环地址，暂不评估公网信誉</text>` +
    `<line x1="16" y1="93" x2="404" y2="93" stroke="var(--divider)" stroke-width="1"/>` +
    `<text x="16" y="109" font-size="10.5" font-weight="600" fill="var(--tier-ink)">点击访问 ipqc.cc 查看公网报告 →</text>` +
    `<rect x="334" y="42" width="70" height="24" rx="12" fill="var(--tier-bg)"/>` +
    `<text x="369" y="58" text-anchor="middle" font-size="11" font-weight="700" fill="var(--tier-ink)">— 内网地址</text>` +
    `</svg>`
  );
}

// ============================================================================
// 预构建静态降级占位 SVG 内存常量（<1KB，零磁盘 I/O，零动态拼接，永不裂图）
// ============================================================================

function buildStaticFallbackSvg(size: CardSize, theme: CardTheme): string {
  const { width, height } = CARD_DIMENSIONS[size];
  const rx = size === 'compact' ? 12 : 14;
  const style =
    theme === 'light'
      ? ':root{--b:#FFF;--bd:#E2E6EC;--i:#0B0C0E;--s:#4B5361;--a:#0F766E}text{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}'
      : theme === 'dark'
        ? ':root{--b:#0F1114;--bd:#262B33;--i:#EDEEF0;--s:#A3A9B3;--a:#2DD4BF}text{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}'
        : ':root{--b:#FFF;--bd:#E2E6EC;--i:#0B0C0E;--s:#4B5361;--a:#0F766E}@media(prefers-color-scheme:dark){:root{--b:#0F1114;--bd:#262B33;--i:#EDEEF0;--s:#A3A9B3;--a:#2DD4BF}}text{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}';

  if (size === 'compact') {
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="ipqc.cc 中文 IP 纯净度质检">` +
      `<style>${style}</style>` +
      `<rect x=".75" y=".75" width="318.5" height="70.5" rx="${rx}" fill="var(--b)" stroke="var(--bd)" stroke-width="1.5"/>` +
      `<text x="14" y="29" font-size="12.5" font-weight="700" fill="var(--i)">ipqc.cc · 中文 IP 纯净度质检</text>` +
      `<text x="14" y="46" font-size="10.5" fill="var(--s)">算法公开 · 无广告</text>` +
      `<text x="14" y="61" font-size="10.5" font-weight="600" fill="var(--a)">点击查看当前出口完整报告 →</text>` +
      `</svg>`
    );
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="ipqc.cc 中文 IP 纯净度质检">` +
    `<style>${style}</style>` +
    `<rect x=".75" y=".75" width="418.5" height="118.5" rx="${rx}" fill="var(--b)" stroke="var(--bd)" stroke-width="1.5"/>` +
    `<text x="20" y="42" font-size="15" font-weight="700" fill="var(--i)">ipqc.cc · 中文 IP 纯净度质检</text>` +
    `<text x="20" y="68" font-size="12.5" fill="var(--s)">算法公开 · 无广告 · 零存储不留记录</text>` +
    `<text x="20" y="96" font-size="12.5" font-weight="600" fill="var(--a)">点击查看当前出口完整报告 →</text>` +
    `</svg>`
  );
}

const FALLBACK_SVG_TABLE: Record<CardSize, Record<CardTheme, string>> = {
  standard: {
    auto: buildStaticFallbackSvg('standard', 'auto'),
    light: buildStaticFallbackSvg('standard', 'light'),
    dark: buildStaticFallbackSvg('standard', 'dark'),
  },
  compact: {
    auto: buildStaticFallbackSvg('compact', 'auto'),
    light: buildStaticFallbackSvg('compact', 'light'),
    dark: buildStaticFallbackSvg('compact', 'dark'),
  },
};

export function getFallbackCardSvg(size: CardSize, theme: CardTheme): string {
  return FALLBACK_SVG_TABLE[size][theme];
}
