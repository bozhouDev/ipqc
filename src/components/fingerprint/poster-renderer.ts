/**
 * 1200×900 脱敏晒图卡渲染器（v4 墨青冷纸 · 瑞士双色套印原则）、
 * 社区 Markdown 摘要生成与零后端 `#vs=` 对比链接编解码器。
 *
 * 隐私铁律：
 * - 晒图卡与 `#vs=` 哈希绝不包含完整公网 IP、具体城市、精确时刻、硬件序列号、具体显卡型号或指纹完整哈希；
 * - 所有内容 100% 纯前端在访客本机内存生成，0 字节上传服务器。
 */

import type { FingerprintDossier } from '@/lib/probes/fingerprint-profile';
import { tierIndexOfGrade } from '@/lib/purity/gauge';

export interface PosterLineSegment {
  text: string;
  kind?: 'plain' | 'fact' | 'accent';
}

export interface RedactedPosterData {
  badge: string;
  accentKind: 'warn' | 'bad' | 'ok' | 'neutral';
  titleLead: string;
  titleRest: string;
  lines: PosterLineSegment[][];
  tags: string[];
  readableSignals: number;
  alertTicks: number;
  entropyLabel: string;
  ipScore: number | null;
  ipGradeLabel: string;
  ipTierIndex: number | null;
  mrzCode: string;
}

export interface VsComparePayload {
  v: 1;
  verdict: string;
  clock: string;
  entropy: string;
  shield: string;
  purity: string;
  alerts: number;
  readable: number;
}

export interface PosterRenderOptions {
  theme: 'light' | 'dark';
  hideDeviceDetails?: boolean;
  locale?: 'zh' | 'en';
}

/**
 * 从实时档案构建严格脱敏的晒图卡数据结构（纯函数，易于单元测试验证零敏感泄露）。
 */
