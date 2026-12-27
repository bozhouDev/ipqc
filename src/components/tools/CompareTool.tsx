'use client';

import { useScanObservation } from '@/lib/analytics/use-scan-observation';
import { useComparisonView } from '@/lib/analytics/feature-visibility';
import { Pin, PinOff } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useHistoryRound } from '@/components/layout/HistoryReviewProvider';
import { useUi } from '@/components/layout/ToastProvider';
import {
  ensureRetentionPendingSchedulerStarted,
  sendConfirmedAnalyticsEvent,
  sendRetentionDiagEvent,
  trackEvent,
  trackFeature,
} from '@/lib/analytics/client';
import { getActiveExperimentSpec, subscribeActiveRuntimeConfig } from '@/lib/analytics/entry-trial';
import { isClientOptedOut, OPT_OUT_STORAGE_KEY } from '@/lib/analytics/opt-out';
import {
  checkAndReportL1Revisit,
  disableAutoBaselineWithTracking,
  getAllowedAutoBaselineExpKeys,
  getSafeLocalStorage,
  handleConvertAutoToManualBaseline,
  recordFirstPostEnrollSelfOutcome,
  registerFirstPostEnrollSelfStart,
  RETENTION_COHORT_STORAGE_KEY,
  subscribeRetentionCohortChange,
} from '@/lib/analytics/retention-cohort';
import {
  getRuntimeExperimentsSnapshot,
  subscribeRuntimeExperimentsState,
} from '@/lib/analytics/runtime-experiments';
import {
  AUTO_BASELINE_DISABLED_KEY,
  AUTO_BASELINE_STORAGE_KEY,
  BASELINE_STORAGE_KEY,
  HISTORY_STORAGE_KEY,
  readHistoryState,
  readAutoBaseline,
  readEffectiveBaseline,
  resolveComparisonReference,
  setBaseline,
  type EffectiveBaselineResult,
} from '@/lib/probes/history';
import { useIpqcScan } from '@/lib/probes/use-ipqc-scan';
import { compareSnapshots, earlierChecks, isFreshPair, snapshot, type Baseline } from '@/lib/tools/comparison';
import { Finding, PrivateSummary, Retry } from './Controls';
import s from './tools.module.css';

