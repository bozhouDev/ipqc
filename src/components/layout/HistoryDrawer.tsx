'use client';

import { AnimatePresence, motion } from 'framer-motion';
import { ArrowUpRight, Check, Clock, Copy, Trash2, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useUi } from '@/components/layout/ToastProvider';
import {
  countryCodeToFlag,
  countryCodeToZhName,
  formatDisplayIp,
  getTierMeta,
} from '@/components/ui/theme-tokens';
import { useModalA11y } from '@/components/ui/use-modal-a11y';
import { bucketHistoryCount, trackEvent } from '@/lib/analytics/client';
import { getActiveExperimentSpec, subscribeActiveRuntimeConfig } from '@/lib/analytics/entry-trial';
import {
  getAllowedAutoBaselineExpKeys,
  getSafeLocalStorage,
  subscribeRetentionCohortChange,
} from '@/lib/analytics/retention-cohort';
import { subscribeRuntimeExperimentsState } from '@/lib/analytics/runtime-experiments';
import {
  clearHistory,
  getHistoryEntryEnvBadges,
  readHistoryState,
  readEffectiveBaseline,
  type EffectiveBaselineResult,
} from '@/lib/probes/history';
import { SCORING_MODEL_VERSION } from '@/lib/scoring/rules-metadata';
import type { HistoryEntry } from '@/types/ipqc';

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffMin = Math.floor((Date.now() - ts) / 60000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return `${diffDay} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function HistoryDrawer() {
  const { historyOpen } = useUi();

  return (
    <AnimatePresence>
      {historyOpen ? <HistoryDrawerModal key="ipqc-history-modal" /> : null}
    </AnimatePresence>
  );
}

function HistoryDrawerModal() {
  const {
    historyOpen,
    closeHistory,
    historyVersion,
    bumpHistory,
    showToast,
    maskIp,
    maskIpReady,
    requestInPageLookup,
  } = useUi();
  const pathname = usePathname() || '/';
  const router = useRouter();
  const effectiveMaskIp = maskIpReady ? maskIp : true;

  const [paused, setPaused] = useState(false);
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [effectiveBaseline, setEffectiveBaseline] = useState<EffectiveBaselineResult>({
    kind: 'none',
    entry: null,
  });
  const [confirmClear, setConfirmClear] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const clearTriggerRef = useRef<HTMLButtonElement | null>(null);
  const cancelClearRef = useRef<HTMLButtonElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const syncState = () => {
      const storage = getSafeLocalStorage();
      const { entries: loaded, status } = readHistoryState(storage);
      setPaused(status === 'paused');
      setEntries(loaded);
      const hbSpec = getActiveExperimentSpec('home_baseline');
      const allowed = getAllowedAutoBaselineExpKeys(hbSpec, storage);
      setEffectiveBaseline(readEffectiveBaseline({ storage, allowedAutoExpKeys: allowed }));
      return loaded;
    };
    const loaded = syncState();
    if (historyOpen) {
      trackEvent('history_open', {
        entry_count_bucket: bucketHistoryCount(loaded.length),
      });
    }
    const u1 = subscribeActiveRuntimeConfig(syncState);
    const u2 = subscribeRuntimeExperimentsState(syncState);
    const u3 = subscribeRetentionCohortChange(syncState);
    return () => {
      u1();
      u2();
      u3();
    };
  }, [historyOpen, historyVersion]);

  useEffect(() => {
    if (!historyOpen) {
      setConfirmClear(false);
      setCopiedId(null);
    }
  }, [historyOpen]);

  useEffect(() => {
    if (!historyOpen || !confirmClear) return;
    const raf = window.requestAnimationFrame(() => {
      cancelClearRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [historyOpen, confirmClear]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useModalA11y({
    open: historyOpen,
    containerRef: dialogRef,
    initialFocusRef: closeBtnRef,
    onEscape: () => {
      if (confirmClear) {
        setConfirmClear(false);
        window.requestAnimationFrame(() => clearTriggerRef.current?.focus());
      } else {
        closeHistory();
      }
    },
  });

  const handleConfirmClear = () => {
    const ok = clearHistory();
    if (!ok) {
      showToast('清空失败，请检查浏览器存储权限', 'warn');
      return;
    }
    setEntries([]);
    setEffectiveBaseline({ kind: 'none', entry: null });
    setConfirmClear(false);
    bumpHistory();
    trackEvent('history_clear');
    showToast('已清空本机浏览器检测历史', 'info');
  };

  const handleCopyEntryIp = async (entry: HistoryEntry) => {
    try {
      await navigator.clipboard.writeText(entry.ip);
      setCopiedId(entry.id);
      showToast(effectiveMaskIp ? '已复制完整 IP' : '已复制 IP');
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedId((prev) => (prev === entry.id ? null : prev));
      }, 1400);
    } catch {
      showToast('复制失败，请检查浏览器权限或使用 HTTPS', 'warn');
    }
  };

  const latest = entries[0] ?? null;
  const latestScore = latest?.score ?? null;
  const latestModelVersion = latest?.modelVersion?.trim() || SCORING_MODEL_VERSION;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2 }}
      className="fixed inset-0 z-80 flex items-center justify-center p-4"
      style={{
        background: 'rgba(8, 9, 11, 0.5)',
        backdropFilter: 'blur(4px)',
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="ipqc-history-title"
      data-replay-block=""
      onClick={(e) => {
        if (e.target === e.currentTarget) closeHistory();
      }}
    >
      <motion.div
        ref={dialogRef}
        tabIndex={-1}
        initial={{ opacity: 0, y: 14, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 10, scale: 0.98 }}
        transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
        className="w-full max-w-[580px] overflow-hidden outline-none"
        style={{
          background: 'var(--bg-paper)',
          border: '1px solid var(--border-default)',
          borderRadius: 'var(--r-cert)',
          boxShadow: 'var(--shadow-float)',
        }}
      >
        <div
          className="flex items-center justify-between px-4.5 py-3.5"
          style={{
            borderBottom: '1px solid var(--border-default)',
            background: 'var(--bg-elevated)',
          }}
        >
          <div>
            <h3
              id="ipqc-history-title"
              className="font-serif-qc m-0 text-[16px] font-bold"
              style={{ color: 'var(--ink-primary)' }}
            >
              本地质检历史对比
            </h3>
            <Link href="/compare" onClick={closeHistory}
              className="text-sm font-semibold text-[var(--tone-tier4)] hover:underline">
              {effectiveBaseline.kind === 'manual' && effectiveBaseline.entry
                ? `当前对照：手动保存（${new Date(effectiveBaseline.entry.timestamp).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })}）→ 去对比`
                : effectiveBaseline.kind === 'auto' && effectiveBaseline.entry
                  ? `当前对照：本机自动留作对照（${effectiveBaseline.savedDay ?? new Date(effectiveBaseline.entry.timestamp).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })}，非手动确认正常）→ 去管理`
                  : paused ? '自动留档已关闭' : '与上次检测对比'}
            </Link>
            <p className="m-0 mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
              仅保存在当前浏览器本地，不上传服务器 · 换节点或调整设置后可随时比对前后变化
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={closeHistory}
            aria-label="关闭历史记录"
            className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-[var(--bg-subtle)]"
            style={{ color: 'var(--ink-muted)' }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[65vh] overflow-y-auto p-4.5">
          {entries.length === 0 ? (
            <div
              className="flex flex-col items-center justify-center rounded-lg border border-dashed py-10 text-center"
              style={{ borderColor: 'var(--border-dashed)', color: 'var(--ink-muted)' }}
            >
              <Clock className="mb-2 h-6 w-6 opacity-60" />
              <p className="m-0 text-[13px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                尚无本地检测记录
              </p>
              <p className="m-0 mt-1 text-[12px]">
                {paused ? '自动留档已关闭，可在首页「管理」里开启。' : '有效本机自检会自动留档。换网后重新检测，即可查看变化。'}
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {entries.map((entry, idx) => {
                const tier = getTierMeta(entry.grade);
                const delta =
                  idx > 0 && latestScore !== null && entry.score !== null &&
                  latest?.modelVersion && entry.modelVersion === latest.modelVersion
                    ? latestScore - entry.score
                    : null;
                const envBadges = getHistoryEntryEnvBadges(
                  entry,
                  idx > 0,
                  latestModelVersion,
                );

                return (
                  <div
                    key={entry.id}
                    className="flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 transition-colors hover:border-[var(--border-strong)]"
                    style={{
                      borderColor: 'var(--border-default)',
                      background: 'var(--bg-elevated)',
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className="font-mono-qc text-[13.5px] font-bold"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {formatDisplayIp(entry.ip, effectiveMaskIp)}
                        </span>
                        {idx === 0 ? (
                          <span
                            className="rounded px-1.5 py-0.5 text-[10.5px] font-semibold"
                            style={{
                              background: 'var(--tone-ok-bg)',
                              color: 'var(--tone-ok)',
                            }}
                          >
                            最新
                          </span>
                        ) : delta !== null ? (
                          <span
                            className="font-mono-qc rounded px-1.5 py-0.5 text-[10.5px] font-semibold"
                            style={{
                              background:
                                delta > 0
                                  ? 'var(--tone-ok-bg)'
                                  : delta < 0
                                    ? 'var(--tone-warn-bg)'
                                    : 'var(--tone-neutral-bg)',
                              color:
                                delta > 0
                                  ? 'var(--tone-ok)'
                                  : delta < 0
                                    ? 'var(--tone-warn)'
                                    : 'var(--tone-neutral)',
                            }}
                          >
                            最新较此 {delta > 0 ? `+${delta}` : delta}
                          </span>
                        ) : null}
                      </div>
                      <div
                        className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        <span>{formatRelativeTime(entry.timestamp)}</span>
                        <span>·</span>
                        <span>
                          {countryCodeToFlag(entry.countryCode)}{' '}
                          {entry.countryName || countryCodeToZhName(entry.countryCode)}
                        </span>
                        <span>·</span>
                        <span>{entry.ipTypeLabel}</span>
                        {entry.asnOrg ? (
                          <>
                            <span>·</span>
                            <span className="max-w-[180px] truncate">{entry.asnOrg}</span>
                          </>
                        ) : null}
                      </div>
                      {envBadges.length > 0 ? (
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          {envBadges.map((b) => (
                            <span
                              key={b}
                              className="rounded px-1.5 py-[1px] text-[10.5px]"
                              style={{
                                background: 'var(--tone-warn-bg)',
                                color: 'var(--tone-warn)',
                              }}
                            >
                              {b}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
                      <div className="text-right">
                        <div
                          className="font-serif-qc tabular-nums-qc text-[20px] leading-none font-bold"
                          style={{ color: tier.toneVar }}
                        >
                          {entry.score !== null ? entry.score : '—'}
                        </div>
                        <div
                          className="mt-0.5 text-[10.5px] font-medium"
                          style={{ color: tier.toneVar }}
                        >
                          {tier.gradeLabel}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleCopyEntryIp(entry)}
                          title={effectiveMaskIp ? '复制完整 IP' : '复制 IP 地址'}
                          aria-label={effectiveMaskIp ? '复制完整 IP' : '复制 IP 地址'}
                          className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-md border transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-paper)]"
                          style={
                            copiedId === entry.id
                              ? {
                                  borderColor: 'var(--tone-ok)',
                                  background: 'var(--tone-ok-bg)',
                                  color: 'var(--tone-ok)',
                                }
                              : {
                                  borderColor: 'var(--border-default)',
                                  color: 'var(--ink-secondary)',
                                }
                          }
                        >
                          {copiedId === entry.id ? (
                            <Check className="h-3.5 w-3.5" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                        {effectiveMaskIp ? (
                          <button
                            type="button"
                            onClick={() => {
                              requestInPageLookup(entry.ip);
                              closeHistory();
                              if (pathname !== '/') {
                                router.push('/');
                              }
                            }}
                            title="重新检测此 IP"
                            aria-label="重新检测此 IP"
                            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-md border transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-paper)]"
                            style={{
                              borderColor: 'var(--border-default)',
                              color: 'var(--ink-secondary)',
                            }}
                          >
                            <ArrowUpRight className="h-3.5 w-3.5" />
                          </button>
                        ) : (
                          <Link
                            href={`/?ip=${encodeURIComponent(entry.ip)}`}
                            onClick={closeHistory}
                            title="重新检测此 IP"
                            aria-label="重新检测此 IP"
                            className="flex h-9 w-9 items-center justify-center rounded-md border transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-paper)]"
                            style={{
                              borderColor: 'var(--border-default)',
                              color: 'var(--ink-secondary)',
                            }}
                          >
                            <ArrowUpRight className="h-3.5 w-3.5" />
                          </Link>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {entries.length > 0 ? (
          confirmClear ? (
            <div
              className="flex flex-wrap items-center justify-between gap-2.5 px-4.5 py-2.5 text-[12px]"
              style={{
                borderTop: '1px solid var(--border-default)',
                background: 'var(--tone-warn-bg)',
                color: 'var(--ink-primary)',
              }}
              role="group"
              aria-label="确认清空检测记录"
            >
              <span className="min-w-0 flex-1 text-[11.5px] leading-snug">
                确定清空 {entries.length} 条检测记录？
                {effectiveBaseline.kind === 'manual'
                  ? '已手动保存的对照也会一并删除，删除后无法恢复。'
                  : effectiveBaseline.kind === 'auto'
                    ? '本机自动留作对照也会一并删除，删除后无法恢复。'
                    : '删除后无法恢复。'}
              </span>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  ref={cancelClearRef}
                  type="button"
                  onClick={() => {
                    setConfirmClear(false);
                    window.requestAnimationFrame(() => clearTriggerRef.current?.focus());
                  }}
                  className="inline-flex h-9 cursor-pointer items-center rounded-md border px-3 text-[12px] font-medium transition-colors hover:bg-[var(--bg-subtle)]"
                  style={{
                    borderColor: 'var(--border-default)',
                    background: 'var(--bg-paper)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleConfirmClear}
                  className="inline-flex h-9 cursor-pointer items-center rounded-md px-3 text-[12px] font-semibold transition-opacity hover:opacity-90"
                  style={{
                    background: 'var(--tone-bad)',
                    color: '#fff',
                  }}
                >
                  确认清空
                </button>
              </div>
            </div>
          ) : (
            <div
              className="flex flex-wrap items-center justify-between gap-2 px-4.5 py-2.5 text-[11.5px]"
              style={{
                borderTop: '1px solid var(--border-default)',
                background: 'var(--bg-elevated)',
                color: 'var(--ink-muted)',
              }}
            >
              <span>共保存 {entries.length} 条记录（最多保留 30 条）</span>
              <button
                ref={clearTriggerRef}
                type="button"
                onClick={() => setConfirmClear(true)}
                className="inline-flex h-9 cursor-pointer items-center gap-1 rounded px-2.5 text-[11.5px] font-medium transition-colors hover:bg-[var(--tone-bad-bg)] hover:text-[var(--tone-bad)]"
              >
                <Trash2 className="h-3 w-3" />
                <span>清空记录</span>
              </button>
            </div>
          )
        ) : null}
      </motion.div>
    </motion.div>
  );
}
