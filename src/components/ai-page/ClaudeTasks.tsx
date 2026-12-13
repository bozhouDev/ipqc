'use client';

import { CircleHelp, MessagesSquare, Terminal, Wrench } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ERROR_PRESETS, type ErrorPresetChip } from '@/lib/ai-page/checkup-model';
import { trackEvent } from '@/lib/analytics/client';
import type { PlatformVerdict } from '@/types/ipqc';
import { PrivateSummary } from '@/components/tools/Controls';
import s from '@/components/purity/tasks.module.css';

type Task = 'why' | 'error' | 'help' | 'desktop';

interface Props {
  purity: number | null;
  environment: number | null;
  scanning: boolean;
  differentExit: boolean;
  verdict: PlatformVerdict | null;
  terminalChecked: boolean;
  onError: (preset: ErrorPresetChip) => void;
  onWhy: () => void;
  onTerminal: () => void;
}

// Deliberately project only coarse observations, never the target, raw error or pairing credentials.
export function helpText(verdict: PlatformVerdict | null, checked: boolean) {
  const eps = verdict?.endpoints ?? [];
  const routes = verdict?.diagnostics?.routingConsistent;
  return [
    'IPQC · Claude 网络求助单',
    eps.length
      ? `浏览器可达 ${eps.filter((e) => e.reachable).length} / ${eps.length} 个目标域名`
      : '浏览器目标域名可达性未确认',
    routes == null
      ? '各域名出口一致性未确认'
      : routes
        ? '已测域名的出口一致'
        : '已测域名的出口有差异',
    checked ? '已执行终端核对' : '终端出口尚未核对',
    '请帮我判断下一步该检查什么。用相同工具自测 https://ipqc.cc/claude',
  ].join('\n');
}

export function ClaudeTasks(props: Props) {
  const [open, setOpen] = useState<Task | null>(null);
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) container.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [open]);
  const desktopPath = '/claude#terminal';
  function toggle(next: Task) {
    if (open !== next) trackEvent('claude_task_open', { task: next });
    setOpen(open === next ? null : next);
  }
  async function copyDesktop() {
    try {
      await navigator.clipboard.writeText(window.location.origin + desktopPath);
      setCopied(true);
      setFailed(false);
      trackEvent('claude_task_open', { task: 'desktop_link_copy' });
    } catch {
      setCopied(false);
      setFailed(true);
    }
  }
  return (
    <div ref={container} className={s.wrap}>
      <div className={s.actions} role="group" aria-label="Claude 快速排查">
        <button type="button" aria-expanded={open === 'error'} onClick={() => toggle('error')}>
          <Wrench />
          遇到报错
        </button>
        <button
          type="button"
          onClick={() => {
            if (window.matchMedia('(max-width: 767px)').matches) toggle('desktop');
            else props.onTerminal();
          }}
        >
          <Terminal />
          核对终端
        </button>
        <button type="button" aria-expanded={open === 'why'} onClick={() => toggle('why')}>
          <CircleHelp />
          两种分数怎么看
        </button>
        <button type="button" aria-expanded={open === 'help'} onClick={() => toggle('help')}>
          <MessagesSquare />
          生成求助单
        </button>
      </div>
      {open === 'error' && (
        <div className={s.explain}>
          <p>选择接近的现象，用示例对照本次实测。报错原文只在本机匹配。</p>
          <div className={s.actions}>
            {ERROR_PRESETS.map((p) => (
              <button type="button" key={p.id} onClick={() => props.onError(p)}>
                {p.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {open === 'desktop' && (
        <div className={s.handoff}>
          <b>在运行 Claude Code 的电脑上继续</b>
          <p>
            在电脑浏览器打开下方链接，再执行页面里的只读命令。电脑会新建一次核对，链接不含 IP
            或联动口令。
          </p>
          {failed && <p role="alert">浏览器未允许复制，请手动选中下方链接。</p>}
          <code>
            {typeof window !== 'undefined' ? window.location.origin + desktopPath : desktopPath}
          </code>
          <div className={s.actions}>
            <button type="button" onClick={copyDesktop}>
              {copied ? '链接已复制' : '复制电脑入口'}
            </button>
            <button type="button" onClick={props.onTerminal}>
              在这台设备核对
            </button>
          </div>
        </div>
      )}
      {open === 'why' && (
        <div className={s.explain}>
          <p>
            <b>IP 纯净度 {props.purity ?? '待确认'}</b>　看这条出口的网络属性、名单和网段记录。
          </p>
          <p>
            <b>Claude 环境分 {props.scanning ? '检测中' : (props.environment ?? '待确认')}</b>
            　结合目标服务的路径、连通性和本机环境，按另一套规则计算。
          </p>
          <p>
            {props.differentExit && 'Claude 与访问本站时的出口不同，请先核对分流。'}
            两项分数不能相减，也无法推算封号概率。
          </p>
          <button type="button" onClick={props.onWhy}>
            查看环境分扣分依据 ↓
          </button>
        </div>
      )}
      {open === 'help' && (
        <div className={s.explain}>
          {props.scanning ? (
            '等本次检测结束后再生成求助单。'
          ) : (
            <>
              <p>仅包含连通数量、出口是否一致、终端是否核对。发给他人前请确认内容。</p>
              <PrivateSummary tool="claude" text={helpText(props.verdict, props.terminalChecked)} />
            </>
          )}
        </div>
      )}
    </div>
  );
}
