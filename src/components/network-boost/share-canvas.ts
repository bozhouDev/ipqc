/**
 * 前端本地 Canvas 绘制 1080×1440 竖版脱敏分享成绩图
 *
 * 硬约束：
 * - 100% 浏览器本地绘制，绝不上传任何用户数据；
 * - 不含公网 IP、精确位置、账号密码或 Wi-Fi 名称；
 * - 全图零内部黑话，统一使用对外 5 维中文名称；
 * - 右下角二维码指向 https://ipqc.cc/network-boost（ISO/IEC 18004 Version 2-L）。
 */

import {
  computeReferencePercentile,
  formatSafetyOverallBadge,
  getScoreTier,
  isHighScoreCelebration,
} from '@/lib/scoring/network-boost-rules';
import type {
  BoostBrowser,
  BoostOs,
  BoostReport,
  BoostRetestComparison,
} from '@/lib/tools/network-boost-types';

/** ISO/IEC 18004 QR Version 2-L (25×25, Mask 2) — https://ipqc.cc/network-boost */
const NETWORK_BOOST_QR_CELLS: readonly (readonly number[])[] = [
  [1,1,1,1,1,1,1,0,0,0,0,0,1,0,0,0,1,0,1,1,1,1,1,1,1],
  [1,0,0,0,0,0,1,0,1,0,1,0,1,0,1,1,0,0,1,0,0,0,0,0,1],
  [1,0,1,1,1,0,1,0,0,0,0,0,0,0,1,0,1,0,1,0,1,1,1,0,1],
  [1,0,1,1,1,0,1,0,1,1,1,0,0,1,1,0,0,0,1,0,1,1,1,0,1],
  [1,0,1,1,1,0,1,0,0,1,0,1,0,0,1,0,1,0,1,0,1,1,1,0,1],
  [1,0,0,0,0,0,1,0,1,1,0,0,0,0,1,1,1,0,1,0,0,0,0,0,1],
  [1,1,1,1,1,1,1,0,1,0,1,0,1,0,1,0,1,0,1,1,1,1,1,1,1],
  [0,0,0,0,0,0,0,0,0,1,1,1,1,0,0,0,1,0,0,0,0,0,0,0,0],
  [1,1,1,1,1,0,1,1,1,1,0,0,0,1,1,0,0,1,0,1,0,1,0,1,0],
  [1,0,1,0,0,0,0,0,0,0,1,1,0,0,1,0,0,1,0,1,0,0,0,1,0],
  [0,0,1,1,0,0,1,0,1,0,1,0,0,1,1,1,1,0,1,1,0,1,0,1,1],
  [0,0,0,0,1,0,0,0,1,0,0,1,0,0,1,0,0,0,1,0,1,0,0,0,1],
  [1,1,0,1,1,0,1,1,0,1,1,1,1,1,1,1,0,1,1,0,1,0,1,1,1],
  [1,1,1,1,0,1,0,0,0,1,0,1,0,1,0,0,1,1,0,1,0,1,0,1,0],
  [1,0,1,0,0,1,1,1,0,0,1,0,0,1,1,1,1,0,1,1,1,1,0,1,1],
  [1,0,0,1,1,0,0,0,0,0,0,1,0,0,1,0,0,1,1,1,1,0,0,0,1],
  [1,0,0,0,0,1,1,0,0,1,0,1,1,1,1,1,1,1,1,1,1,0,1,0,0],
  [0,0,0,0,0,0,0,0,1,0,1,1,0,0,1,1,1,0,0,0,1,1,0,0,0],
  [1,1,1,1,1,1,1,0,1,1,0,0,1,1,0,0,1,0,1,0,1,0,1,1,1],
  [1,0,0,0,0,0,1,0,0,1,0,1,1,0,0,0,1,0,0,0,1,1,0,1,1],
  [1,0,1,1,1,0,1,0,1,0,1,0,1,1,1,1,1,1,1,1,1,0,1,1,0],
  [1,0,1,1,1,0,1,0,1,1,0,1,0,1,0,1,1,1,1,0,1,1,1,1,1],
  [1,0,1,1,1,0,1,0,1,1,1,0,0,1,0,0,1,0,0,0,0,1,1,0,1],
  [1,0,0,0,0,0,1,0,1,0,1,0,0,0,1,1,1,0,1,1,1,1,0,0,1],
  [1,1,1,1,1,1,1,0,1,0,1,1,1,1,0,1,0,1,0,1,1,1,1,1,1],
];

