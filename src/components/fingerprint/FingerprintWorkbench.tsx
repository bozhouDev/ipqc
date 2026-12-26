'use client';

import { RefreshCw } from 'lucide-react';
import Link from 'next/link';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { useHistoryRound } from '@/components/layout/HistoryReviewProvider';
import { useUi } from '@/components/layout/ToastProvider';
import { ActionGuideTrigger } from '@/components/ui/ActionGuideCard';
import { trackEvent } from '@/lib/analytics/client';
import {
  buildClockContradictionActionGuide,
  buildDnsActionGuide,
  buildPlatformMismatchActionGuide,
  buildWebdriverActionGuide,
  buildWebRtcActionGuide,
} from '@/lib/probes/action-guides';
import {
  buildFingerprintDossier,
  clearStorageTraces,
  collectLocalFingerprintSnapshot,
  inspectStorageTraces,
  type DossierControllabilityItem,
  type DossierEvidenceItem,
  type FingerprintDossier,
  type LocalFingerprintSnapshot,
} from '@/lib/probes/fingerprint-profile';
import type { ActionGuide, DnsLeakReport, ProbeStatus } from '@/types/ipqc';
import {
  subscribeLiveTelemetry,
  type LiveTelemetrySnapshot,
} from '@/lib/probes/live-telemetry';
import { useIpqcScan } from '@/lib/probes/use-ipqc-scan';
import {
  getDirectBlacklistHitCount,
  isExternalAbuseOnly,
} from '@/lib/purity/blacklist-fact';
import { tierIndexOfGrade } from '@/lib/purity/gauge';
import s from './fingerprint.module.css';
import {
  buildRedactedMarkdown,
  buildRedactedPosterData,
  buildVsPayload,
  countReadableSignals,
  decodeVsHash,
  encodeVsHash,
  renderPosterToCanvas,
  type VsComparePayload,
} from './poster-renderer';

type AnchorKind = 'fact' | 'warn' | 'bad' | 'ok' | 'tier';

interface InlineSegment {
  text: string;
  proofId?: string;
  kind?: AnchorKind;
  keep?: boolean;
  code?: boolean;
  num?: boolean;
}

interface ChapterBlock {
  index: string;
  title: string;
  indexTone?: 'warn' | 'bad';
  segments: InlineSegment[];
  showClockTray?: boolean;
}

interface RailCheckRow {
  id: string;
  proofId: string;
  label: string;
  note: string;
  tone: 'ok' | 'warn' | 'bad' | 'neu';
  isAlert: boolean;
}

const TICK_HEIGHTS = [
  7, 11, 6, 9, 13, 7, 8, 12, 6, 9, 13, 8, 10, 6, 12, 8, 7, 11, 8, 13, 8, 10, 7, 12, 9, 6, 11, 8,
  13, 7, 9, 8, 14, 14, 9, 7, 12, 8, 11, 8, 9, 12,
] as const;

const TIER_STYLES_LIGHT: ReadonlyArray<{ ink: string; bg: string }> = [
  { ink: '#B83232', bg: 'rgba(184, 50, 50, 0.085)' },
  { ink: '#B04A1A', bg: 'rgba(176, 74, 26, 0.085)' },
  { ink: '#9A5218', bg: 'rgba(154, 82, 24, 0.085)' },
  { ink: '#1F5F7A', bg: 'rgba(31, 95, 122, 0.085)' },
  { ink: '#18646B', bg: 'rgba(24, 100, 107, 0.085)' },
  { ink: '#1B6B50', bg: 'rgba(27, 107, 80, 0.085)' },
];

const TIER_STYLES_DARK: ReadonlyArray<{ ink: string; bg: string }> = [
  { ink: '#E87979', bg: 'rgba(232, 121, 121, 0.13)' },
  { ink: '#E39562', bg: 'rgba(227, 149, 98, 0.13)' },
  { ink: '#DEA05A', bg: 'rgba(222, 160, 90, 0.13)' },
  { ink: '#76B6D1', bg: 'rgba(118, 182, 209, 0.13)' },
  { ink: '#68B0B5', bg: 'rgba(104, 176, 181, 0.13)' },
  { ink: '#5EB58F', bg: 'rgba(94, 181, 143, 0.13)' },
];

function readDocTheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme === 'dark' ||
    document.documentElement.classList.contains('dark')
    ? 'dark'
    : 'light';
}

const BUILTIN_MONO_FONTS = new Set(['Menlo', 'Monaco', 'Consolas', 'Courier New', 'SF Mono']);

function extractThirdPartyDevFonts(local: LocalFingerprintSnapshot): string[] {
  return local.fonts.developerFonts.filter((f) => !BUILTIN_MONO_FONTS.has(f));
}

function formatPeriodPrefix(periodLabel: string): string {
  return periodLabel.replace(/\s*\d+\s*时$/, '').trim();
}

function formatPrimaryLangZh(local: LocalFingerprintSnapshot): string {
  const first = (local.locale.languages[0] || local.locale.intlLocale || '').toLowerCase();
  if (!first) return '未读取语言';
  if (first.startsWith('zh-cn') || first === 'zh-hans' || first === 'zh') return '简体中文';
  if (first.startsWith('zh-tw') || first.startsWith('zh-hk') || first.startsWith('zh-hant')) {
    return '繁体中文';
  }
  if (first.startsWith('en')) return `英文（${local.locale.languages[0]}）`;
  if (first.startsWith('ja')) return '日语';
  if (first.startsWith('ko')) return '韩语';
  return local.locale.languages[0] || local.locale.intlLocale || '未读取';
}

