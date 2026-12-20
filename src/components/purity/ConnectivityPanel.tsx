'use client';

/**
 * 首页「网络连通性」独立面板（IPQC v2 仪器风 UI）
 *
 * 特性：
 * - 默认 7 站（Google / YouTube / GitHub / Cloudflare / Claude / ChatGPT / 微信）+ 末格「+ 添加测试」
 * - 复用首屏已有 egress 探测结果，避免重复发请求；其余站并发轻量直连探测
 * - 每张卡片展示：站点图标 + 名称 + 状态点 + 延迟(ms) + 10 格精密仪器波动点阵
 * - 支持 /cdn-cgi/trace 的站点额外展示出口国旗/CF 边缘节点，发现跨出口分流自动轻标注
 * - 支持独立一键重测、单卡重测、单卡移除、跳过首次建连预热开关、场景包导入与自定义添加
 */

import { ArrowUpRight, Plus, RefreshCw, SlidersHorizontal, X } from 'lucide-react';
import Link from 'next/link';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { useOptionalUi } from '@/components/layout/ToastProvider';
import { countryCodeToFlag, formatDisplayIp } from '@/components/ui/theme-tokens';
import { usePanelVisibility } from '@/lib/analytics/panel-visibility';
import { trackEvent } from '@/lib/analytics/client';
import {
  appendConnectivitySample,
  BURST_SAMPLE_COUNT,
  classifySampleTier,
  computeConnectivityJitterMs,
  computeSparkBarPercent,
  createEmptySiteState,
  DEFAULT_CONNECTIVITY_SITES,
  loadConnectivityPrefs,
  loadConnectivitySites,
  MAX_CONNECTIVITY_SITES,
  MAX_HISTORY_SAMPLES,
  mergeConnectivitySites,
  probeConnectivitySiteBurst,
  runConnectivityBurstBatch,
  saveConnectivityPrefs,
  saveConnectivitySites,
  seedConnectivityFromEgress,
  summarizeConnectivity,
  type ConnectivityPack,
  type ConnectivityPrefs,
  type ConnectivitySiteConfig,
  type ConnectivitySiteState,
} from '@/lib/probes/connectivity';
import type { EgressReport } from '@/types/ipqc';
import { ConnectivityModal } from './ConnectivityModal';
import { SiteBrandIcon } from './SiteBrandIcon';

export interface ConnectivityPanelProps {
  mounted: boolean;
  /** 主页测得的主出口 IP（用于标注 trace 站是否走了不同出口） */
  mainExitIp: string | null;
  /** 首页多站出口探测数据，优先复用其中的匹配站点 */
  egress: EgressReport | null;
  /** 首页扫描是否已结束（用于判断是否要补测尚未出结果的复用站点） */
  egressSettled: boolean;
  /** 整页重测触发标识：变化时对全部站点追加一轮新采样 */
  scanRunKey: string | null;
  /** 页面打码状态：Tooltip 里的 IP 一律脱敏 */
  maskIp: boolean;
}

const PREVIEW_STACK_SITES = DEFAULT_CONNECTIVITY_SITES.slice(0, 5);
const SPARK_SLOTS = Array.from({ length: MAX_HISTORY_SAMPLES }, (_, idx) => idx);

