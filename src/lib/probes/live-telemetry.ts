/**
 * 「你一动，网页就知道」实时活体监听订阅器
 *
 * 仅监听 4 项零权限原生浏览器事件：
 * 1. `resize`：窗口 CSS px 尺寸与宽高比；
 * 2. `matchMedia('(prefers-color-scheme: dark)')`：系统级外观偏好（独立于页面手动主题）；
 * 3. `navigator.getBattery()`：充放电与电量事件（不支持/被屏蔽时优雅提示「已屏蔽 · 隐私加分」）；
 * 4. `visibilitychange`：切出标签页再返回的次数与最近离开秒数。
 *
 * 全部事件纯本机处理、0 上报，卸载时彻底移除全部监听器，SSR 环境安全返回初始快照。
 */

export type LiveTelemetryField = 'viewport' | 'scheme' | 'battery' | 'visibility';

export interface LiveTelemetrySnapshot {
  viewportWidth: number;
  viewportHeight: number;
  viewportLabel: string;
  aspectRatio: number;
  systemColorScheme: 'dark' | 'light' | 'unknown';
  systemColorSchemeLabel: string;
  batteryStatus: 'supported' | 'blocked' | 'unsupported';
  batteryCharging: boolean | null;
  batteryLevel: number | null;
  batteryLabel: string;
  isVisible: boolean;
  tabSwitchCount: number;
  lastAwaySeconds: number | null;
  visibilityLabel: string;
  lastChangedField: LiveTelemetryField | null;
  lastEventNote: string | null;
  eventCount: number;
  updatedAt: number;
}

interface BatteryManagerWithEvents {
  charging: boolean;
  level: number;
  addEventListener?: (type: string, listener: EventListener) => void;
  removeEventListener?: (type: string, listener: EventListener) => void;
}

function formatBatteryLabel(charging: boolean, levelPct: number): string {
  if (charging) {
    return levelPct >= 100 ? '已接通电源 · 100%' : `充电中 · ${levelPct}%`;
  }
  return `电池供电 · ${levelPct}%`;
}

function readViewport(): { width: number; height: number; aspectRatio: number; label: string } {
  if (typeof window === 'undefined') {
    return { width: 0, height: 0, aspectRatio: 16 / 9, label: '—' };
  }
  const width = Math.max(0, Math.round(window.innerWidth || 0));
  const height = Math.max(0, Math.round(window.innerHeight || 0));
  return {
    width,
    height,
    aspectRatio: width > 0 && height > 0 ? width / height : 16 / 9,
    label: width > 0 && height > 0 ? `${width} × ${height}` : '—',
  };
}

function readSystemScheme(): { scheme: 'dark' | 'light' | 'unknown'; label: string } {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return { scheme: 'unknown', label: '—' };
  }
  try {
    const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    return {
      scheme: isDark ? 'dark' : 'light',
      label: isDark ? '深色' : '浅色',
    };
  } catch {
    return { scheme: 'unknown', label: '—' };
  }
}

/**
 * 获取 SSR 安全的初始实时活体快照。
 */
export function getInitialLiveTelemetrySnapshot(): LiveTelemetrySnapshot {
  const vp = readViewport();
  const scheme = readSystemScheme();
  const hasBatteryApi =
    typeof navigator !== 'undefined' &&
    typeof (navigator as Navigator & { getBattery?: unknown }).getBattery === 'function';

  return {
    viewportWidth: vp.width,
    viewportHeight: vp.height,
    viewportLabel: vp.label,
    aspectRatio: vp.aspectRatio,
    systemColorScheme: scheme.scheme,
    systemColorSchemeLabel: scheme.label,
    batteryStatus: hasBatteryApi ? 'supported' : 'blocked',
    batteryCharging: null,
    batteryLevel: null,
    batteryLabel: hasBatteryApi ? '读取中…' : '已屏蔽 · 隐私加分',
    isVisible: typeof document === 'undefined' ? true : document.visibilityState !== 'hidden',
    tabSwitchCount: 0,
    lastAwaySeconds: null,
    visibilityLabel: '当前页停留中',
    lastChangedField: null,
    lastEventNote: null,
    eventCount: 0,
    updatedAt: Date.now(),
  };
}

/**
 * 订阅 4 项实时活体浏览器信号，返回幂等清理函数。
 */
