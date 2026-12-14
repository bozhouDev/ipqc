'use client';

import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { getDimensionTone, scoreManualBandwidth } from '@/lib/scoring/network-boost-rules';
import type {
  BoostBandwidthUnit,
  BoostDimensionKey,
  BoostManualBandwidthInput,
  BoostReport,
  BoostTone,
} from '@/lib/tools/network-boost-types';
import { SAFE_DOM_DIM_ID } from './client-utils';
import s from './network-boost.module.css';

interface ScoreBreakdownCardProps {
  report: BoostReport;
  openDims: ReadonlySet<BoostDimensionKey>;
  manualOpen: boolean;
  focusDim: { key: BoostDimensionKey; seq: number } | null;
  animateEnter: boolean;
  enterDelay?: string;
  onToggleDim: (key: BoostDimensionKey) => void;
  onToggleManualOpen: (open: boolean) => void;
  onApplyManualBandwidth: (input: BoostManualBandwidthInput) => void;
  onClearManualBandwidth: () => void;
  onRescanWithSpeed: () => void;
}

function toneClass(tone: BoostTone): string {
  switch (tone) {
    case 'ok':
      return s.toneOk;
    case 'good':
      return s.toneGood;
    case 'warn':
      return s.toneWarn;
    case 'bad':
      return s.toneBad;
    case 'skip':
      return s.toneSkip;
  }
}