export function buildFourChapters(
  dossier: FingerprintDossier,
  local: LocalFingerprintSnapshot | null,
  scan: ReturnType<typeof useIpqcScan>['state'],
): ChapterBlock[] {
  if (!local) {
    return [
      {
        index: '01',
        title: '此刻的你与设备',
        segments: [{ text: '正在纯本地读取设备形态、物理屏幕规格与系统偏好，不向服务器上传任何指纹…' }],
      },
      {
        index: '02',
        title: '浏览器里的习惯与印记',
        segments: [{ text: '正在本地比对常见字体、渲染一致性与估算信息熵…' }],
      },
      {
        index: '03',
        title: '网站眼中的位置与时差',
        segments: [{ text: '正在将你的浏览器时区与公网出口当地时间做同一时刻对照…' }],
      },
      {
        index: '04',
        title: '风控眼里的出口底细',
        segments: [{ text: '正在汇总 15+ 公开数据源的 IP 纯净度、黑名单与 WebRTC / DNS 核验结果…' }],
      },
    ];
  }

  // ---- 01 此刻的你与设备 ----
  const c1: InlineSegment[] = [];
  const isHandheld =
    local.deviceModel.category === 'mobile' || local.deviceModel.category === 'tablet';

  if (local.locale.localTimeShort && local.locale.localTimeShort !== '—') {
    const periodPrefix = formatPeriodPrefix(local.locale.localPeriodLabel);
    c1.push(
      { text: periodPrefix ? `${periodPrefix} ` : '' },
      { text: local.locale.localTimeShort, num: true },
      { text: '，你打开了这页。' },
    );
  }
  c1.push(
    { text: isHandheld ? '你手里大概率是一台 ' : '你面前大概率是一台 ' },
    { text: local.deviceModel.label, proofId: 'os', kind: 'fact', code: /[A-Za-z0-9]/.test(local.deviceModel.label) },
  );

  if (local.refreshRateHz) {
    c1.push({ text: '，屏幕约 ' }, { text: `${local.refreshRateHz} Hz`, num: true });
  }
  if (local.screen.isExtended === true) {
    const extLabel = local.screen.panelLabel ? `${local.screen.panelLabel} · 多屏` : '多块显示器';
    c1.push({ text: '，还连着 ' }, { text: extLabel, proofId: 'screen', kind: 'fact', keep: true });
  } else if (local.screen.panelLabel) {
    c1.push(
      { text: '，面板规格接近 ' },
      { text: local.screen.panelLabel, proofId: 'screen', kind: 'fact', keep: true },
    );
  } else if (local.screen.physicalWidth > 0 && local.screen.physicalHeight > 0) {
    c1.push(
      { text: '，物理分辨率约 ' },
      {
        text: `${local.screen.physicalWidth}×${local.screen.physicalHeight}`,
        proofId: 'screen',
        kind: 'fact',
        keep: true,
        code: true,
      },
    );
  }

  if (local.gpu.isVirtualOrSoftware) {
    c1.push(
      { text: '，图形层显示为 ' },
      { text: local.gpu.usageLabel, proofId: 'gpu', kind: 'warn', keep: true },
    );
  }

  if (local.battery.status === 'supported') {
    c1.push(
      { text: '——电脑此刻 ' },
      { text: local.battery.summary, proofId: 'battery', kind: 'fact', keep: true },
    );
  } else {
    c1.push(
      { text: '——' },
      { text: '电池接口已被浏览器屏蔽', proofId: 'battery', kind: 'ok', keep: true },
    );
  }

  if (local.display.colorScheme === 'dark' || local.display.colorScheme === 'light') {
    c1.push(
      { text: '，界面开着 ' },
      {
        text: local.display.colorScheme === 'dark' ? '深色模式' : '浅色模式',
        proofId: 'scheme',
        kind: 'fact',
        keep: true,
      },
    );
  }
  c1.push({ text: '。' });

  // ---- 02 浏览器里的习惯与印记 ----
  const c2: InlineSegment[] = [];
  const devFonts = extractThirdPartyDevFonts(local);
  const designFonts = local.fonts.designFonts;
  let startedHabits = false;

  if (local.adblockDetected === true) {
    c2.push(
      { text: '你开着 ' },
      { text: '广告拦截', proofId: 'adblock_ext', kind: 'fact', keep: true },
    );
    startedHabits = true;
  }

  if (devFonts.length > 0) {
    c2.push({ text: startedHabits ? '，系统里还装了 ' : '系统里装了 ' });
    c2.push({ text: devFonts[0], proofId: 'fonts', kind: 'fact', code: true });
    if (devFonts.length >= 2) {
      c2.push({ text: ' 与 ' }, { text: devFonts[1], proofId: 'fonts', kind: 'fact', code: true });
    }
    c2.push({ text: ' 这类常随代码编辑器出现的字体' });
    startedHabits = true;
  } else if (designFonts.length > 0) {
    c2.push({ text: startedHabits ? '，字体里还包含 ' : '系统字体里包含 ' });
    c2.push({ text: designFonts[0], proofId: 'fonts', kind: 'fact' });
    if (designFonts.length >= 2) {
      c2.push({ text: ' 与 ' }, { text: designFonts[1], proofId: 'fonts', kind: 'fact' });
    }
    c2.push({ text: ' 等设计排版字体' });
    startedHabits = true;
  }

  if (local.extensions.detectedNames.length > 0) {
    c2.push({ text: startedHabits ? '，页面还能感知到 ' : '页面里能直接看到 ' });
    c2.push({
      text: local.extensions.detectedNames[0],
      proofId: 'adblock_ext',
      kind: 'fact',
    });
    if (local.extensions.detectedNames.length >= 2) {
      c2.push(
        { text: ' / ' },
        {
          text: local.extensions.detectedNames[1],
          proofId: 'adblock_ext',
          kind: 'fact',
        },
      );
    }
    startedHabits = true;
  }

  if (startedHabits) c2.push({ text: '。' });

  if (local.entropy.isProtected) {
    c2.push(
      { text: '浏览器已启用 ' },
      { text: local.entropy.protectionLabel, proofId: 'entropy', kind: 'ok', keep: true },
      { text: '，渲染指纹已按 0 bits 降权，纯本地估算剩余辨识度约 ' },
      { text: `${local.entropy.entropyBits.toFixed(1)} bits`, proofId: 'entropy', kind: 'fact', keep: true, code: true },
      { text: '。' },
    );
  } else {
    const topNames = local.entropy.topContributors.slice(0, 2).map((item) => item.label);
    c2.push(
      { text: '两次渲染结果完全一致，' },
      { text: '没看出随机化防护', proofId: 'entropy', kind: 'warn', keep: true },
      { text: '——即便清掉 Cookie、换无痕窗口甚至换个浏览器，' },
    );
    if (topNames.length >= 2) {
      c2.push(
        { text: topNames[0], proofId: 'fpid_hwid', kind: 'fact' },
        { text: '、' },
        { text: topNames[1], proofId: 'fpid_hwid', kind: 'fact' },
      );
    } else {
      c2.push({
        text: topNames[0] ?? '显卡渲染与字体组合',
        proofId: 'fpid_hwid',
        kind: 'fact',
      });
    }
    c2.push(
      { text: ' 仍可能让网站重新认出这台机器（硬件短码 ' },
      { text: local.hwid, proofId: 'fpid_hwid', kind: 'fact', keep: true, code: true },
      { text: '）。' },
    );
  }

  // ---- 03 网站眼中的位置与时差 ----
  const c3: InlineSegment[] = [];
  const dc = dossier.dualClock;
  const langLabel = formatPrimaryLangZh(local);
  const browserCity = dc.browserClock?.placeLabel || '本地';
  const exitPlace = dc.exitClock?.placeLabel || dossier.meta.exitCitySafe || dossier.meta.exitCountryName;
  const hasClockDiff =
    dc.status === 'cross-day-ahead' ||
    dc.status === 'cross-day-behind' ||
    dc.status === 'same-day-diff';

  if (dc.status === 'pending' && dossier.networkLoading) {
    c3.push(
      { text: '你的浏览器按 ' },
      { text: `${browserCity}时间`, proofId: 'zone', kind: 'fact', keep: true },
      { text: ' 运行，首选语言写着 ' },
      { text: langLabel, proofId: 'lang', kind: 'fact', keep: true },
      { text: '；正在核验网络出口当地时钟…' },
    );
  } else if (hasClockDiff && exitPlace) {
    const dayPhrase =
      dc.status === 'cross-day-ahead'
        ? '当地还停留在昨天，你的浏览器却按 '
        : dc.status === 'cross-day-behind'
          ? '当地已经到了明天，你的浏览器仍按 '
          : '而你的浏览器按 ';
    c3.push(
      { text: '你的网络出口落在 ' },
      { text: exitPlace, proofId: 'ip', kind: 'warn', keep: true },
      { text: `，${dayPhrase}` },
      { text: `${browserCity}时间`, proofId: 'zone', kind: 'warn', keep: true },
      { text: ' 运转；你的首选语言写着 ' },
      { text: langLabel, proofId: 'lang', kind: 'fact', keep: true },
      { text: '。' },
    );
  } else if (dc.status === 'same-zone' && exitPlace) {
    c3.push(
      { text: '你的网络出口落在 ' },
      { text: exitPlace, proofId: 'ip', kind: 'fact', keep: true },
      { text: '。网页拿出口当地时间和你的浏览器对了对表，正好是 ' },
      { text: '同一分钟', proofId: 'offset', kind: 'ok', keep: true },
      { text: '；你的首选语言写着 ' },
      { text: langLabel, proofId: 'lang', kind: 'fact', keep: true },
      { text: '。' },
    );
  } else {
    c3.push(
      { text: '浏览器按 ' },
      { text: `${browserCity}时间`, proofId: 'zone', kind: 'fact', keep: true },
      { text: ' 运行，首选语言写着 ' },
      { text: langLabel, proofId: 'lang', kind: 'fact', keep: true },
      { text: '。' },
    );
  }

  // ---- 04 风控眼里的出口底细 ----
  const c4: InlineSegment[] = [];
  const ipReport = scan.ipReport;
  if (!ipReport && dossier.networkLoading) {
    c4.push(
      { text: '正在并行核对 ' },
      { text: '15+', num: true },
      { text: ' 个公开数据源的 IP 纯净度、黑名单、WebRTC 与自建权威 DNS 通道…' },
    );
  } else if (!ipReport) {
    c4.push({
      text: '暂未获取到公网出口与 IP 纯净度报告，以上内容均为本机纯前端实时侧写，可点击右上角「重新检测」补齐网络层核验。',
    });
  } else {
    const countryPrefix = dossier.meta.exitCountryName ?? '';
    const roleLabel = `${countryPrefix}${ipReport.ipTypeLabel}`.trim() || ipReport.ipTypeLabel;
    const scorePart =
      ipReport.score.value !== null
        ? `${ipReport.score.value} 分 · ${ipReport.score.label}`
        : ipReport.score.label;

    c4.push(
      { text: '核对 ' },
      { text: '15+', num: true },
      { text: ' 个公开数据源后，你的出口被归为 ' },
      { text: roleLabel, proofId: 'ip_purity', kind: 'fact', keep: true },
      { text: '（IP 纯净度 ' },
      { text: scorePart, proofId: 'ip_purity', kind: 'tier', keep: true },
      { text: '）。' },
    );

    // Native check
    const nativeOk = ipReport.nativeCheck.status === 'native';
    c4.push(
      {
        text: nativeOk ? '登记国与定位国一致' : ipReport.nativeCheck.label,
        proofId: 'ip_purity',
        kind: nativeOk ? 'ok' : 'fact',
        keep: true,
      },
      { text: '，' },
    );

    // Blacklist（统一复用共享黑名单事实源；严格以有效答复数为分母，未响应绝不计作未命中）
    const blHits = getDirectBlacklistHitCount(ipReport);
    const externalAbuseOnly = isExternalAbuseOnly(ipReport);
    const dnsblList = ipReport.dnsblResults ?? [];
    const answeredFromResults = dnsblList.filter(
      (r) => r.status === 'clean' || r.status === 'listed',
    ).length;
    const failedFromResults = dnsblList.filter(
      (r) => r.status === 'error' || r.status === 'refused',
    ).length;
    const statsTotal =
      typeof ipReport.dnsblStats?.succeeded === 'number' &&
      typeof ipReport.dnsblStats?.failed === 'number'
        ? ipReport.dnsblStats.succeeded + ipReport.dnsblStats.failed
        : 0;
    const dnsblAnswered =
      statsTotal > 0 ? ipReport.dnsblStats!.succeeded : answeredFromResults;
    const failedCount =
      statsTotal > 0 ? ipReport.dnsblStats!.failed : failedFromResults;
    if (blHits > 0) {
      c4.push(
        { text: `黑名单命中 ${blHits} 类`, proofId: 'ip_purity', kind: 'bad', keep: true },
        { text: '，' },
      );
    } else if (externalAbuseOnly) {
      const externalAbuseText =
        dnsblAnswered === 0
          ? '外部风控源标为滥用（实时黑名单暂未取得有效回复）'
          : failedCount > 0
            ? `外部风控源标为滥用（已回复的 ${dnsblAnswered} 家黑名单未见命中，另有 ${failedCount} 家未响应）`
            : `外部风控源标为滥用（${dnsblAnswered} 家实时黑名单未见命中）`;
      c4.push(
        {
          text: externalAbuseText,
          proofId: 'ip_purity',
          kind: 'warn',
          keep: true,
        },
        { text: '，' },
      );
    } else if (dnsblAnswered === 0) {
      c4.push(
        { text: '实时黑名单暂未取得有效回复', proofId: 'ip_purity', kind: 'fact', keep: true },
        { text: '，' },
      );
    } else if (failedCount > 0) {
      c4.push(
        {
          text: `已回复的 ${dnsblAnswered} 家黑名单未见命中（另有 ${failedCount} 家未响应）`,
          proofId: 'ip_purity',
          kind: 'fact',
          keep: true,
        },
        { text: '，' },
      );
    } else {
      c4.push(
        { text: `${dnsblAnswered} 家黑名单`, proofId: 'ip_purity', kind: 'ok', keep: true },
        { text: ' 均未命中，' },
      );
    }

    // WebRTC & DNS
    const rtcCrit = scan.webrtc?.status === 'critical';
    const dnsLeak = Boolean(scan.dns?.data?.hasLeak === true);
    const rtcClean = scan.webrtc?.status === 'ok';
    const dnsClean = scan.dns?.status === 'ok' && !dnsLeak;
    if (rtcCrit) {
      c4.push(
        { text: 'WebRTC 通道', proofId: 'webrtc', kind: 'bad', keep: true },
        { text: ' 发现了额外同族公网出口，建议展开核对。' },
      );
    } else if (dnsLeak) {
      c4.push(
        { text: 'DNS 解析服务商', proofId: 'dns', kind: 'warn', keep: true },
        { text: ' 所在地区与出口存在差异，建议展开核对。' },
      );
    } else if (rtcClean && dnsClean) {
      c4.push(
        { text: 'WebRTC', proofId: 'webrtc', kind: 'ok', keep: true, code: true },
        { text: ' 与 ' },
        { text: '自建权威 DNS', proofId: 'dns', kind: 'ok', keep: true },
        { text: ' 也都没发现跨界泄露。' },
      );
    } else if (dossier.networkLoading) {
      c4.push({ text: 'WebRTC 与自建权威 DNS 正在完成最终核验。' });
    } else if (rtcClean) {
      c4.push(
        { text: 'WebRTC', proofId: 'webrtc', kind: 'ok', keep: true, code: true },
        { text: ' 未见跨界泄露，' },
        { text: 'DNS 通道', proofId: 'dns', kind: 'fact', keep: true },
        { text: ' 可在下方查看实测回显。' },
      );
    } else {
      c4.push(
        { text: 'WebRTC', proofId: 'webrtc', kind: 'fact', keep: true, code: true },
        { text: ' 与 ' },
        { text: 'DNS 通道', proofId: 'dns', kind: 'fact', keep: true },
        { text: ' 未见确证跨界泄露（部分探测项无公网回显，详见下方证据）。' },
      );
    }
  }

  return [
    { index: '01', title: '此刻的你与设备', segments: c1 },
    { index: '02', title: '浏览器里的习惯与印记', segments: c2 },
    {
      index: '03',
      title: '网站眼中的位置与时差',
      indexTone: hasClockDiff ? 'warn' : undefined,
      segments: c3,
      showClockTray: true,
    },
    {
      index: '04',
      title: '风控眼里的出口底细',
      indexTone: dossier.verdictCode === 'cross_border_leak' ? 'bad' : undefined,
      segments: c4,
    },
  ];
}

