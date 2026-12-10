'use client';

/**
 * 身份页用的几个小动效：数字滚动、地址"解码"、机读行打字机
 *
 * 约定：
 * - 每个组件自己持有要显示的文字（React 状态），动画只更新自己，不让外层整页重渲染；
 * - 用户系统开了"减少动态效果"时，一律直接显示终值；
 * - 服务端渲染和首帧都直接输出终值，避免水合不一致。
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { easeOutCubic } from '@/lib/purity/gauge';

const REDUCED_QUERY = '(prefers-reduced-motion: reduce)';

/** 订阅系统"减少动态效果"开关 */
function subscribeReduced(onChange: () => void): () => void {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  const mql = window.matchMedia(REDUCED_QUERY);
  mql.addEventListener('change', onChange);
  return () => mql.removeEventListener('change', onChange);
}

/** 读取当前是否减少动态效果（服务端一律视为否） */
function readReduced(): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.(REDUCED_QUERY).matches);
}

/** 系统是否要求减少动态效果 */
export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReduced, readReduced, () => false);
}

/**
 * 数字滚动：值变化时从旧值缓动到新值
 * @param duration 毫秒
 */
export function CountUp({ value, duration = 900 }: { value: number; duration?: number }) {
  const reduced = usePrefersReducedMotion();
  const [shown, setShown] = useState(value);
  const shownRef = useRef(value);

  useEffect(() => {
    const from = shownRef.current;
    if (reduced || from === value) {
      shownRef.current = value;
      setShown(value);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    // 每帧按缓动曲线插值，结束时落到终值
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / duration);
      const v = Math.round(from + (value - from) * easeOutCubic(p));
      shownRef.current = v;
      setShown(v);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, duration, reduced]);

  return <>{shown}</>;
}

const SCRAMBLE_POOL = '0123456789abcdef*';

/**
 * 地址"解码"：文字变化时（比如点了打码），字符先乱跳再从左到右逐位落定
 * 分隔符（. :）始终保持，读起来还像一个地址
 */
export function ScrambleText({ text, duration = 480 }: { text: string; duration?: number }) {
  const reduced = usePrefersReducedMotion();
  const [shown, setShown] = useState(text);
  const prevRef = useRef(text);

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = text;
    if (reduced || prev === text) {
      setShown(text);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const len = Math.max(text.length, prev.length);
    // 每帧：进度之前的字符落定，之后的随机跳
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / duration);
      let s = '';
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        const settled = i / len < p || ch === '.' || ch === ':' || ch === '…';
        s += settled ? ch : SCRAMBLE_POOL[(Math.random() * SCRAMBLE_POOL.length) | 0];
      }
      setShown(s);
      if (p < 1) raf = requestAnimationFrame(step);
      else setShown(text);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [text, duration, reduced]);

  return <>{shown}</>;
}

/** 记录本次浏览器会话已打字展示过的机读行，切回首页复用缓存时直接完整呈现 */
const revealedTypedRuns = new Set<string>();

/**
 * 机读行打字机：同一次检测（runKey 不变）第一次拿到文字时逐字打出；
 * 之后文字再变（比如切换打码）或切回页面复用同一次检测时直接替换，不重复打字
 */
export function TypeLine({
  text,
  runKey,
  placeholder,
  className,
}: {
  text: string | null;
  runKey: string | null;
  placeholder: string;
  className: string;
}) {
  const reduced = usePrefersReducedMotion();
  const [shown, setShown] = useState<string | null>(text);
  const [typing, setTyping] = useState(false);
  const typedRunRef = useRef<string | null>(
    typeof window !== 'undefined' && runKey && revealedTypedRuns.has(runKey) ? runKey : null,
  );

  useEffect(() => {
    if (!text) {
      setShown(null);
      setTyping(false);
      return;
    }
    const alreadyTypedInSession = Boolean(
      typeof window !== 'undefined' && runKey && revealedTypedRuns.has(runKey),
    );
    // 本次检测已经打过字：直接替换
    if (reduced || typedRunRef.current === runKey || alreadyTypedInSession) {
      typedRunRef.current = runKey;
      setShown(text);
      setTyping(false);
      return;
    }
    typedRunRef.current = runKey;
    let i = 0;
    setTyping(true);
    // 每 16ms 打两个字符
    const timer = window.setInterval(() => {
      i += 2;
      setShown(text.slice(0, i));
      if (i >= text.length) {
        window.clearInterval(timer);
        setTyping(false);
        if (typeof window !== 'undefined' && runKey) {
          revealedTypedRuns.add(runKey);
          if (revealedTypedRuns.size > 50) {
            const first = revealedTypedRuns.values().next().value;
            if (first) revealedTypedRuns.delete(first);
          }
        }
      }
    }, 16);
    return () => {
      window.clearInterval(timer);
      // 没打完就被打断（开发模式双调用、打字途中切换打码）：下次重新打，不要卡在半截
      if (i < text.length) typedRunRef.current = null;
    };
  }, [text, runKey, reduced]);

  return (
    <div className={`${className}${typing ? ' is-typing' : ''}`} data-nosnippet>
      {shown ?? placeholder}
    </div>
  );
}