export function ScoreBreakdownCard({
  report,
  openDims,
  manualOpen,
  focusDim,
  animateEnter,
  enterDelay = '140ms',
  onToggleDim,
  onToggleManualOpen,
  onApplyManualBandwidth,
  onClearManualBandwidth,
  onRescanWithSpeed,
}: ScoreBreakdownCardProps) {
  const [unit, setUnit] = useState<BoostBandwidthUnit>(report.manualBandwidth?.unit ?? 'Mbps');
  const [downText, setDownText] = useState<string>(
    report.manualBandwidth ? String(report.manualBandwidth.rawDown) : '',
  );
  const [upText, setUpText] = useState<string>(
    report.manualBandwidth?.rawUp != null ? String(report.manualBandwidth.rawUp) : '',
  );
  const downInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (manualOpen) {
      window.requestAnimationFrame(() => downInputRef.current?.focus());
    }
  }, [manualOpen]);

  useEffect(() => {
    if (!report.manualBandwidth) return;
    setUnit(report.manualBandwidth.unit);
    setDownText(String(report.manualBandwidth.rawDown));
    setUpText(report.manualBandwidth.rawUp != null ? String(report.manualBandwidth.rawUp) : '');
  }, [report.manualBandwidth]);

  const totalScore = report.totalScore ?? 0;
  const enterCls = animateEnter ? ` ${s.stageEnter}` : '';

  const downNum = parseFloat(downText);
  const upNum = parseFloat(upText);
  const mult = unit === 'MB/s' ? 8 : 1;

  let previewText = '输入下载（及可选上传）数值后自动换算；1 MB/s = 8 Mbps。';
  if (downText.trim() !== '') {
    if (!Number.isNaN(downNum) && downNum > 0) {
      const dm = downNum * mult;
      const hasUp = upText.trim() !== '' && !Number.isNaN(upNum) && upNum > 0;
      const um = hasUp ? upNum * mult : null;
      const est = scoreManualBandwidth(downNum, hasUp ? upNum : null, unit);
      if (est !== null) {
        previewText =
          unit === 'MB/s'
            ? `自动 ×8 换算：下载 ${dm.toFixed(1)} Mbps${um !== null ? ` · 上传 ${um.toFixed(1)} Mbps` : ''} → 预计得分 ${est} 分`
            : `折合文件速率：下载 ${(dm / 8).toFixed(2)} MB/s${um !== null ? ` · 上传 ${(um / 8).toFixed(2)} MB/s` : ''} → 预计得分 ${est} 分`;
      }
    } else {
      previewText = '请输入大于 0 的下载速度（1 MB/s = 8 Mbps）。';
    }
  }

  const handleApply = () => {
    if (Number.isNaN(downNum) || downNum <= 0) {
      downInputRef.current?.focus();
      return;
    }
    const validUp = upText.trim() !== '' && !Number.isNaN(upNum) && upNum > 0 ? upNum : null;
    onApplyManualBandwidth({ down: downNum, up: validUp, unit });
    onToggleManualOpen(false);
  };

  const isSpeedFailed = Boolean(report.speedTestFailed);
  const showOptBar = !report.includesSpeedTest;
  const applied = report.manualBandwidth;
  const measuredDimensions = report.dimensions.filter((d) => d.measured);
  const rowsToShow =
    measuredDimensions.length > 0 ? measuredDimensions : report.dimensions.slice(0, 3);

  const headSubtitle =
    report.measuredCount >= 5
      ? report.speedNodeLabel
        ? `已测全部 5 项 · ${report.speedNodeLabel} · 点开看依据`
        : '已测全部 5 项 · 点开看依据'
      : `按已测 ${rowsToShow.length} 项权重折算 · 点开看依据`;

  return (
    <section
      id="score-bill"
      className={`${s.card} ${s.billCard}${enterCls}`}
      style={{ ['--enter-d' as string]: enterDelay }}
      aria-label="得分明细账单"
    >
      <div className={s.billHead}>
        <h2>{totalScore} 分是怎么来的</h2>
        <span className={s.muted}>{headSubtitle}</span>
      </div>

      {rowsToShow.map((dim) => {
        const safeId = SAFE_DOM_DIM_ID[dim.key];
        const tone = getDimensionTone(dim.score);
        const isOpen = openDims.has(dim.key);
        const isFocused = focusDim?.key === dim.key;

        const summaryText =
          dim.key === 'bandwidth' && dim.source === 'manual' && applied
            ? `手填下载 ${applied.downMbps.toFixed(1)} Mbps${applied.upMbps !== null ? ` · 上传 ${applied.upMbps.toFixed(1)} Mbps` : ''}（原填 ${applied.rawDown}${applied.rawUp !== null ? `/${applied.rawUp}` : ''} ${applied.unit}）`
            : dim.summary;

        const detailText =
          dim.key === 'bandwidth' && dim.source === 'manual' && applied
            ? `已按你手填的测速结果自动统一换算为 Mbps 并按带宽梯度打分（记 ${applied.score} 分），已并入总分。`
            : dim.detail;

        return (
          <div
            key={isFocused ? `${dim.key}-pulse-${focusDim.seq}` : dim.key}
            id={`bill-dim-${safeId}`}
            className={`${s.billRow}${isFocused ? ` ${s.billRowPulse}` : ''}`}
          >
            <button
              type="button"
              className={s.billTrigger}
              aria-expanded={isOpen}
              aria-controls={`bill-panel-${safeId}`}
              onClick={() => onToggleDim(dim.key)}
            >
              <span className={s.billDim}>{dim.label}</span>
              <span className={s.billW}>{dim.weight}%</span>
              <span className={s.billRead}>{summaryText}</span>
              <span className={`${s.billScore} ${toneClass(tone)}`}>
                {dim.measured && dim.score !== null ? `${dim.score} 分` : '—'}
              </span>
              <ChevronDown
                size={15}
                className={`${s.billChev} ${s.accChev}${isOpen ? ` ${s.isExpandedChev}` : ''}`}
                aria-hidden="true"
              />
            </button>

            <div
              id={`bill-panel-${safeId}`}
              className={`${s.accPanel}${isOpen ? ` ${s.isOpen}` : ''}`}
              aria-hidden={!isOpen}
            >
              <div className={s.accInner}>
                <div className={s.billDetail}>
                  <div>{detailText}</div>
                  {dim.boundary ? <div className={s.billBound}>{dim.boundary}</div> : null}
                </div>
              </div>
            </div>
          </div>
        );
      })}

      {showOptBar ? (
        <div id="manual-speed-anchor">
          <div className={`${s.billOptBar}${isSpeedFailed ? ` ${s.billOptBarWarn}` : ''}`}>
            <span className={s.billOptText}>
              {isSpeedFailed
                ? applied
                  ? '本次测速节点暂不可达，已按其余 3 项与手填带宽出分'
                  : '本次测速节点暂不可达，已按其余 3 项出分'
                : applied
                  ? `已手填可用带宽 ${applied.downMbps.toFixed(1)}${applied.upMbps !== null ? ` / ${applied.upMbps.toFixed(1)}` : ''} Mbps（省流模式未测高负载抗压）`
                  : '省流模式未测下载、上传与高负载抗压'}
            </span>
            <span className={s.billOptLinks}>
              <button
                type="button"
                className={`${s.btnLink} ${s.btnLinkEm}`}
                onClick={onRescanWithSpeed}
              >
                {isSpeedFailed ? '重试体检' : '开启完整 5 项重测'}
              </button>
              <span className={s.billOptSep} aria-hidden="true">
                ·
              </span>
              <button
                type="button"
                className={`${s.btnLink} ${s.btnLinkEm}`}
                aria-expanded={manualOpen}
                aria-controls="manual-speed-form"
                onClick={() => onToggleManualOpen(!manualOpen)}
              >
                {manualOpen
                  ? '收起手填表单'
                  : applied
                    ? '修改测速结果'
                    : '手填已有测速结果'}
              </button>
              {applied ? (
                <>
                  <span className={s.billOptSep} aria-hidden="true">
                    ·
                  </span>
                  <button
                    type="button"
                    className={s.btnLink}
                    onClick={() => {
                      setDownText('');
                      setUpText('');
                      onClearManualBandwidth();
                    }}
                  >
                    清除
                  </button>
                </>
              ) : null}
            </span>
          </div>

          {manualOpen ? (
            <div id="manual-speed-form" className={s.billManualBox}>
              <div className={s.manualInputs}>
                <div className={s.field}>
                  <label htmlFor="manual-down">下载速度</label>
                  <input
                    ref={downInputRef}
                    id="manual-down"
                    type="number"
                    min="0.1"
                    max="10000"
                    step="0.1"
                    placeholder={unit === 'MB/s' ? '如 12.5' : '如 100'}
                    value={downText}
                    onChange={(e) => setDownText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleApply();
                    }}
                  />
                </div>

                <div className={s.field}>
                  <label htmlFor="manual-up">上传速度（可选）</label>
                  <input
                    id="manual-up"
                    type="number"
                    min="0.1"
                    max="10000"
                    step="0.1"
                    placeholder={unit === 'MB/s' ? '如 3.0' : '如 24'}
                    value={upText}
                    onChange={(e) => setUpText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleApply();
                    }}
                  />
                </div>

                <div className={s.field} style={{ minWidth: 'auto' }}>
                  <label>单位</label>
                  <div className={s.segUnit} role="group" aria-label="测速单位">
                    <button
                      type="button"
                      aria-pressed={unit === 'Mbps'}
                      onClick={() => setUnit('Mbps')}
                    >
                      Mbps
                    </button>
                    <button
                      type="button"
                      aria-pressed={unit === 'MB/s'}
                      onClick={() => setUnit('MB/s')}
                    >
                      MB/s
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  className={`${s.btnPrimary} ${s.btnXs}`}
                  onClick={handleApply}
                >
                  应用并重算总分
                </button>
                <button
                  type="button"
                  className={s.btnLink}
                  onClick={() => onToggleManualOpen(false)}
                >
                  收起
                </button>
              </div>
              <div className={s.convLine}>{previewText}</div>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className={s.billTotal}>
        <span>结果</span>
        <span className={s.mono}>
          已测权重 {report.measuredWeight}% 加权折算 = {totalScore} 分
        </span>
      </div>
    </section>
  );
}
