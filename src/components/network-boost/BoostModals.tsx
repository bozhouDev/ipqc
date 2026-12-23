'use client';

import { Check, Copy, Download, Share2, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  BOOST_DIMENSIONS,
  BOOST_SCORE_TIERS,
} from '@/lib/scoring/network-boost-rules';
import { buildAdminNote } from '@/lib/tools/network-boost-presets';
import { comparisonBasis } from '@/lib/tools/network-boost-readout';
import type {
  BoostBrowser,
  BoostDimensionResult,
  BoostEnvId,
  BoostHistoryRecord,
  BoostOs,
  BoostPercentileInfo,
  BoostReport,
  BoostRetestComparison,
  BoostSafetyLevel,
} from '@/lib/tools/network-boost-types';
import {
  copyToClipboard,
  formatLocalTime,
  trackBoostShareExport,
} from './client-utils';
import m from './method-breakdown.module.css';
import s from './network-boost.module.css';
import {
  dataUrlToPngBlob,
  drawBoostShareCard,
  type ShareCardSkin,
} from './share-canvas';

export type BoostModalKind = 'none' | 'method' | 'record' | 'share' | 'history';

function scoreText(score: number | null | undefined) {
  return score == null ? '未评分' : `${score} 分`;
}

function DimensionScore({ dimension }: { dimension?: BoostDimensionResult }) {
  if (!dimension?.measured) return <span className={m.note}>未测</span>;
  return (
    <>
      {scoreText(dimension.score)}
      {dimension.source === 'manual' ? <small className={m.source}>手填</small> : null}
    </>
  );
}

function ScoreTable({ report, before }: { report: BoostReport; before?: BoostReport }) {
  return (
    <table className={m.scores} aria-label={before ? '上次和本次评分明细' : '评分明细'}>
      <thead>
        <tr>
          <th scope="col">体检项</th>
          <th scope="col">权重</th>
          {before ? <th scope="col">上次</th> : null}
          <th scope="col">{before ? '本次' : '得分'}</th>
        </tr>
      </thead>
      <tbody>
        {BOOST_DIMENSIONS.map((meta) => {
          const dimension = report.dimensions.find((dim) => dim.key === meta.key);
          return (
            <tr key={meta.key}>
              <th scope="row">{dimension?.label ?? meta.label}</th>
              <td>{dimension?.weight ?? meta.weight}%</td>
              {before ? (
                <td><DimensionScore dimension={before.dimensions.find((dim) => dim.key === meta.key)} /></td>
              ) : null}
              <td><DimensionScore dimension={dimension} /></td>
            </tr>
          );
        })}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row" colSpan={2}>综合评分</th>
          {before ? <td>{scoreText(before.totalScore)}</td> : null}
          <td>{scoreText(report.totalScore)}</td>
        </tr>
      </tfoot>
    </table>
  );
}

function percentileBasis(info: BoostPercentileInfo): string {
  switch (info.basis) {
    case 'live':
      return `主要依据 ${info.sampleCount} 次匿名体检的分数，结合公开体验分布估算`;
    case 'blended':
      return `结合公开体验分布和 ${info.sampleCount} 次匿名体检的分数估算`;
    case 'reference':
      return info.sampleCount > 0
        ? `以公开体验分布为主，结合 ${info.sampleCount} 次匿名体检的分数估算`
        : '按公开体验分布估算';
  }
}

