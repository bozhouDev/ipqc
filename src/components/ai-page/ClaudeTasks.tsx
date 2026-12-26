'use client';

/**
 * Claude 主卡精简快捷操作（最多 3 个克制动作，仅第 1 个轻高亮；求助单已迁入下方「报错排查」Tab）
 */
import { CheckInvite } from '@/components/ui/CheckInvite';
import { ListChecks, Terminal, Wrench } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ERROR_PRESETS, type ErrorPresetChip } from '@/lib/ai-page/checkup-model';
import { trackEvent } from '@/lib/analytics/client';
import type { PlatformVerdict } from '@/types/ipqc';
import s from '@/components/purity/tasks.module.css';

type Task = 'error' | 'desktop';

interface Props {
  purity: number | null;
  environment: number | null;
  scanning: boolean;
  differentExit: boolean;
  verdict: PlatformVerdict | null;
  terminalChecked: boolean;
  explainTerminal?: boolean;
  terminalCta?: string;
  terminalNote?: string;
  /** 当前扣分/需关注项数，用于展示首按钮清晰指向 */
  issueCount?: number;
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

  const issueCount = props.issueCount ?? 0;

  return (
    <div ref={container} className={s.wrap}>
      <div className={s.actions} role="group" aria-label="Claude 快速排查">
        <button type="button" onClick={props.onWhy}>
          <ListChecks />
          {issueCount > 0 ? `查看 ${issueCount} 项扣分` : '查看环境体检'}
        </button>
        <button
          type="button"
          onClick={() => {
            if (window.matchMedia('(max-width: 767px)').matches) toggle('desktop');
            else props.onTerminal();
          }}
        >
          <Terminal />
          {props.terminalChecked
            ? '终端核对结果'
            : props.explainTerminal
              ? (props.terminalCta ?? '核对 Claude Code 出口')
              : (props.terminalCta ?? '核对终端')}
        </button>
        <button type="button" aria-expanded={open === 'error'} onClick={() => toggle('error')}>
          <Wrench />
          报错排查
        </button>
      </div>

      {!props.scanning && (
        <CheckInvite
          topic="claude"
          observation={props.verdict?.endpoints?.length ? {
            topic: 'claude',
            reachable: props.verdict.endpoints.filter((ep) => ep.reachable).length,
            total: props.verdict.endpoints.length,
          } : undefined}
        />
      )}
      {props.explainTerminal && !props.terminalChecked && (
        <p className={s.terminalNote}>
          {props.terminalNote ?? '浏览器和 Claude Code 可能使用不同的出口 IP。'}
        </p>
      )}

      {open === 'error' && (
        <div className={s.explain}>
          <p>选择接近的现象，用本地实测对照原因（报错原文不上传）：</p>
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
    </div>
  );
}
