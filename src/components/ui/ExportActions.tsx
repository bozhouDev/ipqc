'use client';

import { AnimatePresence, motion } from 'framer-motion';
import { toBlob } from 'html-to-image';
import {
  Check,
  ClipboardCopy,
  Code2,
  Download,
  Eye,
  FileText,
  Image as ImageIcon,
  Loader2,
  Share2,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useMemo, useRef, useState } from 'react';
import { useUi } from '@/components/layout/ToastProvider';
import { useModalA11y } from '@/components/ui/use-modal-a11y';
import { resolveAnalyticsPage, trackEvent } from '@/lib/analytics/client';
import {
  countryCodeToFlag,
  countryCodeToZhName,
  formatDisplayIp,
  formatDisplayPtr,
  formatEndpointLatency,
  getPlatformDisplayLabel,
  getPlatformVisualStyle,
  getTierMeta,
  maskIpsInText,
} from '@/components/ui/theme-tokens';
import { MarkdownCardPreview } from '@/components/ui/MarkdownCardPreview';
import { generateMarkdownCard, getPendingDimensions } from '@/lib/probes/export';
import {
  PLATFORM_DISCLAIMER,
  PLATFORM_STATUS_LABELS,
  type AiRiskTier,
  type FullScanState,
  type PlatformId,
} from '@/types/ipqc';

const AI_TIER_CARD_COLORS: Record<
  AiRiskTier,
  { toneVar: string; bgVar: string; vividVar: string }
> = {
  minimal: {
    toneVar: 'var(--tone-tier6)',
    bgVar: 'var(--tone-tier6-bg)',
    vividVar: 'var(--vivid-tier6)',
  },
  low: {
    toneVar: 'var(--tone-tier4)',
    bgVar: 'var(--tone-tier4-bg)',
    vividVar: 'var(--vivid-tier4)',
  },
  elevated: {
    toneVar: 'var(--tone-tier3)',
    bgVar: 'var(--tone-tier3-bg)',
    vividVar: 'var(--vivid-tier3)',
  },
  high: {
    toneVar: 'var(--tone-tier2)',
    bgVar: 'var(--tone-tier2-bg)',
    vividVar: 'var(--vivid-tier2)',
  },
  critical: {
    toneVar: 'var(--tone-tier1)',
    bgVar: 'var(--tone-tier1-bg)',
    vividVar: 'var(--vivid-tier1)',
  },
};

export interface ShareCardScoreDisplay {
  mode: 'ai' | 'purity';
  platformName: 'Claude' | 'ChatGPT' | 'Gemini' | null;
  titleText: string;
  scoreHeading: string | null;
  scoreValue: string;
  showOutOf100: boolean;
  badgeText: string;
  toneVar: string;
  bgVar: string;
  vividVar: string;
}

export function resolveShareCardScore(
  scanState: FullScanState,
  focusPlatform?: PlatformId,
): ShareCardScoreDisplay {
  const report = scanState.ipReport;
  const activeFocus = scanState.mode !== 'lookup' ? focusPlatform : undefined;
  const platformName =
    activeFocus === 'claude'
      ? 'Claude'
      : activeFocus === 'chatgpt'
        ? 'ChatGPT'
        : activeFocus === 'gemini'
          ? 'Gemini'
          : null;
  const focusedAssessment = activeFocus
    ? (scanState.aiAssessments?.[activeFocus] ?? null)
    : null;

  if (focusedAssessment && platformName) {
    const colors = AI_TIER_CARD_COLORS[focusedAssessment.tier];
    return {
      mode: 'ai',
      platformName,
      titleText: `IP 纯净度质检 · ${platformName} 环境风控`,
      scoreHeading: `${platformName} 环境评分`,
      scoreValue: String(focusedAssessment.score),
      showOutOf100: true,
      badgeText: `${focusedAssessment.tierLabel} · ${focusedAssessment.banLikelihoodLabel}`,
      toneVar: colors.toneVar,
      bgVar: colors.bgVar,
      vividVar: colors.vividVar,
    };
  }

  const tier = getTierMeta(report?.score.grade ?? 'insufficient');
  const insufficient = Boolean(report?.score.insufficientEvidence);
  return {
    mode: 'purity',
    platformName,
    titleText: platformName ? `IP 纯净度质检报告 · ${platformName}` : 'IP 纯净度质检报告',
    scoreHeading: null,
    scoreValue: insufficient ? '—' : String(report?.score.value ?? '—'),
    showOutOf100: !insufficient,
    badgeText: report?.score.label ?? '证据不足',
    toneVar: tier.toneVar,
    bgVar: tier.bgVar,
    vividVar: tier.vividVar,
  };
}