function timestamp(date: string) {
  return new Date(date).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function CompareTool() {
  const { historyVersion, bumpHistory, showToast } = useUi();
  const unmountedRef = useRef(false);
  const activeCompareRoundIdRef = useRef<string | null>(null);
  const lateConfigCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    unmountedRef.current = false;
    ensureRetentionPendingSchedulerStarted();
    return () => {
      unmountedRef.current = true;
      if (lateConfigCleanupRef.current) {
        lateConfigCleanupRef.current();
        lateConfigCleanupRef.current = null;
      }
    };
  }, []);

  const { state, rescan, restoredFromCache } = useIpqcScan({
    scanOptions: { skipAi: true, egressProfile: 'home' },
    onLiveScanEvent(event, liveState) {
      if (event !== 'completed' || liveState.mode !== 'self' || !liveState.ipReport || !liveState.startedAt) {
        return;
      }
      if (lateConfigCleanupRef.current) {
        lateConfigCleanupRef.current();
        lateConfigCleanupRef.current = null;
      }
      const storage = getSafeLocalStorage();
      const startedMs = Date.parse(liveState.startedAt);
      const completedMs = liveState.completedAt ? Date.parse(liveState.completedAt) : Date.now();
      const degraded = Boolean(liveState.ipReport.dataFreshness?.degraded);
      const isPrerendered = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      const frozenRoundId = `compare:${startedMs}`;
      activeCompareRoundIdRef.current = frozenRoundId;

      const runCompareRound = async () => {
        if (unmountedRef.current || activeCompareRoundIdRef.current !== frozenRoundId) return;
        const hbSpec = getActiveExperimentSpec('home_baseline');
        if (!hbSpec || (hbSpec.mode !== 'aa' && hbSpec.mode !== 'ab')) return;
        const optedOut = isClientOptedOut();
        await recordFirstPostEnrollSelfOutcome({
          spec: hbSpec,
          getLatestSpec: () => getActiveExperimentSpec('home_baseline'),
          isCurrentlyOptedOut: isClientOptedOut,
          outcome: 'succeeded',
          roundId: frozenRoundId,
          startedAtMs: startedMs,
          nowMs: completedMs,
          optedOut,
          storage,
          sender: sendConfirmedAnalyticsEvent,
        });
        await checkAndReportL1Revisit({
          spec: hbSpec,
          getLatestSpec: () => getActiveExperimentSpec('home_baseline'),
          isCurrentlyOptedOut: isClientOptedOut,
          surface: 'compare',
          scanStartMs: startedMs,
          scanCompleteMs: completedMs,
          restoredFromCache: false,
          isPrerendered,
          phase: liveState.phase,
          error: liveState.error,
          degraded,
          optedOut,
          storage,
          sender: sendConfirmedAnalyticsEvent,
          diagSender: sendRetentionDiagEvent,
        });
      };

      const loaderSnap = getRuntimeExperimentsSnapshot();
      if (loaderSnap.status === 'ready') {
        void runCompareRound();
      } else if (loaderSnap.status === 'idle' || loaderSnap.status === 'loading') {
        let settled = false;
        const cleanup = () => {
          if (!settled) {
            settled = true;
            unsub();
            clearTimeout(timer);
          }
        };
        const unsub = subscribeRuntimeExperimentsState((snap) => {
          if (settled) return;
          if (snap.status === 'ready') {
            cleanup();
            lateConfigCleanupRef.current = null;
            void runCompareRound();
          } else if (snap.status === 'failed') {
            cleanup();
            lateConfigCleanupRef.current = null;
          }
        });
        const timer = window.setTimeout(() => {
          cleanup();
          if (lateConfigCleanupRef.current === cleanup) {
            lateConfigCleanupRef.current = null;
          }
        }, 5_000);
        lateConfigCleanupRef.current = cleanup;
      }
    },
  });
  useHistoryRound(state, restoredFromCache);
  const markRetest = useScanObservation('compare', state, restoredFromCache);
  const current = useMemo(() => snapshot(state), [state]);
  useEffect(() => {
    if (state.completedAt) bumpHistory();
  }, [state.completedAt, bumpHistory]);

  // 闭环 B08 + P1-4：/compare 启动 self 扫描时立即取消旧 5s 订阅并登记首轮起点
  useEffect(() => {
    if (state.mode !== 'self' || !state.startedAt) return;
    const startedMs = Date.parse(state.startedAt);
    if (!Number.isFinite(startedMs)) return;
    const roundId = `compare:${startedMs}`;
    activeCompareRoundIdRef.current = roundId;
    if (lateConfigCleanupRef.current) {
      lateConfigCleanupRef.current();
      lateConfigCleanupRef.current = null;
    }
    const hbSpec = getActiveExperimentSpec('home_baseline');
    if (!hbSpec || hbSpec.mode === 'off') return;
    void registerFirstPostEnrollSelfStart({
      spec: hbSpec,
      roundId,
      startedAtMs: startedMs,
      storage: getSafeLocalStorage(),
    });
  }, [state.mode, state.startedAt]);

  useEffect(() => {
    if (state.phase !== 'error' || !state.startedAt) return;
    const startedMs = Date.parse(state.startedAt);
    if (!Number.isFinite(startedMs)) return;
    const storage = getSafeLocalStorage();
    const hbSpec = getActiveExperimentSpec('home_baseline');
    if (!hbSpec || hbSpec.mode === 'off') return;
    void recordFirstPostEnrollSelfOutcome({
      spec: hbSpec,
      getLatestSpec: () => getActiveExperimentSpec('home_baseline'),
      isCurrentlyOptedOut: isClientOptedOut,
      outcome: 'failed',
      roundId: `compare:${startedMs}`,
      startedAtMs: startedMs,
      optedOut: isClientOptedOut(),
      storage,
      sender: sendConfirmedAnalyticsEvent,
    });
  }, [state.phase, state.startedAt]);

  const [effectiveBaseline, setEffectiveBaseline] = useState<EffectiveBaselineResult>({
    kind: 'none',
    entry: null,
  });
  const [hasHiddenAutoBaseline, setHasHiddenAutoBaseline] = useState(false);
  const pinned = effectiveBaseline.entry as Baseline | null;
  const isManualPinned = effectiveBaseline.kind === 'manual';
  const isAutoPinned = effectiveBaseline.kind === 'auto';
  const [list, setList] = useState<Baseline[]>([]);
  const [choice, setChoice] = useState('');
  const [onlyChanges, setOnlyChanges] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const busy = state.phase !== 'complete' && state.phase !== 'error';

  useEffect(() => {
    function read() {
      const storage = getSafeLocalStorage();
      const hbSpec = getActiveExperimentSpec('home_baseline');
      const allowed = getAllowedAutoBaselineExpKeys(hbSpec, storage);
      const eff = readEffectiveBaseline({ storage, allowedAutoExpKeys: allowed });
      setEffectiveBaseline(eff);
      // 闭环 P1-2：若本地存在因退出/回滚而隐藏但仍保留的自动快照，提供可见清除路径兑现隐私页承诺
      const anyLocalAuto = readAutoBaseline({ storage, allowedExpKeys: null });
      setHasHiddenAutoBaseline(Boolean(anyLocalAuto) && eff.kind !== 'auto');
      const history = readHistoryState(storage);
      setList(current && history.status === 'enabled' ? earlierChecks(history.entries, current) : []);
    }
    read();
    const unsubRuntime = subscribeActiveRuntimeConfig(read);
    const unsubLoader = subscribeRuntimeExperimentsState(read);
    const unsubCohort = subscribeRetentionCohortChange(read);
    function sync(e: StorageEvent) {
      if (
        !e.key ||
        e.key === BASELINE_STORAGE_KEY ||
        e.key === AUTO_BASELINE_STORAGE_KEY ||
        e.key === HISTORY_STORAGE_KEY ||
        e.key === AUTO_BASELINE_DISABLED_KEY ||
        e.key === RETENTION_COHORT_STORAGE_KEY ||
        e.key === OPT_OUT_STORAGE_KEY
      ) {
        read();
      }
    }
    window.addEventListener('storage', sync);
    return () => {
      unsubRuntime();
      unsubLoader();
      unsubCohort();
      window.removeEventListener('storage', sync);
    };
  }, [historyVersion, current]);

  function pin(value: Baseline | null) {
    const storage = getSafeLocalStorage();
    const ok = value
      ? handleConvertAutoToManualBaseline(value, storage)
      : setBaseline(null, storage);
    if (!ok) {
      showToast('当前浏览器无法保存本地记录，请检查存储设置', 'warn');
      return;
    }
    setEffectiveBaseline(value ? { kind: 'manual', entry: value } : { kind: 'none', entry: null });
    setChoice('');
    setOnlyChanges(false);
    bumpHistory();
    showToast(value ? '已将本次结果留作对照' : '已取消固定', 'success');
    trackEvent('tool_action', { tool: 'compare', action: value ? 'pin' : 'unpin' });
  }

  async function clearAuto() {
    const storage = getSafeLocalStorage();
    const res = await disableAutoBaselineWithTracking({
      spec: getActiveExperimentSpec('home_baseline'),
      getLatestSpec: () => getActiveExperimentSpec('home_baseline'),
      isCurrentlyOptedOut: isClientOptedOut,
      optedOut: isClientOptedOut(),
      storage,
      sender: sendConfirmedAnalyticsEvent,
    });
    if (!res.cleared) {
      showToast('清除失败，请检查浏览器的本地存储设置', 'warn');
      return;
    }
    if (readHistoryState(storage).status === 'paused') {
      trackFeature('history_setting_change', { source: 'compare', action: 'pause' });
    }
    setEffectiveBaseline((prev) => (prev.kind === 'auto' ? { kind: 'none', entry: null } : prev));
    setHasHiddenAutoBaseline(false);
    setChoice('');
    bumpHistory();
    showToast('已清除本机自动对照并停用自动留档', 'info');
  }

  const fallbackRef = useMemo(
    () =>
      resolveComparisonReference({
        current,
        effectiveBaseline,
        historyList: list,
      }),
    [current, effectiveBaseline, list],
  );
  const before = list.find((h) => h.id === choice) ?? (fallbackRef.entry as Baseline | null);
  const incomplete = Boolean(state.error || state.reportFailure || state.ipReport?.dataFreshness.degraded || state.localRecord?.status === 'incomplete');
  const same = current && before && !isFreshPair(before, current);
  const waiting = same || restoredFromCache || incomplete;
  const rows = before && current && !waiting ? compareSnapshots(before, current, reveal) : [];
  const view = useComparisonView('compare',
    !waiting && !busy && (before || state.localRecord?.status === 'saved') ? current : null, before, rows);
  const changed = rows.filter((r) => r.changed);
  const unknown = rows.filter((r) => r.changed === null).length;
  const title = incomplete
    ? '这次没有拿到完整结果'
    : waiting
      ? same ? '已留作对照，等待下一次复测' : '这是上次检测的结果'
      : !before
        ? '还没有可比记录'
        : changed.length
          ? `发现 ${changed.length} 项变化`
          : `已核对 ${rows.length - unknown} 项，未发现变化`;
  const advice = incomplete
    ? '已有的对照会保留，检查网络后请重新检测。'
    : waiting
      ? '切换网络或调整设置后，点「重新检测」获取新的本机结果。'
      : !before
        ? '换网后重新检测，便能与上一次留档的结果对比。也可以手动固定你想长期参考的那一次。'
        : changed.length
          ? '先核对变化项是否符合预期。数据库更新和解析器轮换也可能影响结果。'
          : '如果问题依旧，继续核对目标服务的状态和具体报错。';
  return (
    <div className={s.panel} data-nosnippet data-replay-block="">
      <div className={s.toolbar}>
        <span>{current ? '本次检测　' + timestamp(current.timestamp) : '本机网络对比'}</span>
        <Retry
          busy={busy}
          onClick={() => {
            markRetest('compare');
            trackEvent('tool_action', { tool: 'compare', action: 'retest' });
            void rescan();
          }}
        />
      </div>
      {mounted && busy && (
        <p className={s.pending} role="status">
          正在核对本次网络…
        </p>
      )}
      {state.phase === 'error' && (
        <p role="alert">未获取有效出口，请稍后重试。已固定的记录不受影响。</p>
      )}
      {/* 闭环 P1-2：即使离线或本轮扫描失败（!current），仍允许随时清除本机自动对照或残留快照 */}
      {!current && (isAutoPinned || hasHiddenAutoBaseline) && (
        <div className={s.toolbar}>
          <button className={s.secondary} type="button" onClick={() => void clearAuto()}>
            <PinOff size={15} />
            {isAutoPinned ? '清除并停用自动对照' : '清除本机残留自动对照'}
          </button>
        </div>
      )}
      {current && (
        <>
          <Finding viewRef={view} title={title} tone="muted">
            {advice}
          </Finding>
          <div className={s.toolbar}>
            {!waiting && (
              <button className={s.primary} type="button" onClick={() => pin(current)}>
                <Pin size={16} />
                {isManualPinned ? '改用本次作固定对照' : '固定本次'}
              </button>
            )}
            {isManualPinned && (
              <button className={s.secondary} type="button" onClick={() => pin(null)}>
                <PinOff size={15} />
                取消固定
              </button>
            )}
            {(isAutoPinned || hasHiddenAutoBaseline) && (
              <button className={s.secondary} type="button" onClick={() => void clearAuto()}>
                <PinOff size={15} />
                {isAutoPinned ? '清除并停用自动对照' : '清除本机残留自动对照'}
              </button>
            )}
          </div>
          {before && !waiting && (
            <>
              <div className={s.toolbar}>
                <select
                  aria-label="选择对比记录"
                  value={pinned === before ? '' : before.id}
                  onChange={(e) => {
                    setChoice(e.target.value);
                    setOnlyChanges(false);
                  }}
                >
                  {pinned && (
                    <option value="">
                      {isAutoPinned ? '自动留作对照（非手动确认正常）' : '已固定'} ·{' '}
                      {timestamp(pinned.timestamp)}
                    </option>
                  )}
                  {list.map((h) => (
                    <option key={h.id} value={h.id}>
                      {timestamp(h.timestamp)} · {h.ipTypeLabel}
                    </option>
                  ))}
                </select>
                <label>
                  <input
                    type="checkbox"
                    checked={onlyChanges}
                    onChange={(e) => setOnlyChanges(e.target.checked)}
                  />{' '}
                  只看变化
                </label>
                <button className={s.link} type="button" onClick={() => setReveal(!reveal)}>
                  {reveal ? '打码' : '显示地址'}
                </button>
              </div>
              {(!onlyChanges || changed.length > 0) && (
                <table className={s.table}>
                  <thead>
                    <tr>
                      <th>检查项</th>
                      <th>对比记录</th>
                      <th>本次</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows
                      .filter((r) => !onlyChanges || r.changed)
                      .map((r) => (
                        <tr key={r.label} data-changed={r.changed === true}>
                          <th>
                            {r.label}
                            {r.changed && <small>有变化</small>}
                            {r.changed === null && <small>不可比</small>}
                          </th>
                          <td>{r.left}</td>
                          <td>{r.right}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              )}
              {onlyChanges && !changed.length && <p className={s.advice}>没有发现已确认的变化。</p>}
              <p className={s.time}>
                {unknown ? `${unknown} 项缺少同口径数据。旧记录可能没有保存这些项目。` : ''}
                评分规则口径不同时自动标记分数不可比。地址默认打码，变化按完整地址判断。
              </p>
              <PrivateSummary
                tool="compare"
                text={[
                  'IPQC · 复测对比',
                  title,
                  changed.map((r) => r.label).join('、'),
                  `${unknown} 项不可比较`,
                  'https://ipqc.cc/compare',
                ]
                  .filter(Boolean)
                  .join('\n')}
              />
            </>
          )}
        </>
      )}
    </div>
  );
}
