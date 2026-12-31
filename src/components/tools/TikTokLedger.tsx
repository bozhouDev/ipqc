'use client';

import { TONE_CLASS } from '@/components/purity/IdentityCard';
import type { EnPurityView } from '@/lib/en/purity-en-view';
import { SCORING_CONSTANTS } from '@/lib/scoring/rules-metadata';
import type { Assessment } from '@/lib/tiktok/rules';
import type { IpReport } from '@/types/ipqc';
import {
  formatLineDetail,
  formatRuleTitle,
  getApplicableRuleDocs,
} from './tiktok-copy';
import { maskFreeText, type Tone } from './tiktok-view';
import s from './tiktok-workbench.module.css';

interface TikTokLedgerProps {
  en: boolean;
  assessment: Assessment | null;
  report: IpReport | null;
  enView: EnPurityView | null;
  maskIp: boolean;
}

export function TikTokLedger({
  en,
  assessment,
  report,
  enView,
  maskIp,
}: TikTokLedgerProps) {
  const purityScore =
    report && !report.score.insufficientEvidence ? report.score.value : null;
  const riskScore = purityScore !== null ? 100 - purityScore : null;
  const purityRows = en
    ? (enView?.ledgerRows ?? []).map((row) => ({
        key: row.id,
        label: maskFreeText(row.label, maskIp),
        reason: maskFreeText(row.reason, maskIp),
        source: row.source ? maskFreeText(row.source, maskIp) : row.source,
        delta: row.delta,
        cap: row.cap,
        tone: row.tone as Tone,
      }))
    : (report?.score.breakdown ?? []).map((item, idx) => ({
        key: `${item.id}-${idx}`,
        label: maskFreeText(item.label, maskIp),
        reason: maskFreeText(item.reason, maskIp),
        source: item.source ? maskFreeText(item.source, maskIp) : item.source,
        delta: item.delta,
        cap: item.cap,
        tone: (item.delta < 0 ? 'bad' : item.cap !== undefined ? 'warn' : 'neutral') as Tone,
      }));
  const purityCap = en ? enView?.appliedCap ?? null : report?.score.appliedCap ?? null;

  const fitMode = assessment?.mode ?? 'lookup';
  const isSeller = Boolean(
    assessment && assessment.mode === 'self' && assessment.market.kind === 'seller',
  );
  const fitLines = assessment
    ? assessment.lines.filter(
        (l) =>
          l.disposition === 'counted' ||
          l.disposition === 'merged' ||
          l.disposition === 'exempt' ||
          l.disposition === 'unavailable' ||
          l.code === 'pbl' ||
          l.code === 'policy' ||
          l.code === 'slow' ||
          l.code === 'timeout' ||
          l.code === 'reachable',
      )
    : [];

  const ruleDocs = getApplicableRuleDocs(fitMode, isSeller, en);

  return (
    <>
    <div className={s.dualLedger}>
      {/* Left column: TikTok Scenario Fit Ledger */}
      <div className={s.ledgerCol}>
        <div className={s.ledgerColHead}>
          {fitMode === 'lookup'
            ? en ? 'Residential order · IPQC checklist' : '住宅验货 · 本页核对规则'
            : en ? 'TikTok self-check · IPQC checklist' : '本机排查 · 本页核对规则'}
        </div>
        <div className="qc-bill">
          {assessment && assessment.status !== 'insufficient' && assessment.status !== 'pending' && (
            <div className="qc-bill-row">
              <span>{en ? 'Checklist baseline' : '规则起始分'}</span>
              <span className="qc-mono">{assessment.base}</span>
            </div>
          )}
          {fitLines.map((line, i) => {
            const title = formatRuleTitle(line.code, en);
            const detail = maskFreeText(formatLineDetail(line, en), maskIp);
            const valueStr =
              line.disposition === 'merged'
                ? en ? 'Merged' : '合并'
                : line.disposition === 'unavailable'
                  ? en ? 'N/A' : '待查'
                  : line.effectiveDelta === 0
                    ? '+0'
                    : String(line.effectiveDelta);
            const toneClass =
              line.disposition === 'counted' && line.effectiveDelta < 0
                ? 'qc-bad'
                : line.tone === 'warn'
                  ? 'qc-warn'
                  : 'qc-neu';
            return (
              <div key={`${line.code}-${i}`} className={`qc-bill-row ${s.ledgerRowRich}`}>
                <div>
                  <div>{title}</div>
                  {detail && <div className={s.ledgerReason}>{detail}</div>}
                </div>
                <span className={`qc-mono ${toneClass} ${s.ledgerVal}`}>
                  {valueStr}
                  {line.disposition === 'counted' && line.cap !== null && (
                    <small className={s.capTag}>
                      {en ? `Rule cap ${line.cap}` : `规则上限 ${line.cap}`}
                    </small>
                  )}
                </span>
              </div>
            );
          })}
          {assessment && assessment.subtotal !== null && (
            <div className="qc-bill-row">
              <span>{en ? 'Subtotal' : '扣分小计'}</span>
              <span className="qc-mono">{assessment.subtotal}</span>
            </div>
          )}
          {assessment && assessment.ruleCap !== null && (
            <div className="qc-bill-row">
              <div>
                <div>
                  {assessment.appliedCap !== null
                    ? en ? 'Applied cap' : '生效上限'
                    : en ? 'Lowest candidate cap (not applied)' : '最低候选上限（未触发）'}
                </div>
              </div>
              <span className={`qc-mono ${assessment.appliedCap !== null ? 'qc-warn' : 'qc-neu'}`}>
                {assessment.appliedCap !== null ? `≤ ${assessment.appliedCap}` : `${assessment.ruleCap} (${en ? 'Not applied' : '未触发'})`}
              </span>
            </div>
          )}
          <div className="qc-bill-row is-total">
            <span>{en ? 'TikTok fit score' : '场景适配结果'}</span>
            <span className="qc-mono">
              {assessment?.score !== null && assessment?.score !== undefined
                ? assessment.score
                : assessment?.status === 'partial'
                  ? en ? 'Partial (withheld)' : '待补证 · 未出总分'
                  : en ? 'Not scored' : '暂不评分'}
            </span>
          </div>
        </div>

        <details className={s.rulesDrawer}>
          <summary>
            {en ? 'View all applicable rules' : '查看全部适用规则'}
          </summary>
          <p className={s.detailHint}>
            {en
              ? `Only the strictest rule per group is scored; weaker same-group matches are marked Merged.${fitMode === 'self' ? ' When a manual market mismatches, time-zone gap is merged into the market mismatch; when clock or exit location is unverified, time-zone penalty is paused (+0).' : ''} Private IPs, shared infrastructure, or insufficient sources are not scored. Missing required sources withhold the 90–100 tier; when offline lists and at least 1 online anonymizer source (including active cache) succeed, auxiliary feeds at daily quota are exempted.`
              : `同组规则仅计最严一项，其余标为合并。${fitMode === 'self' ? '手选市场不符时，时区差合并计入目标市场；时钟矛盾或定位未确认时，时区差暂停扣分（+0）。' : ''}私网、共享基础设施或来源不足时暂不评分；关键来源缺失时扣留 90–100 最高档；本站离线名单与至少 1 个在线匿名源（含有效期内缓存）已核查时，其余外部源仅因日额度用尽可豁免。`}
          </p>
          <div className={s.rulesTable}>
            {ruleDocs.map((row) => (
              <div key={row.code} className={s.rulesRow}>
                <span className={s.rulesGroup}>{row.group}</span>
                <span>{row.rule}</span>
                <span className="qc-mono">{row.impact}</span>
              </div>
            ))}
          </div>
        </details>
      </div>

      {/* Right column: General IP Purity Original Ledger */}
      <div className={s.ledgerCol}>
        <div className={s.ledgerColHead}>
          {en ? 'General IP purity · Original report' : '通用 IP 纯净度 · 原始报告'}
        </div>
        <div className="qc-bill">
          <div className="qc-bill-row">
            <span>{en ? 'Baseline score' : '起始基准分'}</span>
            <span className="qc-mono">{SCORING_CONSTANTS.baseScore}</span>
          </div>
          {purityRows.map((row) => (
            <div key={row.key} className={`qc-bill-row ${s.ledgerRowRich}`}>
              <div>
                <div>{row.label}</div>
                {row.reason && <div className={s.ledgerReason}>{row.reason}</div>}
                {row.source && <div className={s.ledgerSource}>{row.source}</div>}
              </div>
              <span className={`qc-mono ${TONE_CLASS[row.tone]} ${s.ledgerVal}`}>
                {row.delta === 0 ? '+0' : row.delta}
                {row.cap !== undefined && (
                  <small className={s.capTag}>
                    {en ? `Rule cap ${row.cap}` : `规则上限 ${row.cap}`}
                  </small>
                )}
              </span>
            </div>
          ))}
          {purityCap !== null && (
            <div className="qc-bill-row">
              <div>
                <div>{en ? 'Effective cap applied' : '实际生效硬上限'}</div>
                {purityCap.reason && (
                  <div className={s.ledgerReason}>
                    {maskFreeText(purityCap.reason, maskIp)}
                  </div>
                )}
              </div>
              <span className="qc-mono qc-warn">≤ {purityCap.cap}</span>
            </div>
          )}
          <div className="qc-bill-row is-total">
            <span>{en ? 'Purity / converted risk' : '纯净度 / 换算风险'}</span>
            <span className="qc-mono">
              {purityScore !== null
                ? `${purityScore} / ${riskScore}`
                : en ? 'Not scored' : '证据不足'}
            </span>
          </div>
        </div>
      </div>
    </div>
    <p className={s.detailHint}>
      {en
        ? 'Other checkers weight registry records, historical blacklists, or commercial callback telemetry differently; compare specific evidence rather than single totals.'
        : '不同检测站分别侧重注册归属、历史黑名单或商业回连遥测，总分差异属常见现象，建议以具体命中项为准。'}
    </p>
    </>
  );
}