export function ConnectivityPanel({
  mounted,
  mainExitIp,
  egress,
  egressSettled,
  scanRunKey,
  maskIp,
}: ConnectivityPanelProps) {
  const ui = useOptionalUi();
  const [sites, setSites] = useState<ConnectivitySiteConfig[]>(() => [
    ...DEFAULT_CONNECTIVITY_SITES,
  ]);
  const [prefs, setPrefs] = useState<ConnectivityPrefs>({ skipFirstHandshake: false });
  const [states, setStates] = useState<Record<string, ConnectivitySiteState>>({});
  const [testingAll, setTestingAll] = useState(false);
  const header = usePanelVisibility('connectivity', mounted);
  const [modalOpen, setModalOpen] = useState(false);

  const hydratedRef = useRef(false);
  const seededIdsRef = useRef<Set<string>>(new Set());
  const autoProbedRef = useRef<Set<string>>(new Set());
  const lastRunKeyRef = useRef<string | null>(null);
  const batchAbortRef = useRef<AbortController | null>(null);
  const singleAbortMapRef = useRef<Map<string, AbortController>>(new Map());
  const sitesRef = useRef(sites);
  sitesRef.current = sites;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  // 卸载时清理所有在途探测
  useEffect(() => {
    return () => {
      batchAbortRef.current?.abort();
      for (const ctrl of singleAbortMapRef.current.values()) {
        ctrl.abort();
      }
      singleAbortMapRef.current.clear();
    };
  }, []);

  // 批量连续轻测指定站点集合（自动补满 10 格，首包即显、后续平滑滚入）
  const probeSubset = useCallback(
    async (
      targets: readonly ConnectivitySiteConfig[],
      options: {
        markAll?: boolean;
        resetHistory?: boolean;
        initialCounts?: Record<string, number>;
        skipFirstOverride?: boolean;
      } = {},
    ) => {
      if (targets.length === 0) return;
      if (options.markAll) {
        batchAbortRef.current?.abort();
      }
      const controller = new AbortController();
      if (options.markAll) {
        batchAbortRef.current = controller;
        setTestingAll(true);
      }

      setStates((prev) => {
        const next = { ...prev };
        for (const site of targets) {
          const initCount = options.initialCounts?.[site.id] ?? 0;
          if (options.resetHistory) {
            next[site.id] = {
              ...createEmptySiteState(),
              status: 'testing',
              bursting: true,
            };
          } else {
            const cur = next[site.id] ?? createEmptySiteState();
            next[site.id] = {
              ...cur,
              // 已有首屏复用结果时保持状态不闪回 testing，仅打开 bursting 采样进度
              status: initCount > 0 && cur.status !== 'idle' ? cur.status : 'testing',
              bursting: true,
            };
          }
        }
        return next;
      });

      try {
        await runConnectivityBurstBatch(targets, {
          concurrency: 6,
          timeoutMs: 4500,
          samplesPerSite: BURST_SAMPLE_COUNT,
          interSampleDelayMs: 110,
          skipFirstHandshake: options.skipFirstOverride ?? prefsRef.current.skipFirstHandshake,
          signal: controller.signal,
          getInitialCount: (site) => options.initialCounts?.[site.id] ?? 0,
          onSiteSample(site, { sample, errorNote }, meta) {
            if (controller.signal.aborted) return;
            setStates((prev) => ({
              ...prev,
              [site.id]: appendConnectivitySample(
                prev[site.id],
                sample,
                errorNote,
                false,
                !meta.finished,
              ),
            }));
          },
          onSiteDone(site) {
            if (controller.signal.aborted) return;
            setStates((prev) => {
              const cur = prev[site.id];
              if (!cur || !cur.bursting) return prev;
              return { ...prev, [site.id]: { ...cur, bursting: false } };
            });
          },
        });
      } finally {
        if (options.markAll && batchAbortRef.current === controller) {
          setTestingAll(false);
        }
      }
    },
    [],
  );

  // 单站重测（清空旧条并重新跑满 10 格）
  const probeOne = useCallback(async (site: ConnectivitySiteConfig, manual = false) => {
    if (manual) trackEvent('connectivity_action', { action: 'retest' });
    singleAbortMapRef.current.get(site.id)?.abort();
    const controller = new AbortController();
    singleAbortMapRef.current.set(site.id, controller);

    setStates((prev) => ({
      ...prev,
      [site.id]: {
        ...createEmptySiteState(),
        status: 'testing',
        bursting: true,
      },
    }));

    try {
      await probeConnectivitySiteBurst(site, {
        timeoutMs: 4500,
        samplesPerSite: BURST_SAMPLE_COUNT,
        interSampleDelayMs: 110,
        skipFirstHandshake: prefsRef.current.skipFirstHandshake,
        signal: controller.signal,
        onSample({ sample, errorNote }, meta) {
          if (controller.signal.aborted) return;
          if (manual && meta.finished) {
            trackEvent('connectivity_result', { state: sample.ok ? 'reachable' : 'unreachable' });
          }
          setStates((prev) => ({
            ...prev,
            [site.id]: appendConnectivitySample(
              prev[site.id],
              sample,
              errorNote,
              false,
              !meta.finished,
            ),
          }));
        },
      });
    } finally {
      if (singleAbortMapRef.current.get(site.id) === controller) {
        singleAbortMapRef.current.delete(site.id);
      }
      if (!controller.signal.aborted) {
        setStates((prev) => {
          const cur = prev[site.id];
          if (!cur || !cur.bursting) return prev;
          return { ...prev, [site.id]: { ...cur, bursting: false } };
        });
      }
    }
  }, []);

  // 客户端挂载：读取本地自定义站点与偏好，立刻开测并连续补满 10 格
  useEffect(() => {
    if (!mounted || hydratedRef.current) return;
    hydratedRef.current = true;

    const loadedSites = loadConnectivitySites();
    const loadedPrefs = loadConnectivityPrefs();
    sitesRef.current = loadedSites;
    prefsRef.current = loadedPrefs;
    setSites(loadedSites);
    setPrefs(loadedPrefs);

    // 如果 egress 已经就绪（例如命中缓存秒开），直接拿来做第 1 格首包，再后台补满第 2–10 格
    const seeded = seedConnectivityFromEgress(loadedSites, egress);
    const seededIds = Object.keys(seeded);
    const initialCounts: Record<string, number> = {};
    if (seededIds.length > 0) {
      for (const id of seededIds) {
        seededIdsRef.current.add(id);
        autoProbedRef.current.add(id);
        initialCounts[id] = seeded[id]?.history.length ?? 1;
      }
      setStates(seeded);
    }

    const targetsToBurst = loadedSites.filter((s) => {
      const st = seeded[s.id];
      if (!st) return true;
      // 已判不可达的复用站不重复浪费请求
      return st.status !== 'error' && st.history.length < BURST_SAMPLE_COUNT;
    });
    for (const s of targetsToBurst) autoProbedRef.current.add(s.id);
    void probeSubset(targetsToBurst, { markAll: false, initialCounts });
  }, [mounted, egress, probeSubset]);

  // 监听 egress 增量到达：把首屏已完成的站点复用为第 1 格，再平滑补满第 2–10 格
  useEffect(() => {
    if (!mounted || !hydratedRef.current || !egress) return;
    const seeded = seedConnectivityFromEgress(sitesRef.current, egress);
    const entries = Object.entries(seeded).filter(
      ([id]) => !seededIdsRef.current.has(id) && !autoProbedRef.current.has(id),
    );
    if (entries.length === 0) return;

    const toContinue: ConnectivitySiteConfig[] = [];
    const initialCounts: Record<string, number> = {};
    for (const [id, val] of entries) {
      seededIdsRef.current.add(id);
      autoProbedRef.current.add(id);
      const site = sitesRef.current.find((s) => s.id === id);
      if (site && val.status !== 'error' && val.history.length < BURST_SAMPLE_COUNT) {
        toContinue.push(site);
        initialCounts[id] = val.history.length;
      }
    }
    setStates((prev) => {
      const next = { ...prev };
      for (const [id, val] of entries) {
        if (!next[id] || next[id].history.length === 0) {
          next[id] = val;
        }
      }
      return next;
    });
    if (toContinue.length > 0) {
      void probeSubset(toContinue, { markAll: false, initialCounts });
    }
  }, [mounted, egress, probeSubset]);

  // 兜底：若 egress 已结束但仍有站点处于 idle（例如首屏跳过某站），自动补测
  useEffect(() => {
    if (!mounted || !hydratedRef.current || !egressSettled) return;
    const missing = sitesRef.current.filter((s) => !autoProbedRef.current.has(s.id));
    if (missing.length === 0) return;
    for (const s of missing) autoProbedRef.current.add(s.id);
    void probeSubset(missing, { markAll: false });
  }, [mounted, egressSettled, probeSubset]);

  // 整页点击「重新检测」更换 runKey 时，重新发起一轮 10 次连续轻测
  useEffect(() => {
    if (!mounted || !hydratedRef.current || !scanRunKey) return;
    if (lastRunKeyRef.current === null) {
      lastRunKeyRef.current = scanRunKey;
      return;
    }
    if (lastRunKeyRef.current !== scanRunKey) {
      lastRunKeyRef.current = scanRunKey;
      void probeSubset(sitesRef.current, { markAll: true, resetHistory: true });
    }
  }, [mounted, scanRunKey, probeSubset]);

  const handleRefreshAll = useCallback(() => {
    trackEvent('connectivity_refresh', { count: sitesRef.current.length, skip_first: prefsRef.current.skipFirstHandshake });
    void probeSubset(sitesRef.current, { markAll: true, resetHistory: true });
  }, [probeSubset]);

  const handleToggleSkipFirst = useCallback(() => {
    const next: ConnectivityPrefs = { skipFirstHandshake: !prefsRef.current.skipFirstHandshake };
    prefsRef.current = next;
    setPrefs(next);
    saveConnectivityPrefs(next);
    ui?.showToast(
      next.skipFirstHandshake
        ? '已开启「去首次握手」：每次重测会先预热连接再计时'
        : '已关闭「去首次握手」：按单次直连完整耗时计',
      'info',
    );
  }, [ui]);

  const handleImportPack = useCallback(
    (pack: ConnectivityPack) => {
      const { sites: merged, addedCount, capped } = mergeConnectivitySites(
        sitesRef.current,
        pack.sites,
      );
      if (addedCount === 0) {
        ui?.showToast(
          capped
            ? `最多支持 ${MAX_CONNECTIVITY_SITES} 个站点，请先在「当前列表」中移除部分站点`
            : `「${pack.name}」的站点已全部在列表中`,
          'info',
        );
        return;
      }
      const existingIds = new Set(sitesRef.current.map((s) => s.id));
      const newlyAdded = merged.filter((s) => !existingIds.has(s.id));
      sitesRef.current = merged;
      setSites(merged);
      saveConnectivitySites(merged);
      for (const s of newlyAdded) autoProbedRef.current.add(s.id);
      trackEvent('connectivity_pack_import', { pack: pack.id, added: addedCount });
      ui?.showToast(
        capped
          ? `已导入 ${addedCount} 个站点（已达 ${MAX_CONNECTIVITY_SITES} 站上限）`
          : `已导入「${pack.name}」中的 ${addedCount} 个站点，正在测试…`,
        'success',
      );
      void probeSubset(newlyAdded, { markAll: false });
    },
    [probeSubset, ui],
  );

  const handleAddCustom = useCallback(
    (site: ConnectivitySiteConfig): { added: boolean; error?: string } => {
      if (sitesRef.current.some((s) => s.id === site.id)) {
        return { added: false, error: `${site.host} 已在测试列表中` };
      }
      if (sitesRef.current.length >= MAX_CONNECTIVITY_SITES) {
        return { added: false, error: `最多保留 ${MAX_CONNECTIVITY_SITES} 个测试站点` };
      }
      const next = [...sitesRef.current, site];
      sitesRef.current = next;
      setSites(next);
      saveConnectivitySites(next);
      autoProbedRef.current.add(site.id);
      trackEvent('connectivity_custom_add', { method: site.method });
      ui?.showToast(`已添加 ${site.name}，正在测试…`, 'success');
      void probeOne(site);
      return { added: true };
    },
    [probeOne, ui],
  );

  const handleRemoveSite = useCallback(
    (id: string) => {
      if (sitesRef.current.length <= 1) {
        ui?.showToast('至少保留 1 个测试站点', 'info');
        return;
      }
      trackEvent('connectivity_action', { action: 'remove' });
      singleAbortMapRef.current.get(id)?.abort();
      singleAbortMapRef.current.delete(id);
      const next = sitesRef.current.filter((s) => s.id !== id);
      sitesRef.current = next;
      setSites(next);
      saveConnectivitySites(next);
      setStates((prev) => {
        if (!(id in prev)) return prev;
        const copy = { ...prev };
        delete copy[id];
        return copy;
      });
    },
    [ui],
  );

  const handleResetDefault = useCallback(() => {
    const defaults = [...DEFAULT_CONNECTIVITY_SITES];
    sitesRef.current = defaults;
    setSites(defaults);
    saveConnectivitySites(defaults);
    autoProbedRef.current = new Set(defaults.map((s) => s.id));
    setStates({});
    ui?.showToast('已恢复默认 7 个常用测试网站', 'info');
    void probeSubset(defaults, { markAll: true, resetHistory: true });
  }, [probeSubset, ui]);

  const handleClearHistory = useCallback(() => {
    setStates((prev) => {
      const next: Record<string, ConnectivitySiteState> = {};
      for (const [id, st] of Object.entries(prev)) {
        next[id] = {
          ...st,
          history: st.history.slice(-1),
        };
      }
      return next;
    });
    ui?.showToast('已清空历史波动记录', 'info');
  }, [ui]);

  const summary = useMemo(() => summarizeConnectivity(sites, states), [sites, states]);
  const anyTesting =
    testingAll || Object.values(states).some((st) => st.status === 'testing' || st.bursting);

  return (
    <section
      className="qc-panel qc-rise qc-conn"
      style={{ '--dl': '220ms' } as CSSProperties}
      aria-label="网络连通性"
      data-nosnippet
      data-replay-block=""
    >
      <div ref={header} className="qc-panel-h qc-conn-h">
        <div className="qc-conn-hl">
          <h2>网络连通性</h2>
          {mounted && summary.tested > 0 ? (
            <span className="qc-conn-stat qc-mono">
              <i
                className={`qc-conn-sdot${
                  summary.failed === 0
                    ? ' is-ok'
                    : summary.reachable === 0
                      ? ' is-bad'
                      : ' is-warn'
                }`}
                aria-hidden="true"
              />
              {summary.reachable} / {summary.total} 可达
              {summary.medianMs !== null ? ` · 中位 ${summary.medianMs}ms` : ''}
            </span>
          ) : (
            <span className="qc-conn-sub">浏览器直连测试常用站点可达性与延迟</span>
          )}
        </div>

        {mounted ? (
          <div className="qc-conn-acts">
            <button
              type="button"
              role="switch"
              aria-checked={prefs.skipFirstHandshake}
              className={`qc-mini qc-conn-opt${prefs.skipFirstHandshake ? ' is-on' : ''}`}
              onClick={handleToggleSkipFirst}
              title="开启后每次重测会先预热一次 TCP/TLS 建连再正式计时，延迟更接近真实 RTT"
            >
              去首次握手
            </button>
            <button
              type="button"
              className="qc-mini qc-conn-act"
              onClick={() => {
                trackEvent('connectivity_action', { action: 'manage' });
                setModalOpen(true);
              }}
            >
              <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
              <span>导入 / 管理</span>
            </button>
            <button
              type="button"
              className="qc-mini qc-conn-act"
              onClick={handleRefreshAll}
              disabled={anyTesting}
              aria-label="重新测试全部网站连通性"
            >
              <RefreshCw
                className={`h-3 w-3${anyTesting ? ' animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{anyTesting ? '测速中' : '重测'}</span>
            </button>
          </div>
        ) : null}
      </div>

      {/* 卡片网格：桌面 4 列 / 平板 3 列 / 手机 2 列 */}
      <div className="qc-conn-grid">
        {sites.map((site) => {
          const st = mounted ? states[site.id] : undefined;
          const status = st?.status ?? (mounted ? 'testing' : 'idle');
          const latencyText =
            status === 'ok' || status === 'slow'
              ? st?.latencyMs !== null && st?.latencyMs !== undefined
                ? `${st.latencyMs}ms`
                : '可达'
              : status === 'error'
                ? '超时'
                : status === 'testing'
                  ? '…'
                  : '—';

          const statusLabel =
            status === 'ok'
              ? '可达'
              : status === 'slow'
                ? '偏慢'
                : status === 'error'
                  ? st?.errorNote || '不可达'
                  : '探测中…';

          const isSplitFromMain = Boolean(
            !site.isDomestic &&
              st?.exitIp &&
              mainExitIp &&
              st.exitIp !== mainExitIp,
          );
          const exitFlag = st?.exitCountry ? countryCodeToFlag(st.exitCountry) : '';
          const exitTooltip = st?.exitIp
            ? `实测出口 ${formatDisplayIp(st.exitIp, maskIp)}${st.exitColo ? ` · CF ${st.exitColo}` : ''}`
            : undefined;

          const history = st?.history ?? [];
          const isBursting = Boolean(st?.bursting);
          const firstSampleMs =
            history[0]?.ok && typeof history[0].latencyMs === 'number'
              ? history[0].latencyMs
              : null;
          const jitterMs = computeConnectivityJitterMs(history);
          const sparkMetaText = isBursting
            ? `采样 ${history.length}/${MAX_HISTORY_SAMPLES}`
            : status === 'error'
              ? '未连通'
              : firstSampleMs !== null &&
                  st?.latencyMs !== null &&
                  st?.latencyMs !== undefined &&
                  history.length >= 3 &&
                  firstSampleMs - st.latencyMs >= 120
                ? `首包 ${firstSampleMs}ms`
                : jitterMs !== null
                  ? `抖动 ±${jitterMs}ms`
                  : history.length > 0
                    ? `${history.length} 次采样`
                    : '';

          return (
            <div
              key={site.id}
              className={`qc-conn-card is-${status}`}
            >
              {/* 卡片顶行：图标 + 站名 + 悬停操作 */}
              <div className="qc-conn-top">
                <div className="qc-conn-id">
                  <SiteBrandIcon iconKey={site.iconKey} name={site.name} host={site.host} size={18} />
                  <span className="qc-conn-name" title={`${site.name} (${site.host})`}>
                    {site.name}
                  </span>
                  {site.deepLinkHref ? (
                    <Link
                      href={site.deepLinkHref}
                      onClick={() => {
                        const to = site.deepLinkHref?.slice(1);
                        if (to === 'claude' || to === 'chatgpt' || to === 'gemini') {
                          trackEvent('ai_nav_click', { from: 'home', to, source: 'connectivity' });
                        }
                      }}
                      className="qc-conn-deep"
                      title={`前往 ${site.name} 深度环境检测`}
                      aria-label={`前往 ${site.name} 深度环境检测`}
                    >
                      <ArrowUpRight className="h-3 w-3" />
                    </Link>
                  ) : null}
                </div>

                {mounted ? (
                  <div className="qc-conn-card-tools">
                    <button
                      type="button"
                      className="qc-conn-ibtn"
                      disabled={status === 'testing' || isBursting}
                      onClick={() => void probeOne(site, true)}
                      title={`重测 ${site.name}（连续 10 次采样）`}
                      aria-label={`重测 ${site.name}`}
                    >
                      <RefreshCw className={`h-3 w-3${status === 'testing' || isBursting ? ' animate-spin' : ''}`} />
                    </button>
                    {sites.length > 1 ? (
                      <button
                        type="button"
                        className="qc-conn-ibtn"
                        onClick={() => handleRemoveSite(site.id)}
                        title={`移除 ${site.name}`}
                        aria-label={`移除 ${site.name}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {/* 卡片中行：语义状态 + 可选 trace 出口徽标 | 右侧稳态延迟 */}
              <div className="qc-conn-mid">
                <div className="qc-conn-st">
                  <span
                    className={`qc-conn-dot${status === 'testing' ? ' is-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span className="qc-conn-st-t">{statusLabel}</span>
                  {exitFlag && (status === 'ok' || status === 'slow') ? (
                    <span
                      className={`qc-conn-egress${isSplitFromMain ? ' is-split' : ''}`}
                      title={exitTooltip}
                    >
                      {exitFlag}
                      {st?.exitColo ? ` ${st.exitColo}` : ''}
                      {isSplitFromMain ? ' · 分流' : ''}
                    </span>
                  ) : null}
                </div>
                <span className="qc-conn-ms qc-mono">{latencyText}</span>
              </div>

              {/* 卡片底行：紧凑 10 格连续测速波动条 + 右侧首包/抖动微指标 */}
              <div className="qc-conn-bot">
                <div
                  className="qc-conn-spark"
                  aria-hidden="true"
                >
                  {SPARK_SLOTS.map((slotIdx) => {
                    const sample = history[slotIdx] ?? null;
                    const tier = classifySampleTier(sample);
                    const pct = computeSparkBarPercent(sample);
                    const barTitle = sample
                      ? sample.ok && sample.latencyMs !== null
                        ? `第 ${slotIdx + 1} 次${slotIdx === 0 && !prefs.skipFirstHandshake ? '（首次建连）' : ''}：${sample.latencyMs}ms`
                        : `第 ${slotIdx + 1} 次：超时或不可达`
                      : `第 ${slotIdx + 1} 次：等待采样`;
                    return (
                      <span key={slotIdx} className="qc-spark-slot" title={barTitle}>
                        <i
                          className={`qc-spark-bar is-${tier}`}
                          style={tier !== 'empty' ? { height: `${pct}%` } : undefined}
                        />
                      </span>
                    );
                  })}
                </div>
                {sparkMetaText ? (
                  <span
                    className={`qc-conn-meta qc-mono${isBursting ? ' is-live' : ''}`}
                    title={
                      history.length > 0
                        ? `最近 ${history.length} 次：${history
                            .map((h) => (h.ok && h.latencyMs !== null ? `${h.latencyMs}ms` : '超时'))
                            .join(' · ')}`
                        : undefined
                    }
                  >
                    {sparkMetaText}
                  </span>
                ) : null}
              </div>
            </div>
          );
        })}

        {/* 末格：添加 / 导入测试虚线卡 */}
        {mounted ? (
          <button
            type="button"
            className="qc-conn-add"
            onClick={() => {
              trackEvent('connectivity_action', { action: 'add' });
              setModalOpen(true);
            }}
            aria-label="添加或导入更多测试网站"
          >
            <span className="qc-conn-add-icons" aria-hidden="true">
              {PREVIEW_STACK_SITES.map((s) => (
                <span key={s.id} className="qc-conn-add-ic">
                  <SiteBrandIcon iconKey={s.iconKey} name={s.name} host={s.host} size={15} />
                </span>
              ))}
            </span>
            <span className="qc-conn-add-t">
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              添加测试
            </span>
            <span className="qc-conn-add-s">导入场景包或自定义域名</span>
          </button>
        ) : (
          <div className="qc-conn-add is-static" aria-hidden="true">
            <span className="qc-conn-add-t">+ 添加测试</span>
            <span className="qc-conn-add-s">导入场景包或自定义域名</span>
          </div>
        )}
      </div>

      <p className="qc-conn-foot">
        每站自动连续轻测 10 次（第 1 格为首次建连，后续反映连接复用稳态与抖动；绿色 &lt; 800ms、橙色 ≥ 800ms）；仅反映当前浏览器直连耗时，列表仅存于本机浏览器。
      </p>

      <ConnectivityModal
        open={modalOpen}
        sites={sites}
        onClose={() => setModalOpen(false)}
        onImportPack={handleImportPack}
        onAddCustom={handleAddCustom}
        onRemoveSite={handleRemoveSite}
        onResetDefault={handleResetDefault}
        onClearHistory={handleClearHistory}
      />
    </section>
  );
}