export type ShareCardSkin = 'paper' | 'ink';

export interface DrawShareCardOptions {
  report: BoostReport;
  retest: BoostRetestComparison | null;
  envLabel: string;
  os: BoostOs;
  browser: BoostBrowser;
  skin: ShareCardSkin;
}

function drawRoundRect(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  g.beginPath();
  if (typeof g.roundRect === 'function') {
    g.roundRect(x, y, w, h, r);
  } else {
    const rr = Math.min(r, w / 2, h / 2);
    g.moveTo(x + rr, y);
    g.arcTo(x + w, y, x + w, y + h, rr);
    g.arcTo(x + w, y + h, x, y + h, rr);
    g.arcTo(x, y + h, x, y, rr);
    g.arcTo(x, y, x + w, y, rr);
    g.closePath();
  }
}

function drawFourPointSparkle(
  g: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  color: string,
  alpha: number,
) {
  const inner = radius * 0.25;
  g.save();
  g.translate(cx, cy);
  g.globalAlpha = alpha;
  g.fillStyle = color;
  g.beginPath();
  g.moveTo(0, -radius);
  g.quadraticCurveTo(inner * 0.45, -inner * 0.45, radius, 0);
  g.quadraticCurveTo(inner * 0.45, inner * 0.45, 0, radius);
  g.quadraticCurveTo(-inner * 0.45, inner * 0.45, -radius, 0);
  g.quadraticCurveTo(-inner * 0.45, -inner * 0.45, 0, -radius);
  g.closePath();
  g.fill();
  g.restore();
}

