/**
 * /claude 症状分诊条纯规则引擎（3 个有页面实测信号支撑的症状）
 *
 * 原则：
 * - 只陈述官方状态、本页实测到的信号与客观核对去处；
 * - 绝不出现「能用」「保证不封」「保活」或代理客户端/规避教程；
 * - 所有带 IP 的文本均经 maskIpsInText 处理。
 */

import type { DerivedClaudeStatusView } from '@/components/inspector/ClaudeStatusCard';
import { maskIpsInText } from '@/components/ui/theme-tokens';
import type {
  AiEnvCheckKey,
  AiEnvironmentAssessment,
  PlatformVerdict,
} from '@/types/ipqc';
import type { AiExitRow, AiPageView, AiTone } from './view-model';

export type TriageSymptomId = '403' | 'captcha' | 'cli';

export interface TriageChipMeta {
  id: TriageSymptomId;
  hashId: `triage-${TriageSymptomId}`;
  label: string;
}

export const TRIAGE_CHIPS: readonly TriageChipMeta[] = [
  { id: '403', hashId: 'triage-403', label: '打不开或 403' },
  { id: 'captcha', hashId: 'triage-captcha', label: '老弹人机验证' },
  { id: 'cli', hashId: 'triage-cli', label: 'Claude Code 报错' },
];

export const ANTHROPIC_HELP_URL = 'https://support.claude.com/';
export const STABILITY_GUIDE_PATH = '/guides/claude-stability-layers';

export interface TriageSignalItem {
  id: string;
  name: string;
  value: string;
  tone: AiTone;
  targetId: string;
  /** 若目标在环境体检 9 宫格内，派发 ipqc:open-check 展开该项 */
  checkKey?: AiEnvCheckKey;
}

export interface TriageDestination {
  label: string;
  href?: string;
  external?: boolean;
  action?: 'open_terminal';
  /** 仅桌面端或仅手机端展示（用于终端核对按钮 vs 手机提示） */
  only?: 'desktop' | 'mobile';
}

export interface TriageResult {
  symptom: TriageSymptomId;
  officialText: string;
  officialTone: 'ok' | 'warn' | 'bad' | 'info' | 'neutral';
  officialState: 'ok' | 'degraded' | 'outage' | 'maintenance' | 'unavailable' | 'loading';
  officialLink?: { label: string; href: string };
  scanState: 'scanning' | 'complete' | 'error';
  signals: TriageSignalItem[];
  signalWarnCount: number;
  destinations: TriageDestination[];
}

export interface TriageBuildInput {
  symptom: TriageSymptomId;
  phase: 'loading' | 'ready' | 'error';
  isScanning: boolean;
  view: AiPageView;
  assessment: AiEnvironmentAssessment | null;
  verdict: PlatformVerdict | null;
  statusView: DerivedClaudeStatusView | null;
  statusLoading: boolean;
  maskIp: boolean;
}

const SYMPTOM_COMPONENT_RE: Record<TriageSymptomId, RegExp> = {
  '403': /claude\.ai|claude\s*api|\bapi\b/i,
  captcha: /claude\.ai/i,
  cli: /claude\s*code|claude\s*api|\bapi\b/i,
};

function checkStatusToTone(status: string | undefined): AiTone {
  if (status === 'pass') return 'ok';
  if (status === 'warn' || status === 'notice') return 'warn';
  if (status === 'fail') return 'bad';
  return 'neutral';
}

