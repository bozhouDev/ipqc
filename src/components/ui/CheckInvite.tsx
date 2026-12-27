'use client';

import { trackFeature } from '@/lib/analytics/client';
import { Check, Copy, Link2, LockKeyhole, Send, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  buildCheckInvite, buildCheckReply, CHECK_TOPICS, isCheckInvite,
  type CheckObservation, type CheckTopic,
} from '@/lib/tools/check-invite';
import { useModalA11y } from './use-modal-a11y';
import s from './check-invite.module.css';

function CopyActions({ topic, message, url }: { topic: CheckTopic; message: string; url?: string }) {
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<'message' | 'url' | null>(null);
  const [fallback, setFallback] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);

  async function copy(kind: 'message' | 'url') {
    const text = kind === 'url' ? url : message;
    if (!text || busy) return;
    setBusy(true);
    setCopied(null);
    setFallback('');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
      trackFeature('check_invite_action', {
        topic, action: kind === 'url' ? 'copy_link' : url ? 'copy_invite' : 'copy_reply',
      });
    } catch {
      setFallback(text);
      trackFeature('check_invite_action', { topic, action: 'copy_fallback' });
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!fallback) return;
    field.current?.focus();
    field.current?.select();
  }, [fallback]);

  return (
    <>
      <div className={s.buttons}>
        <button type="button" className={s.primary} disabled={busy} onClick={() => void copy('message')}>
          {copied === 'message' ? <Check /> : <Copy />}
          {copied === 'message' ? '已复制' : url ? '复制邀请' : '复制简短回复'}
        </button>
        {url && (
          <button type="button" disabled={busy} onClick={() => void copy('url')}>
            {copied === 'url' ? <Check /> : <Link2 />}
            {copied === 'url' ? '链接已复制' : '只复制链接'}
          </button>
        )}
      </div>
      {copied && <p className={s.notice} role="status">已复制，去聊天窗口粘贴即可。尚未发送。</p>}
      {fallback && (
        <label className={s.fallback}>浏览器未允许直接复制，请选中下方内容手动复制。
          <textarea ref={field} readOnly rows={4} value={fallback} onFocus={(e) => e.currentTarget.select()} />
        </label>
      )}
    </>
  );
}

function InviteDialog({ initial, onClose }: { initial: CheckTopic; onClose: () => void }) {
  const [topic, setTopic] = useState(initial);
  const entry = buildCheckInvite(topic);
  const titleId = useId();
  const container = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  useModalA11y({ open: true, containerRef: container, initialFocusRef: close, onEscape: onClose });
  useEffect(() => {
    const modal = container.current;
    if (!modal) return;
    // 浏览器顶层避免悬浮工具遮住关闭按钮，旧 WebView 保留焦点与滚动锁。
    if (typeof modal.showModal === 'function') modal.showModal();
    else modal.setAttribute('open', '');
    return () => { modal.close?.(); };
  }, []);
  return createPortal(
    <dialog className={s.veil} data-nosnippet data-replay-block="" ref={container}
      aria-modal="true" aria-labelledby={titleId}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={s.sheet}>
        <div className={s.top}>
          <span className={s.icon}><Send /></span>
          <h2 id={titleId}>让对方也测一下</h2>
          <button type="button" className={s.close} ref={close} aria-label="关闭邀请" onClick={onClose}><X /></button>
        </div>
        <p className={s.intro}>对方打开后，检测的是自己当前的网络。</p>
        <div role="group" aria-label="选择检测项目" className={s.topics}>
          {CHECK_TOPICS.map((key) => (
            <button key={key} type="button" aria-pressed={topic === key} onClick={() => setTopic(key)}>
              {buildCheckInvite(key).label}
            </button>
          ))}
        </div>
        <div className={s.message} aria-live="polite">
          <span>邀请预览</span>
          <p>{entry.request}</p>
          <code>{entry.url}</code>
        </div>
        <p className={s.privacy}><LockKeyhole />不含你的 IP、分数或检测记录。</p>
        <CopyActions key={topic} topic={topic} url={entry.url} message={entry.message} />
      </div>
    </dialog>, document.body,
  );
}

export function CheckReply({ observation }: { observation: CheckObservation | null }) {
  const reply = observation && buildCheckReply(observation);
  return (
    <aside className={s.reply} aria-label="受邀自检" data-nosnippet data-replay-block="">
      <strong><LockKeyhole />你正在检测自己的网络</strong>
      <span>对方不会自动收到检测结果。</span>
      {reply && observation ? (
        <details>
          <summary>预览简短回复</summary>
          <p>{reply}</p>
          <CopyActions key={reply} topic={observation.topic} message={reply} />
        </details>
      ) : <span>完整自检后，可自行决定是否回复。</span>}
    </aside>
  );
}

export function CheckInvite({ topic, observation }: { topic: CheckTopic; observation?: CheckObservation }) {
  const [open, setOpen] = useState(false);
  const [received, setReceived] = useState(false);
  useEffect(() => {
    const sync = () => setReceived(isCheckInvite(topic, window.location));
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, [topic]);
  return (
    <div className={s.invite} data-nosnippet data-replay-block="">
      {received && <CheckReply observation={observation?.topic === topic ? observation : null} />}
      <button className={s.trigger} type="button" aria-haspopup="dialog" onClick={() => {
        setOpen(true);
        trackFeature('check_invite_action', { topic, action: 'open' });
      }}>
        <Send />让对方也测一下
      </button>
      {open && <InviteDialog initial={topic} onClose={() => setOpen(false)} />}
    </div>
  );
}