export function drawBoostShareCard(opts: DrawShareCardOptions): string {
  const { report, retest, envLabel, os, browser, skin } = opts;
  const night = skin === 'ink';

  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1440;
  const g = canvas.getContext('2d');
  if (!g) return '';

  const W = 1080;
  const activeReport = retest ? retest.after : report;
  const currentScore = activeReport.totalScore ?? 0;
  const beforeScore = retest?.before.totalScore ?? currentScore;
  const tier = getScoreTier(currentScore);
  const beforeTier = getScoreTier(beforeScore);
  const delta = retest ? retest.totalDelta : 0;
  const comparable = !retest?.basis || retest.basis === 'same';
  const isRetest = Boolean(retest) && comparable;
  const outcome = comparable ? retest?.outcome ?? null : null;
  const isImproved = outcome === 'improved' || outcome === 'partial';
  const isHealthy = activeReport.bottleneck === 'healthy' && activeReport.scenarioId === 'healthy';

  const currentPct =
    activeReport.percentile?.percentile ??
    (activeReport.totalScore !== null ? computeReferencePercentile(activeReport.totalScore) : null);
  const beforePct =
    retest?.beforePercentile ??
    (retest?.before.totalScore != null
      ? computeReferencePercentile(retest.before.totalScore)
      : null);
  const afterPct = retest?.afterPercentile ?? currentPct;
  const basisLabel = activeReport.percentile?.basisLabel ?? '参考公开体验分布';

  const isCelebration = isHighScoreCelebration({
    score: activeReport.totalScore,
    retestOutcome: outcome,
    totalDelta: isRetest ? delta : null,
  });
  const isHighScore = currentScore >= 90;
  const isPrestige = isHighScore || isCelebration;

  const paper = night ? '#0d131a' : '#f6f8fa';
  const card = night ? '#141c26' : '#ffffff';
  const ink = night ? '#eef2f7' : '#0f172a';
  const soft = night ? '#94a3b8' : '#475569';
  const stroke = night ? '#263242' : '#e2e8f0';
  const teal = night ? '#34d399' : '#059669';
  const tealDeep = night ? '#a7f3d0' : '#046c4e';
  const mintBg = night ? '#0e2d24' : '#ecfdf5';
  const gold = night ? '#f5b942' : '#d97706';
  const warn = night ? '#fbbf24' : '#b45309';
  const warnBg = night ? '#2e2212' : '#fffbeb';
  const blue = night ? '#60a5fa' : '#2563eb';
  const skyBg = night ? '#12253e' : '#eff6ff';
  const danger = night ? '#f87171' : '#b91c1c';
  const roseBg = night ? '#33181a' : '#fef2f2';
  const neuBg = night ? '#1e2632' : '#f1f5f9';
  const fontSans =
    '-apple-system, BlinkMacSystemFont, "Helvetica Neue", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", Arial, sans-serif';
  const fontMono = '"SFMono-Regular", Menlo, Consolas, monospace';

  const rbox = (
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
    fill: string | CanvasGradient,
    edge?: string | CanvasGradient,
    edgeWidth = 2,
  ) => {
    drawRoundRect(g, x, y, w, h, r);
    g.fillStyle = fill;
    g.fill();
    if (edge) {
      g.lineWidth = edgeWidth;
      g.strokeStyle = edge;
      g.stroke();
    }
  };

  const line = (x1: number, y1: number, x2: number, y2: number, col: string, lw = 2) => {
    g.beginPath();
    g.moveTo(x1, y1);
    g.lineTo(x2, y2);
    g.strokeStyle = col;
    g.lineWidth = lw;
    g.stroke();
  };

  const txt = (
    t: string,
    x: number,
    y: number,
    size = 32,
    weight = 500,
    col = ink,
    align: CanvasTextAlign = 'left',
    max = 940,
    fam = fontSans,
  ) => {
    g.font = `${weight} ${size}px ${fam}`;
    g.fillStyle = col;
    g.textAlign = align;
    g.fillText(t, x, y, max);
  };

  const measure = (t: string, size: number, weight: number, fam = fontSans): number => {
    g.font = `${weight} ${size}px ${fam}`;
    return g.measureText(t).width;
  };

  g.lineCap = 'round';
  g.fillStyle = paper;
  g.fillRect(0, 0, W, 1440);

  // Ambient Top Glow (High score & celebration get dual emerald + warm gold glow)
  if (isPrestige) {
    const emeraldGlow = g.createRadialGradient(890, 190, 16, 890, 190, 640);
    emeraldGlow.addColorStop(0, night ? 'rgba(16, 185, 129, 0.25)' : 'rgba(16, 185, 129, 0.17)');
    emeraldGlow.addColorStop(0.55, night ? 'rgba(14, 78, 61, 0.10)' : 'rgba(167, 243, 208, 0.09)');
    emeraldGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    g.fillStyle = emeraldGlow;
    g.fillRect(0, 0, W, 780);

    const goldGlow = g.createRadialGradient(210, 210, 10, 210, 210, 520);
    goldGlow.addColorStop(0, night ? 'rgba(245, 185, 66, 0.17)' : 'rgba(251, 191, 36, 0.16)');
    goldGlow.addColorStop(0.6, night ? 'rgba(245, 185, 66, 0.05)' : 'rgba(254, 243, 199, 0.08)');
    goldGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    g.fillStyle = goldGlow;
    g.fillRect(0, 0, W, 720);

    // Subtle top-right micro-sparkles in open whitespace
    drawFourPointSparkle(g, 962, 194, 13, '#f5b942', night ? 0.72 : 0.68);
    drawFourPointSparkle(g, 916, 214, 8, '#08a889', night ? 0.62 : 0.52);
    drawFourPointSparkle(g, 1004, 224, 6.5, '#2ed9bd', night ? 0.58 : 0.48);
  } else {
    const glow = g.createRadialGradient(900, 220, 10, 900, 220, 620);
    glow.addColorStop(0, night ? '#0f3329' : '#dcfce7');
    glow.addColorStop(1, paper);
    g.fillStyle = glow;
    g.fillRect(0, 0, W, 740);
  }

  // Brand mark
  g.save();
  g.translate(66, 56);
  g.scale(62 / 64, 62 / 64);
  rbox(0, 0, 64, 64, 14, ink);
  g.beginPath();
  g.arc(28, 28, 14, 0, Math.PI * 2);
  g.strokeStyle = paper;
  g.lineWidth = 6.5;
  g.stroke();
  line(18.5, 18.5, 49, 49, '#ef4444', 7);
  g.restore();

  txt('ipqc.cc', 148, 104, 48, 750, ink, 'left', 400, fontMono);
  txt(
    activeReport.origin === 'preset' ? '网络体检与提速 · 示例报告' : '网络体检与提速',
    1014,
    102,
    34,
    650,
    ink,
    'right',
  );
  line(66, 152, 1014, 152, stroke, 2);

  txt(`${envLabel}  ·  ${os} · ${browser}`, 66, 216, 30, 560, soft, 'left', 780);

  // Top Score Card (y: 246..546, h: 300)
  const scoreCardBorder = isPrestige
    ? (() => {
        const grad = g.createLinearGradient(66, 246, 1014, 546);
        grad.addColorStop(0, night ? '#34d399' : '#059669');
        grad.addColorStop(0.55, '#2ed9bd');
        grad.addColorStop(1, '#f5b942');
        return grad;
      })()
    : stroke;

  rbox(66, 246, 948, 300, 30, card, scoreCardBorder, isPrestige ? 2.5 : 2);

  if (isPrestige) {
    // Soft internal corner highlight + micro-sparkles inside card top-right whitespace
    const cardTint = g.createRadialGradient(940, 282, 10, 940, 282, 340);
    cardTint.addColorStop(0, night ? 'rgba(245, 185, 66, 0.11)' : 'rgba(251, 191, 36, 0.10)');
    cardTint.addColorStop(0.55, night ? 'rgba(52, 211, 153, 0.06)' : 'rgba(16, 185, 129, 0.05)');
    cardTint.addColorStop(1, 'rgba(0, 0, 0, 0)');
    g.save();
    drawRoundRect(g, 66, 246, 948, 300, 30);
    g.clip();
    g.fillStyle = cardTint;
    g.fillRect(66, 246, 948, 300);
    drawFourPointSparkle(g, 958, 294, 11, '#f5b942', night ? 0.72 : 0.65);
    drawFourPointSparkle(g, 926, 326, 6.5, '#08a889', night ? 0.56 : 0.45);
    drawFourPointSparkle(g, 976, 336, 5.5, '#2ed9bd', night ? 0.52 : 0.42);
    g.restore();
  }

  const accent =
    outcome === 'no_change'
      ? soft
      : outcome === 'worse'
        ? danger
        : currentScore >= 90
          ? teal
          : currentScore >= 75
            ? blue
            : currentScore >= 60
              ? warn
              : danger;

  const pillBg =
    outcome === 'no_change'
      ? neuBg
      : outcome === 'worse'
        ? roseBg
        : currentScore >= 90
          ? mintBg
          : currentScore >= 75
            ? skyBg
            : currentScore >= 60
              ? warnBg
              : roseBg;

  // Row 1 inside Top Score Card: Score + Tier / Delta
  if (isRetest && retest) {
    const beforeStr = `${beforeScore}`;
    const afterStr = `${currentScore}`;
    txt(beforeStr, 112, 362, 68, 650, soft, 'left', 130, fontMono);
    const beforeW = Math.min(130, measure(beforeStr, 68, 650, fontMono));
    const arrowX = 112 + beforeW + 18;
    txt('→', arrowX, 358, 46, 600, soft, 'left', 56);
    const afterX = arrowX + 58;
    txt(afterStr, afterX, 372, 108, 780, accent, 'left', 210, fontMono);
    const afterW = Math.min(210, measure(afterStr, 108, 780, fontMono));
    txt('分', afterX + afterW + 12, 368, 34, 650, soft, 'left', 54);

    const rightStartX = Math.max(524, afterX + afterW + 78);
    const deltaLabel = isImproved
      ? `提分 +${delta}`
      : `变化 ${delta >= 0 ? `+${delta}` : `${delta}`}`;
    const deltaW = Math.min(200, Math.max(150, Math.ceil(measure(deltaLabel, 28, 700)) + 44));
    rbox(
      rightStartX,
      284,
      deltaW,
      54,
      27,
      isImproved ? mintBg : outcome === 'worse' ? roseBg : neuBg,
    );
    txt(
      deltaLabel,
      rightStartX + deltaW / 2,
      321,
      28,
      700,
      isImproved ? teal : outcome === 'worse' ? danger : soft,
      'center',
      deltaW - 24,
    );

    txt(
      `${beforeTier.label} → ${tier.label}`,
      rightStartX,
      374,
      26,
      580,
      soft,
      'left',
      Math.max(200, 916 - rightStartX),
    );
  } else {
    const scoreStr = activeReport.totalScore === null ? '—' : String(currentScore);
    txt(scoreStr, 112, 372, 114, 780, accent, 'left', 220, fontMono);
    const scoreW = Math.min(220, measure(scoreStr, 114, 780, fontMono));
    txt('/ 100 分', 112 + scoreW + 16, 368, 32, 600, soft, 'left', 170, fontMono);

    const rightStartX = Math.max(468, 112 + scoreW + 196);
    const tierW = Math.min(228, Math.max(168, Math.ceil(measure(tier.label, 28, 700)) + 48));
    rbox(rightStartX, 284, tierW, 54, 27, pillBg);
    txt(tier.label, rightStartX + tierW / 2, 321, 28, 700, accent, 'center', tierW - 24);
    txt(
      `按已测 ${activeReport.measuredCount}/5 项折算`,
      rightStartX,
      374,
      25,
      540,
      soft,
      'left',
      Math.max(220, 916 - rightStartX),
    );
  }

  // Row 2 inside Top Score Card: Hero Percentile Capsule (y: 404..464, full breathing width!)
  const hasJump =
    isRetest &&
    !isHealthy &&
    beforePct !== null &&
    afterPct !== null &&
    beforePct !== afterPct;

  let heroPillText = '';
  let heroHintText = '';
  if (hasJump && isImproved) {
    heroPillText = `${isPrestige ? '🏆 ' : ''}排名跃升：超过 ${beforePct}% → 超过 ${afterPct}% 的用户`;
  } else if (hasJump) {
    heroPillText = `超过 ${beforePct}% → 超过 ${afterPct}% 的用户`;
  } else if (isHighScore && currentPct !== null) {
    heroPillText = `🏆 流畅极速梯队 · 超过 ${currentPct}% 的用户`;
  } else if (currentPct !== null) {
    heroPillText = `超过 ${currentPct}% 的用户`;
    if (!isRetest && currentScore < 75) {
      heroHintText = '优化后可冲进前 20%';
    }
  }

  if (heroPillText) {
    const pillY = 404;
    const pillH = 58;
    const pillFontSize = 27;
    const maxPillW = heroHintText ? 520 : 856;
    const pillW = Math.min(maxPillW, Math.ceil(measure(heroPillText, pillFontSize, 700)) + 54);

    if (isPrestige && outcome !== 'no_change' && outcome !== 'worse') {
      const eliteFill = g.createLinearGradient(112, pillY, 112 + pillW, pillY + pillH);
      if (night) {
        eliteFill.addColorStop(0, '#0d3126');
        eliteFill.addColorStop(1, '#2d2311');
      } else {
        eliteFill.addColorStop(0, '#ecfdf5');
        eliteFill.addColorStop(1, '#fffbeb');
      }
      const eliteBorder = g.createLinearGradient(112, pillY, 112 + pillW, pillY);
      eliteBorder.addColorStop(0, night ? '#34d399' : '#059669');
      eliteBorder.addColorStop(0.5, '#2ed9bd');
      eliteBorder.addColorStop(1, '#f5b942');

      rbox(112, pillY, pillW, pillH, 29, eliteFill, eliteBorder, 2.2);
      txt(
        heroPillText,
        112 + pillW / 2,
        pillY + 39,
        pillFontSize,
        700,
        tealDeep,
        'center',
        pillW - 36,
      );
    } else if (currentScore >= 75 && outcome !== 'no_change' && outcome !== 'worse') {
      rbox(112, pillY, pillW, pillH, 29, mintBg, night ? '#1a4f3f' : '#a7f3d0', 1.8);
      txt(
        heroPillText,
        112 + pillW / 2,
        pillY + 39,
        pillFontSize,
        700,
        teal,
        'center',
        pillW - 36,
      );
    } else {
      rbox(112, pillY, pillW, pillH, 29, neuBg, stroke, 1.8);
      txt(
        heroPillText,
        112 + pillW / 2,
        pillY + 39,
        pillFontSize,
        660,
        ink,
        'center',
        pillW - 36,
      );
    }

    if (heroHintText) {
      txt(
        heroHintText,
        112 + pillW + 22,
        pillY + 38,
        25,
        620,
        teal,
        'left',
        Math.max(180, 968 - (112 + pillW + 22)),
      );
    }
  }

  // Row 3 inside Top Score Card: Headline
  txt(
    retest ? retest.headline : activeReport.headline,
    112,
    516,
    34,
    700,
    ink,
    'left',
    856,
  );

  // Details Card (y: 572..1136, h: 564)
  rbox(66, 572, 948, 564, 30, card, stroke);
  txt(isRetest ? '两次体检对比' : '5 项体检摘要', 110, 638, 34, 680, ink);
  txt(`透明加权 · ${basisLabel}`, 970, 636, 24, 540, isPrestige ? gold : soft, 'right', 420);

  let rowsData: Array<readonly [string, string]>;
  if (isRetest && retest) {
    rowsData = [
      [
        '综合体检分',
        `${beforeScore} → ${currentScore} 分 (${delta >= 0 ? `+${delta}` : `${delta}`})`,
      ],
      ...retest.shareRows.slice(0, 3),
      [
        '验证结论',
        isImproved
          ? '本次读数改善'
          : outcome === 'worse'
            ? '分数下降，建议同条件复测'
            : '建议结合实际体验复核',
      ],
    ];
  } else {
    rowsData = activeReport.dimensions.map((d) => {
      if (!d.measured || d.score === null) {
        return [d.label, '未测（不计入总分）'] as const;
      }
      if (d.key === 'bandwidth' && d.source === 'manual' && activeReport.manualBandwidth) {
        return [
          d.label,
          `手填 ${activeReport.manualBandwidth.downMbps.toFixed(1)} Mbps · ${d.score} 分`,
        ] as const;
      }
      return [d.label, `${d.score} 分 · ${d.shortReadout}`] as const;
    });
  }

  rowsData.slice(0, 5).forEach(([k, v], idx) => {
    const y = 674 + idx * 76;
    line(110, y, 970, y, stroke, 1.5);
    txt(k, 110, y + 48, 29, 540, soft, 'left', 340);
    const valColor =
      idx === 0 && isRetest
        ? isImproved
          ? teal
          : outcome === 'worse'
            ? danger
            : soft
        : ink;
    txt(v, 970, y + 48, 30, 660, valColor, 'right', 530);
  });

  // Safety & Privacy summary row (strictly sanitized, no IP / Wi-Fi name / jargon)
  const safety = activeReport.safety;
  const safetyDelta = retest?.safetyDelta ?? null;
  if (safety) {
    const sy = 1058;
    line(110, sy, 970, sy, stroke, 1.5);
    txt('安全与隐私体检（不计分）', 110, sy + 49, 28, 560, soft, 'left', 400);
    const hasSafetyChange =
      Boolean(isRetest && safetyDelta) &&
      (safetyDelta!.beforeOverall !== safetyDelta!.afterOverall ||
        safetyDelta!.resolvedRiskCount > 0 ||
        safetyDelta!.resolvedWarnCount > 0 ||
        safetyDelta!.newRiskCount > 0 ||
        safetyDelta!.newWarnCount > 0);
    const safetyValText = hasSafetyChange
      ? safetyDelta!.badgeText
      : formatSafetyOverallBadge(safety.overall, safety.counts);
    const safetyColor =
      hasSafetyChange && safetyDelta!.newRiskCount > 0
        ? danger
        : hasSafetyChange && (safetyDelta!.resolvedRiskCount > 0 || safetyDelta!.resolvedWarnCount > 0)
          ? teal
          : safety.overall === 'risk'
            ? danger
            : safety.overall === 'warn'
              ? warn
              : safety.overall === 'ok'
                ? teal
                : soft;
    txt(safetyValText, 970, sy + 49, 29, 660, safetyColor, 'right', 460);
  }

  // Footer + QR
  txt('ipqc.cc · 透明网络体检与提速', 66, 1236, 35, 680, ink, 'left', 680);
  txt(
    '参考全站匿名体检分布 · 不含公网 IP、精确位置或 Wi-Fi 名称',
    66,
    1298,
    25,
    520,
    soft,
    'left',
    730,
  );
  txt(
    activeReport.origin === 'preset'
      ? '示例报告展示 · 实测请访问 ipqc.cc/network-boost'
      : '网页纯只读检测，不会自动修改系统或路由器设置。',
    66,
    1346,
    25,
    500,
    soft,
    'left',
    730,
  );

  const step = 5;
  const qrSize = (NETWORK_BOOST_QR_CELLS.length + 8) * step;
  const qx = 1014 - qrSize;
  const qy = 1178;
  rbox(qx, qy, qrSize, qrSize, 18, '#ffffff', stroke);
  g.fillStyle = '#0f172a';
  NETWORK_BOOST_QR_CELLS.forEach((row, j) => {
    row.forEach((on, i) => {
      if (on) {
        g.fillRect(qx + (i + 4) * step, qy + (j + 4) * step, step, step);
      }
    });
  });
  txt('扫码打开网络提速', qx + qrSize / 2, qy + qrSize + 36, 23, 560, soft, 'center', qrSize + 30);

  return canvas.toDataURL('image/png');
}

export function dataUrlToPngBlob(url: string): Blob {
  const base64 = url.split(',')[1] ?? '';
  const bin = atob(base64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    arr[i] = bin.charCodeAt(i);
  }
  return new Blob([arr], { type: 'image/png' });
}
