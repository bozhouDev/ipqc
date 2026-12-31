'use client';

import { Check, Link2, Smartphone, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { generateQrCode } from '@/lib/ai-page/qr-svg';
import { useModalA11y } from '@/components/ui/use-modal-a11y';
import s from './tiktok-workbench.module.css';

/**
 * 桌面「本机排查」出结果后的换设备入口：
 * 电脑测的是电脑的出口，TikTok 多半跑在手机上，结论只有在手机上复测才算数。
 * 触发按钮与主动作并排（次级灰按钮），点击弹出扫码弹窗。
 */
function PhoneDialog({
  en,
  url,
  heading,
  intro,
  onClose,
}: {
  en: boolean;
  url: string;
  heading?: string;
  intro?: string;
  onClose: () => void;
}) {
  const titleId = useId();
  const container = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState<'none' | 'ok' | 'error'>('none');
  const qr = useMemo(() => generateQrCode(url), [url]);
  const shortUrl = url.replace(/^https:\/\//, '');

  useModalA11y({ open: true, containerRef: container, initialFocusRef: closeRef, onEscape: onClose });
  useEffect(() => {
    const modal = container.current;
    if (!modal) return;
    if (typeof modal.showModal === 'function') modal.showModal();
    else modal.setAttribute('open', '');
    return () => {
      modal.close?.();
    };
  }, []);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied('ok');
    } catch {
      setCopied('error');
    }
  }

  return createPortal(
    <dialog
      ref={container}
      className={s.phoneVeil}
      aria-modal="true"
      aria-labelledby={titleId}
      data-nosnippet
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={s.phoneSheet}>
        <div className={s.phoneTop}>
          <h2 id={titleId}>
            {heading ?? (en ? 'Re-test on your TikTok phone' : '在 TikTok 手机上再测一次')}
          </h2>
          <button
            ref={closeRef}
            type="button"
            className={s.phoneClose}
            aria-label={en ? 'Close' : '关闭'}
            onClick={onClose}
          >
            <X size={18} aria-hidden />
          </button>
        </div>
        <p className={s.phoneIntro}>
          {intro ??
            (en
              ? 'The result above covers this computer only. If your phone uses a different line, Wi-Fi or SIM, its result can differ.'
              : '上面的结果只代表这台电脑。手机若走别的线路、Wi-Fi 或 SIM 卡，结果可能不同。')}
        </p>
        <div className={s.phoneQrPanel}>
          {qr && (
            <svg
              className={s.phoneQrSvg}
              viewBox={`0 0 ${qr.viewBoxSize} ${qr.viewBoxSize}`}
              role="img"
              aria-label={en ? 'QR code for this page' : '本页二维码'}
              shapeRendering="crispEdges"
            >
              <rect width={qr.viewBoxSize} height={qr.viewBoxSize} fill="#ffffff" />
              <path d={qr.pathD} fill="#0b0c0e" />
            </svg>
          )}
          <p className={s.phoneQrCaption}>
            {en ? 'Scan with your phone camera to start the check' : '用手机相机扫码，打开即自动检测'}
          </p>
        </div>
        <button type="button" className={s.phoneCopy} onClick={() => void copyLink()}>
          {copied === 'ok' ? <Check size={15} aria-hidden /> : <Link2 size={15} aria-hidden />}
          <span>
            {copied === 'ok'
              ? en ? 'Link copied' : '链接已复制'
              : copied === 'error'
                ? shortUrl
                : en ? `Copy link · ${shortUrl}` : `复制链接 · ${shortUrl}`}
          </span>
        </button>
      </div>
    </dialog>,
    document.body,
  );
}

export function TikTokPhoneCheck({
  en,
  url,
  heading,
  intro,
  onOpen,
}: {
  en: boolean;
  url: string;
  heading?: string;
  intro?: string;
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={`qc-btn ${s.phoneBtn}`}
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(true);
          onOpen?.();
        }}
      >
        <Smartphone size={15} aria-hidden />
        <span>{en ? 'Test on phone' : '在手机上测'}</span>
      </button>
      {open && (
        <PhoneDialog
          en={en}
          url={url}
          heading={heading}
          intro={intro}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