function buildRailChecks(
  dossier: FingerprintDossier,
  local: LocalFingerprintSnapshot | null,
  scan: ReturnType<typeof useIpqcScan>['state'],
): RailCheckRow[] {
  const dc = dossier.dualClock;
  const clockDiff =
    dc.status === 'cross-day-ahead' ||
    dc.status === 'cross-day-behind' ||
    dc.status === 'same-day-diff';

  const langAligned = dossier.languageAlignment?.status === 'aligned';
  const langMismatch = dossier.languageAlignment?.status === 'mismatch';
  const primaryLang = local ? formatPrimaryLangZh(local) : '读取中…';

  const rtcStatus = scan.webrtc?.status;
  const dnsLeak = Boolean(scan.dns?.data?.hasLeak === true);
  const splitDetected = Boolean(scan.egress?.data?.splitRoutingDetected);
  const hasTamper = Boolean(
    local &&
      (local.integrity.iframeTamperDetected ||
        local.browserSignals.platformConsistency === 'mismatch' ||
        !local.locale.clockInternalConsistent ||
        local.browserSignals.webdriver ||
        local.browserSignals.headlessHints.length > 0),
  );

  return [
    {
      id: 'clock',
      proofId: 'offset',
      label: '时区与出口',
      note:
        dc.status === 'pending'
          ? '核验中…'
          : clockDiff
            ? `相差 ${dc.bridgeLabel.replace(/^[+-]/, '')}`
            : dc.status === 'same-zone'
              ? '两端同步'
              : '仅本地',
      tone: clockDiff ? 'warn' : dc.status === 'same-zone' ? 'ok' : 'neu',
      isAlert: clockDiff,
    },
    {
      id: 'lang',
      proofId: 'lang',
      label: '语言偏好',
      note: !local
        ? '读取中…'
        : langMismatch
          ? `${primaryLang.slice(0, 4)} · 跨区`
          : langAligned
            ? `${primaryLang.slice(0, 4)} · 相符`
            : primaryLang.slice(0, 6),
      tone: langAligned ? 'ok' : 'neu',
      isAlert: langMismatch,
    },
    {
      id: 'rtc',
      proofId: 'webrtc',
      label: 'WebRTC 泄露',
      note: !scan.webrtc
        ? dossier.networkLoading
          ? '核验中…'
          : '未获取'
        : rtcStatus === 'critical'
          ? '检出跨界'
          : rtcStatus === 'ok'
            ? '未见跨界'
            : '参考',
      tone: rtcStatus === 'critical' ? 'bad' : rtcStatus === 'ok' ? 'ok' : 'neu',
      isAlert: rtcStatus === 'critical',
    },
    {
      id: 'dns',
      proofId: 'dns',
      label: 'DNS 解析归属',
      note: !scan.dns
        ? dossier.networkLoading
          ? '核验中…'
          : '未获取'
        : dnsLeak
          ? '地区跨区'
          : scan.dns.status === 'ok'
            ? '未见跨界'
            : '参考',
      tone: dnsLeak ? 'warn' : scan.dns?.status === 'ok' ? 'ok' : 'neu',
      isAlert: dnsLeak,
    },
    {
      id: 'route',
      proofId: 'egress_v6',
      label: '多站分流与 IPv6',
      note: dossier.ipv6Eui64.hasEui64Mac
        ? '含 EUI-64 位'
        : !scan.egress?.data
          ? dossier.networkLoading
            ? '核验中…'
            : '常规'
          : splitDetected
            ? '正常分流'
            : '单一出口',
      tone: dossier.ipv6Eui64.hasEui64Mac ? 'warn' : 'neu',
      isAlert: dossier.ipv6Eui64.hasEui64Mac,
    },
    {
      id: 'consistency',
      proofId: 'integrity',
      label: '浏览器自洽与防篡改',
      note: !local ? '读取中…' : hasTamper ? '检出矛盾' : '未见矛盾',
      tone: !local ? 'neu' : hasTamper ? 'warn' : 'ok',
      isAlert: hasTamper,
    },
    {
      id: 'shield',
      proofId: 'entropy',
      label: '指纹防护',
      note: !local
        ? '读取中…'
        : local.entropy.isProtected
          ? '已启用随机化'
          : '未观察到随机化',
      tone: local?.entropy.isProtected ? 'ok' : 'neu',
      isAlert: false,
    },
  ];
}

export interface FingerprintGuideResolution {
  guide: ActionGuide;
  conciseSummary: string;
  tone: 'bad' | 'warn';
}

export interface FingerprintGuideContext {
  dnsLeakScope?: DnsLeakReport['cnLeakScope'] | null;
  dnsStatus?: ProbeStatus | null;
  hasWebdriver?: boolean;
  hasClockContradiction?: boolean;
}