export function buildRedactedPosterData(
  dossier: FingerprintDossier,
  options?: { hideDeviceDetails?: boolean },
): RedactedPosterData {
  const local = dossier.meta.localSnapshot;
  const hideDevice = Boolean(options?.hideDeviceDetails);
  const crossDay =
    dossier.dualClock.status === 'cross-day-ahead' ||
    dossier.dualClock.status === 'cross-day-behind';
  const hasClockDiff = crossDay || dossier.dualClock.status === 'same-day-diff';
  const hasLeak = dossier.verdictCode === 'cross_border_leak';
  const isProtected = Boolean(local?.entropy.isProtected);

  // Badge & single semantic accent
  let badge = '纯本地侧写';
  let accentKind: RedactedPosterData['accentKind'] = 'neutral';
  if (hasLeak) {
    badge = '通道待核对';
    accentKind = 'bad';
  } else if (hasClockDiff) {
    badge = '跨境双时区';
    accentKind = 'warn';
  } else if (isProtected) {
    badge = '隐私护盾';
    accentKind = 'ok';
  } else if (dossier.dualClock.status === 'same-zone') {
    badge = '本地直连';
    accentKind = 'ok';
  } else if (dossier.meta.ipScore !== null) {
    badge = 'IP 已核验';
    accentKind = 'neutral';
  }

  // Broad device class (never leaks exact chip/model when hideDeviceDetails is on)
  const osShort = !local
    ? '桌面'
    : local.osFamily === 'macos'
      ? 'Mac'
      : local.osFamily === 'ios'
        ? 'iOS'
        : local.osFamily === 'android'
          ? 'Android'
          : local.osFamily === 'windows'
            ? 'Windows'
            : local.osFamily === 'linux'
              ? 'Linux'
              : '桌面';

  const isMulti = Boolean(local?.screen.isExtended);
  const isHighRes = Boolean(
    local?.screen.panelLabel && /4K|5K|6K|Retina|XDR/i.test(local.screen.panelLabel),
  );
  const builtinMono = new Set(['Menlo', 'Monaco', 'Consolas', 'Courier New', 'SF Mono']);
  const hasDevFonts = Boolean(
    local && local.fonts.developerFonts.some((f) => !builtinMono.has(f)),
  );

  // Two-tone headline (duotone: accent lead + pure ink rest)
  let titleLead = dossier.verdictLabel;
  let titleRest = hideDevice ? '匿名访客档案' : `${osShort} 访客档案`;
  if (hasLeak) {
    titleLead = '通道待查';
    titleRest = hideDevice ? '浏览器隐私侧写' : `${osShort} 访客侧写`;
  } else if (hasClockDiff) {
    titleLead = '双时区';
    titleRest = hideDevice
      ? '跨区访客档案'
      : `${isMulti ? '多屏 ' : isHighRes ? '高分屏 ' : ''}${osShort} 访客`;
  } else if (isProtected) {
    titleLead = '隐身护盾';
    titleRest = hideDevice ? '已防护访客' : `${osShort} 隐私访客`;
  } else if (!hideDevice && isMulti) {
    titleLead = '多屏办公';
    titleRest = hasDevFonts ? `写代码的 ${osShort} 访客` : `${osShort} 桌面访客`;
  } else if (!hideDevice && hasDevFonts) {
    titleLead = '编程字体';
    titleRest = `${osShort} 开发者访客`;
  }

  // Line 1: Device & screen (strictly redacted)
  const line1: PosterLineSegment[] = [];
  if (hideDevice) {
    line1.push(
      { text: '网页免授权读出了我的 ', kind: 'plain' },
      { text: '屏幕比例与外观偏好', kind: 'fact' },
      { text: '，系统偏好 ', kind: 'plain' },
      {
        text: local?.display.colorScheme === 'dark' ? '深色模式' : '浅色模式',
        kind: 'fact',
      },
      { text: '。', kind: 'plain' },
    );
  } else {
    const screenNoun = isMulti
      ? '不止一块屏幕'
      : isHighRes
        ? '高像素密度屏'
        : local?.deviceModel.category === 'mobile'
          ? '移动触控屏'
          : '桌面显示器';
    line1.push(
      { text: `我的 ${osShort} 设备连着 `, kind: 'plain' },
      { text: screenNoun, kind: 'fact' },
    );
    if (local?.battery.status === 'supported' && local.battery.charging !== null) {
      line1.push(
        { text: '，电脑此刻正在 ', kind: 'plain' },
        { text: local.battery.charging ? '充电中' : '电池供电', kind: 'fact' },
        { text: '。', kind: 'plain' },
      );
    } else if (local?.battery.status !== 'supported') {
      line1.push(
        { text: '，浏览器已 ', kind: 'plain' },
        { text: '屏蔽电池接口', kind: 'fact' },
        { text: '。', kind: 'plain' },
      );
    } else {
      line1.push(
        { text: '，界面开着 ', kind: 'plain' },
        {
          text: local?.display.colorScheme === 'dark' ? '深色模式' : '浅色模式',
          kind: 'fact',
        },
        { text: '。', kind: 'plain' },
      );
    }
  }

  // Line 2: Habits & fingerprint shield
  const line2: PosterLineSegment[] = [];
  if (isProtected) {
    line2.push(
      { text: '浏览器开启了 ', kind: 'plain' },
      { text: '防指纹随机化', kind: 'fact' },
      { text: '，渲染类静态追踪已 ', kind: 'plain' },
      { text: '降权失效', kind: 'fact' },
      { text: '。', kind: 'plain' },
    );
  } else if (local?.adblockDetected && hasDevFonts && !hideDevice) {
    line2.push(
      { text: '开着 ', kind: 'plain' },
      { text: '广告拦截', kind: 'fact' },
      { text: '，却被本机的 ', kind: 'plain' },
      { text: '编程字体特征', kind: 'fact' },
      { text: ' 认了出来。', kind: 'plain' },
    );
  } else if (local?.adblockDetected) {
    line2.push(
      { text: '开着 ', kind: 'plain' },
      { text: '广告拦截', kind: 'fact' },
      { text: '，但渲染特征尚未开启 ', kind: 'plain' },
      { text: '随机化防护', kind: 'fact' },
      { text: '。', kind: 'plain' },
    );
  } else if (hasDevFonts && !hideDevice) {
    line2.push(
      { text: '清掉 Cookie 后，本机 ', kind: 'plain' },
      { text: '显卡渲染与编程字体', kind: 'fact' },
      { text: ' 仍能识别设备。', kind: 'plain' },
    );
  } else {
    line2.push(
      { text: '清掉 Cookie 或开无痕，', kind: 'plain' },
      { text: '渲染与系统字体', kind: 'fact' },
      { text: ' 仍保留稳定特征。', kind: 'plain' },
    );
  }

  // Line 3: Clock / Risk accent line (ONLY line carrying the single restrained accent)
  const line3: PosterLineSegment[] = [];
  if (hasLeak) {
    line3.push(
      { text: '通道核验发现 ', kind: 'plain' },
      { text: '跨界或自洽异常', kind: 'accent' },
      { text: '，建议按原生指南复核。', kind: 'plain' },
    );
  } else if (dossier.dualClock.status === 'cross-day-ahead') {
    line3.push(
      { text: '网络出口还在 ', kind: 'plain' },
      { text: '昨天', kind: 'accent' },
      { text: '，我的浏览器已经到了 ', kind: 'plain' },
      { text: '今天', kind: 'accent' },
      { text: '。', kind: 'plain' },
    );
  } else if (dossier.dualClock.status === 'cross-day-behind') {
    line3.push(
      { text: '网络出口已经到了 ', kind: 'plain' },
      { text: '明天', kind: 'accent' },
      { text: '，浏览器还停在 ', kind: 'plain' },
      { text: '今天', kind: 'accent' },
      { text: '。', kind: 'plain' },
    );
  } else if (dossier.dualClock.status === 'same-day-diff') {
    line3.push(
      { text: '出口与浏览器存在 ', kind: 'plain' },
      { text: `跨区时差 ${dossier.dualClock.bridgeLabel}`, kind: 'accent' },
      { text: '，未见跨界泄露。', kind: 'plain' },
    );
  } else if (dossier.dualClock.status === 'same-zone' && dossier.meta.ipScore !== null && dossier.meta.ipScore >= 80) {
    line3.push(
      { text: '两地时钟 ', kind: 'plain' },
      { text: '完全同步', kind: 'accent' },
      { text: '，出口评定为 ', kind: 'plain' },
      { text: `${dossier.meta.ipScore} 分${dossier.meta.ipGradeLabel ?? '纯净'}`, kind: 'accent' },
      { text: '。', kind: 'plain' },
    );
  } else if (dossier.dualClock.status === 'same-zone') {
    line3.push(
      { text: '两地时钟 ', kind: 'plain' },
      { text: '保持同步', kind: 'accent' },
      { text: '，通道核验 ', kind: 'plain' },
      { text: '未见跨界泄露', kind: 'accent' },
      { text: '。', kind: 'plain' },
    );
  } else if (dossier.meta.ipScore !== null) {
    line3.push(
      { text: '当前出口评定为 ', kind: 'plain' },
      { text: `${dossier.meta.ipScore} 分${dossier.meta.ipGradeLabel ?? ''}`, kind: 'accent' },
      { text: '，本地指纹 ', kind: 'plain' },
      { text: '零字节上传', kind: 'accent' },
      { text: '。', kind: 'plain' },
    );
  } else {
    line3.push(
      { text: '全部特征均在 ', kind: 'plain' },
      { text: '本机实时计算', kind: 'accent' },
      { text: '，', kind: 'plain' },
      { text: '零字节上传', kind: 'accent' },
      { text: '。', kind: 'plain' },
    );
  }

  // Up to 3 safe concise tags
  const tags: string[] = [];
  if (!hideDevice && isMulti) tags.push('多屏办公');
  else if (!hideDevice && isHighRes) tags.push('高分显示');
  else tags.push(hideDevice ? '高度脱敏' : `${osShort} 终端`);

  if (isProtected) tags.push('随机化护盾');
  else if (!hideDevice && hasDevFonts) tags.push('编程字体');
  else if (local?.adblockDetected) tags.push('广告拦截');
  else tags.push('纯本地估算');

  if (hasLeak) tags.push('通道待查');
  else if (hasClockDiff) tags.push(crossDay ? '跨天时差' : '跨区时差');
  else if (dossier.dualClock.status === 'same-zone') tags.push('两地同步');
  else tags.push('零指纹上传');

  const readableSignals = countReadableSignals(dossier);
  const ipTierIndex =
    dossier.meta.ipGrade && dossier.meta.ipGrade !== 'none'
      ? tierIndexOfGrade(dossier.meta.ipGrade)
      : null;

  return {
    badge,
    accentKind,
    titleLead,
    titleRest,
    lines: [line1, line2, line3],
    tags: tags.slice(0, 3),
    readableSignals,
    alertTicks: Math.min(6, dossier.alertCount),
    entropyLabel: dossier.entropy ? `~${dossier.entropy.entropyBits.toFixed(1)}` : '—',
    ipScore: dossier.meta.ipScore,
    ipGradeLabel: dossier.meta.ipGradeLabel ?? (dossier.networkLoading ? '核验中' : '待检'),
    ipTierIndex,
    mrzCode: dossier.mrzCompactLine,
  };
}