function ScoringMethod() {
  return (
    <>
      <p className={m.note}>
        将参与评分的各项得分乘以权重后求和，再除以参与评分的权重之和，四舍五入得出 0–100 分。未测项目不计分，手填结果按带宽规则折算后计分。
      </p>
      <table className={s.ftable}>
        <thead>
          <tr>
            <th scope="col">体检项</th>
            <th scope="col">权重</th>
            <th scope="col">说明</th>
          </tr>
        </thead>
        <tbody>
          {BOOST_DIMENSIONS.map((dim) => (
            <tr key={dim.key}>
              <td>{dim.label}</td>
              <td>{dim.weight}%</td>
              <td>{dim.description}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className={m.note}>
        <b>档位划分：</b>
        {BOOST_SCORE_TIERS.map((t, idx) => (
          <span key={t.tier}>
            {idx > 0 ? ' · ' : ''}
            {t.min === 0 ? `${t.max + 1} 以下` : `${t.min}–${t.max}`} {t.label}
          </span>
        ))}
        。
      </p>
      <p className={m.note}>
        <b>参考百分位：</b>
        将匿名体检分数按分值汇总，再结合公开体验分布估算。样本为体检次数，不记录公网 IP 或个人设备信息。
      </p>
      <p className={m.note}>
        <b>安全与隐私体检：</b>
        安全体检独立于 5 项流畅度评分，使用状态提示。浏览器只读核查连接传输加密与防篡改、中间代理信号、网址解析归属、实时通讯防泄露与出口风险记录 5 项可见信号。受浏览器沙箱限制，Wi-Fi 加密方式、同名钓鱼热点、局域网设备隔离与嗅探、本机根证书、系统代理和开放端口需在本机核对，或通过桌面端只读命令复核。
      </p>
      <p className={m.note}>
        <b>网页观测边界：</b>
        网页只读运行，无法查看路由器管理页、Wi-Fi 信号强度或本机后台进程，也不会自动修改系统设置。完整体检包含约 10 MB 渐进测速，可在开始页取消勾选切为省流模式。
      </p>
    </>
  );
}

function MethodDetails({ report, retest }: { report: BoostReport; retest: BoostRetestComparison | null }) {
  const basis = retest ? comparisonBasis(retest) : null;
  const before = retest && basis === 'same' ? retest.before : undefined;
  const percentile = report.totalScore !== null ? report.percentile : null;

  return (
    <>
      <p className={m.note}>
        {report.origin === 'preset' ? '示例报告 · ' : ''}
        {before ? '两次均有' : '本次有'} {report.measuredCount} 项参与评分。
        {report.measuredCount < 5 ? '未测项目不扣分。' : ''}
      </p>
      <ScoreTable report={report} before={before} />
      {retest && !before ? (
        <>
          <p className={m.note}>
            {basis === 'incomplete' ? '部分数据缺失，请分别查看两次得分。' : '两次测试条件不同，请分别查看得分。'}
          </p>
          <details className={m.fold}>
            <summary>上次评分明细 · {scoreText(retest.before.totalScore)}</summary>
            <ScoreTable report={retest.before} />
          </details>
        </>
      ) : null}
      {percentile ? (
        <p className={`${m.note} ${m.percentile}`}>
          {percentileBasis(percentile)}，本次得分约在第 {percentile.percentile} 百分位。
        </p>
      ) : null}
      <details className={m.fold}>
        <summary>评分与检测说明</summary>
        <ScoringMethod />
      </details>
    </>
  );
}

function historySafetyLabel(level?: BoostSafetyLevel): string | null {
  switch (level) {
    case 'ok':
      return '安全未见异常';
    case 'warn':
      return '安全有提醒';
    case 'risk':
      return '安全发现风险';
    case 'unknown':
      return '安全部分未知';
    default:
      return null;
  }
}

interface BoostModalsProps {
  modal: BoostModalKind;
  report: BoostReport | null;
  retest: BoostRetestComparison | null;
  env: BoostEnvId | '';
  envDisplayLabel: string;
  os: BoostOs;
  browser: BoostBrowser;
  history: readonly BoostHistoryRecord[];
  onClose: () => void;
  onClearHistory: () => void;
  onCopiedAction: () => void;
}

export function BoostModals({
  modal,
  report,
  retest,
  env,
  envDisplayLabel,
  os,
  browser,
  history,
  onClose,
  onClearHistory,
  onCopiedAction,
}: BoostModalsProps) {
  const [recordText, setRecordText] = useState('');
  const [recordCopied, setRecordCopied] = useState(false);

  const [shareSkin, setShareSkin] = useState<ShareCardSkin>('paper');
  const [cardUrl, setCardUrl] = useState('');
  const [picCopied, setPicCopied] = useState(false);
  const [canNativeShare, setCanNativeShare] = useState(false);

  useEffect(() => {
    if (modal === 'none') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [modal, onClose]);

  // Refresh admin note when record dialog opens
  useEffect(() => {
    if (modal !== 'record' || !report) return;
    setRecordCopied(false);
    setRecordText(
      buildAdminNote({
        report,
        os,
        browser,
        env,
        retest,
      }),
    );
  }, [modal, report, os, browser, env, retest]);

  // Render 1080x1440 Canvas PNG when share modal opens or skin toggles
  useEffect(() => {
    if (modal !== 'share' || !report) {
      setCardUrl('');
      setCanNativeShare(false);
      return;
    }
    setPicCopied(false);
    const dataUrl = drawBoostShareCard({
      report,
      retest,
      envLabel: envDisplayLabel,
      os,
      browser,
      skin: shareSkin,
    });
    setCardUrl(dataUrl);
    try {
      if (dataUrl && typeof navigator !== 'undefined' && typeof navigator.canShare === 'function') {
        const file = new File([dataUrlToPngBlob(dataUrl)], 'IPQC-网络体检与提速.png', {
          type: 'image/png',
        });
        setCanNativeShare(navigator.canShare({ files: [file] }));
      } else {
        setCanNativeShare(false);
      }
    } catch {
      setCanNativeShare(false);
    }
  }, [modal, report, retest, envDisplayLabel, os, browser, shareSkin]);

  if (modal === 'none') return null;

  const isWide = modal === 'share';
  const origin = (retest ? retest.after : report)?.origin ?? 'live';
  const methodReport = modal === 'method' ? retest?.after ?? report : null;

  const modalTitle =
    modal === 'method'
      ? retest
        ? '复测明细'
        : methodReport
          ? '本次评分明细'
          : '评分公式与网页观测边界'
      : modal === 'record'
        ? env === 'corp'
          ? '整理给网管的排查记录'
          : env === 'hotel'
            ? '整理给前台的排查记录'
            : '整理给前台 / 网管的排查记录'
        : modal === 'share'
          ? '分享体检成绩图'
          : '本机网络体检记录';

  const handleCopyRecord = async () => {
    await copyToClipboard(recordText);
    onCopiedAction();
    setRecordCopied(true);
  };

  const handleCopyPic = async () => {
    if (!cardUrl) return;
    try {
      const blob = dataUrlToPngBlob(cardUrl);
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        setPicCopied(true);
        trackBoostShareExport({
          action: 'copy',
          skin: shareSkin,
          isRetest: Boolean(retest),
          origin,
        });
      }
    } catch {
      // Browser does not support image clipboard write
    }
  };

  const handleNativeShare = async () => {
    if (!cardUrl) return;
    try {
      const blob = dataUrlToPngBlob(cardUrl);
      await navigator.share({
        files: [new File([blob], 'IPQC-网络体检与提速.png', { type: 'image/png' })],
      });
      trackBoostShareExport({
        action: 'native',
        skin: shareSkin,
        isRetest: Boolean(retest),
        origin,
      });
    } catch {
      // User cancelled share
    }
  };

  return (
    <div
      className={s.modalBackdrop}
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`${s.modalDialog}${isWide ? ` ${s.modalDialogWide}` : ''}${methodReport ? ` ${m.dialog}` : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="nb-modal-title"
      >
        <div className={s.sheetIn}>
          <div className={s.sheetHead}>
            <h2 id="nb-modal-title">{modalTitle}</h2>
            <button type="button" className={s.iconBtn} aria-label="关闭弹窗" onClick={onClose}>
              <X size={18} aria-hidden="true" />
            </button>
          </div>

          {modal === 'method' ? (
            <>
              {methodReport ? <MethodDetails report={methodReport} retest={retest} /> : <ScoringMethod />}
              {!methodReport ? (
                <div style={{ marginTop: 16 }}>
                  <button type="button" className={`${s.btnPrimary} ${s.btnSm}`} onClick={onClose}>
                    知道了
                  </button>
                </div>
              ) : null}
            </>
          ) : null}

          {modal === 'record' ? (
            <>
              <p className={s.muted} style={{ marginBottom: 10 }}>
                已去除公网 IP、位置与 Wi-Fi 名称，可先编辑再复制发送。
              </p>
              <textarea
                className={s.recordTa}
                rows={10}
                aria-label="脱敏排查记录"
                value={recordText}
                onChange={(e) => {
                  setRecordText(e.target.value);
                  setRecordCopied(false);
                }}
              />
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 14 }}>
                <button
                  type="button"
                  className={`${s.btnPrimary} ${s.btnSm}${recordCopied ? ` ${s.isCopiedBtn}` : ''}`}
                  onClick={handleCopyRecord}
                >
                  {recordCopied ? (
                    <>
                      <Check size={15} aria-hidden="true" />
                      已复制 ✓
                    </>
                  ) : (
                    <>
                      <Copy size={15} aria-hidden="true" />
                      复制记录
                    </>
                  )}
                </button>
                <button type="button" className={s.btnLink} onClick={onClose}>
                  关闭
                </button>
              </div>
            </>
          ) : null}

          {modal === 'share' && report ? (
            <div className={s.shareBody}>
              <div className={s.picCol}>
                {cardUrl ? (
                  <img
                    src={cardUrl}
                    alt="IPQC 网络体检竖版成绩图"
                    className={s.sharePic}
                  />
                ) : (
                  <div className={s.muted} style={{ padding: 40, textAlign: 'center' }}>
                    正在生成成绩图…
                  </div>
                )}
              </div>
              <div>
                <h3 style={{ fontSize: 18, fontWeight: 660, margin: '0 0 4px' }}>网络体检与提速</h3>
                <p className={s.muted}>高清竖版 PNG · 1080 × 1440</p>
                <div className={s.skins}>
                  <button
                    type="button"
                    className={s.skinStyle}
                    aria-pressed={shareSkin === 'paper'}
                    onClick={() => setShareSkin('paper')}
                  >
                    <span className={s.skinDotLight} aria-hidden="true" />
                    浅色皮肤
                  </button>
                  <button
                    type="button"
                    className={s.skinStyle}
                    aria-pressed={shareSkin === 'ink'}
                    onClick={() => setShareSkin('ink')}
                  >
                    <span className={s.skinDotDark} aria-hidden="true" />
                    深色皮肤
                  </button>
                </div>
                <div className={s.picBtns}>
                  <a
                    href={cardUrl || undefined}
                    download="IPQC-网络体检与提速.png"
                    className={`${s.btnPrimary} ${s.btnSm}`}
                    onClick={() =>
                      trackBoostShareExport({
                        action: 'download',
                        skin: shareSkin,
                        isRetest: Boolean(retest),
                        origin,
                      })
                    }
                  >
                    <Download size={15} aria-hidden="true" />
                    保存图片
                  </a>
                  <button
                    type="button"
                    className={`${s.btnOutline} ${s.btnSm}${picCopied ? ` ${s.isCopied}` : ''}`}
                    onClick={handleCopyPic}
                  >
                    {picCopied ? (
                      <>
                        <Check size={15} aria-hidden="true" />
                        已复制 ✓
                      </>
                    ) : (
                      <>
                        <Copy size={15} aria-hidden="true" />
                        复制图片
                      </>
                    )}
                  </button>
                  {canNativeShare ? (
                    <button
                      type="button"
                      className={`${s.btnOutline} ${s.btnSm}`}
                      onClick={handleNativeShare}
                    >
                      <Share2 size={15} aria-hidden="true" />
                      系统分享
                    </button>
                  ) : null}
                </div>
                <p className={s.muted} style={{ marginTop: 12 }}>
                  脱敏图片在本地浏览器生成，不含公网 IP、位置或 Wi-Fi 名称。
                </p>
              </div>
            </div>
          ) : null}

          {modal === 'history' ? (
            <>
              <p className={s.muted}>
                以下摘要仅保存在当前浏览器本地，不含公网 IP、位置或 Wi-Fi 名称。
              </p>
              {history.length === 0 ? (
                <div className={s.muted} style={{ padding: '24px 0', textAlign: 'center' }}>
                  还没有本机体检记录。完成一次实时体检后会自动记在这里。
                </div>
              ) : (
                <div className={s.historyList}>
                  {history.map((item) => (
                    <div key={item.id} className={s.historyRow}>
                      <div className={s.historyMeta}>
                        <strong>
                          {item.isRetest && item.previousScore != null
                            ? `复测 ${item.previousScore} → ${item.totalScore} 分`
                            : `${item.totalScore} 分`}
                          {' · '}
                          {item.headline}
                        </strong>
                        <span>
                          {formatLocalTime(item.createdAt)} · {item.envLabel} · {item.os} · 已测{' '}
                          {item.measuredCount}/5 项
                          {historySafetyLabel(item.safetyLevel)
                            ? ` · ${historySafetyLabel(item.safetyLevel)}`
                            : ''}
                        </span>
                      </div>
                      <span className={`${s.badge} ${s.badgeNeu}`}>{item.totalScore} 分</span>
                    </div>
                  ))}
                </div>
              )}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  marginTop: 14,
                }}
              >
                {history.length > 0 ? (
                  <button type="button" className={s.btnLink} onClick={onClearHistory}>
                    <Trash2 size={14} aria-hidden="true" />
                    清空本机记录
                  </button>
                ) : (
                  <span />
                )}
                <button type="button" className={`${s.btnPrimary} ${s.btnSm}`} onClick={onClose}>
                  关闭
                </button>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