/** 为浏览器指纹页有明确浏览器改法的泄露/异常项匹配分步弹窗指引与 1 句精炼摘要 */
export function resolveFingerprintItemGuide(
  itemId: string,
  ctx: FingerprintGuideContext = {},
): FingerprintGuideResolution | null {
  if (itemId === 'ctrl-webrtc' || itemId === 'webrtc') {
    return {
      guide: buildWebRtcActionGuide('global_leak'),
      conciseSummary:
        'WebRTC 通道返回了额外公网地址，按对应浏览器步骤限制即可，无需反复翻设置。',
      tone: 'bad',
    };
  }

  if (itemId === 'ctrl-dns' || itemId === 'dns') {
    const variant =
      ctx.dnsLeakScope === 'mixed_split'
        ? 'mixed_split'
        : ctx.dnsLeakScope === 'all_cn' || ctx.dnsStatus === 'critical'
          ? 'all_cn'
          : 'cross_region';
    const conciseSummary =
      variant === 'mixed_split'
        ? '同时测到海外与国内 DNS（常见于按域名分流），如需统一走海外可按步骤调整浏览器安全 DNS。'
        : variant === 'all_cn'
          ? '域名解析经过国内运营商 DNS，在浏览器切换自定义加密 DNS 或交回系统统一管理即可。'
          : 'DNS 解析服务商所在地区与当前出口不一致，调整浏览器安全 DNS 即可对齐。';
    return {
      guide: buildDnsActionGuide(variant),
      conciseSummary,
      tone: variant === 'all_cn' ? 'bad' : 'warn',
    };
  }

  if (itemId === 'ctrl-integrity' || itemId === 'integrity') {
    const guide = ctx.hasWebdriver
      ? buildWebdriverActionGuide()
      : ctx.hasClockContradiction
        ? buildClockContradictionActionGuide()
        : buildPlatformMismatchActionGuide();
    return {
      guide,
      conciseSummary:
        '浏览器底层参数存在自相矛盾，停用改写 UA 或时区的冲突扩展及设备模拟即可恢复自洽。',
      tone: 'warn',
    };
  }

  return null;
}

