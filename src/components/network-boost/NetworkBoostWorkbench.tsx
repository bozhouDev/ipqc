'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePrefersReducedMotion } from '@/components/purity/motion';
import {
  BOOST_DIMENSIONS,
  buildSafetyRetestSummary,
} from '@/lib/scoring/network-boost-rules';
import {
  applyManualBandwidth,
  applySafetyEnv,
  buildRetestComparison,
  clearBoostHistory,
  detectClientEnv,
  loadBoostHistory,
  runNetworkBoostScan,
  saveBoostRecord,
  submitAnonymousBoostScore,
} from '@/lib/tools/network-boost';
import {
  buildAiPrompt,
  buildPresetSafetyOverride,
  getEnvOption,
  getPresetReport,
  getPresetRetestComparison,
} from '@/lib/tools/network-boost-presets';
import type {
  BoostAiFocus,
  BoostAiMode,
  BoostBrowser,
  BoostDimensionKey,
  BoostEnvId,
  BoostHistoryRecord,
  BoostManualBandwidthInput,
  BoostOs,
  BoostReport,
  BoostRetestComparison,
  RetestChange,
  BoostRetestFeedback,
  BoostScanProgress,
  BoostScanStepKey,
  BoostScanStepProgress,
  BoostScenarioId,
  BoostSimRetestMode,
  BoostSymptomId,
} from '@/lib/tools/network-boost-types';
import { ActionPlanCard } from './ActionPlanCard';
import { AiPromptDrawer } from './AiPromptDrawer';
import { BoostModals, type BoostModalKind } from './BoostModals';
import {
  type BoostSafetySimOverride,
  SAFE_DOM_DIM_ID,
  trackBoostPromptCopy,
  trackBoostRetestDone,
  trackBoostScanDone,
  trackBoostScanStart,
} from './client-utils';
import { HomeCard } from './HomeCard';
import s from './network-boost.module.css';
import { ReportCard } from './ReportCard';
import { ReviewBar } from './ReviewBar';
import { RunningView } from './RunningView';
import { ScoreBreakdownCard } from './ScoreBreakdownCard';
import { SecurityCheckCard } from './SecurityCheckCard';

type WorkbenchStage = 'start' | 'running' | 'report';
type AiDraftSlot = `${BoostAiFocus}:${BoostAiMode}`;

const EMPTY_AI_DRAFTS: Record<AiDraftSlot, string | null> = {
  'speed:agent': null,
  'speed:chat': null,
  'security:agent': null,
  'security:chat': null,
};

interface NetworkBoostWorkbenchProps {
  /** 仅当 URL 携带 ?review=1 时为 true；普通访问严格为 false */
  reviewParamEnabled: boolean;
}

const CORE_DIMENSION_KEYS = new Set<BoostDimensionKey>([
  'page_start',
  'stability',
  'route_health',
]);

function makeInitialLiveProgress(
  isRetest: boolean,
  includeSpeedTest: boolean,
): BoostScanProgress {
  const activeDims = includeSpeedTest
    ? BOOST_DIMENSIONS
    : BOOST_DIMENSIONS.filter((dim) => CORE_DIMENSION_KEYS.has(dim.key));
  const steps: BoostScanStepProgress[] = [];
  for (const dim of activeDims) {
    steps.push({
      key: dim.key,
      label: dim.label,
      status: dim.key === 'page_start' ? 'running' : 'pending',
      readout: dim.key === 'page_start' ? '正在采样…' : '等待中',
    });
    if (dim.key === 'route_health') {
      steps.push({
        key: 'safety',
        label: '安全与隐私体检',
        status: 'pending',
        readout: '等待中',
      });
    }
  }
  return {
    percent: 4,
    activeKey: 'page_start',
    activeTitle: isRetest ? '正在复测网页起手耗时' : '正在检测网页起手耗时',
    steps,
  };
}