interface ExportActionsProps {
  scanState: FullScanState;
  isLookupMode: boolean;
  /** 加载中或尚未拿到真实公网报告时禁用分享导出，避免导出半成品或空结果 */
  disabled?: boolean;
  focusPlatform?: PlatformId;
  onOpenCliModal?: () => void;
  /** 去掉顶部分隔线和外边距，嵌进别的面板底部时用（首页身份页的本机环境卡） */
  bare?: boolean;
}

function formatDateOnly(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatCompactDateFile(iso?: string | null): string {
  if (!iso) return 'report';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'report';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}

/**
 * 无论主 IP 是否展示，始终对正文中的额外公网 IP（如本机 WebRTC 第二 IP）强制脱敏
 */
function sanitizePublicText(
  rawText: string,
  primaryIp: string | null,
  revealTargetIp: boolean,
): string {
  if (!revealTargetIp) {
    return maskIpsInText(rawText, true);
  }
  if (!primaryIp) return maskIpsInText(rawText, true);
  // Temporarily protect primaryIp while masking any other leaked secondary public IPs
  const placeholder = '__IPQC_PRIMARY_IP_TOKEN__';
  const protectedText = rawText.split(primaryIp).join(placeholder);
  const maskedOthers = maskIpsInText(protectedText, true);
  return maskedOthers.split(placeholder).join(primaryIp);
}

export function ExportActions({
  scanState,
  isLookupMode,
  disabled = false,
  focusPlatform,
  onOpenCliModal,
  bare = false,
}: ExportActionsProps) {
  const { showToast } = useUi();
  const shareCardRef = useRef<HTMLDivElement | null>(null);
  const shareDialogRef = useRef<HTMLDivElement | null>(null);
  const shareCloseBtnRef = useRef<HTMLButtonElement | null>(null);

  const [shareOpen, setShareOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'image' | 'markdown'>('image');
  const [mdViewMode, setMdViewMode] = useState<'preview' | 'source'>('preview');
  // P0 privacy default: ALWAYS mask IP by default in public shares; user opts in explicitly for VPS reviews
  const [revealTargetIp, setRevealTargetIp] = useState(false);
  const [exportingImg, setExportingImg] = useState(false);
  const [imgSuccess, setImgSuccess] = useState(false);
  const [mdSuccess, setMdSuccess] = useState(false);
  const pathname = usePathname() || '/';
  const analyticsPage = resolveAnalyticsPage(pathname);
  const shareMode = isLookupMode ? 'lookup' : 'self';

  const report = scanState.ipReport;
  const isScanning =
    scanState.phase === 'idle' ||
    scanState.phase === 'initializing' ||
    scanState.phase === 'probing';
  const ready = Boolean(report) && !disabled && !isScanning && scanState.phase === 'complete';
  const hasPlatformScope = useMemo(
    () => Boolean(focusPlatform) || Object.values(scanState.platforms).some(Boolean),
    [focusPlatform, scanState.platforms],
  );
  const pendingDimensions = useMemo(
    () => getPendingDimensions(scanState, { includeAiPlatforms: hasPlatformScope }),
    [scanState, hasPlatformScope],
  );
  const isProbingIncomplete = pendingDimensions.length > 0;

  useModalA11y({
    open: shareOpen && Boolean(report),
    containerRef: shareDialogRef,
    initialFocusRef: shareCloseBtnRef,
    onEscape: () => setShareOpen(false),
  });

  const primaryIp = report?.ip ?? scanState.targetIp ?? scanState.whoami?.ip ?? null;
  const shareDisplayIp = formatDisplayIp(primaryIp, !revealTargetIp);
  const dateLabel = formatDateOnly(scanState.completedAt ?? scanState.startedAt);
  const focusedAssessment =
    scanState.mode !== 'lookup' && focusPlatform
      ? (scanState.aiAssessments?.[focusPlatform] ?? null)
      : null;
  const cardScore = useMemo(
    () => resolveShareCardScore(scanState, focusPlatform),
    [scanState, focusPlatform],
  );

  const getSiteUrl = () => {
    if (typeof window !== 'undefined' && window.location.origin) {
      return window.location.origin;
    }
    return 'https://ipqc.cc';
  };

  // Generate public-safe Markdown card (directly leveraging prober's maskPrimaryIp / maskSecondaryIps)
  const publicMarkdown = useMemo(() => {
    if (!ready) return '';
    const baseMd = generateMarkdownCard(scanState, {
      siteUrl: getSiteUrl(),
      maskPrimaryIp: !revealTargetIp,
      maskSecondaryIps: true,
      includeEnvironment: false,
      focusPlatform,
    });
    return sanitizePublicText(baseMd, primaryIp, revealTargetIp);
  }, [ready, scanState, revealTargetIp, primaryIp, focusPlatform]);

  // Actual top 1-2 reasons from focused AI assessment (on AI pages) or score breakdown (on homepage)
  const actualReasons = useMemo(() => {
    if (!report) return [];
    if (focusedAssessment) {
      const negativeFactors = focusedAssessment.factors
        .filter((f) => f.impact < 0 || typeof f.hardCap === 'number')
        .sort((a, b) => a.impact - b.impact)
        .slice(0, 2)
        .map((f) => {
          const cleanLabel = sanitizePublicText(f.label, primaryIp, revealTargetIp);
          return typeof f.hardCap === 'number'
            ? `${cleanLabel}（上限 ≤ ${f.hardCap}）`
            : cleanLabel;
        });
      if (negativeFactors.length > 0) {
        return negativeFactors;
      }
      if (focusedAssessment.hardCapApplied) {
        return [
          sanitizePublicText(focusedAssessment.hardCapApplied.reason, primaryIp, revealTargetIp),
        ];
      }
      return ['综合环境信号自然，未见明显风控异常'];
    }
    if (report.score.insufficientEvidence) {
      return ['独立信号源不足，按中立原则不出总分'];
    }
    const items = report.score.breakdown
      .filter((b) => b.delta < 0 || typeof b.cap === 'number')
      .sort((a, b) => a.delta - b.delta)
      .slice(0, 2)
      .map((b) => (typeof b.cap === 'number' ? `${b.label}（上限 ≤ ${b.cap}）` : b.label));
    if (items.length === 0) {
      return report.anonymousNetwork?.overallState === 'partial_unavailable' ||
        report.dataFreshness.degraded
        ? ['本次已查询名单未见命中（部分在线来源本次未查询）']
        : ['未命中公开黑名单与匿名代理库'];
    }
    return items;
  }, [report, focusedAssessment, primaryIp, revealTargetIp]);

  // Clean core facts for the public PNG card (no personal browser settings!)
  const publicFacts = useMemo(() => {
    if (!report) return [];
    const nc = report.nativeCheck;
    const originText =
      nc.status === 'native'
        ? `登记与定位一致（${countryCodeToZhName(nc.locatedCountry)}）`
        : nc.status === 'broadcast' && nc.registeredCountry && nc.locatedCountry
          ? `登记在 ${countryCodeToZhName(nc.registeredCountry)} · 定位在 ${countryCodeToZhName(nc.locatedCountry)}`
          : nc.label;

    const blHitCount =
      typeof report.flags.blacklistHitCount === 'number'
        ? report.flags.blacklistHitCount
        : (report.flags.ipsumHits > 0 ? 1 : 0) + (report.flags.inBitwire ? 1 : 0);
    const blText =
      blHitCount > 0
        ? report.flags.blacklistSummary || `命中 ${blHitCount} 项黑名单`
        : '本次查询名单未见命中';

    const anonText = report.anonymousNetwork
      ? report.anonymousNetwork.headline
      : report.flags.isTor
        ? 'Tor 出口节点'
        : report.flags.isVpn
          ? report.flags.vpnProvider
            ? `商业 VPN (${report.flags.vpnProvider})`
            : '商业 VPN'
          : report.flags.isProxy
            ? '确认代理'
            : report.dataFreshness.degraded
              ? '部分来源本次未查询'
              : '未发现 Tor / VPN / 代理';

    const srcCount = report.geo.sourceCount ?? report.geo.sources.length;
    const geoText =
      srcCount <= 1
        ? '仅 1 个地理源'
        : report.geo.discrepancyLevel === 'country'
          ? '多库国家定位有分歧'
          : report.geo.discrepancyLevel === 'city'
            ? '国家一致 · 城市略有差异'
            : `${srcCount} 库一致`;

    const rows: Array<{ k: string; v: string; fullWidth?: boolean }> = [
      ...(focusedAssessment
        ? [
            {
              k: '基础 IP 纯净度',
              v: report.score.insufficientEvidence
                ? '证据不足'
                : `${report.score.value ?? '—'} / 100（${report.score.label}）`,
            },
          ]
        : []),
      { k: '网络类型', v: report.ipTypeLabel },
      { k: '归属登记', v: originText },
      { k: '黑名单', v: blText },
      { k: '匿名网络', v: anonText },
      { k: '多库归属地', v: geoText },
    ];
    if (report.neighbor.flaggedCount > 0) {
      rows.push({
        k: '同网段风险邻居',
        v: `${report.neighbor.flaggedCount} 个异常邻居`,
      });
    }
    if (report.ipTypeEvidence) {
      rows.push({
        k: '判定依据',
        v: sanitizePublicText(report.ipTypeEvidence, primaryIp, revealTargetIp),
        fullWidth: true,
      });
    }
    rows.push({
      k: 'PTR 反向解析',
      v: formatDisplayPtr(report.ptr, !revealTargetIp),
      fullWidth: true,
    });
    return rows;
  }, [report, focusedAssessment, primaryIp, revealTargetIp]);

  const triggerDownload = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const handleExportImage = async (forceDownload = false) => {
    const node = shareCardRef.current;
    if (!node || exportingImg) return;

    setExportingImg(true);
    try {
      node.classList.add('exporting-cert');
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );

      const isDark =
        document.documentElement.dataset.theme === 'dark' ||
        document.documentElement.classList.contains('dark');

      const blob = await toBlob(node, {
        pixelRatio: 2,
        cacheBust: true,
        skipFonts: true,
        fontEmbedCSS: '',
        backgroundColor: isDark ? '#060708' : '#EEF1F5',
      });

      if (!blob) throw new Error('生成图片失败');

      // Privacy-safe filename: NEVER leak raw IP in filename when masked!
      const dateStamp = formatCompactDateFile(scanState.completedAt ?? scanState.startedAt);
      const filename =
        revealTargetIp && primaryIp
          ? `ipqc-${primaryIp.replace(/[^a-zA-Z0-9._-]/g, '_')}.png`
          : `ipqc-report-${dateStamp}.png`;

      let copied = false;
      if (
        !forceDownload &&
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        typeof ClipboardItem !== 'undefined' &&
        typeof navigator.clipboard.write === 'function'
      ) {
        try {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
          copied = true;
        } catch {
          copied = false;
        }
      }

      if (copied) {
        trackEvent('share_export', {
          page: analyticsPage,
          format: 'png_copy',
          mask_ip: !revealTargetIp,
          mode: shareMode,
        });
        showToast('已复制 2× 高清质检图，可直接 Ctrl/Cmd+V 粘贴');
      } else {
        trackEvent('share_export', {
          page: analyticsPage,
          format: 'png_download',
          mask_ip: !revealTargetIp,
          mode: shareMode,
        });
        triggerDownload(blob, filename);
        showToast(`已下载高清质检图 ${filename}`);
      }

      setImgSuccess(true);
      setTimeout(() => setImgSuccess(false), 1800);
    } catch {
      showToast('导出图片失败，可切换到 Markdown 评测卡复制', 'warn');
    } finally {
      node.classList.remove('exporting-cert');
      setExportingImg(false);
    }
  };

  const handleCopyMarkdown = async () => {
    if (!publicMarkdown) return;
    try {
      await navigator.clipboard.writeText(publicMarkdown);
      trackEvent('share_export', {
        page: analyticsPage,
        format: 'markdown_copy',
        mask_ip: !revealTargetIp,
        mode: shareMode,
      });
      setMdSuccess(true);
      showToast(
        revealTargetIp
          ? '已复制 Markdown 评测卡（已显示目标 IP）'
          : '已复制 Markdown 评测卡（IP 已默认脱敏）',
      );
      setTimeout(() => setMdSuccess(false), 1800);
    } catch {
      setActiveTab('markdown');
      setMdViewMode('source');
      setShareOpen(true);
      showToast('浏览器限制自动复制，已为你打开源码框便于手动复制', 'info');
    }
  };

  const platformSummaryList = (['claude', 'chatgpt', 'gemini'] as PlatformId[]).map((id) => ({
    id,
    name: id === 'claude' ? 'Claude' : id === 'chatgpt' ? 'ChatGPT' : 'Gemini',
    verdict: scanState.platforms[id],
  }));

  const geoLine = report
    ? [
        report.geo.primary.countryName || countryCodeToZhName(report.geo.primary.countryCode),
        report.geo.primary.city || report.geo.primary.region,
      ]
        .filter(Boolean)
        .join(' · ')
    : '';

  const asnLine =
    report && (report.asn.asn || report.asn.org)
      ? [report.asn.asn ? `AS${report.asn.asn}` : null, report.asn.org].filter(Boolean).join(' ')
      : '';

  return (
    <>
      <div
        data-export-hide="true"
        data-seo-protect="ipqc-export-actions"
        className={bare ? 'flex flex-wrap items-center gap-2' : 'mt-auto flex flex-wrap items-center gap-2 border-t pt-3.5'}
        style={bare ? undefined : { borderColor: 'var(--border-default)' }}
      >
        {/* Primary CTA: Open Unified Share Modal (PNG + Markdown + Privacy Toggle) */}
        <button
          type="button"
          disabled={!ready}
          title={ready ? '预览并导出高清质检图或 Markdown 卡' : '全部通道核验完成后解锁分享'}
          onClick={() => {
            setActiveTab('image');
            setMdViewMode('preview');
            setShareOpen(true);
            trackEvent('share_modal_open', { page: analyticsPage, mode: shareMode });
          }}
          className="inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-[10px] border px-4 text-[13px] font-semibold whitespace-nowrap transition-all duration-170 hover:-translate-y-[1px] hover:shadow-[0_6px_16px_-8px_rgba(0,0,0,0.45)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:translate-y-0 disabled:hover:shadow-none"
          style={{
            borderColor: 'var(--bg-inverse)',
            background: 'var(--bg-inverse)',
            color: 'var(--ink-inverse)',
          }}
        >
          <Share2 className="h-3.5 w-3.5" />
          <span>{isScanning ? '核验完成后可分享' : '分享结果'}</span>
        </button>

        {/* Quick secondary action: copy public-safe Markdown directly */}
        <button
          type="button"
          disabled={!ready}
          title={ready ? '一键复制公开脱敏 Markdown 评测卡' : '全部通道核验完成后解锁复制'}
          onClick={handleCopyMarkdown}
          className="inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-[10px] border px-3.5 text-[13px] font-medium whitespace-nowrap transition-all duration-170 hover:bg-[var(--bg-elevated)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45"
          style={
            mdSuccess
              ? {
                  borderColor: 'var(--tone-ok)',
                  background: 'var(--tone-ok-bg)',
                  color: 'var(--tone-ok)',
                }
              : {
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-paper)',
                  color: 'var(--ink-primary)',
                }
          }
        >
          {mdSuccess ? (
            <Check className="h-3.5 w-3.5" strokeWidth={2.6} />
          ) : (
            <ClipboardCopy className="h-3.5 w-3.5" />
          )}
          <span>{mdSuccess ? '已复制 Markdown' : '复制 Markdown 卡'}</span>
        </button>

        {/* Web vs CLI Linkage CTA — ONLY shown in self mode! Hidden completely in lookup mode */}
        {!isLookupMode && onOpenCliModal ? (
          <button
            type="button"
            onClick={onOpenCliModal}
            className="inline-flex h-9 cursor-pointer items-center justify-center gap-2 rounded-[10px] border px-3.5 text-[13px] font-medium whitespace-nowrap transition-all duration-170 hover:-translate-y-[1px] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)] active:scale-[0.98] sm:ml-auto"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
              color: 'var(--ink-primary)',
            }}
          >
            <Terminal className="h-3.5 w-3.5" style={{ color: 'var(--ink-secondary)' }} />
            <span>网页 vs 终端出口对比</span>
          </button>
        ) : null}
      </div>

      {/* ==================== Unified Share Modal (WYSIWYG Clean PNG + Markdown) ==================== */}
      <AnimatePresence>
        {shareOpen && report ? (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-0 z-85 flex items-center justify-center p-3 sm:p-4"
            style={{
              background: 'rgba(8, 9, 11, 0.54)',
              backdropFilter: 'blur(5px)',
            }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="share-modal-title"
            data-replay-block=""
            onClick={(e) => {
              if (e.target === e.currentTarget) setShareOpen(false);
            }}
          >
            <motion.div
              ref={shareDialogRef}
              tabIndex={-1}
              initial={{ opacity: 0, y: 12, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.98 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              className="flex max-h-[90vh] w-full max-w-[660px] flex-col overflow-hidden outline-none"
              style={{
                background: 'var(--bg-paper)',
                border: '1px solid var(--border-default)',
                borderRadius: 'var(--r-cert)',
                boxShadow: 'var(--shadow-float)',
              }}
            >
              {/* Modal Header */}
              <div
                className="flex items-center justify-between gap-3 border-b px-4 py-3"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-elevated)',
                }}
              >
                <div className="flex items-center gap-2">
                  <h3 id="share-modal-title" className="font-serif-qc m-0 text-[15px] font-bold">
                    分享质检结果
                  </h3>
                  <div
                    className="inline-flex rounded-full border p-[2px]"
                    style={{
                      background: 'var(--bg-subtle)',
                      borderColor: 'var(--border-default)',
                    }}
                    role="tablist"
                    aria-label="分享格式"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === 'image'}
                      onClick={() => setActiveTab('image')}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-0.5 text-[11.5px] font-medium transition-colors"
                      style={{
                        background: activeTab === 'image' ? 'var(--bg-paper)' : 'transparent',
                        color:
                          activeTab === 'image' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                      }}
                    >
                      <ImageIcon className="h-3 w-3" />
                      <span>质检图</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === 'markdown'}
                      onClick={() => setActiveTab('markdown')}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-0.5 text-[11.5px] font-medium transition-colors"
                      style={{
                        background: activeTab === 'markdown' ? 'var(--bg-paper)' : 'transparent',
                        color:
                          activeTab === 'markdown' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                      }}
                    >
                      <FileText className="h-3 w-3" />
                      <span>Markdown 评测卡</span>
                    </button>
                  </div>
                </div>

                <button
                  ref={shareCloseBtnRef}
                  type="button"
                  onClick={() => setShareOpen(false)}
                  aria-label="关闭分享弹窗"
                  className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-md hover:bg-[var(--bg-subtle)]"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Privacy Switch Banner */}
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 text-[12px]"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-paper)',
                }}
              >
                <label className="inline-flex cursor-pointer items-center gap-2 select-none">
                  <input
                    type="checkbox"
                    checked={revealTargetIp}
                    onChange={(e) => setRevealTargetIp(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[var(--ink-primary)]"
                  />
                  <span style={{ color: 'var(--ink-primary)' }}>
                    验收 VPS：在分享内容中显示目标 IP
                  </span>
                </label>
                <span
                  className="inline-flex items-center gap-1 text-[11px]"
                  style={{ color: 'var(--tone-ok)' }}
                >
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                  <span>不含本机浏览器设置与 WebRTC 第二 IP</span>
                </span>
              </div>

              {/* Preview Body */}
              <div className="flex-1 overflow-y-auto p-4">
                {activeTab === 'image' ? (
                  <div>
                    <div
                      ref={shareCardRef}
                      className="cert-export-frame"
                      style={
                        {
                          '--active-tone': cardScore.toneVar,
                          '--active-tone-bg': cardScore.bgVar,
                          '--active-vivid': cardScore.vividVar,
                        } as React.CSSProperties
                      }
                    >
                      {/* Clean Public Share Card (Zero personal browser hints, zero fake serial, zero elapsed seconds) */}
                      <div
                        className="overflow-hidden rounded-[14px] border"
                        style={{
                          background: 'var(--bg-paper)',
                          borderColor: 'var(--border-default)',
                        }}
                      >
                        {/* Top Bar */}
                        <div
                          className="flex items-center justify-between gap-3 border-b px-4 py-2.5 text-[11.5px]"
                          style={{
                            borderColor: 'var(--border-default)',
                            background: 'var(--bg-elevated)',
                            color: 'var(--ink-muted)',
                          }}
                        >
                          <span className="inline-flex items-center gap-2">
                            <strong
                              className="font-mono-qc text-[12.5px]"
                              style={{ color: 'var(--ink-primary)' }}
                            >
                              ipqc.cc
                            </strong>
                            <span>{cardScore.titleText}</span>
                          </span>
                          {dateLabel ? <span className="font-mono-qc">{dateLabel}</span> : null}
                        </div>

                        {/* Identity + Score */}
                        <div
                          className="flex flex-wrap items-center justify-between gap-4 border-b px-4 py-4"
                          style={{ borderColor: 'var(--border-default)' }}
                        >
                          <div className="min-w-0 flex-1">
                            <div
                              className="font-mono-qc truncate text-[20px] font-bold tracking-[-0.02em]"
                              style={{ color: 'var(--ink-primary)' }}
                            >
                              {shareDisplayIp}
                            </div>
                            <div
                              className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]"
                              style={{ color: 'var(--ink-secondary)' }}
                            >
                              <span>
                                {countryCodeToFlag(report.geo.primary.countryCode)} {geoLine}
                              </span>
                              {asnLine ? (
                                <span
                                  className="font-mono-qc text-[11.5px]"
                                  style={{ color: 'var(--ink-muted)' }}
                                >
                                  {asnLine}
                                </span>
                              ) : null}
                            </div>
                            <div
                              className="mt-2 text-[11.5px]"
                              style={{ color: 'var(--ink-secondary)' }}
                            >
                              主要依据：{actualReasons.join(' · ')}
                            </div>
                          </div>

                          <div
                            className="flex shrink-0 flex-col items-end rounded-xl border px-3.5 py-2.5"
                            style={{
                              borderColor: 'var(--border-default)',
                              background: 'var(--bg-elevated)',
                            }}
                          >
                            {cardScore.scoreHeading ? (
                              <span
                                className="mb-0.5 text-[10px] font-medium"
                                style={{ color: 'var(--ink-muted)' }}
                              >
                                {cardScore.scoreHeading}
                              </span>
                            ) : null}
                            <div className="flex items-baseline gap-1">
                              <span
                                className="font-display-num text-[32px] leading-none font-bold"
                                style={{ color: cardScore.toneVar }}
                              >
                                {cardScore.scoreValue}
                              </span>
                              {cardScore.showOutOf100 ? (
                                <span
                                  className="font-mono-qc text-[11px]"
                                  style={{ color: 'var(--ink-muted)' }}
                                >
                                  / 100
                                </span>
                              ) : null}
                            </div>
                            <span
                              className="mt-1 rounded-full px-2 py-[2px] text-[11px] font-semibold"
                              style={{ background: cardScore.bgVar, color: cardScore.toneVar }}
                            >
                              {cardScore.badgeText}
                            </span>
                          </div>
                        </div>

                        {/* Core Facts Grid */}
                        <div
                          className="grid grid-cols-1 gap-x-6 gap-y-1.5 border-b px-4 py-3 text-[12px] sm:grid-cols-2"
                          style={{ borderColor: 'var(--border-default)' }}
                        >
                          {publicFacts.map((row) => (
                            <div
                              key={row.k}
                              className={`flex items-baseline justify-between gap-2 ${row.fullWidth ? 'sm:col-span-2' : ''}`}
                            >
                              <span className="shrink-0" style={{ color: 'var(--ink-muted)' }}>
                                {row.k}
                              </span>
                              <span
                                className={`${row.fullWidth ? 'break-words' : 'truncate'} text-right font-medium`}
                                style={{ color: 'var(--ink-primary)' }}
                                title={row.v}
                              >
                                {row.v}
                              </span>
                            </div>
                          ))}
                        </div>

                        {/* Platform / Purity Summary (AI section only shown when platform scope active) */}
                        {isLookupMode ? (
                          <div className="px-4 py-3">
                            <p className="m-0 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              {hasPlatformScope
                                ? '指定 IP 查询仅评估基础 IP 纯净度；Claude / ChatGPT / Gemini 等 AI 平台检测需使用本机出口实测。'
                                : '指定 IP 查询仅评估基础 IP 纯净度与网络属性，不含本机多站分流与本地环境实测。'}
                            </p>
                          </div>
                        ) : !hasPlatformScope ? (
                          <div className="px-4 py-3">
                            <p className="m-0 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              基于公开信誉库与本机多站出口及网络环境实测，仅供日常风控自查参考。
                            </p>
                            {isProbingIncomplete ? (
                              <p
                                className="m-0 mt-1.5 text-[10.5px]"
                                style={{ color: 'var(--tone-warn)' }}
                              >
                                注：导出时以下维度尚未完成：{pendingDimensions.join('、')}。
                              </p>
                            ) : null}
                          </div>
                        ) : (
                          <div className="px-4 py-3">
                            <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
                              <span className="font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                                AI 平台 · 网络层面
                              </span>
                              <span style={{ color: 'var(--ink-muted)' }}>{PLATFORM_DISCLAIMER}</span>
                            </div>
                            <div className="grid grid-cols-3 gap-2">
                              {platformSummaryList.map((p) => {
                                const visual = getPlatformVisualStyle(p.verdict);
                                const pill = {
                                  background: visual.bg,
                                  color: visual.color,
                                };
                                const webEp = p.verdict?.endpoints?.find((e) => e.role === '网页端');
                                const apiEp = p.verdict?.endpoints?.find((e) => e.role === 'API 接口');
                                const latParts: string[] = [];
                                if (webEp?.reachable && webEp.latencyMs !== null) {
                                  latParts.push(`网页 ${formatEndpointLatency(webEp.latencyMs, true)}`);
                                }
                                if (apiEp?.reachable && apiEp.latencyMs !== null) {
                                  latParts.push(`API ${formatEndpointLatency(apiEp.latencyMs, true)}`);
                                }
                                const subMeta = latParts.join(' · ');

                                return (
                                  <div
                                    key={p.id}
                                    className="flex flex-col gap-1 rounded-lg border px-2.5 py-2"
                                    style={{
                                      borderColor: 'var(--border-default)',
                                      background: 'var(--bg-elevated)',
                                    }}
                                  >
                                    <div className="flex items-center justify-between gap-1">
                                      <span
                                        className="text-[11.5px] font-semibold"
                                        style={{ color: 'var(--ink-primary)' }}
                                      >
                                        {p.name}
                                      </span>
                                      {p.verdict?.seenCountry ? (
                                        <span
                                          className="font-mono-qc text-[10px]"
                                          style={{ color: 'var(--ink-muted)' }}
                                        >
                                          {p.verdict.seenCountry}
                                        </span>
                                      ) : null}
                                    </div>
                                    <span
                                      className="inline-flex w-fit rounded-full px-1.5 py-[1px] text-[10px] font-semibold"
                                      style={pill}
                                    >
                                      {p.verdict
                                        ? getPlatformDisplayLabel(p.verdict)
                                        : PLATFORM_STATUS_LABELS.unavailable}
                                    </span>
                                    {subMeta ? (
                                      <span
                                        className="font-mono-qc truncate text-[9.5px]"
                                        style={{ color: 'var(--ink-muted)' }}
                                      >
                                        {subMeta}
                                      </span>
                                    ) : null}
                                  </div>
                                );
                              })}
                            </div>
                            {isProbingIncomplete ? (
                              <p
                                className="m-0 mt-2 text-[10.5px]"
                                style={{ color: 'var(--tone-warn)' }}
                              >
                                注：导出时以下维度尚未完成：{pendingDimensions.join('、')}。
                              </p>
                            ) : null}
                          </div>
                        )}

                        {/* Attribution Footer */}
                        <div
                          className="flex items-center justify-between gap-3 border-t px-4 py-2 text-[10.5px]"
                          style={{
                            borderColor: 'var(--border-default)',
                            background: 'var(--bg-elevated)',
                            color: 'var(--ink-muted)',
                          }}
                        >
                          <span>ipqc.cc · 评分算法公开 · 免验证</span>
                          <span className="font-mono-qc">IP Geolocation by DB-IP</span>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div
                    className="overflow-hidden rounded-[12px] border"
                    style={{
                      background: 'var(--bg-elevated)',
                      borderColor: 'var(--border-default)',
                    }}
                  >
                    <div
                      className="flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2"
                      style={{
                        borderColor: 'var(--border-default)',
                        background: 'var(--bg-paper)',
                      }}
                    >
                      <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {mdViewMode === 'preview'
                          ? '渲染预览（复制与下载仍为标准 Markdown）'
                          : 'Markdown 源码（可直接粘贴至论坛或文档）'}
                      </span>
                      <div
                        className="inline-flex rounded-full border p-[2px]"
                        style={{
                          background: 'var(--bg-subtle)',
                          borderColor: 'var(--border-default)',
                        }}
                        role="tablist"
                        aria-label="Markdown 显示模式"
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={mdViewMode === 'preview'}
                          onClick={() => setMdViewMode('preview')}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors"
                          style={{
                            background:
                              mdViewMode === 'preview' ? 'var(--bg-paper)' : 'transparent',
                            color:
                              mdViewMode === 'preview'
                                ? 'var(--ink-primary)'
                                : 'var(--ink-secondary)',
                          }}
                        >
                          <Eye className="h-3 w-3" />
                          <span>预览</span>
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={mdViewMode === 'source'}
                          onClick={() => setMdViewMode('source')}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors"
                          style={{
                            background:
                              mdViewMode === 'source' ? 'var(--bg-paper)' : 'transparent',
                            color:
                              mdViewMode === 'source'
                                ? 'var(--ink-primary)'
                                : 'var(--ink-secondary)',
                          }}
                        >
                          <Code2 className="h-3 w-3" />
                          <span>源码</span>
                        </button>
                      </div>
                    </div>

                    {mdViewMode === 'preview' ? (
                      <div className="max-h-[52vh] overflow-y-auto p-3.5 sm:p-4">
                        <MarkdownCardPreview markdown={publicMarkdown} />
                      </div>
                    ) : (
                      <pre
                        className="font-mono-qc m-0 max-h-[52vh] overflow-auto p-3.5 text-[12px] leading-[1.6] whitespace-pre-wrap"
                        style={{
                          background: 'var(--bg-elevated)',
                          color: 'var(--ink-primary)',
                        }}
                      >
                        {publicMarkdown}
                      </pre>
                    )}
                  </div>
                )}
              </div>

              {/* Modal Footer Actions */}
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-elevated)',
                }}
              >
                <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {revealTargetIp
                    ? '当前已显示目标 IP（适合 VPS 验收晒单）'
                    : '默认脱敏模式：不暴露完整 IP 地址'}
                </span>

                {activeTab === 'image' ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={exportingImg}
                      onClick={() => handleExportImage(true)}
                      className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-[12px] font-semibold transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                      style={{
                        borderColor: 'var(--border-default)',
                        background: 'var(--bg-paper)',
                        color: 'var(--ink-primary)',
                      }}
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>下载 PNG</span>
                    </button>
                    <button
                      type="button"
                      disabled={exportingImg}
                      onClick={() => handleExportImage(false)}
                      className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-[12px] font-semibold transition-opacity hover:opacity-90 disabled:opacity-50"
                      style={
                        imgSuccess
                          ? { background: 'var(--tone-ok)', color: '#fff' }
                          : { background: 'var(--bg-inverse)', color: 'var(--ink-inverse)' }
                      }
                    >
                      {exportingImg ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : imgSuccess ? (
                        <Check className="h-3.5 w-3.5" strokeWidth={2.5} />
                      ) : (
                        <ImageIcon className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {exportingImg ? '生成中…' : imgSuccess ? '已复制图片' : '复制质检图'}
                      </span>
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const dateStamp = formatCompactDateFile(
                          scanState.completedAt ?? scanState.startedAt,
                        );
                        const mdFilename =
                          revealTargetIp && primaryIp
                            ? `ipqc-${primaryIp.replace(/[^a-zA-Z0-9._-]/g, '_')}.md`
                            : `ipqc-report-${dateStamp}.md`;
                        const blob = new Blob([publicMarkdown], {
                          type: 'text/markdown;charset=utf-8',
                        });
                        triggerDownload(blob, mdFilename);
                        showToast(`已下载 ${mdFilename}`);
                      }}
                      className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-[12px] font-semibold transition-colors hover:bg-[var(--bg-subtle)]"
                      style={{
                        borderColor: 'var(--border-default)',
                        background: 'var(--bg-paper)',
                        color: 'var(--ink-primary)',
                      }}
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>下载 .md</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCopyMarkdown}
                      className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-[12px] font-semibold transition-opacity hover:opacity-90"
                      style={{ background: 'var(--bg-inverse)', color: 'var(--ink-inverse)' }}
                    >
                      <ClipboardCopy className="h-3.5 w-3.5" />
                      <span>一键复制</span>
                    </button>
                  </div>
                )}
              </div>
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </>
  );
}
