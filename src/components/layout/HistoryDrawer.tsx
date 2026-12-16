'use client';

import { AnimatePresence, motion } from 'framer-motion';
import { ArrowUpRight, Clock, Trash2, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useUi } from '@/components/layout/ToastProvider';
import { countryCodeToFlag, countryCodeToZhName, getTierMeta } from '@/components/ui/theme-tokens';
import { bucketHistoryCount, trackEvent } from '@/lib/analytics/client';
import { clearHistory, getHistoryEntryEnvBadges, loadHistory } from '@/lib/probes/history';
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
  const { historyOpen, closeHistory, historyVersion, bumpHistory, showToast } = useUi();
  const [entries, setEntries] = useState<HistoryEntry[]>([]);

  useEffect(() => {
    const loaded = loadHistory();
    setEntries(loaded);
    if (historyOpen) {
      trackEvent('history_open', {
        entry_count_bucket: bucketHistoryCount(loaded.length),
      });
    }
  }, [historyOpen, historyVersion]);

  useEffect(() => {
    if (!historyOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeHistory();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [historyOpen, closeHistory]);

  const handleClear = () => {
    clearHistory();
    setEntries([]);
    bumpHistory();
    trackEvent('history_clear');
    showToast('已清空本机浏览器检测历史', 'info');
  };

  const latest = entries[0] ?? null;
  const latestScore = latest?.score ?? null;
  const latestModelVersion = latest?.modelVersion?.trim() || SCORING_MODEL_VERSION;

  return (
    <AnimatePresence>
      {historyOpen ? (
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
            initial={{ opacity: 0, y: 14, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.98 }}
            transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
            className="w-full max-w-[580px] overflow-hidden"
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
                  固定正常状态，逐项对比
                </Link>
                <p className="m-0 mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  仅保存在当前浏览器本地，不上传服务器 · 换节点或调整设置后可随时比对前后变化
                </p>
              </div>
              <button
                type="button"
                onClick={closeHistory}
                aria-label="关闭历史记录"
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-[var(--bg-subtle)]"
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
                    完成一次检测后会自动保存在本机，下次切换网络回来即可自动对比分差与环境变化。
                  </p>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {entries.map((entry, idx) => {
                    const tier = getTierMeta(entry.grade);
                    const delta =
                      idx > 0 && latestScore !== null && entry.score !== null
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
                              {entry.ip}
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

                        <div className="flex shrink-0 items-center gap-2.5">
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
                          <Link
                            href={`/?ip=${encodeURIComponent(entry.ip)}`}
                            onClick={closeHistory}
                            title={`复查 ${entry.ip}`}
                            className="flex h-7 w-7 items-center justify-center rounded-md border transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-paper)]"
                            style={{
                              borderColor: 'var(--border-default)',
                              color: 'var(--ink-secondary)',
                            }}
                          >
                            <ArrowUpRight className="h-3.5 w-3.5" />
                          </Link>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {entries.length > 0 ? (
              <div
                className="flex items-center justify-between px-4.5 py-2.5 text-[11.5px]"
                style={{
                  borderTop: '1px solid var(--border-default)',
                  background: 'var(--bg-elevated)',
                  color: 'var(--ink-muted)',
                }}
              >
                <span>共保存 {entries.length} 条记录（最多保留 30 条）</span>
                <button
                  type="button"
                  onClick={handleClear}
                  className="inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-[11.5px] font-medium transition-colors hover:bg-[var(--tone-bad-bg)] hover:text-[var(--tone-bad)]"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>清空记录</span>
                </button>
              </div>
            ) : null}
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