function buildPresetRetestSteps(
  scene: BoostScenarioId,
  simMode: BoostSimRetestMode,
  includesSpeed: boolean,
): Array<{
  key: BoostScanStepKey;
  label: string;
  samples: string[];
  settled: string;
  skipped?: boolean;
}> {
  const imp = simMode === 'improved';
  const wor = simMode === 'worse';

  if (scene === 'hotel-dns') {
    return [
      {
        key: 'page_start',
        label: '重新探测 3 个新网址查网址耗时',
        samples: imp
          ? ['查网址 41 ms', '36 · 39 ms', '中位 38 ms']
          : wor
            ? ['查网址 540 ms', '565 · 590 ms', '中位 580 ms']
            : ['查网址 402 ms', '418 · 420 ms', '中位 414 ms'],
        settled: imp ? '420 → 38 ms' : wor ? '420 → 580 ms' : '420 → 414 ms',
      },
      {
        key: 'stability',
        label: '复核建立连接与网站首包回应',
        samples: imp
          ? ['建立连接 55 ms', '等待回应 86 ms', '首包 179 ms']
          : wor
            ? ['建立连接 62 ms', '首包 728 ms']
            : ['建立连接 56 ms', '首包 553 ms'],
        settled: imp ? '首包 179 ms' : wor ? '首包 728 ms' : '首包 553 ms',
      },
      {
        key: 'safety',
        label: '安全与隐私体检',
        samples: [
          '核对传输加密与泄露风险…',
          imp ? '网址解析核验通过' : '复核解析与代理状态',
        ],
        settled: imp ? '1 项风险 → 已消除' : '仍存 1 项风险',
      },
      {
        key: 'bandwidth',
        label: '复核可用带宽与高负载延迟',
        skipped: !includesSpeed,
        samples: ['下载 5.1 Mbps', '上传 2.3 Mbps', '负载 +11 ms'],
        settled: '5.1 / 2.3 Mbps',
      },
    ];
  }

  if (scene === 'proxy-detour') {
    return [
      {
        key: 'stability',
        label: '对比国内站点连续延迟与首包',
        samples: imp
          ? ['采样 36 ms', '34 · 33 ms', '首包 124 ms']
          : wor
            ? ['采样 310 ms', '326 · 318 ms']
            : ['采样 236 ms', '241 · 238 ms'],
        settled: imp ? '245 → 34 ms' : wor ? '245 → 320 ms' : '245 → 238 ms',
      },
      {
        key: 'route_health',
        label: '复核国内探测点出口路径',
        samples: imp
          ? ['探测国内出口…', '命中本地直连', '路由校验通过']
          : ['探测国内出口…', '仍经海外节点', '出口复核完成'],
        settled: imp ? '本地直连' : wor ? '远程高延迟节点' : '仍在绕行',
      },
      {
        key: 'safety',
        label: '安全与隐私体检',
        samples: [
          '核对传输加密与泄露风险…',
          imp ? '解析归属与通讯通道一致' : '核对代理与通讯通道',
        ],
        settled: imp ? '2 项提醒 → 已消除' : '仍存 2 项提醒',
      },
      {
        key: 'bandwidth',
        label: '复核直连后可用带宽',
        skipped: !includesSpeed,
        samples: imp ? ['下载 98 Mbps', '下载 112 Mbps', '上传 28 Mbps'] : ['下载 28 Mbps', '上传 12 Mbps'],
        settled: imp ? '112 / 28 Mbps' : wor ? '16 / 8 Mbps' : '28 / 12 Mbps',
      },
    ];
  }

  if (scene === 'ipv6-blackhole') {
    return [
      {
        key: 'page_start',
        label: '复核双栈起手首包耗时',
        samples: imp
          ? ['首包采样 132 ms', '126 · 128 ms']
          : wor
            ? ['等待回退 2.4 s', '首包 2.6 s']
            : ['等待回退 1.9 s', '首包 1.96 s'],
        settled: imp ? '首包 128 ms' : wor ? '回退 2.6 s' : '仍等 1.96 s',
      },
      {
        key: 'route_health',
        label: '验证 IPv4 通道响应状态',
        samples: imp
          ? ['IPv4 采样 34 ms', 'IPv4 正常 35 ms']
          : wor
            ? ['延迟 58 · 64 ms', '双栈异常']
            : ['IPv4 正常 35 ms', 'IPv6 仍超时'],
        settled: imp ? 'IPv4 优先直通' : wor ? '双栈异常' : 'IPv6 超时',
      },
      {
        key: 'safety',
        label: '安全与隐私体检',
        samples: ['核对传输加密与泄露风险…', imp ? '通道一致性正常' : '复核双栈解析状态'],
        settled: imp ? '1 项提醒 → 已消除' : '仍存 1 项提醒',
      },
    ];
  }

  if (scene === 'upload-bloat') {
    return [
      {
        key: 'stability',
        label: '连续采样日常延迟与突增次数',
        samples: imp
          ? ['采样 48 ms', '45 · 46 ms · 2 次突增']
          : wor
            ? ['采样 235 ms', '248 ms · 19 次突增']
            : ['采样 170 ms', '178 ms · 12 次突增'],
        settled: imp ? '186 → 46 ms' : wor ? '186 → 240 ms' : '186 → 174 ms',
      },
      {
        key: 'safety',
        label: '安全与隐私体检',
        samples: ['核对传输加密与泄露风险…'],
        settled: '未见明显异常',
      },
      {
        key: 'bufferbloat',
        label: includesSpeed ? '复核满载上传额外延迟与剩余上行' : '复核通道抖动收敛情况',
        samples: imp
          ? ['上传 9.5 Mbps', '额外延迟 +58 ms']
          : wor
            ? ['上传 1.8 Mbps', '额外 +540 ms']
            : ['上传 3.4 Mbps', '额外 +410 ms'],
        settled: imp ? '上传 +58 ms' : wor ? '上传 +540 ms' : '上传 +410 ms',
      },
    ];
  }

  return [
    { key: 'page_start', label: '复核核心指标', samples: ['查网址 21 ms', '延迟 28 ms'], settled: '全部正常' },
    { key: 'route_health', label: '核对前后一致性', samples: ['双栈直通', '零突增'], settled: '持续流畅' },
    { key: 'safety', label: '安全与隐私体检', samples: ['核对传输加密与泄露风险…'], settled: '未见明显异常' },
  ];
}

