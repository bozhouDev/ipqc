'use client';

import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import s from './orb-replay.module.css';

interface OrbReplayProps {
  color: string;
  label: string;
  onReplay: () => void;
}

/** 只在可操作时挂载，圆形按钮与球沿重合，点击不会替换正在渲染的画布。 */
export function OrbReplay({ color, label, onReplay }: OrbReplayProps) {
  const [sequence, setSequence] = useState(0);
  const bounce = useRef<Animation | null>(null);
  useLayoutEffect(() => () => bounce.current?.cancel(), []);

  return (
    <button
      type="button"
      className={s.trigger}
      style={{ '--orb-light': color } as CSSProperties}
      aria-label={label}
      onClick={(event) => {
        const orb = event.currentTarget.parentElement;
        // 连点时重新起跳，不叠加定时器，也不改变相邻文案的位置。
        bounce.current?.cancel();
        bounce.current = orb?.animate(
          [
            { transform: 'none', easing: 'ease-out' },
            { transform: 'scale(1.02, .93) translateY(2%)', offset: .13, easing: 'cubic-bezier(.22,.76,.36,1)' },
            { transform: 'translateY(-3%) scale(1.045, 1.075)', offset: .38, easing: 'ease-in-out' },
            { transform: 'scale(1.01, .985)', offset: .65, easing: 'ease-out' },
            { transform: 'translateY(-.45%) scale(1.008)', offset: .82, easing: 'ease-in-out' },
            { transform: 'none', easing: 'ease-out' },
          ],
          { duration: 590 },
        ) ?? null;
        setSequence(n => n + 1);
        onReplay();
      }}
    >
      {sequence > 0 && (
        <span key={sequence} aria-hidden="true" className={s.flash}>
          <span className={s.ripple} />
          <span className={s.echo} />
          {[16, 72, 124, 166, 223, 277, 331].map((angle, i) => (
            <span
              key={angle}
              className={s.spark}
              style={{ transform: `rotate(${angle}deg)`, animationDelay: `${(i % 3) * 35}ms` }}
            />
          ))}
        </span>
      )}
    </button>
  );
}