function resolveOfficialRow(
  symptom: TriageSymptomId,
  statusView: DerivedClaudeStatusView | null,
  statusLoading: boolean,
): Pick<TriageResult, 'officialText' | 'officialTone' | 'officialState' | 'officialLink'> {
  if (!statusView || (statusLoading && statusView.badgeLabel === '获取中')) {
    return {
      officialText: '正在获取官方状态…',
      officialTone: 'neutral',
      officialState: 'loading',
    };
  }
  if (statusView.isUnavailable) {
    return {
      officialText: '官方状态暂时无法获取',
      officialTone: 'neutral',
      officialState: 'unavailable',
      officialLink: { label: 'status.claude.com ↗', href: statusView.sourceUrl },
    };
  }

  const pattern = SYMPTOM_COMPONENT_RE[symptom];
  const matched = statusView.displayComponents.filter((c) => pattern.test(c.name));
  const abnormal = matched.filter((c) => c.tone === 'bad' || c.tone === 'warn');
  const maint = matched.filter((c) => c.tone === 'info');
  const unknown = matched.filter((c) => !c.knownStatus || c.tone === 'neutral');

  let officialText: string;
  let officialTone: TriageResult['officialTone'] = statusView.tone;
  if (matched.length > 0) {
    if (abnormal.length > 0) {
      officialText = abnormal.map((c) => `${c.name}：${c.statusLabel}`).join('；');
      officialTone = abnormal.some((c) => c.tone === 'bad') ? 'bad' : 'warn';
    } else if (maint.length > 0) {
      officialText = maint.map((c) => `${c.name}：${c.statusLabel}`).join('；');
      officialTone = 'info';
    } else if (unknown.length > 0) {
      officialText = unknown.map((c) => `${c.name}：${c.statusLabel}`).join('；');
      officialTone = 'neutral';
    } else {
      officialText = `${matched.map((c) => c.name).join('、')} 正常`;
      officialTone = 'ok';
    }
  } else {
    officialText = statusView.headline;
  }

  const officialState: TriageResult['officialState'] =
    officialTone === 'ok'
      ? 'ok'
      : officialTone === 'info'
        ? 'maintenance'
        : officialTone === 'bad'
          ? 'outage'
          : officialTone === 'warn'
            ? 'degraded'
            : 'unavailable';

  return { officialText, officialTone, officialState };
}

function summarizeTerminalRow(exit: AiExitRow | undefined): { value: string; tone: AiTone } {
  const st = exit?.terminal?.state ?? 'unchecked';
  if (st === 'exact') {
    return { value: `${exit?.display ? `${exit.display} · ` : ''}与本站出口一致`, tone: 'ok' };
  }
  if (st === 'dual_stack') {
    return { value: `${exit?.display ? `${exit.display} · ` : ''}同网络 · v4/v6 不同`, tone: 'neutral' };
  }
  if (st === 'different') {
    return { value: `${exit?.display ? `${exit.display} · ` : ''}与本站出口不同`, tone: 'warn' };
  }
  if (st === 'unknown') {
    return { value: '已回传 · 信息不全，未判定', tone: 'neutral' };
  }
  return { value: '未核对', tone: 'neutral' };
}