export function NetworkBoostWorkbench({ reviewParamEnabled }: NetworkBoostWorkbenchProps) {
  const reduced = usePrefersReducedMotion();

  // Client environment (hydrated post-mount to keep SSR deterministic)
  const [detectedOs, setDetectedOs] = useState<BoostOs>('macOS');
  const [os, setOs] = useState<BoostOs>('macOS');
  const [osCustom, setOsCustom] = useState(false);
  const [browser, setBrowser] = useState<BoostBrowser>('Chrome');

  // Optional context pills (default unselected — zero friction!)
  const [env, setEnv] = useState<BoostEnvId | ''>('');
  const [symptom, setSymptom] = useState<BoostSymptomId | ''>('');
  // Default full 5-item test (download/upload + bufferbloat); user can uncheck for 3-item data-saver mode
  const [includeSpeedTest, setIncludeSpeedTest] = useState(true);

  // Main state machine
  const [stage, setStage] = useState<WorkbenchStage>('start');
  const [animateStage, setAnimateStage] = useState(false);
  const [report, setReport] = useState<BoostReport | null>(null);
  const [retest, setRetest] = useState<BoostRetestComparison | null>(null);
  const [feedback, setFeedback] = useState<BoostRetestFeedback>('');
  const [slowTarget, setSlowTarget] = useState('');
  const [manualInput, setManualInput] = useState<BoostManualBandwidthInput | null>(null);

  // Running progress
  const [runningIsRetest, setRunningIsRetest] = useState(false);
  const [runningIsPreset, setRunningIsPreset] = useState(false);
  const [askEnvDuringWait, setAskEnvDuringWait] = useState(false);
  const [progress, setProgress] = useState<BoostScanProgress>(() =>
    makeInitialLiveProgress(false, true),
  );
  const [scanError, setScanError] = useState<string | null>(null);

  // Bill, Action plan & Security card UI states
  const [openBillDims, setOpenBillDims] = useState<Set<BoostDimensionKey>>(() => new Set());
  const [manualOpen, setManualOpen] = useState(false);
  const [focusDim, setFocusDim] = useState<{ key: BoostDimensionKey; seq: number } | null>(null);
  const [fixPulseSeq, setFixPulseSeq] = useState(0);
  const [secPulseSeq, setSecPulseSeq] = useState(0);
  const [retestWake, setRetestWake] = useState(false);

  // Right-side AI Drawer (2x2 independent draft slots: speed/security × agent/chat)
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [aiMode, setAiMode] = useState<BoostAiMode>('agent');
  const [aiFocus, setAiFocus] = useState<BoostAiFocus>('speed');
  const [aiDrafts, setAiDrafts] = useState<Record<AiDraftSlot, string | null>>(() => ({
    ...EMPTY_AI_DRAFTS,
  }));
  const [drawerCopied, setDrawerCopied] = useState(false);

  // Modals & local history
  const [modal, setModal] = useState<BoostModalKind>('none');
  const [history, setHistory] = useState<BoostHistoryRecord[]>([]);

  // Optional Review Bar (strictly gated behind ?review=1)
  const [reviewOpen, setReviewOpen] = useState(reviewParamEnabled);
  const [reviewScene, setReviewScene] = useState<BoostScenarioId>('hotel-dns');
  const [simRetest, setSimRetest] = useState<BoostSimRetestMode>('improved');
  const [presetIncludesSpeed, setPresetIncludesSpeed] = useState(true);
  const [safetyOverride, setSafetyOverride] = useState<BoostSafetySimOverride>('auto');

  const abortRef = useRef<AbortController | null>(null);
  const statsAbortRef = useRef<AbortController | null>(null);
  const presetTimersRef = useRef<number[]>([]);
  const lastCopyAtRef = useRef<number>(0);
  const retestBarRef = useRef<HTMLDivElement | null>(null);
  const secRetestBarRef = useRef<HTMLDivElement | null>(null);
  const wakeTimerRef = useRef<number>(0);
  const envRef = useRef<BoostEnvId | ''>(env);

  useEffect(() => {
    envRef.current = env;
  }, [env]);

  const clearPresetTimers = useCallback(() => {
    presetTimersRef.current.forEach((id) => window.clearTimeout(id));
    presetTimersRef.current = [];
  }, []);

  const clearAiDrafts = useCallback(() => {
    setAiDrafts({ ...EMPTY_AI_DRAFTS });
    setDrawerCopied(false);
  }, []);

  const openDrawerWithFocus = useCallback((focus: BoostAiFocus = 'speed') => {
    setAiFocus(focus);
    setDrawerCopied(false);
    setDrawerOpen(true);
  }, []);

  // Post-mount silent OS/Browser detection & local history load (0 network requests!)
  useEffect(() => {
    const client = detectClientEnv();
    setDetectedOs(client.os);
    setOs((prev) => (osCustom ? prev : client.os));
    setBrowser(client.browser);
    setHistory(loadBoostHistory());
  }, [osCustom]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      statsAbortRef.current?.abort();
      clearPresetTimers();
      window.clearTimeout(wakeTimerRef.current);
    };
  }, [clearPresetTimers]);

  // Return-wakeup reminder after copying and leaving tab > 20s
  useEffect(() => {
    const onVisibility = () => {
      if (
        document.visibilityState === 'visible' &&
        lastCopyAtRef.current > 0 &&
        stage === 'report' &&
        !retest
      ) {
        if (Date.now() - lastCopyAtRef.current >= 20_000) {
          lastCopyAtRef.current = 0;
          setRetestWake(true);
          window.clearTimeout(wakeTimerRef.current);
          wakeTimerRef.current = window.setTimeout(() => setRetestWake(false), 2600);
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [stage, retest]);

  const effectiveReport = useMemo<BoostReport | null>(() => {
    if (!report) return null;
    const withEnv = env ? applySafetyEnv(report, env) : report;
    if (reviewParamEnabled && safetyOverride !== 'auto') {
      const overrideEnv: BoostEnvId | '' =
        env || (withEnv.scenarioId === 'hotel-dns' ? 'hotel' : '');
      return {
        ...withEnv,
        safety: buildPresetSafetyOverride(safetyOverride, overrideEnv),
      };
    }
    return withEnv;
  }, [report, env, reviewParamEnabled, safetyOverride]);

  const effectiveRetest = useMemo<BoostRetestComparison | null>(() => {
    if (!retest) return null;
    const beforeWithEnv = env ? applySafetyEnv(retest.before, env) : retest.before;
    let afterWithEnv = env ? applySafetyEnv(retest.after, env) : retest.after;
    let safetyDelta = retest.safetyDelta ?? null;
    if (reviewParamEnabled && safetyOverride !== 'auto') {
      const overrideEnv: BoostEnvId | '' =
        env || (afterWithEnv.scenarioId === 'hotel-dns' ? 'hotel' : '');
      const overriddenSafety = buildPresetSafetyOverride(safetyOverride, overrideEnv);
      afterWithEnv = { ...afterWithEnv, safety: overriddenSafety };
      safetyDelta = buildSafetyRetestSummary(beforeWithEnv.safety, overriddenSafety);
    }
    return {
      ...retest,
      before: beforeWithEnv,
      after: afterWithEnv,
      safetyDelta,
    };
  }, [retest, env, reviewParamEnabled, safetyOverride]);

  const activeReport = effectiveRetest ? effectiveRetest.after : effectiveReport;

  const envDisplayLabel = useMemo(() => {
    const chosen = getEnvOption(env);
    if (chosen) return chosen.label;
    return activeReport?.defaultEnvLabel ?? '当前网络';
  }, [env, activeReport?.defaultEnvLabel]);

  const defaultPromptForSlot = useCallback(
    (targetFocus: BoostAiFocus, targetMode: BoostAiMode) => {
      if (!effectiveReport) return '';
      return buildAiPrompt({
        mode: targetMode,
        focus: targetFocus,
        report: effectiveReport,
        os,
        browser,
        env,
        symptom,
        retest: effectiveRetest,
        feedback,
        slowTarget,
      });
    },
    [effectiveReport, os, browser, env, symptom, effectiveRetest, feedback, slowTarget],
  );

  const currentSlot: AiDraftSlot = `${aiFocus}:${aiMode}`;
  const currentDrawerText = useMemo(() => {
    const draft = aiDrafts[currentSlot];
    return draft !== null ? draft : defaultPromptForSlot(aiFocus, aiMode);
  }, [aiDrafts, currentSlot, aiFocus, aiMode, defaultPromptForSlot]);

  // Real live scan / live retest
  const startLiveScan = useCallback(
    async (isRetest: boolean, speedOverride?: boolean, change: RetestChange = 'unknown') => {
      abortRef.current?.abort();
      statsAbortRef.current?.abort();
      clearPresetTimers();
      setScanError(null);
      setDrawerOpen(false);
      clearAiDrafts();

      const shouldIncludeSpeed = speedOverride ?? includeSpeedTest;
      if (speedOverride !== undefined) {
        setIncludeSpeedTest(speedOverride);
      }

      const controller = new AbortController();
      abortRef.current = controller;

      setRunningIsRetest(isRetest);
      setRunningIsPreset(false);
      setAskEnvDuringWait(!isRetest && !env && !symptom);
      setProgress(makeInitialLiveProgress(isRetest, shouldIncludeSpeed));
      setAnimateStage(true);
      setStage('running');
      window.scrollTo({ top: 0, behavior: 'auto' });

      trackBoostScanStart({
        origin: 'live',
        isRetest,
        env,
        symptom,
        os,
      });

      const baselineBefore = isRetest ? report : null;

      try {
        const result = await runNetworkBoostScan({
          signal: controller.signal,
          env,
          symptom,
          isRetest,
          includeSpeedTest: shouldIncludeSpeed,
          onProgress: (next) => {
            if (!controller.signal.aborted) {
              setProgress(next);
            }
          },
        });

        if (controller.signal.aborted) return;

        const latestEnv = envRef.current;
        const envSyncedResult = latestEnv ? applySafetyEnv(result, latestEnv) : result;

        // Only carry manual bandwidth during retest if baseline had it; fresh scan starts clean.
        const finalResult =
          isRetest && manualInput && !envSyncedResult.includesSpeedTest
            ? applyManualBandwidth(envSyncedResult, manualInput)
            : envSyncedResult;

        if (isRetest && baselineBefore) {
          const cmp = buildRetestComparison(baselineBefore, finalResult, { env: latestEnv, change });
          setRetest(cmp);
          setFeedback('');
          setSlowTarget('');
          setRetestWake(false);
          setHistory(saveBoostRecord(baselineBefore, { env: latestEnv, os, retest: cmp }));
          trackBoostRetestDone({
            origin: 'live',
            outcome: cmp.outcome,
            comparison: cmp,
            bottleneck: baselineBefore.bottleneck,
          });

          if (finalResult.origin === 'live' && finalResult.totalScore !== null) {
            statsAbortRef.current?.abort();
            const statsCtrl = new AbortController();
            statsAbortRef.current = statsCtrl;
            const afterId = finalResult.id;
            const submittedScore = finalResult.totalScore;
            void submitAnonymousBoostScore(submittedScore, { signal: statsCtrl.signal }).then(
              (livePct) => {
                if (!livePct || statsCtrl.signal.aborted) return;
                setRetest((prev) => {
                  if (
                    !prev ||
                    prev.after.id !== afterId ||
                    prev.after.totalScore !== submittedScore
                  ) {
                    return prev;
                  }
                  return {
                    ...prev,
                    after: { ...prev.after, percentile: livePct },
                    afterPercentile: livePct.percentile,
                  };
                });
              },
            );
          }
        } else {
          setReport(finalResult);
          setRetest(null);
          setManualInput(null);
          setManualOpen(false);
          setOpenBillDims(new Set());
          setFeedback('');
          setSlowTarget('');
          setRetestWake(false);
          setHistory(saveBoostRecord(finalResult, { env: latestEnv, os }));
          trackBoostScanDone({
            origin: 'live',
            tier: finalResult.tier ?? 'none',
            bottleneck: finalResult.bottleneck,
            measuredCount: finalResult.measuredCount,
          });

          if (finalResult.origin === 'live' && finalResult.totalScore !== null) {
            statsAbortRef.current?.abort();
            const statsCtrl = new AbortController();
            statsAbortRef.current = statsCtrl;
            const reportId = finalResult.id;
            const submittedScore = finalResult.totalScore;
            void submitAnonymousBoostScore(submittedScore, { signal: statsCtrl.signal }).then(
              (livePct) => {
                if (!livePct || statsCtrl.signal.aborted) return;
                setReport((prev) => {
                  if (!prev || prev.id !== reportId || prev.totalScore !== submittedScore) {
                    return prev;
                  }
                  return { ...prev, percentile: livePct };
                });
              },
            );
          }
        }

        setAnimateStage(true);
        setStage('report');
        window.scrollTo({ top: 0, behavior: 'auto' });
      } catch (err) {
        if (controller.signal.aborted) return;
        setScanError(
          err instanceof Error && err.message
            ? '部分探测请求受当前网络限制未完成，你可以重试或先看示例报告。'
            : '当前网络探测未能完成，请重试。',
        );
        setStage(isRetest && baselineBefore ? 'report' : 'start');
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    },
    [clearPresetTimers, clearAiDrafts, includeSpeedTest, env, symptom, os, report, manualInput],
  );

  // Open interactive example report (zero network calls)
  const openExampleReport = useCallback(
    (
      sceneId: BoostScenarioId = reviewScene,
      incSpeed: boolean = presetIncludesSpeed,
      envOverride: BoostEnvId | '' = env,
    ) => {
      abortRef.current?.abort();
      statsAbortRef.current?.abort();
      clearPresetTimers();
      setScanError(null);
      const preset = getPresetReport(sceneId, {
        includesSpeedTest: incSpeed,
        env: envOverride,
        manualBandwidth: incSpeed ? null : manualInput,
      });
      setReport(preset);
      setRetest(null);
      setFeedback('');
      setSlowTarget('');
      setManualOpen(false);
      setOpenBillDims(new Set());
      setRetestWake(false);
      clearAiDrafts();
      setAnimateStage(true);
      setStage('report');
      window.scrollTo({ top: 0, behavior: 'auto' });

      trackBoostScanDone({
        origin: 'preset',
        tier: preset.tier ?? 'none',
        bottleneck: preset.bottleneck,
        measuredCount: preset.measuredCount,
      });
    },
    [reviewScene, presetIncludesSpeed, env, manualInput, clearPresetTimers, clearAiDrafts],
  );

  // Preset retest animation (used when running retest on an example report)
  const finishPresetRetest = useCallback(
    (sceneId: BoostScenarioId, mode: BoostSimRetestMode) => {
      clearPresetTimers();
      const cmp = getPresetRetestComparison(sceneId, mode, {
        includesSpeedTest: presetIncludesSpeed,
        env,
        manualBandwidth: presetIncludesSpeed ? null : manualInput,
      });
      setReport(cmp.before);
      setRetest(cmp);
      setFeedback('');
      setSlowTarget('');
      setRetestWake(false);
      clearAiDrafts();
      setAnimateStage(true);
      setStage('report');
      window.scrollTo({ top: 0, behavior: 'auto' });

      trackBoostRetestDone({
        origin: 'preset',
        outcome: cmp.outcome,
        bottleneck: cmp.before.bottleneck,
      });
    },
    [clearPresetTimers, presetIncludesSpeed, env, manualInput, clearAiDrafts],
  );

  const startPresetRetest = useCallback(
    (sceneId: BoostScenarioId, mode: BoostSimRetestMode) => {
      clearPresetTimers();
      setDrawerOpen(false);
      setRunningIsRetest(true);
      setRunningIsPreset(true);
      setAskEnvDuringWait(false);
      setAnimateStage(true);
      setStage('running');
      window.scrollTo({ top: 0, behavior: 'auto' });

      trackBoostScanStart({
        origin: 'preset',
        isRetest: true,
        env,
        symptom,
        os,
      });

      const rawSteps = buildPresetRetestSteps(sceneId, mode, presetIncludesSpeed);
      const activeSteps = rawSteps.filter((st) => !st.skipped);
      const stepMs = reduced ? 120 : 380;

      const makeSnapshot = (doneCount: number, activeSampleIdx: number, pct: number): BoostScanProgress => {
        const activeStep = activeSteps[doneCount] ?? activeSteps[activeSteps.length - 1];
        return {
          percent: pct,
          activeKey: activeStep?.key ?? null,
          activeTitle: activeStep?.label ?? '正在整理复测结果',
          steps: rawSteps.map((st) => {
            if (st.skipped) {
              return {
                key: st.key,
                label: st.label,
                status: 'skipped',
                readout: '已跳过（不计分）',
              };
            }
            const aIdx = activeSteps.indexOf(st);
            if (aIdx < doneCount) {
              return { key: st.key, label: st.label, status: 'done', readout: st.settled };
            }
            if (aIdx === doneCount) {
              return {
                key: st.key,
                label: st.label,
                status: 'running',
                readout: st.samples[Math.min(activeSampleIdx, st.samples.length - 1)] ?? '采样中…',
              };
            }
            return { key: st.key, label: st.label, status: 'pending', readout: '等待中' };
          }),
        };
      };

      setProgress(makeSnapshot(0, 0, 8));

      activeSteps.forEach((st, idx) => {
        const baseDelay = idx * stepMs;
        st.samples.forEach((_, sIdx) => {
          const t = window.setTimeout(() => {
            const pct = Math.min(
              95,
              Math.round(((idx + (sIdx + 1) / (st.samples.length + 1)) / activeSteps.length) * 100),
            );
            setProgress(makeSnapshot(idx, sIdx, pct));
          }, baseDelay + Math.floor((stepMs * sIdx) / Math.max(st.samples.length, 1)));
          presetTimersRef.current.push(t);
        });
      });

      const doneTimer = window.setTimeout(() => {
        setProgress(makeSnapshot(activeSteps.length, 0, 100));
        const endTimer = window.setTimeout(() => {
          finishPresetRetest(sceneId, mode);
        }, reduced ? 60 : 200);
        presetTimersRef.current.push(endTimer);
      }, activeSteps.length * stepMs);
      presetTimersRef.current.push(doneTimer);
    },
    [clearPresetTimers, env, symptom, os, presetIncludesSpeed, reduced, finishPresetRetest],
  );

  const handleRunRetest = useCallback((change: RetestChange) => {
    if (!report) return;
    if (report.origin === 'preset') {
      startPresetRetest(report.scenarioId, simRetest);
    } else {
      void startLiveScan(true, undefined, change);
    }
  }, [report, simRetest, startPresetRetest, startLiveScan]);

  const handleStopRunning = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    clearPresetTimers();
    setStage(runningIsRetest && report ? 'report' : 'start');
  }, [clearPresetTimers, runningIsRetest, report]);

  const handleApplyManualBandwidth = useCallback(
    (input: BoostManualBandwidthInput) => {
      statsAbortRef.current?.abort();
      setManualInput(input);
      if (!report) return;
      const updatedBefore = applyManualBandwidth(report, input);
      setReport(updatedBefore);
      if (retest) {
        const updatedAfter = applyManualBandwidth(retest.after, input);
        if (retest.after.origin === 'preset') {
          setRetest(
            getPresetRetestComparison(retest.after.scenarioId, simRetest, {
              includesSpeedTest: false,
              env,
              manualBandwidth: input,
            }),
          );
        } else {
          setRetest(buildRetestComparison(updatedBefore, updatedAfter, { env, change: retest.change }));
        }
      }
      clearAiDrafts();
    },
    [report, retest, simRetest, env, clearAiDrafts],
  );

  const handleClearManualBandwidth = useCallback(() => {
    statsAbortRef.current?.abort();
    setManualInput(null);
    if (!report) return;
    const updatedBefore = applyManualBandwidth(report, null);
    setReport(updatedBefore);
    if (retest) {
      const updatedAfter = applyManualBandwidth(retest.after, null);
      if (retest.after.origin === 'preset') {
        setRetest(
          getPresetRetestComparison(retest.after.scenarioId, simRetest, {
            includesSpeedTest: false,
            env,
            manualBandwidth: null,
          }),
        );
      } else {
        setRetest(buildRetestComparison(updatedBefore, updatedAfter, { env, change: retest.change }));
      }
    }
    clearAiDrafts();
  }, [report, retest, simRetest, env, clearAiDrafts]);

  const handleScrollToFix = useCallback(() => {
    const sec = document.getElementById('fix-section');
    if (sec) {
      const y = sec.getBoundingClientRect().top + window.scrollY - 76;
      window.scrollTo({ top: Math.max(0, y), behavior: reduced ? 'auto' : 'smooth' });
      setFixPulseSeq((n) => n + 1);
    }
  }, [reduced]);

  const handleScrollToSecurity = useCallback(() => {
    const sec = document.getElementById('security-section');
    if (sec) {
      const y = sec.getBoundingClientRect().top + window.scrollY - 76;
      window.scrollTo({ top: Math.max(0, y), behavior: reduced ? 'auto' : 'smooth' });
      setSecPulseSeq((n) => n + 1);
    }
  }, [reduced]);

  const handleJumpDimension = useCallback(
    (key: BoostDimensionKey, openManual: boolean) => {
      const safeId = SAFE_DOM_DIM_ID[key];
      if (openManual) {
        setManualOpen(true);
        setFocusDim({ key, seq: Date.now() });
        window.requestAnimationFrame(() => {
          const anchor = document.getElementById('manual-speed-anchor');
          anchor?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
        });
        return;
      }
      setOpenBillDims((prev) => {
        const next = new Set(prev);
        next.add(key);
        return next;
      });
      setFocusDim({ key, seq: Date.now() });
      window.requestAnimationFrame(() => {
        const row = document.getElementById(`bill-dim-${safeId}`);
        row?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
      });
    },
    [reduced],
  );

  const handleOpenManualBandwidth = useCallback(() => {
    setManualOpen(true);
    window.requestAnimationFrame(() => {
      const anchor = document.getElementById('manual-speed-anchor');
      anchor?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
    });
  }, [reduced]);

  const handleRescanWithSpeed = useCallback(() => {
    void startLiveScan(false, true);
  }, [startLiveScan]);

  const handleToggleBillDim = useCallback((key: BoostDimensionKey) => {
    setOpenBillDims((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const handleCopiedAny = useCallback(() => {
    lastCopyAtRef.current = Date.now();
  }, []);

  const handleCloseAndRetest = useCallback(() => {
    setDrawerOpen(false);
    const bar = retestBarRef.current ?? secRetestBarRef.current;
    if (bar) {
      bar.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
      if (bar === retestBarRef.current) {
        setRetestWake(true);
        window.clearTimeout(wakeTimerRef.current);
        wakeTimerRef.current = window.setTimeout(() => setRetestWake(false), 1800);
      }
    } else if (retest || effectiveReport) {
      handleRunRetest('unknown');
    }
  }, [reduced, retest, effectiveReport, handleRunRetest]);

  const handleReviewSceneChange = useCallback(
    (nextScene: BoostScenarioId) => {
      setReviewScene(nextScene);
      openExampleReport(nextScene, presetIncludesSpeed, env);
    },
    [openExampleReport, presetIncludesSpeed, env],
  );

  const handleReviewOsChange = useCallback(
    (nextOs: BoostOs) => {
      setOs(nextOs);
      setOsCustom(nextOs !== detectedOs);
      clearAiDrafts();
    },
    [detectedOs, clearAiDrafts],
  );

  const handleReviewSimRetestChange = useCallback(
    (nextMode: BoostSimRetestMode) => {
      setSimRetest(nextMode);
      if (stage === 'report' && retest && retest.after.origin === 'preset') {
        finishPresetRetest(retest.after.scenarioId, nextMode);
      }
    },
    [stage, retest, finishPresetRetest],
  );

  const handleReviewSpeedChange = useCallback(
    (inc: boolean) => {
      setPresetIncludesSpeed(inc);
      if (stage === 'report' && report?.origin === 'preset') {
        if (retest) {
          const cmp = getPresetRetestComparison(report.scenarioId, simRetest, {
            includesSpeedTest: inc,
            env,
            manualBandwidth: inc ? null : manualInput,
          });
          setReport(cmp.before);
          setRetest(cmp);
          clearAiDrafts();
        } else {
          openExampleReport(report.scenarioId, inc, env);
        }
      }
    },
    [stage, report, retest, simRetest, env, manualInput, clearAiDrafts, openExampleReport],
  );

  const handleReviewSafetyOverrideChange = useCallback(
    (nextOverride: BoostSafetySimOverride) => {
      setSafetyOverride(nextOverride);
      clearAiDrafts();
    },
    [clearAiDrafts],
  );

  const hasFixSection =
    Boolean(effectiveReport) &&
    !effectiveRetest &&
    !(effectiveReport!.bottleneck === 'healthy' && effectiveReport!.scenarioId === 'healthy');

  const adminLinkLabel =
    env === 'corp' ? '整理给网管' : env === 'hotel' ? '整理给前台' : '整理给前台 / 网管';

  return (
    <div className={`${s.root}${reviewParamEnabled && reviewOpen ? ` ${s.hasReviewBar}` : ''}`}>
      {scanError && stage === 'start' ? (
        <div
          role="alert"
          style={{
            maxWidth: 720,
            margin: '0 auto 14px',
            padding: '10px 14px',
            borderRadius: 10,
            border: '1px solid var(--nb-warn-edge)',
            background: 'var(--nb-warn-bg)',
            color: 'var(--nb-warn-ink)',
            fontSize: 13.5,
          }}
        >
          {scanError}
        </div>
      ) : null}

      {stage === 'start' ? (
        <HomeCard
          os={os}
          browser={browser}
          env={env}
          symptom={symptom}
          includeSpeedTest={includeSpeedTest}
          animateEnter={animateStage}
          onEnvChange={(next) => {
            envRef.current = next;
            setEnv(next);
            clearAiDrafts();
          }}
          onSymptomChange={(next) => {
            setSymptom(next);
            clearAiDrafts();
          }}
          onIncludeSpeedTestChange={setIncludeSpeedTest}
          onStartLiveScan={() => void startLiveScan(false)}
          onOpenExampleReport={() =>
            openExampleReport(
              reviewScene,
              reviewParamEnabled ? presetIncludesSpeed : includeSpeedTest,
              env,
            )
          }
        />
      ) : null}

      {stage === 'running' ? (
        <div data-replay-block="">
          <RunningView
            progress={progress}
            isRetest={runningIsRetest}
            isPresetRun={runningIsPreset}
            env={env}
            symptom={symptom}
            askEnvDuringWait={askEnvDuringWait}
            animateEnter={animateStage}
            onSelectWaitEnv={(next) => {
              envRef.current = next;
              setEnv(next);
              clearAiDrafts();
            }}
            onStop={handleStopRunning}
            onSkipPreset={
              runningIsPreset && report
                ? () => finishPresetRetest(report.scenarioId, simRetest)
                : undefined
            }
          />
        </div>
      ) : null}

      {stage === 'report' && effectiveReport && activeReport ? (
        <div data-replay-block="">
          <ReportCard
            report={effectiveReport}
            retest={effectiveRetest}
            env={env}
            envDisplayLabel={envDisplayLabel}
            symptom={symptom}
            os={os}
            browser={browser}
            feedback={feedback}
            slowTarget={slowTarget}
            animateStage={animateStage}
            onRescan={() => void startLiveScan(false)}
            onRescanWithSpeed={handleRescanWithSpeed}
            onRepeatComparison={() => handleRunRetest('unknown')}
            onBackToInitial={() => {
              setRetest(null);
              setFeedback('');
              setSlowTarget('');
              clearAiDrafts();
              setAnimateStage(true);
              window.scrollTo({ top: 0, behavior: 'auto' });
            }}
            onOpenShare={() => setModal('share')}
            onOpenMethod={() => setModal('method')}
            onOpenDrawer={() => openDrawerWithFocus('speed')}
            onOpenSecurityDrawer={() => openDrawerWithFocus('security')}
            onScrollToFix={handleScrollToFix}
            onScrollToSecurity={handleScrollToSecurity}
            onJumpDimension={handleJumpDimension}
            onOpenManualBandwidth={handleOpenManualBandwidth}
            onFeedbackChange={(fb) => {
              setFeedback(fb);
              if (fb === 'slow') clearAiDrafts();
            }}
            onSlowTargetChange={(val) => {
              setSlowTarget(val);
              clearAiDrafts();
            }}
          />

          {hasFixSection ? (
            <ActionPlanCard
              report={effectiveReport}
              os={os}
              osCustom={osCustom}
              env={env}
              animateEnter={animateStage}
              pulseSeq={fixPulseSeq}
              retestWake={retestWake}
              retestBarRef={retestBarRef}
              onSelectOs={(nextOs) => {
                setOs(nextOs);
                setOsCustom(nextOs !== detectedOs);
                clearAiDrafts();
              }}
              onCopiedAction={handleCopiedAny}
              onOpenDrawer={() => openDrawerWithFocus('speed')}
              onRunRetest={handleRunRetest}
            />
          ) : null}

          <SecurityCheckCard
            report={activeReport}
            retest={effectiveRetest}
            os={os}
            osCustom={osCustom}
            env={env}
            envDisplayLabel={envDisplayLabel}
            hasFixSection={hasFixSection}
            animateEnter={animateStage}
            enterDelay={hasFixSection ? '130ms' : '100ms'}
            pulseSeq={secPulseSeq}
            retestBarRef={secRetestBarRef}
            onSelectOs={(nextOs) => {
              setOs(nextOs);
              setOsCustom(nextOs !== detectedOs);
              clearAiDrafts();
            }}
            onCopiedAction={handleCopiedAny}
            onOpenSecurityDrawer={() => openDrawerWithFocus('security')}
            onRunRetest={handleRunRetest}
          />

          <ScoreBreakdownCard
            report={activeReport}
            openDims={openBillDims}
            manualOpen={manualOpen}
            focusDim={focusDim}
            animateEnter={animateStage}
            enterDelay={hasFixSection ? '160ms' : '135ms'}
            onToggleDim={handleToggleBillDim}
            onToggleManualOpen={setManualOpen}
            onApplyManualBandwidth={handleApplyManualBandwidth}
            onClearManualBandwidth={handleClearManualBandwidth}
            onRescanWithSpeed={handleRescanWithSpeed}
          />
        </div>
      ) : null}

      {/* Workbench auxiliary links above global SiteFooter */}
      <div className={s.auxFooter}>
        <div className={s.auxLinks}>
          {stage === 'report' && report ? (
            <>
              <button type="button" className={s.btnLink} onClick={() => setModal('record')}>
                {adminLinkLabel}
              </button>
              <span className={s.auxSep} aria-hidden="true">
                ·
              </span>
            </>
          ) : null}
          <button type="button" className={s.btnLink} onClick={() => setModal('method')}>
            评分与检测说明
          </button>
          <span className={s.auxSep} aria-hidden="true">
            ·
          </span>
          <button type="button" className={s.btnLink} onClick={() => setModal('history')}>
            本机记录{history.length > 0 ? ` (${history.length})` : ''}
          </button>
          {stage === 'report' ? (
            <>
              <span className={s.auxSep} aria-hidden="true">
                ·
              </span>
              <button
                type="button"
                className={s.btnLink}
                onClick={() => {
                  abortRef.current?.abort();
                  clearPresetTimers();
                  setDrawerOpen(false);
                  setRetest(null);
                  setFeedback('');
                  setAnimateStage(true);
                  setStage('start');
                  window.scrollTo({ top: 0, behavior: 'auto' });
                }}
              >
                返回开始
              </button>
            </>
          ) : null}
          {reviewParamEnabled && !reviewOpen ? (
            <>
              <span className={s.auxSep} aria-hidden="true">
                ·
              </span>
              <button type="button" className={s.btnLink} onClick={() => setReviewOpen(true)}>
                展开评审条
              </button>
            </>
          ) : null}
        </div>
        <div>
          ipqc.cc 网络体检与提速 · 纯只读检测，不会修改系统或
          <span className={s.nowrap}>路由器设置</span>
        </div>
      </div>

      {/* Right-Side AI Drawer */}
      {effectiveReport ? (
        <div data-replay-block="">
          <AiPromptDrawer
          open={drawerOpen}
          mode={aiMode}
          focus={aiFocus}
          text={currentDrawerText}
          copied={drawerCopied}
          report={effectiveReport}
          retest={effectiveRetest}
          envDisplayLabel={envDisplayLabel}
          symptom={symptom}
          os={os}
          browser={browser}
          feedback={feedback}
          slowTarget={slowTarget}
          onModeChange={(nextMode) => {
            setAiMode(nextMode);
            setDrawerCopied(false);
          }}
          onFocusChange={(nextFocus) => {
            setAiFocus(nextFocus);
            setDrawerCopied(false);
          }}
          onTextChange={(nextText) => {
            setAiDrafts((prev) => ({ ...prev, [currentSlot]: nextText }));
            setDrawerCopied(false);
          }}
          onResetDraft={() => {
            setAiDrafts((prev) => ({ ...prev, [currentSlot]: null }));
            setDrawerCopied(false);
          }}
          onCopied={() => {
            handleCopiedAny();
            setDrawerCopied(true);
            trackBoostPromptCopy({
              mode: aiMode,
              focus: aiFocus,
              os,
              isRetest: Boolean(effectiveRetest),
              origin: activeReport?.origin ?? 'live',
            });
          }}
          onClose={() => setDrawerOpen(false)}
          onCloseAndRetest={handleCloseAndRetest}
        />
        </div>
      ) : null}

      {/* Accessible Modals */}
      <div data-replay-block="">
        <BoostModals
          modal={modal}
          report={effectiveReport}
          retest={effectiveRetest}
          env={env}
          envDisplayLabel={envDisplayLabel}
          os={os}
          browser={browser}
          history={history}
          onClose={() => setModal('none')}
          onClearHistory={() => {
            clearBoostHistory();
            setHistory([]);
          }}
          onCopiedAction={handleCopiedAny}
        />
      </div>

      {/* Optional Review Bar — STRICTLY only rendered when ?review=1 */}
      {reviewParamEnabled ? (
        <ReviewBar
          visible={reviewOpen}
          scene={reviewScene}
          os={os}
          simRetest={simRetest}
          presetIncludesSpeed={presetIncludesSpeed}
          safetyOverride={safetyOverride}
          onSceneChange={handleReviewSceneChange}
          onOsChange={handleReviewOsChange}
          onSimRetestChange={handleReviewSimRetestChange}
          onPresetSpeedChange={handleReviewSpeedChange}
          onSafetyOverrideChange={handleReviewSafetyOverrideChange}
          onHide={() => setReviewOpen(false)}
        />
      ) : null}
    </div>
  );
}