/** 三层可控性核对清单：建议优先核对项直出精炼摘要 + 一键步骤弹窗，其余可控边界克制收起 */
export function FingerprintControllabilityPanel({
  items,
  guideContext,
  onRetest,
  onJumpProof,
}: {
  items: DossierControllabilityItem[];
  guideContext?: FingerprintGuideContext;
  onRetest?: () => void;
  onJumpProof?: (proofId: string, origin?: HTMLElement | null) => void;
}) {
  if (items.length === 0) return null;

  const verifyItems = items.filter((item) => item.tier === 'verify');
  const secondaryItems = items.filter((item) => item.tier !== 'verify');

  return (
    <section
      className={`${s.panel} qc-fp-ctrl`}
      id="controllability"
      aria-label="可控性与优先处理清单"
      data-nosnippet
      data-replay-block=""
    >
      <div className={s.panelHeading}>
        <div>
          <h2 className={s.h2}>
            {verifyItems.length > 0
              ? `建议优先核对（${verifyItems.length} 项）`
              : '浏览器指纹可控边界'}
          </h2>
          <p className={s.caption}>
            {verifyItems.length > 0
              ? '先修明确泄露与自洽异常；固有硬件特征不必折腾。'
              : '未发现高危通道泄露；以下说明哪些值得浏览器层微调、哪些属于固有特征不必折腾。'}
          </p>
        </div>
      </div>

      {verifyItems.length > 0 ? (
        <div className="qc-fp-ctrl-list">
          {verifyItems.map((item) => {
            const resolved = resolveFingerprintItemGuide(item.id, guideContext);
            const summaryText = resolved ? resolved.conciseSummary : item.summary;
            const toneClass = resolved?.tone === 'bad' ? 'is-bad' : 'is-warn';

            return (
              <div key={item.id} className={`qc-fp-ctrl-card ${toneClass}`}>
                <div className="qc-fp-ctrl-hd">
                  <span className={`qc-fp-ctrl-badge ${toneClass}`}>{item.tierLabel}</span>
                  <h3 className="qc-fp-ctrl-tt">{item.title}</h3>
                </div>
                <p className="qc-fp-ctrl-sum">{summaryText}</p>
                <div className="qc-fp-ctrl-acts">
                  {resolved ? (
                    <ActionGuideTrigger
                      title={item.title}
                      guide={resolved.guide}
                      tone={resolved.tone}
                      onRetest={onRetest}
                    />
                  ) : null}
                  {item.cta ? (
                    <Link href={item.cta.href} className="qc-fp-ctrl-link">
                      {item.cta.label}
                    </Link>
                  ) : null}
                  {onJumpProof ? (
                    <button
                      type="button"
                      className="qc-fp-ctrl-proof"
                      onClick={(e) => onJumpProof(item.proofId, e.currentTarget)}
                    >
                      对应证据 ↓
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {secondaryItems.length > 0 ? (
        <details className="qc-fp-ctrl-fold">
          <summary>
            <span>
              {verifyItems.length > 0
                ? `其余可调整项目与硬件特征（${secondaryItems.length} 项）`
                : `浏览器可调整的项目与硬件特征（${secondaryItems.length} 项）`}
            </span>
            <span className="qc-fp-ctrl-chev" aria-hidden="true">
              ⌄
            </span>
          </summary>
          <div className="qc-fp-ctrl-sec-grid">
            {secondaryItems.map((item) => (
              <div key={item.id} className="qc-fp-ctrl-sec">
                <div className="qc-fp-ctrl-sec-tag">
                  {item.tierLabel}
                </div>
                <div className="qc-fp-ctrl-sec-tt">{item.title}</div>
                <p className="qc-fp-ctrl-sec-d">{item.summary}</p>
              </div>
            ))}
          </div>
        </details>
      ) : null}
    </section>
  );
}

const SSR_LIVE_TELEMETRY_SNAPSHOT: LiveTelemetrySnapshot = {
  viewportWidth: 0,
  viewportHeight: 0,
  viewportLabel: '—',
  aspectRatio: 16 / 9,
  systemColorScheme: 'unknown',
  systemColorSchemeLabel: '—',
  batteryStatus: 'blocked',
  batteryCharging: null,
  batteryLevel: null,
  batteryLabel: '读取中…',
  isVisible: true,
  tabSwitchCount: 0,
  lastAwaySeconds: null,
  visibilityLabel: '当前页停留中',
  lastChangedField: null,
  lastEventNote: null,
  eventCount: 0,
  updatedAt: 0,
};

export function FingerprintWorkbench() {
  const { showToast } = useUi();
  const scan = useIpqcScan({
    scanOptions: { skipAi: true, egressProfile: 'home' },
  });

  useHistoryRound(scan.state, scan.restoredFromCache);
  const [local, setLocal] = useState<LocalFingerprintSnapshot | null>(null);
  const [live, setLive] = useState<LiveTelemetrySnapshot>(SSR_LIVE_TELEMETRY_SNAPSHOT);
  const [docTheme, setDocTheme] = useState<'light' | 'dark'>('light');
  const [viewMode, setViewMode] = useState<'report' | 'share'>('report');
  const [railTab, setRailTab] = useState<'all' | 'diff'>('all');
  const [evidenceFilter, setEvidenceFilter] = useState<'all' | 'diff' | 'missing'>('all');
  const [evidenceLedgerOpen, setEvidenceLedgerOpen] = useState(false);
  const [openProofId, setOpenProofId] = useState<string | null>(null);
  const [flashProofId, setFlashProofId] = useState<string | null>(null);
  const [hideDeviceDetails, setHideDeviceDetails] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const [storageBusy, setStorageBusy] = useState(false);

  // #vs= Comparison modal & incoming peer payload
  const [incomingVs, setIncomingVs] = useState<VsComparePayload | null>(null);
  const [vsModalOpen, setVsModalOpen] = useState(false);
  const [vsInput, setVsInput] = useState('');
  const [vsParsed, setVsParsed] = useState<VsComparePayload | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastOriginRef = useRef<HTMLElement | null>(null);
  const loggedCompleteRef = useRef(false);

  // Collect local fingerprint once on mount
  const runLocalProbe = useCallback(async () => {
    const snap = await collectLocalFingerprintSnapshot();
    setLocal(snap);
    if (!loggedCompleteRef.current) {
      loggedCompleteRef.current = true;
      trackEvent('tool_action', { tool: 'browser-fingerprint-test', action: 'scan_complete' });
    }
  }, []);

  useEffect(() => {
    void runLocalProbe();
    const unsub = subscribeLiveTelemetry((next) => setLive(next));
    setDocTheme(readDocTheme());

    const observer = new MutationObserver(() => {
      setDocTheme(readDocTheme());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class'],
    });

    const checkHash = () => {
      const parsed = decodeVsHash(window.location.hash);
      if (parsed) setIncomingVs(parsed);
    };
    checkHash();
    window.addEventListener('hashchange', checkHash);

    return () => {
      unsub();
      observer.disconnect();
      window.removeEventListener('hashchange', checkHash);
    };
  }, [runLocalProbe]);

  const dossier = useMemo(
    () =>
      buildFingerprintDossier(local, {
        ipReport: scan.state.ipReport,
        webrtc: scan.state.webrtc,
        dns: scan.state.dns,
        egress: scan.state.egress,
        networkLoading:
          scan.state.phase === 'initializing' || scan.state.phase === 'probing',
      }),
    [local, scan.state],
  );

  const evidenceMap = useMemo(() => {
    const map = new Map<string, DossierEvidenceItem>();
    for (const item of dossier.evidence) map.set(item.id, item);
    return map;
  }, [dossier.evidence]);

  const chapters = useMemo(
    () => buildFourChapters(dossier, local, scan.state),
    [dossier, local, scan.state],
  );

  const railChecks = useMemo(
    () => buildRailChecks(dossier, local, scan.state),
    [dossier, local, scan.state],
  );

  const visibleChecks = useMemo(
    () => (railTab === 'diff' ? railChecks.filter((r) => r.isAlert) : railChecks),
    [railChecks, railTab],
  );

  const visibleEvidence = useMemo(() => {
    if (evidenceFilter === 'diff') return dossier.evidence.filter((e) => e.needsAttention);
    if (evidenceFilter === 'missing') return dossier.evidence.filter((e) => e.isMissing);
    return dossier.evidence;
  }, [dossier.evidence, evidenceFilter]);

  const readableCount = useMemo(() => countReadableSignals(dossier), [dossier]);

  const activeTierIndex = useMemo(() => {
    const g = dossier.meta.ipGrade;
    return g && g !== 'none' ? tierIndexOfGrade(g) : null;
  }, [dossier.meta.ipGrade]);

  const sheetTierVars = useMemo((): CSSProperties => {
    const palette = docTheme === 'dark' ? TIER_STYLES_DARK : TIER_STYLES_LIGHT;
    if (activeTierIndex !== null && palette[activeTierIndex]) {
      return {
        ['--fp-tier-ink' as string]: palette[activeTierIndex].ink,
        ['--fp-tier-bg' as string]: palette[activeTierIndex].bg,
      };
    }
    return {};
  }, [activeTierIndex, docTheme]);

  const posterData = useMemo(
    () => buildRedactedPosterData(dossier, { hideDeviceDetails }),
    [dossier, hideDeviceDetails],
  );

  // Repaint Canvas poster whenever share view, data, or theme updates
  useEffect(() => {
    if (viewMode !== 'share' || !canvasRef.current) return;
    renderPosterToCanvas(canvasRef.current, posterData, {
      theme: docTheme,
      hideDeviceDetails,
    });
  }, [viewMode, posterData, docTheme, hideDeviceDetails]);

  const handleProofJump = useCallback(
    (proofId: string, origin?: HTMLElement | null) => {
      if (origin) lastOriginRef.current = origin;
      const target = evidenceMap.get(proofId);
      if (!target) return;

      if (evidenceFilter === 'diff' && !target.needsAttention) setEvidenceFilter('all');
      if (evidenceFilter === 'missing' && !target.isMissing) setEvidenceFilter('all');

      setEvidenceLedgerOpen(true);
      setOpenProofId(proofId);
      setFlashProofId(null);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          setFlashProofId(proofId);
          const el = document.getElementById(`proof-${proofId}`);
          if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            const summaryEl = el.querySelector<HTMLElement>('summary');
            summaryEl?.focus({ preventScroll: true });
          }
        });
      });
      trackEvent('tool_action', { tool: 'browser-fingerprint-test', action: 'proof_click' });
    },
    [evidenceFilter, evidenceMap],
  );

  const handleReturnToStory = useCallback(() => {
    if (lastOriginRef.current && lastOriginRef.current.isConnected) {
      lastOriginRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
      lastOriginRef.current.focus({ preventScroll: true });
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  const handleRescan = useCallback(async () => {
    setRescanning(true);
    trackEvent('tool_action', { tool: 'browser-fingerprint-test', action: 'rescan' });
    try {
      await Promise.all([runLocalProbe(), scan.rescan({ refresh: true })]);
      showToast('已完成本机与网络出口复测', 'success');
    } finally {
      setRescanning(false);
    }
  }, [runLocalProbe, scan, showToast]);

  const handleWriteStorageDemo = useCallback(async () => {
    setStorageBusy(true);
    try {
      const updated = await inspectStorageTraces({ seedIfMissing: true });
      setLocal((prev) => (prev ? { ...prev, storageTraces: updated } : prev));
      showToast('已向本机 4 处存储写入随机演示标记（0 上传）', 'info');
    } finally {
      setStorageBusy(false);
    }
  }, [showToast]);

  const handleSimulatePartialClear = useCallback(async () => {
    setStorageBusy(true);
    try {
      try {
        window.localStorage.removeItem('ipqc_fp_trace_v1');
      } catch {
        // ignore
      }
      const updated = await inspectStorageTraces({ seedIfMissing: true });
      setLocal((prev) => (prev ? { ...prev, storageTraces: updated } : prev));
      showToast('仅清除 localStorage 后，标记已从其余存储通道恢复', 'info');
    } finally {
      setStorageBusy(false);
    }
  }, [showToast]);

  const handleClearAllStorage = useCallback(async () => {
    setStorageBusy(true);
    try {
      const updated = await clearStorageTraces();
      setLocal((prev) => (prev ? { ...prev, storageTraces: updated } : prev));
      showToast('已彻底清除本页 4 处本地存储演示留痕', 'success');
    } finally {
      setStorageBusy(false);
    }
  }, [showToast]);

  const handleCopyMarkdown = useCallback(async () => {
    const md = buildRedactedMarkdown(dossier, { hideDeviceDetails });
    try {
      await navigator.clipboard.writeText(md);
      showToast('已复制脱敏 Markdown 摘要', 'success');
      trackEvent('tool_action', { tool: 'browser-fingerprint-test', action: 'copy_md' });
    } catch {
      showToast('浏览器未允许自动复制，请手动复制', 'info');
    }
  }, [dossier, hideDeviceDetails, showToast]);

  const getVsUrl = useCallback(() => {
    const hash = encodeVsHash(buildVsPayload(dossier));
    if (typeof window === 'undefined') return `https://ipqc.cc/browser-fingerprint-test${hash}`;
    return `${window.location.origin}${window.location.pathname}${hash}`;
  }, [dossier]);

  const handleOpenVsModal = useCallback(() => {
    const url = getVsUrl();
    setVsInput(url);
    setVsParsed(incomingVs);
    setVsModalOpen(true);
    trackEvent('tool_action', { tool: 'browser-fingerprint-test', action: 'vs_open' });
  }, [getVsUrl, incomingVs]);

  const handleCopyVsLink = useCallback(async () => {
    const url = getVsUrl();
    try {
      await navigator.clipboard.writeText(url);
      showToast('已复制无后端 #vs= 对比链接（片段永不上传服务器）', 'success');
      trackEvent('tool_action', { tool: 'browser-fingerprint-test', action: 'vs_copy' });
    } catch {
      setVsInput(url);
      setVsModalOpen(true);
    }
  }, [getVsUrl, showToast]);

  const handleSavePosterPng = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ipqc-fingerprint-${docTheme}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 25000);
      showToast('已下载 1200×900 脱敏晒图卡', 'success');
      trackEvent('tool_action', { tool: 'browser-fingerprint-test', action: 'poster_save' });
    }, 'image/png');
  }, [docTheme, showToast]);

  const handleCopyPosterPng = useCallback(async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('no-blob');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      showToast('已复制脱敏图片，可直接粘贴到 X / 微信 / 论坛', 'success');
      trackEvent('tool_action', { tool: 'browser-fingerprint-test', action: 'poster_copy' });
    } catch {
      showToast('当前浏览器不支持直接复制图片，请点击「保存 PNG」', 'info');
    }
  }, [showToast]);

  const myVs = useMemo(() => buildVsPayload(dossier), [dossier]);

  const handleRescanSync = useCallback(() => {
    void handleRescan();
  }, [handleRescan]);

  const fingerprintGuideContext = useMemo<FingerprintGuideContext>(
    () => ({
      dnsLeakScope: scan.state.dns?.data?.cnLeakScope ?? null,
      dnsStatus: scan.state.dns?.status ?? null,
      hasWebdriver: Boolean(
        local &&
          (local.browserSignals.webdriver || local.browserSignals.headlessHints.length > 0),
      ),
      hasClockContradiction: Boolean(local && !local.locale.clockInternalConsistent),
    }),
    [local, scan.state.dns?.data?.cnLeakScope, scan.state.dns?.status],
  );

  // Viewbox rect proportions for live telemetry
  const rectStyle = useMemo((): CSSProperties => {
    const w = live.viewportWidth || 1280;
    const h = live.viewportHeight || 720;
    const k = Math.min(32 / w, 22 / h);
    return {
      width: `${Math.max(10, Math.round(w * k))}px`,
      height: `${Math.max(8, Math.round(h * k))}px`,
    };
  }, [live.viewportWidth, live.viewportHeight]);

  // Status pill in sheet top-right
  const topStatusPill = useMemo(() => {
    if (!local) return { text: '本地读取中…', tone: 'neu' as const };
    if (dossier.verdictCode === 'cross_border_leak') {
      return { text: '发现通道异常', tone: 'bad' as const };
    }
    if (
      dossier.dualClock.status === 'cross-day-ahead' ||
      dossier.dualClock.status === 'cross-day-behind' ||
      dossier.dualClock.status === 'same-day-diff'
    ) {
      return { text: '跨境双时区', tone: 'warn' as const };
    }
    if (dossier.dualClock.status === 'same-zone') {
      return { text: '两地同步', tone: 'ok' as const };
    }
    if (dossier.networkLoading) {
      return { text: '网络核验中…', tone: 'neu' as const };
    }
    return { text: dossier.verdictLabel, tone: 'neu' as const };
  }, [dossier, local]);

  const anchorClassFor = (seg: InlineSegment) => {
    const base =
      seg.kind === 'warn'
        ? s.anchorWarn
        : seg.kind === 'bad'
          ? s.anchorBad
          : seg.kind === 'ok'
            ? s.anchorOk
            : seg.kind === 'tier'
              ? s.anchorTier
              : s.anchorFact;
    return [s.anchor, base, seg.keep ? s.anchorKeep : '', seg.code ? s.anchorCode : '']
      .filter(Boolean)
      .join(' ');
  };

  const diffCount = railChecks.filter((r) => r.isAlert).length;
  const leakOrTamperCount = railChecks.filter(
    (r) => r.isAlert && (r.id === 'rtc' || r.id === 'dns' || r.id === 'consistency'),
  ).length;
  const crossRegionDiffCount = Math.max(0, diffCount - leakOrTamperCount);

  return (
    <div className={s.root}>
      {/* Incoming #vs= comparison banner (zero server upload) */}
      {incomingVs && viewMode === 'report' ? (
        <section className={s.vsBanner} aria-label="跨浏览器或好友对比结果">
          <div className={s.panelHeading}>
            <h2 className={s.h2}>已加载无后端 #vs= 对比快照（当前浏览器 vs 链接快照）</h2>
            <button
              type="button"
              className={s.microBtn}
              onClick={() => {
                setIncomingVs(null);
                if (window.location.hash.startsWith('#vs=')) {
                  window.history.replaceState(null, '', window.location.pathname + window.location.search);
                }
              }}
            >
              关闭对比
            </button>
          </div>
          <div className={s.vsTable}>
            <div className={`${s.vsRow} ${s.vsRowHead}`}>
              <span>对比项</span>
              <span>链接快照</span>
              <span>当前浏览器</span>
            </div>
            {(
              [
                ['访客判定', incomingVs.verdict, myVs.verdict],
                ['两地时钟', incomingVs.clock, myVs.clock],
                ['估算信息熵', incomingVs.entropy, myVs.entropy],
                ['防指纹护盾', incomingVs.shield, myVs.shield],
                ['IP 纯净度', incomingVs.purity, myVs.purity],
                ['需留意项', `${incomingVs.alerts} 项`, `${myVs.alerts} 项`],
              ] as const
            ).map(([label, a, b]) => (
              <div key={label} className={s.vsRow}>
                <span>{label}</span>
                <span>{a}</span>
                <strong style={{ color: 'var(--ink-primary)' }}>{b}</strong>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {viewMode === 'share' ? (
        <section aria-label="脱敏晒图卡预览">
          <div className={s.shareBackRow}>
            <button
              type="button"
              className={s.rescanBtn}
              onClick={() => setViewMode('report')}
            >
              ← 返回侧写档案
            </button>
            <span className={s.hint}>纯本地 Canvas 生成 · 随页头浅/深主题自动重绘</span>
          </div>

          <div className={s.shareView}>
            <canvas
              ref={canvasRef}
              width={1200}
              height={900}
              className={s.posterCanvas}
              role="img"
              aria-label={`网站眼中的我脱敏晒图卡：${posterData.titleLead} · ${posterData.titleRest}`}
            />
            <div>
              <h2 className={s.shareTitle}>脱敏晒图卡</h2>
              <p className={s.caption}>
                遵循瑞士双色套印与 60-30-10 规范，在本机内存实时生成，无需手工打码即可转发。
              </p>

              <div className={s.shareRows}>
                <div className={s.shareRow}>
                  <b>保留</b>
                  <span>设备大类、使用习惯、时差概况、可读项数、本地估算熵与 IP 纯净度</span>
                </div>
                <div className={s.shareRow}>
                  <b>自动隐藏</b>
                  <span>公网 IP、具体城市与时刻、浏览器版本号、芯片显卡型号与指纹哈希</span>
                </div>
              </div>

              <label className={s.shareOption}>
                <input
                  type="checkbox"
                  checked={hideDeviceDetails}
                  onChange={(e) => setHideDeviceDetails(e.target.checked)}
                />
                <span>高度匿名：进一步隐藏系统类别、多屏与编程字体线索</span>
              </label>

              <div className={s.shareActs}>
                <button
                  type="button"
                  className={`${s.btn} ${s.btnPrimary} ${s.shareActsFull}`}
                  onClick={handleSavePosterPng}
                >
                  保存 1200×900 PNG
                </button>
                <button type="button" className={s.btn} onClick={handleCopyPosterPng}>
                  复制图片
                </button>
                <button type="button" className={s.btn} onClick={handleCopyMarkdown}>
                  复制 Markdown
                </button>
                <button
                  type="button"
                  className={`${s.btn} ${s.shareActsFull}`}
                  onClick={handleCopyVsLink}
                >
                  复制 #vs= 无后端换浏览器对比链接
                </button>
              </div>
              <p className={s.shareMeta}>1200 × 900 px · 4 ∶ 3 · 适配 X / V2EX / Linux.do / 微信群</p>
            </div>
          </div>
        </section>
      ) : (
        <>
          {/* Main v4 Sheet: 62% Narrative Essay + 38% Precision Rail */}
          <div className={s.sheet} style={sheetTierVars}>
            <article className={s.essay}>
              <div className={s.essayBody}>
                <div className={s.eyebrowRow}>
                  <div className={s.eyebrow}>
                    <i className={s.eyebrowDot} aria-hidden="true" />
                    <span>纯本地实时计算 · 0 指纹上传</span>
                  </div>
                  <div className={s.eyebrowActions}>
                    <span className={s.statusPill}>
                      <i
                        className={s.statusPillDot}
                        data-tone={topStatusPill.tone}
                        aria-hidden="true"
                      />
                      {topStatusPill.text}
                    </span>
                    <button
                      type="button"
                      className={s.rescanBtn}
                      onClick={handleRescan}
                      disabled={rescanning}
                    >
                      <RefreshCw size={12.5} className={rescanning ? 'animate-spin' : ''} />
                      <span>{rescanning ? '复测中…' : '重新检测'}</span>
                    </button>
                  </div>
                </div>

                <div className={s.heading}>
                  <h1 className={s.headline}>
                    网站眼中的你
                    <span className={s.headlineSub}>浏览器指纹与隐私档案</span>
                  </h1>
                  <span className={s.hint}>点击高亮词直达对应 API 依据</span>
                </div>

                <div>
                  {chapters.map((chapter) => (
                    <section key={chapter.index} className={s.chapter}>
                      <h2 className={s.chapterTitle}>
                        <span className={s.chapterIndex} data-tone={chapter.indexTone}>
                          {chapter.index}
                        </span>
                        {chapter.title}
                      </h2>
                      <p className={s.prose}>
                        {chapter.segments.map((seg, i) => {
                          if (seg.proofId) {
                            const proofItem = evidenceMap.get(seg.proofId);
                            return (
                              <button
                                key={`${chapter.index}-${i}`}
                                type="button"
                                className={anchorClassFor(seg)}
                                title={proofItem ? `查看「${proofItem.label}」实测依据` : undefined}
                                onClick={(e) => handleProofJump(seg.proofId!, e.currentTarget)}
                              >
                                {seg.text}
                              </button>
                            );
                          }
                          if (seg.num) {
                            return (
                              <span key={`${chapter.index}-${i}`} className={s.numToken}>
                                {seg.text}
                              </span>
                            );
                          }
                          return <span key={`${chapter.index}-${i}`}>{seg.text}</span>;
                        })}
                      </p>

                      {/* Dual-Clock Comparison Tray in Chapter 03 */}
                      {chapter.showClockTray && dossier.dualClock.browserClock ? (
                        <button
                          type="button"
                          className={s.timepair}
                          data-status={
                            dossier.dualClock.needsAttention
                              ? 'warn'
                              : dossier.dualClock.status === 'same-zone'
                                ? 'ok'
                                : 'neu'
                          }
                          title="查看两地时钟实测依据"
                          onClick={(e) => handleProofJump('offset', e.currentTarget)}
                          aria-label={dossier.dualClock.ariaLabel}
                        >
                          <span className={s.clockFace}>
                            <span className={s.clockDay}>
                              <i className={s.clockSky} aria-hidden="true">
                                {dossier.dualClock.exitClock ? '☾' : '·'}
                              </i>
                              {dossier.dualClock.exitClock
                                ? `${dossier.dualClock.exitClock.placeLabel} ${dossier.dualClock.exitClock.dateLabel.replace('月', '/').replace('日', '')}`
                                : dossier.networkLoading
                                  ? '出口核验中…'
                                  : '出口时钟未获取'}
                            </span>
                            <span className={s.clockTime}>
                              {dossier.dualClock.exitClock?.timeLabel ?? '—:—'}
                              <span className={s.clockZone}>
                                {dossier.dualClock.exitClock?.utcOffsetLabel ?? ''}
                              </span>
                            </span>
                          </span>

                          <span className={s.clockBridge}>
                            <i className={s.clockWire} aria-hidden="true" />
                            <span className={s.clockDelta}>
                              {dossier.dualClock.status === 'same-zone'
                                ? '0 h · 同步'
                                : dossier.dualClock.status === 'cross-day-ahead' ||
                                    dossier.dualClock.status === 'cross-day-behind'
                                  ? `${dossier.dualClock.bridgeLabel} · 跨日`
                                  : dossier.dualClock.bridgeLabel}
                            </span>
                            <i className={`${s.clockWire} ${s.clockWireRight}`} aria-hidden="true" />
                          </span>

                          <span className={`${s.clockFace} ${s.clockFaceRight}`}>
                            <span className={s.clockDay}>
                              <i className={s.clockSky} aria-hidden="true">
                                ☀
                              </i>
                              {dossier.dualClock.browserClock.placeLabel}{' '}
                              {dossier.dualClock.browserClock.dateLabel.replace('月', '/').replace('日', '')}
                            </span>
                            <span className={s.clockTime}>
                              {dossier.dualClock.browserClock.timeLabel}
                              <span className={s.clockZone}>
                                {dossier.dualClock.browserClock.utcOffsetLabel}
                              </span>
                            </span>
                          </span>
                        </button>
                      ) : null}
                    </section>
                  ))}
                </div>

                <p className={s.honest}>{dossier.honestyFootnote}</p>
              </div>

              <div className={s.stub} aria-hidden="true">
                <span className={s.mrz}>{dossier.mrzLine}</span>
              </div>
            </article>

            {/* Right Precision Instrument Rail */}
            <aside className={s.rail} aria-label="客观核对与行动">
              <div className={s.metrics}>
                <div>
                  <button
                    type="button"
                    className={s.metricBtn}
                    onClick={(e) => handleProofJump('entropy', e.currentTarget)}
                  >
                    <span>本地可读特征</span>
                    <span className={s.metricStat}>
                      <b className={s.metricBig}>{local ? readableCount : '—'}</b>
                      <span className={s.metricSm}>项</span>
                    </span>
                  </button>

                  {/* 42-tick calm grayscale scale: ONLY diff ticks highlight in muted ochre */}
                  <div className={s.strip} aria-hidden="true">
                    {TICK_HEIGHTS.map((h, idx) => {
                      const isBadTick =
                        dossier.verdictCode === 'cross_border_leak' && (idx === 32 || idx === 33);
                      const isWarnTick =
                        !isBadTick &&
                        dossier.alertCount > 0 &&
                        idx >= 32 &&
                        idx < 32 + Math.min(4, dossier.alertCount);
                      const cls = isBadTick
                        ? `${s.mark} ${s.markBad}`
                        : isWarnTick
                          ? `${s.mark} ${s.markWarn}`
                          : idx % 7 === 0
                            ? `${s.mark} ${s.markMajor}`
                            : s.mark;
                      return <i key={idx} className={cls} style={{ height: `${h}px` }} />;
                    })}
                  </div>

                  <div className={s.byline}>
                    <span>按 F12 验真 0 上传</span>
                    <button
                      type="button"
                      className={s.bylineBtn}
                      onClick={(e) => handleProofJump('entropy', e.currentTarget)}
                    >
                      估算熵{' '}
                      <b className={s.entropyVal}>
                        {dossier.entropy ? `~${dossier.entropy.entropyBits.toFixed(1)} bits` : '—'}
                      </b>
                    </button>
                  </div>
                </div>

                <div className={s.scoreBlock}>
                  <button
                    type="button"
                    className={s.metricBtn}
                    onClick={(e) => handleProofJump('ip_purity', e.currentTarget)}
                  >
                    <span>IP 纯净度</span>
                    <span className={s.metricStat}>
                      {dossier.meta.ipScore !== null ? (
                        <>
                          <b className={`${s.metricBig} ${s.metricBigTier}`}>
                            {dossier.meta.ipScore}
                          </b>
                          <span className={s.metricSm}>/ 100</span>
                          {dossier.meta.ipGradeLabel ? (
                            <span className={s.gradePill}>{dossier.meta.ipGradeLabel}</span>
                          ) : null}
                        </>
                      ) : dossier.networkLoading ? (
                        <span className={s.skeleton} />
                      ) : (
                        <span className={s.metricSm}>
                          {dossier.meta.ipGradeLabel ?? '暂未获取'}
                        </span>
                      )}
                    </span>
                  </button>

                  {/* 6-tier quiet monochrome track; only active tier illuminates */}
                  <div className={s.tierBar} aria-hidden="true">
                    {Array.from({ length: 6 }, (_, idx) => (
                      <i
                        key={idx}
                        className={`${s.tierSeg} ${activeTierIndex === idx ? s.tierSegActive : ''}`}
                      />
                    ))}
                  </div>

                  <div className={s.totals}>
                    {leakOrTamperCount > 0 ? (
                      <>
                        <b className={s.totalsBad}>{leakOrTamperCount} 项泄露或自洽异常</b>
                        {crossRegionDiffCount > 0 ? ` · ${crossRegionDiffCount} 项跨区差异` : ''}
                      </>
                    ) : crossRegionDiffCount > 0 ? (
                      <>
                        <b className={s.totalsAlert}>{crossRegionDiffCount} 项跨区差异</b> · 0 项泄露与篡改
                      </>
                    ) : dossier.networkLoading ? (
                      <span>正在完成多通道核对…</span>
                    ) : (
                      <>
                        <b className={s.totalsOk}>0 项差异与泄露</b> · 全链路一致
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className={`${s.tabs} ${s.railTabs}`} role="group" aria-label="核对筛选">
                <button
                  type="button"
                  className={s.tabBtn}
                  aria-pressed={railTab === 'all'}
                  onClick={() => setRailTab('all')}
                >
                  全部核对
                </button>
                <button
                  type="button"
                  className={s.tabBtn}
                  aria-pressed={railTab === 'diff'}
                  onClick={() => setRailTab('diff')}
                >
                  仅看差异与泄露
                  {diffCount > 0 ? <span className={s.tabCount}>{diffCount}</span> : null}
                </button>
              </div>

              <div>
                {visibleChecks.length === 0 ? (
                  <p className={s.emptyMsg}>7 项核对中未见差异或泄露。</p>
                ) : (
                  visibleChecks.map((row) => (
                    <button
                      key={row.id}
                      type="button"
                      className={s.checkRow}
                      onClick={(e) => handleProofJump(row.proofId, e.currentTarget)}
                    >
                      <i className={s.dot} data-tone={row.tone} aria-hidden="true" />
                      <span>{row.label}</span>
                      <span className={s.checkNote} data-tone={row.tone}>
                        {row.note}
                      </span>
                      <i className={s.caret} aria-hidden="true" />
                    </button>
                  ))
                )}
              </div>

              <div className={s.toolsDock}>
                <button
                  type="button"
                  className={`${s.btn} ${s.btnPrimary}`}
                  onClick={() => {
                    setViewMode('share');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                    trackEvent('tool_action', {
                      tool: 'browser-fingerprint-test',
                      action: 'share_open',
                    });
                  }}
                >
                  生成脱敏晒图卡
                </button>
                <div className={s.auxRow}>
                  <button type="button" className={s.microBtn} onClick={handleCopyMarkdown}>
                    复制 Markdown
                  </button>
                  <span aria-hidden="true">·</span>
                  <button type="button" className={s.microBtn} onClick={handleOpenVsModal}>
                    #vs= 换浏览器对比
                  </button>
                </div>
                <Link href="/" className={s.deepLink}>
                  查看完整 15+ 源 IP 纯净度账单 →
                </Link>
              </div>
            </aside>
          </div>

          {/* Live Telemetry Strip */}
          <section className={`${s.panel} ${s.livePanel}`} aria-label="实时观察">
            <div>
              <h2 className={s.h2}>
                你一动，网页就知道
                <span className={s.liveBadge}>
                  <i className={s.livePulse} aria-hidden="true" />
                  LIVE
                </span>
              </h2>
              <p className={s.caption}>
                {live.lastEventNote || '试试调整窗口尺寸、切换系统深浅色，或切到另一个标签页再切回来。'}
              </p>
            </div>
            <div className={s.liveGrid}>
              <div className={s.liveStream}>
                <span className={s.viewbox} aria-hidden="true">
                  <i className={s.viewRect} style={rectStyle} />
                </span>
                <div>
                  <div className={s.liveKey}>窗口尺寸 · CSS px</div>
                  <div
                    key={`vp-${live.viewportLabel}`}
                    className={`${s.liveReading} ${s.liveReadingMono} ${
                      live.lastChangedField === 'viewport' ? s.liveReadingFlash : ''
                    }`}
                  >
                    {live.viewportLabel}
                  </div>
                </div>
              </div>
              <div className={s.liveStream}>
                <div>
                  <div className={s.liveKey}>系统外观</div>
                  <div
                    key={`sc-${live.systemColorSchemeLabel}`}
                    className={`${s.liveReading} ${
                      live.lastChangedField === 'scheme' ? s.liveReadingFlash : ''
                    }`}
                  >
                    {live.systemColorSchemeLabel}
                  </div>
                </div>
              </div>
              <div className={s.liveStream}>
                <div>
                  <div className={s.liveKey}>电源状态</div>
                  <div
                    key={`bt-${live.batteryLabel}`}
                    className={`${s.liveReading} ${
                      live.lastChangedField === 'battery' ? s.liveReadingFlash : ''
                    }`}
                  >
                    {live.batteryLabel}
                  </div>
                </div>
              </div>
              <div className={s.liveStream}>
                <div>
                  <div className={s.liveKey}>切屏感知</div>
                  <div
                    key={`vs-${live.tabSwitchCount}`}
                    className={`${s.liveReading} ${
                      live.lastChangedField === 'visibility' ? s.liveReadingFlash : ''
                    }`}
                  >
                    {live.tabSwitchCount > 0 ? `${live.tabSwitchCount} 次` : '停留中'}
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Three-Tier Controllability & Action Guides */}
          {dossier.controllability.length > 0 ? (
            <FingerprintControllabilityPanel
              items={dossier.controllability}
              guideContext={fingerprintGuideContext}
              onRetest={handleRescanSync}
              onJumpProof={handleProofJump}
            />
          ) : null}

          {/* Evidence Accordion Panel (default collapsed; auto-opens on proof anchor jump) */}
          <section className={s.panel} id="evidence" aria-label="探针证据明细">
            <details
              className="qc-fp-evidence-fold"
              open={evidenceLedgerOpen}
              onToggle={(e) => {
                setEvidenceLedgerOpen((e.currentTarget as HTMLDetailsElement).open);
              }}
            >
              <summary className="qc-fp-evidence-summary">
                <div className="qc-fp-evidence-summary-main">
                  <h2 className={s.h2}>完整探针证据明细（{dossier.evidence.length} 项）</h2>
                  <span className="qc-fp-evidence-meta">
                    {dossier.alertCount > 0
                      ? `${dossier.alertCount} 项需留意 · ${dossier.missingCount} 项未读到`
                      : `${dossier.missingCount} 项未读到 · 点击任意侧写词可定位`}
                  </span>
                </div>
                <span className="qc-fp-ctrl-chev" aria-hidden="true">
                  ⌄
                </span>
              </summary>

              <div className="qc-fp-evidence-body">
                <div className={s.panelHeading}>
                  <span className={s.hint}>按状态筛选原始接口读数</span>
                  <div className={s.tabs} role="group" aria-label="证据筛选">
                    <button
                      type="button"
                      className={s.tabBtn}
                      aria-pressed={evidenceFilter === 'all'}
                      onClick={() => setEvidenceFilter('all')}
                    >
                      全部
                      <span className={s.tabCount}>{dossier.evidence.length}</span>
                    </button>
                    <button
                      type="button"
                      className={s.tabBtn}
                      aria-pressed={evidenceFilter === 'diff'}
                      onClick={() => setEvidenceFilter('diff')}
                    >
                      需留意
                      <span className={s.tabCount}>{dossier.alertCount}</span>
                    </button>
                    <button
                      type="button"
                      className={s.tabBtn}
                      aria-pressed={evidenceFilter === 'missing'}
                      onClick={() => setEvidenceFilter('missing')}
                    >
                      未读到
                      <span className={s.tabCount}>{dossier.missingCount}</span>
                    </button>
                  </div>
                </div>

                <div className={s.evidenceList}>
                  {visibleEvidence.length === 0 ? (
                    <p className={s.emptyMsg}>本轮核对没有发现需要留意的差异或泄露。</p>
                  ) : (
                    visibleEvidence.map((item) => (
                      <details
                        key={item.id}
                        id={`proof-${item.id}`}
                        open={openProofId === item.id}
                        className={`${s.fold} ${flashProofId === item.id ? s.foldFlash : ''}`}
                        onToggle={(e) => {
                          const isOpen = (e.currentTarget as HTMLDetailsElement).open;
                          if (isOpen) setOpenProofId(item.id);
                          else if (openProofId === item.id) setOpenProofId(null);
                        }}
                      >
                        <summary className={s.foldSummary}>
                          <span className={s.foldName}>{item.label}</span>
                          <span className={s.foldVal}>{item.value}</span>
                          <span className={s.foldState} data-tone={item.state}>
                            {item.stateLabel}
                          </span>
                          <i className={s.caret} aria-hidden="true" />
                        </summary>
                        <div className={s.foldProof}>
                          <code className={s.proofSrc}>{item.source}</code>
                          <div className={s.proofDetail}>
                            <p className="m-0">{item.detail}</p>
                            {(() => {
                              const resolvedGuide = item.needsAttention
                                ? resolveFingerprintItemGuide(item.id, fingerprintGuideContext)
                                : null;
                              if (resolvedGuide) {
                                return (
                                  <>
                                    <p className={s.proofBoundary}>{resolvedGuide.conciseSummary}</p>
                                    <ActionGuideTrigger
                                      title={item.label}
                                      guide={resolvedGuide.guide}
                                      tone={resolvedGuide.tone}
                                      onRetest={handleRescanSync}
                                    />
                                  </>
                                );
                              }
                              return item.boundaryNote ? (
                                <p className={s.proofBoundary}>{item.boundaryNote}</p>
                              ) : null;
                            })()}

                            {/* Interactive 4-channel local storage trace demo */}
                            {item.id === 'storage_traces' && local ? (
                              <div className={s.storageLab}>
                                <div className={s.storageChannels}>
                                  {local.storageTraces.channels.map((ch) => (
                                    <span
                                      key={ch.id}
                                      className={`${s.storageTag} ${ch.present ? s.storageTagOn : ''}`}
                                    >
                                      {ch.label}：{ch.present ? '已留痕' : ch.supported ? '空白' : '不支持'}
                                    </span>
                                  ))}
                                </div>
                                <div className={s.storageBtns}>
                                  <button
                                    type="button"
                                    className={s.storageMiniBtn}
                                    disabled={storageBusy}
                                    onClick={handleWriteStorageDemo}
                                  >
                                    写入 4 通道演示标记
                                  </button>
                                  <button
                                    type="button"
                                    className={s.storageMiniBtn}
                                    disabled={storageBusy}
                                    onClick={handleSimulatePartialClear}
                                  >
                                    仅清 localStorage 测试复活
                                  </button>
                                  <button
                                    type="button"
                                    className={s.storageMiniBtn}
                                    disabled={storageBusy}
                                    onClick={handleClearAllStorage}
                                  >
                                    一键彻底抹除
                                  </button>
                                </div>
                              </div>
                            ) : null}

                            <div className={s.proofLinks}>
                              {item.cta ? (
                                <Link href={item.cta.href} className={s.proofAction}>
                                  {item.cta.label}
                                </Link>
                              ) : null}
                              <button
                                type="button"
                                className={s.proofAction}
                                onClick={handleReturnToStory}
                              >
                                回到侧写 ↑
                              </button>
                            </div>
                          </div>
                        </div>
                      </details>
                    ))
                  )}
                </div>

                <div className={s.subline}>
                  <span>
                    本地 40+ 项浏览器指纹 0 字节上传；网络核验仅复用 IPQC 只读公开接口（F12 Network 可逐条核对）。
                  </span>
                  <button type="button" className={s.proofAction} onClick={handleReturnToStory}>
                    回到顶部 ↑
                  </button>
                </div>
              </div>
            </details>
          </section>
        </>
      )}

      {/* #vs= Comparison Modal */}
      {vsModalOpen ? (
        <div
          className={s.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-labelledby="vs-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setVsModalOpen(false);
          }}
        >
          <div className={s.modalBox}>
            <h2 id="vs-modal-title" className={s.modalTitle}>
              #vs= 无后端换浏览器对比
            </h2>
            <p className={s.caption}>
              脱敏摘要仅编码在 URL 的 <code>#vs=</code> 片段中，物理上永不随请求发往任何服务器。复制链接到无痕窗口、Brave、Firefox 或发给好友即可并排比对。
            </p>
            <textarea
              className={s.modalField}
              rows={3}
              value={vsInput}
              onChange={(e) => setVsInput(e.target.value)}
              aria-label="对比链接"
              spellCheck={false}
            />
            {vsParsed ? (
              <div className={s.vsTable}>
                <div className={`${s.vsRow} ${s.vsRowHead}`}>
                  <span>项目</span>
                  <span>粘贴快照</span>
                  <span>当前浏览器</span>
                </div>
                <div className={s.vsRow}>
                  <span>两地时钟</span>
                  <span>{vsParsed.clock}</span>
                  <span>{myVs.clock}</span>
                </div>
                <div className={s.vsRow}>
                  <span>估算信息熵</span>
                  <span>{vsParsed.entropy}</span>
                  <span>{myVs.entropy}</span>
                </div>
                <div className={s.vsRow}>
                  <span>防指纹护盾</span>
                  <span>{vsParsed.shield}</span>
                  <span>{myVs.shield}</span>
                </div>
                <div className={s.vsRow}>
                  <span>IP 纯净度</span>
                  <span>{vsParsed.purity}</span>
                  <span>{myVs.purity}</span>
                </div>
              </div>
            ) : null}
            <div className={s.modalActions}>
              <button
                type="button"
                className={`${s.btn} ${s.btnPrimary}`}
                style={{ width: 'auto', minHeight: 38 }}
                onClick={handleCopyVsLink}
              >
                复制我的对比链接
              </button>
              <button
                type="button"
                className={s.proofAction}
                onClick={() => {
                  const decoded = decodeVsHash(vsInput);
                  if (!decoded) {
                    showToast('未识别到有效的 #vs= 对比片段', 'info');
                  } else {
                    setVsParsed(decoded);
                  }
                }}
              >
                读取粘贴链接
              </button>
              <button
                type="button"
                className={s.microBtn}
                onClick={() => setVsModalOpen(false)}
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