export function subscribeLiveTelemetry(
  onChange: (snapshot: LiveTelemetrySnapshot) => void,
): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }

  let disposed = false;
  let state = getInitialLiveTelemetrySnapshot();
  let hiddenAtMs: number | null = null;
  let attachedBattery: BatteryManagerWithEvents | null = null;

  const emit = (
    patch: Partial<LiveTelemetrySnapshot>,
    changedField: LiveTelemetryField | null,
    note: string | null,
  ) => {
    if (disposed) return;
    state = {
      ...state,
      ...patch,
      lastChangedField: changedField,
      lastEventNote: note,
      eventCount: changedField ? state.eventCount + 1 : state.eventCount,
      updatedAt: Date.now(),
    };
    onChange(state);
  };

  // 先同步发射当前本机初始态
  onChange(state);

  // 1. 窗口尺寸变化
  const onResize = () => {
    const vp = readViewport();
    if (vp.width === state.viewportWidth && vp.height === state.viewportHeight) return;
    emit(
      {
        viewportWidth: vp.width,
        viewportHeight: vp.height,
        viewportLabel: vp.label,
        aspectRatio: vp.aspectRatio,
      },
      'viewport',
      `刚刚将窗口调整为 ${vp.label}`,
    );
  };
  window.addEventListener('resize', onResize, { passive: true });

  // 2. 系统外观变化（独立于网页手动浅/深色切换）
  let colorMedia: MediaQueryList | null = null;
  const onSchemeChange = () => {
    const next = readSystemScheme();
    if (next.scheme === state.systemColorScheme) return;
    emit(
      {
        systemColorScheme: next.scheme,
        systemColorSchemeLabel: next.label,
      },
      'scheme',
      `检测到系统外观切换为${next.label}`,
    );
  };
  if (typeof window.matchMedia === 'function') {
    try {
      colorMedia = window.matchMedia('(prefers-color-scheme: dark)');
      if (typeof colorMedia.addEventListener === 'function') {
        colorMedia.addEventListener('change', onSchemeChange);
      } else if (typeof colorMedia.addListener === 'function') {
        colorMedia.addListener(onSchemeChange);
      }
    } catch {
      colorMedia = null;
    }
  }

  // 3. 切屏离开再返回
  const onVisibilityChange = () => {
    if (typeof document === 'undefined') return;
    const visible = document.visibilityState !== 'hidden';
    if (!visible) {
      hiddenAtMs = Date.now();
      state = { ...state, isVisible: false };
      return;
    }

    const awaySec =
      hiddenAtMs !== null ? Math.max(1, Math.round((Date.now() - hiddenAtMs) / 1000)) : null;
    hiddenAtMs = null;
    const nextCount = state.tabSwitchCount + 1;
    const visibilityLabel =
      awaySec !== null ? `已切回 ${nextCount} 次（上次离开 ${awaySec} 秒）` : `已切回 ${nextCount} 次`;
    const note =
      awaySec !== null
        ? `刚刚切回此标签页（离开约 ${awaySec} 秒）`
        : '刚刚切回此标签页';

    emit(
      {
        isVisible: true,
        tabSwitchCount: nextCount,
        lastAwaySeconds: awaySec,
        visibilityLabel,
      },
      'visibility',
      note,
    );
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  // 4. 电池与充放电变化
  const onBatteryUpdate = () => {
    if (!attachedBattery) return;
    const rawLevel = Number(attachedBattery.level);
    if (!Number.isFinite(rawLevel) || rawLevel < 0 || rawLevel > 1) return;
    const pct = Math.round(rawLevel * 100);
    const charging = Boolean(attachedBattery.charging);
    const label = formatBatteryLabel(charging, pct);
    if (
      state.batteryStatus === 'supported' &&
      state.batteryCharging === charging &&
      state.batteryLevel === pct
    ) {
      return;
    }
    const isInitialRead = state.batteryLevel === null;
    emit(
      {
        batteryStatus: 'supported',
        batteryCharging: charging,
        batteryLevel: pct,
        batteryLabel: label,
      },
      isInitialRead ? null : 'battery',
      isInitialRead ? state.lastEventNote : `检测到电源状态变化：${label}`,
    );
  };

  const nav = navigator as Navigator & {
    getBattery?: () => Promise<BatteryManagerWithEvents>;
  };
  if (typeof nav.getBattery === 'function') {
    nav
      .getBattery()
      .then((bat) => {
        if (disposed || !bat) return;
        const rawLevel = Number(bat.level);
        if (!Number.isFinite(rawLevel) || rawLevel < 0 || rawLevel > 1) {
          emit(
            {
              batteryStatus: 'blocked',
              batteryCharging: null,
              batteryLevel: null,
              batteryLabel: '已屏蔽 · 隐私加分',
            },
            null,
            state.lastEventNote,
          );
          return;
        }
        attachedBattery = bat;
        onBatteryUpdate();
        bat.addEventListener?.('chargingchange', onBatteryUpdate);
        bat.addEventListener?.('levelchange', onBatteryUpdate);
      })
      .catch(() => {
        if (disposed) return;
        emit(
          {
            batteryStatus: 'blocked',
            batteryCharging: null,
            batteryLevel: null,
            batteryLabel: '已屏蔽 · 隐私加分',
          },
          null,
          state.lastEventNote,
        );
      });
  }

  return () => {
    if (disposed) return;
    disposed = true;
    window.removeEventListener('resize', onResize);
    if (colorMedia) {
      try {
        if (typeof colorMedia.removeEventListener === 'function') {
          colorMedia.removeEventListener('change', onSchemeChange);
        } else if (typeof colorMedia.removeListener === 'function') {
          colorMedia.removeListener(onSchemeChange);
        }
      } catch {
        // ignore
      }
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (attachedBattery) {
      attachedBattery.removeEventListener?.('chargingchange', onBatteryUpdate);
      attachedBattery.removeEventListener?.('levelchange', onBatteryUpdate);
      attachedBattery = null;
    }
  };
}