export function buildTriage(input: TriageBuildInput): TriageResult {
  const { symptom, phase, isScanning, view, assessment, verdict, statusView, statusLoading, maskIp } = input;
  const official = resolveOfficialRow(symptom, statusView, statusLoading);

  const scanState: TriageResult['scanState'] =
    phase === 'error'
      ? 'error'
      : !assessment || isScanning || phase === 'loading'
        ? 'scanning'
        : 'complete';

  const facts = new Map(view.facts.map((f) => [f.key, f]));
  const checks = new Map((assessment?.checks ?? []).map((c) => [c.key, c]));
  const m = (text: string) => maskIpsInText(text, maskIp);

  const signals: TriageSignalItem[] = [];

  if (scanState === 'complete') {
    if (symptom === '403') {
      const regionFact = facts.get('region');
      const totalEps = view.endpoints.length;
      const okEps = view.endpoints.filter((e) => e.tone === 'ok' || e.tone === 'warn').length;
      const badEp = view.endpoints.find((e) => e.tone === 'bad');
      const reachValue = badEp
        ? `${badEp.host} ${badEp.statusLabel ?? badEp.text}`
        : totalEps > 0
          ? `${okEps} / ${totalEps} 个域名可达`
          : null;
      const reachTone: AiTone = badEp ? 'bad' : totalEps > 0 && okEps === totalEps ? 'ok' : totalEps > 0 ? 'warn' : 'neutral';
      const ipRep = checks.get('ip_reputation');
      const routing = checks.get('routing_parity');

      if (regionFact) {
        signals.push({
          id: 'region',
          name: '地区支持',
          value: m(regionFact.value),
          tone: regionFact.tone,
          targetId: 'qc-fact-region',
        });
      }
      if (reachValue) {
        signals.push({
          id: 'reach',
          name: '接口连通',
          value: m(reachValue),
          tone: reachTone,
          targetId: 'qc-eps-claude',
        });
      }
      if (ipRep) {
        signals.push({
          id: 'ip_reputation',
          name: 'IP 纯净度',
          value: m(ipRep.currentValue),
          tone: checkStatusToTone(ipRep.status),
          targetId: 'qc-chk-ip_reputation',
          checkKey: 'ip_reputation',
        });
      }
      if (routing) {
        signals.push({
          id: 'routing_parity',
          name: '线路一致',
          value: m(routing.currentValue),
          tone: checkStatusToTone(routing.status),
          targetId: 'qc-chk-routing_parity',
          checkKey: 'routing_parity',
        });
      }
    } else if (symptom === 'captcha') {
      const ipRep = checks.get('ip_reputation');
      const browser = checks.get('browser_integrity');
      const stability = checks.get('ip_stability');
      const leakFact = facts.get('leak');

      if (ipRep) {
        signals.push({
          id: 'ip_reputation',
          name: 'IP 纯净度',
          value: m(ipRep.currentValue),
          tone: checkStatusToTone(ipRep.status),
          targetId: 'qc-chk-ip_reputation',
          checkKey: 'ip_reputation',
        });
      }
      if (browser) {
        signals.push({
          id: 'browser_integrity',
          name: '浏览器特征',
          value: m(browser.currentValue),
          tone: checkStatusToTone(browser.status),
          targetId: 'qc-chk-browser_integrity',
          checkKey: 'browser_integrity',
        });
      }
      if (stability) {
        signals.push({
          id: 'ip_stability',
          name: '7 日出口',
          value: m(stability.currentValue),
          tone: checkStatusToTone(stability.status),
          targetId: 'qc-chk-ip_stability',
          checkKey: 'ip_stability',
        });
      }
      if (leakFact) {
        signals.push({
          id: 'leak',
          name: '本机泄露',
          value: m(leakFact.value),
          tone: leakFact.tone,
          targetId: 'qc-fact-leak',
        });
      }
    } else {
      const terminalExit = view.exits.find((e) => e.key === 'terminal');
      const termSummary = summarizeTerminalRow(terminalExit);
      signals.push({
        id: 'terminal',
        name: '终端出口',
        value: termSummary.value,
        tone: termSummary.tone,
        targetId: 'qc-exit-terminal',
      });

      const apiEp =
        view.endpoints.find((e) => e.host === 'api.anthropic.com') ??
        view.endpoints.find((e) => e.host.includes('anthropic.com'));
      const rawApiEp = verdict?.endpoints?.find((e) => e.host === 'api.anthropic.com');
      const apiText = apiEp
        ? apiEp.text
        : rawApiEp?.httpStatus
          ? `HTTP ${rawApiEp.httpStatus}`
          : '未能实测';
      signals.push({
        id: 'api_endpoint',
        name: 'api.anthropic.com',
        value: m(apiText),
        tone: apiEp?.tone ?? 'neutral',
        targetId: 'qc-eps-claude',
      });

      const routing = checks.get('routing_parity');
      if (routing) {
        signals.push({
          id: 'routing_parity',
          name: '线路一致',
          value: m(routing.currentValue),
          tone: checkStatusToTone(routing.status),
          targetId: 'qc-chk-routing_parity',
          checkKey: 'routing_parity',
        });
      }
    }
  }

  const signalWarnCount = signals.filter((s) => s.tone === 'warn' || s.tone === 'bad').length;

  let destinations: TriageDestination[];
  if (symptom === '403') {
    destinations = [
      { label: '看 403 的排查顺序 →', href: `${STABILITY_GUIDE_PATH}#symptom-403` },
      { label: 'Anthropic 帮助中心 ↗', href: ANTHROPIC_HELP_URL, external: true },
    ];
  } else if (symptom === 'captcha') {
    destinations = [
      { label: '看人机验证的排查顺序 →', href: `${STABILITY_GUIDE_PATH}#symptom-captcha` },
      { label: 'Anthropic 帮助中心 ↗', href: ANTHROPIC_HELP_URL, external: true },
    ];
  } else {
    destinations = [
      { label: '核对终端出口', action: 'open_terminal', only: 'desktop' },
      { label: '在电脑上打开本页可核对终端', only: 'mobile' },
      { label: '报 429 或用量上限 →', href: `${STABILITY_GUIDE_PATH}#symptom-429` },
      { label: '看 Claude Code 报错排查 →', href: `${STABILITY_GUIDE_PATH}#symptom-cli` },
    ];
  }

  return {
    symptom,
    ...official,
    scanState,
    signals,
    signalWarnCount,
    destinations,
  };
}