/**
 * 统计本页纯本地与网络实际已读到的特征条数（反映真实可观测粒度）。
 */
export function countReadableSignals(dossier: FingerprintDossier): number {
  const local = dossier.meta.localSnapshot;
  if (!local) return 0;
  let count = 0;
  // Core platform, browser, display, hardware, locale, capabilities
  if (local.browserSignals.osLabel) count += 4;
  if (local.browserSignals.browserLabel) count += 4;
  if (local.screen.physicalWidth > 0) count += 6;
  if (local.refreshRateHz) count += 1;
  if (local.screen.isExtended !== null) count += 1;
  if (local.gpu.cleanName) count += 4;
  if (local.browserSignals.hardwareConcurrency) count += 2;
  if (local.browserSignals.deviceMemory) count += 1;
  if (local.fonts.supported) count += Math.min(8, Math.max(2, local.fonts.detected.length));
  if (local.locale.timezone) count += 4;
  if (local.locale.languages.length > 0) count += 2;
  if (local.display.colorScheme !== 'no-preference') count += 2;
  if (local.battery.status === 'supported') count += 2;
  if (local.adblockDetected !== null) count += 1;
  if (local.storageTraces.supportedCount > 0) count += local.storageTraces.supportedCount;
  return Math.min(48, Math.max(12, count));
}

/**
 * 在 1200×900 Canvas 上绘制 v4 墨青冷纸（瑞士双色套印）脱敏晒图卡。
 */
export function renderPosterToCanvas(
  canvas: HTMLCanvasElement,
  data: RedactedPosterData,
  options: PosterRenderOptions,
): void {
  const c = canvas.getContext('2d');
  if (!c) return;

  const isDark = options.theme === 'dark';
  const isEn = options.locale === 'en';
  const paper = isDark ? '#111419' : '#FFFFFF';
  const elev = isDark ? '#161A20' : '#F8F9FB';
  const ink = isDark ? '#ECEFF4' : '#12161E';
  const narr = isDark ? '#8E97A6' : '#5A6475';
  const gray = isDark ? '#9099A8' : '#626C7D';
  const muted = isDark ? '#656E7E' : '#8C95A4';
  const rule = isDark ? '#20252E' : '#E5E8EE';
  const factBg = isDark ? 'rgba(255,255,255,0.065)' : '#F1F3F6';
  const factBorder = isDark ? 'rgba(255,255,255,0.18)' : '#D5DBE4';
  const brandAccent = isDark ? '#68B0B5' : '#18646B';
  const tickBase = isDark ? '#2B323E' : '#CDD3DC';
  const tickMajor = isDark ? '#5B6678' : '#8994A4';
  const trackOff = isDark ? '#313844' : '#CCD3DD';
  const mrzColor = isDark ? '#4E5868' : '#99A3B2';

  const accentMap = {
    warn: {
      ink: isDark ? '#DEA05A' : '#9A5218',
      dot: isDark ? '#D99548' : '#C97A2B',
      bg: isDark ? 'rgba(222,160,90,0.11)' : 'rgba(180,105,36,0.085)',
      line: isDark ? 'rgba(222,160,90,0.34)' : 'rgba(154,82,24,0.32)',
    },
    bad: {
      ink: isDark ? '#E87979' : '#B83232',
      dot: isDark ? '#E06363' : '#D64545',
      bg: isDark ? 'rgba(232,121,121,0.12)' : 'rgba(184,50,50,0.085)',
      line: isDark ? 'rgba(232,121,121,0.36)' : 'rgba(184,50,50,0.32)',
    },
    ok: {
      ink: isDark ? '#5EB58F' : '#1B6B50',
      dot: isDark ? '#4FA680' : '#2E8B6A',
      bg: isDark ? 'rgba(94,181,143,0.10)' : 'rgba(27,107,80,0.08)',
      line: isDark ? 'rgba(94,181,143,0.32)' : 'rgba(27,107,80,0.30)',
    },
    neutral: {
      ink: brandAccent,
      dot: brandAccent,
      bg: isDark ? 'rgba(104,176,181,0.12)' : 'rgba(24,100,107,0.08)',
      line: isDark ? 'rgba(104,176,181,0.32)' : 'rgba(24,100,107,0.28)',
    },
  }[data.accentKind];

  const tierPalette = [
    { ink: isDark ? '#E87979' : '#B83232', bg: isDark ? 'rgba(232,121,121,0.12)' : 'rgba(184,50,50,0.085)' },
    { ink: isDark ? '#E39562' : '#B04A1A', bg: isDark ? 'rgba(227,149,98,0.12)' : 'rgba(176,74,26,0.085)' },
    { ink: isDark ? '#DEA05A' : '#9A5218', bg: isDark ? 'rgba(222,160,90,0.12)' : 'rgba(154,82,24,0.085)' },
    { ink: isDark ? '#76B6D1' : '#1F5F7A', bg: isDark ? 'rgba(118,182,209,0.12)' : 'rgba(31,95,122,0.085)' },
    { ink: isDark ? '#68B0B5' : '#18646B', bg: isDark ? 'rgba(104,176,181,0.12)' : 'rgba(24,100,107,0.085)' },
    { ink: isDark ? '#5EB58F' : '#1B6B50', bg: isDark ? 'rgba(94,181,143,0.12)' : 'rgba(27,107,80,0.085)' },
  ];
  const activeTier =
    data.ipTierIndex !== null && tierPalette[data.ipTierIndex]
      ? tierPalette[data.ipTierIndex]
      : { ink: brandAccent, bg: isDark ? 'rgba(104,176,181,0.12)' : 'rgba(24,100,107,0.085)' };

  const sansFont =
    '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
  const codeFont = '"IBM Plex Mono", "SFMono-Regular", ui-monospace, Menlo, Consolas, monospace';

  c.clearRect(0, 0, 1200, 900);
  c.fillStyle = paper;
  c.fillRect(0, 0, 1200, 900);

  // Single 4px mineral top edge (NO rainbow!)
  c.fillStyle = accentMap.dot;
  c.fillRect(0, 0, 1200, 4);

  // Brand mark
  c.save();
  c.translate(64, 52);
  c.scale(0.68, 0.68);
  c.fillStyle = ink;
  c.beginPath();
  c.roundRect(0, 0, 64, 64, 14);
  c.fill();
  c.strokeStyle = paper;
  c.lineWidth = 6.5;
  c.beginPath();
  c.arc(28, 28, 14, 0, Math.PI * 2);
  c.stroke();
  c.strokeStyle = '#DC4A4A';
  c.lineWidth = 7;
  c.lineCap = 'round';
  c.beginPath();
  c.moveTo(18.5, 18.5);
  c.lineTo(49, 49);
  c.stroke();
  c.restore();

  c.textAlign = 'left';
  c.textBaseline = 'alphabetic';
  c.font = `700 36px ${sansFont}`;
  c.fillStyle = ink;
  c.fillText('ipqc', 122, 86);
  const wIpqc = c.measureText('ipqc').width;
  c.fillStyle = muted;
  c.fillText('.cc', 122 + wIpqc, 86);

  c.fillStyle = rule;
  c.fillRect(264, 58, 2, 30);
  c.font = `500 23px ${sansFont}`;
  c.fillStyle = gray;
  c.fillText(
    isEn ? 'What Websites See · Local Redacted Dossier' : '网站眼中的我 · 纯本地脱敏档案',
    286,
    82,
  );

  // Quiet single-color status pill
  c.font = `600 21px ${sansFont}`;
  const bw = c.measureText(data.badge).width + 48;
  const bx = 1136 - bw;
  c.fillStyle = accentMap.bg;
  c.beginPath();
  c.roundRect(bx, 54, bw, 38, 19);
  c.fill();
  c.fillStyle = accentMap.dot;
  c.beginPath();
  c.arc(bx + 19, 73, 4.5, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = accentMap.ink;
  c.fillText(data.badge, bx + 32, 80);

  c.fillStyle = rule;
  c.fillRect(64, 124, 1072, 1.5);

  // Sans-serif Duotone Headline with optical separator dot
  let headSize = 66;
  const dotGap = 42;
  c.font = `700 ${headSize}px ${sansFont}`;
  while (
    c.measureText(data.titleLead).width + dotGap + c.measureText(data.titleRest).width > 1072 &&
    headSize > 38
  ) {
    headSize -= 2;
    c.font = `700 ${headSize}px ${sansFont}`;
  }
  c.fillStyle = accentMap.ink;
  c.fillText(data.titleLead, 64, 234);
  const leadW = c.measureText(data.titleLead).width;
  c.fillStyle = muted;
  c.beginPath();
  c.arc(64 + leadW + dotGap / 2, 212, 4, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = ink;
  c.fillText(data.titleRest, 64 + leadW + dotGap, 234);

  // 3 Lines: calm slate narrator + deep ink neutral-padded facts + single accent on line 3
  data.lines.forEach((segs, idx) => {
    const y = 332 + idx * 72;
    const isLineAccent = idx === 2;
    c.font = `600 20px ${codeFont}`;
    c.fillStyle = isLineAccent ? accentMap.ink : muted;
    c.fillText(`0${idx + 1}`, 64, y - 2);

    let sz = 36;
    const measure = (s: number) =>
      segs.reduce((acc, g) => {
        c.font = `${g.kind && g.kind !== 'plain' ? '600 ' : '400 '}${s}px ${sansFont}`;
        return acc + c.measureText(g.text).width + (g.kind && g.kind !== 'plain' ? 14 : 0);
      }, 0);
    while (measure(sz) > 1004 && sz > 22) sz -= 1;

    let x = 120;
    for (const seg of segs) {
      const isHighlight = seg.kind && seg.kind !== 'plain';
      c.font = `${isHighlight ? '600 ' : '400 '}${sz}px ${sansFont}`;
      const w = c.measureText(seg.text).width;
      if (seg.kind === 'fact') {
        c.fillStyle = factBg;
        c.beginPath();
        c.roundRect(x + 1, y - sz + 4, w + 12, sz + 7, 6);
        c.fill();
        c.fillStyle = factBorder;
        c.fillRect(x + 3, y + 9, w + 8, 1.5);
        c.fillStyle = ink;
        c.fillText(seg.text, x + 7, y);
        x += w + 14;
      } else if (seg.kind === 'accent') {
        c.fillStyle = accentMap.bg;
        c.beginPath();
        c.roundRect(x + 1, y - sz + 4, w + 12, sz + 7, 6);
        c.fill();
        c.fillStyle = accentMap.line;
        c.fillRect(x + 3, y + 9, w + 8, 2);
        c.fillStyle = accentMap.ink;
        c.fillText(seg.text, x + 7, y);
        x += w + 14;
      } else {
        c.fillStyle = narr;
        c.fillText(seg.text, x, y);
        x += w;
      }
    }
  });

  // Quiet tags
  let tx = 64;
  const ty = 546;
  data.tags.forEach((label, i) => {
    c.font = `500 21px ${sansFont}`;
    const tw = c.measureText(label).width + 34;
    c.fillStyle = elev;
    c.beginPath();
    c.roundRect(tx, ty - 27, tw, 36, 18);
    c.fill();
    c.strokeStyle = rule;
    c.lineWidth = 1.5;
    c.stroke();
    c.fillStyle = i === data.tags.length - 1 ? accentMap.ink : gray;
    c.fillText(label, tx + 17, ty - 2);
    tx += tw + 12;
  });

  c.fillStyle = rule;
  c.fillRect(64, 598, 1072, 1.5);

  // Bottom 3-Column Metrics Dock
  const cols = [64, 444, 812];
  (isEn ? ['Readable Signals', 'Local Entropy', 'IP Purity'] : ['本地可读特征', '本地估算熵', 'IP 纯净度']).forEach(
    (t, i) => {
      const x = cols[i];
      c.font = `500 23px ${sansFont}`;
      c.fillStyle = gray;
      c.fillText(t, x, 654);
      if (i) {
        c.fillStyle = rule;
        c.fillRect(x - 38, 632, 1.5, 132);
      }
    },
  );

  // Col 1: Readable count + 24 grayscale ticks with ONLY alert pulses highlighted
  const countStr = String(data.readableSignals || '—');
  c.font = `600 56px ${codeFont}`;
  c.fillStyle = ink;
  c.fillText(countStr, 64, 724);
  const wCount = c.measureText(countStr).width;
  c.font = `500 25px ${sansFont}`;
  c.fillStyle = gray;
  c.fillText(isEn ? 'signals' : '项', 72 + wCount, 721);

  const miniH = [
    9, 13, 7, 10, 14, 8, 11, 13, 8, 10, 14, 8, 12, 9, 13, 10, 7, 11, 15, 15, 11, 9, 13, 10,
  ];
  miniH.forEach((h, i) => {
    const isDiff = data.alertTicks > 0 && i >= 18 && i < 18 + Math.min(4, data.alertTicks);
    c.fillStyle = isDiff ? accentMap.dot : i % 6 === 0 ? tickMajor : tickBase;
    c.beginPath();
    c.roundRect(64 + i * 12.5, 764 - h, 8, h, 1.5);
    c.fill();
  });

  // Col 2: Entropy
  c.font = `600 54px ${codeFont}`;
  c.fillStyle = brandAccent;
  c.fillText(data.entropyLabel, 444, 724);
  const wEnt = c.measureText(data.entropyLabel).width;
  if (data.entropyLabel !== '—') {
    c.font = `500 26px ${codeFont}`;
    c.fillStyle = gray;
    c.fillText('bits', 454 + wEnt, 721);
  }
  c.font = `400 20px ${sansFont}`;
  c.fillStyle = muted;
  c.fillText(isEn ? '100% local · 0 uploaded' : '纯本地计算 · 0 上传', 444, 761);

  // Col 3: IP Purity + quiet monochrome 6-segment track
  const scoreStr = data.ipScore !== null ? String(data.ipScore) : '—';
  c.font = `600 56px ${codeFont}`;
  c.fillStyle = activeTier.ink;
  c.fillText(scoreStr, 812, 724);
  const wScore = c.measureText(scoreStr).width;
  if (data.ipScore !== null) {
    c.font = `400 26px ${codeFont}`;
    c.fillStyle = muted;
    c.fillText('/100', 818 + wScore, 721);
  }
  c.font = `600 21px ${sansFont}`;
  const gw = c.measureText(data.ipGradeLabel).width + 26;
  const gx = Math.min(1136 - gw, Math.max(988, 886 + wScore));
  c.fillStyle = activeTier.bg;
  c.beginPath();
  c.roundRect(gx, 689, gw, 34, 17);
  c.fill();
  c.fillStyle = activeTier.ink;
  c.fillText(data.ipGradeLabel, gx + 13, 713);

  for (let idx = 0; idx < 6; idx += 1) {
    const isAct = data.ipTierIndex === idx;
    c.fillStyle = isAct ? activeTier.ink : trackOff;
    c.globalAlpha = isAct ? 1 : 0.45;
    c.beginPath();
    c.roundRect(812 + idx * 54, 753, 46, isAct ? 7 : 5, 3);
    c.fill();
  }
  c.globalAlpha = 1;

  // Footer MRZ
  c.fillStyle = elev;
  c.fillRect(0, 814, 1200, 86);
  c.fillStyle = rule;
  c.fillRect(0, 814, 1200, 1.5);
  c.font = `500 20px ${codeFont}`;
  c.fillStyle = mrzColor;
  c.fillText(data.mrzCode, 64, 865);
  c.textAlign = 'right';
  c.font = `500 20px ${codeFont}`;
  c.fillStyle = gray;
  c.fillText(
    isEn ? 'ipqc.cc/en/browser-fingerprint-test' : 'ipqc.cc/browser-fingerprint-test',
    1136,
    865,
  );
  c.textAlign = 'left';
}

/**
 * 构建适用于 V2EX / Linux.do / X / 微信群的脱敏社区 Markdown 摘要。
 */
export function buildRedactedMarkdown(
  dossier: FingerprintDossier,
  options?: { hideDeviceDetails?: boolean },
): string {
  const poster = buildRedactedPosterData(dossier, options);
  const lines = poster.lines.map(
    (segs, idx) => `0${idx + 1} · ${segs.map((s) => s.text).join('')}`,
  );
  const scoreLine =
    poster.ipScore !== null
      ? `${poster.ipScore}/100（${poster.ipGradeLabel}）`
      : poster.ipGradeLabel;

  return [
    `### 网站眼中的我 · ${poster.titleLead} · ${poster.titleRest}`,
    '',
    ...lines,
    '',
    `本地可读 **${poster.readableSignals} 项** · 纯本地估算熵 **${poster.entropyLabel} bits** · IP 纯净度 **${scoreLine}**`,
    '',
    '_由 [IPQC 网站眼中的你](https://ipqc.cc/browser-fingerprint-test) 纯本地实时生成（0 指纹上传，F12 可验）_',
  ].join('\n');
}

/**
 * 编码无后端 `#vs=` 对比链接片段（URL Hash 永不随 HTTP 请求发往服务器）。
 */
export function buildVsPayload(dossier: FingerprintDossier): VsComparePayload {
  const local = dossier.meta.localSnapshot;
  return {
    v: 1,
    verdict: dossier.verdictLabel,
    clock:
      dossier.dualClock.status === 'same-zone'
        ? '两端同步'
        : dossier.dualClock.bridgeLabel || '未对照',
    entropy: dossier.entropy ? `~${dossier.entropy.entropyBits.toFixed(1)} bits` : '—',
    shield: local?.entropy.isProtected ? '已启用随机化' : '未见随机化',
    purity:
      dossier.meta.ipScore !== null
        ? `${dossier.meta.ipScore} / 100 · ${dossier.meta.ipGradeLabel ?? ''}`.trim()
        : '未获取',
    alerts: dossier.alertCount,
    readable: countReadableSignals(dossier),
  };
}

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  const base64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(token: string): string | null {
  try {
    const normalized = token.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    if (typeof atob === 'function') {
      const binary = atob(padded);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return new TextDecoder().decode(bytes);
    }
    return Buffer.from(padded, 'base64').toString('utf8');
  } catch {
    return null;
  }
}

export function encodeVsHash(payload: VsComparePayload): string {
  return `#vs=${toBase64Url(JSON.stringify(payload))}`;
}

export function decodeVsHash(raw: string): VsComparePayload | null {
  const match = raw.trim().match(/#vs=([A-Za-z0-9_-]{8,512})/);
  if (!match) return null;
  const decoded = fromBase64Url(match[1]);
  if (!decoded) return null;
  try {
    const parsed = JSON.parse(decoded) as Partial<VsComparePayload>;
    if (parsed.v !== 1) return null;
    if (typeof parsed.verdict !== 'string' || typeof parsed.entropy !== 'string') return null;
    return {
      v: 1,
      verdict: parsed.verdict.slice(0, 24),
      clock: String(parsed.clock ?? '—').slice(0, 24),
      entropy: parsed.entropy.slice(0, 24),
      shield: String(parsed.shield ?? '—').slice(0, 24),
      purity: String(parsed.purity ?? '—').slice(0, 28),
      alerts: Number.isFinite(Number(parsed.alerts)) ? Math.max(0, Math.min(99, Number(parsed.alerts))) : 0,
      readable: Number.isFinite(Number(parsed.readable)) ? Math.max(0, Math.min(99, Number(parsed.readable))) : 0,
    };
  } catch {
    return null;
  }
}
