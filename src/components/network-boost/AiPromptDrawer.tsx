'use client';

import { Check, Copy, ShieldCheck, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { usePrefersReducedMotion } from '@/components/purity/motion';
import { formatSafetyOverallBadge } from '@/lib/scoring/network-boost-rules';
import { getSymptomOption } from '@/lib/tools/network-boost-presets';
import type {
  BoostAiFocus,
  BoostAiMode,
  BoostBrowser,
  BoostOs,
  BoostReport,
  BoostRetestComparison,
  BoostRetestFeedback,
  BoostSymptomId,
} from '@/lib/tools/network-boost-types';
import { copyToClipboard } from './client-utils';
import s from './network-boost.module.css';

interface AiPromptDrawerProps {
  open: boolean;
  mode: BoostAiMode;
  focus: BoostAiFocus;
  text: string;
  copied: boolean;
  report: BoostReport;
  retest: BoostRetestComparison | null;
  envDisplayLabel: string;
  symptom: BoostSymptomId | '';
  os: BoostOs;
  browser: BoostBrowser;
  feedback: BoostRetestFeedback;
  slowTarget: string;
  onModeChange: (next: BoostAiMode) => void;
  onFocusChange: (next: BoostAiFocus) => void;
  onTextChange: (next: string) => void;
  onResetDraft: () => void;
  onCopied: () => void;
  onClose: () => void;
  onCloseAndRetest: () => void;
}

const MODE_DESC: Record<BoostAiMode, string> = {
  agent: '能直接在你电脑上执行命令：Claude Code、Codex、Cursor',
  chat: '粘贴到聊天框里一步步带你操作：ChatGPT、Claude、豆包、DeepSeek',
};

const GUARD_TEXT: Record<`${BoostAiFocus}:${BoostAiMode}`, string> = {
  'speed:agent':
    '只读先查 · 改前问我 · 备份可回滚 · 改完回 IPQC 复测 · 不含公网 IP / 位置 / Wi-Fi 名',
  'speed:chat':
    '大白话解释 · 精确设置路径 · 改前记原值可恢复 · 一次只改一项 · 不含公网 IP / 位置 / Wi-Fi 名',
  'security:agent':
    '只读先查无线加密、代理、端口与根证书 · 勿删公司受管证书 · 改前问我并可回滚 · 不含公网 IP / Wi-Fi 名',
  'security:chat':
    '大白话讲清风险与盲区 · 1 分钟安全加固路径 · 勿装陌生证书 · 提醒隐去敏感信息 · 不含公网 IP / Wi-Fi 名',
};

export function AiPromptDrawer({
  open,
  mode,
  focus,
  text,
  copied,
  report,
  retest,
  envDisplayLabel,
  symptom,
  os,
  browser,
  feedback,
  slowTarget,
  onModeChange,
  onFocusChange,
  onTextChange,
  onResetDraft,
  onCopied,
  onClose,
  onCloseAndRetest,
}: AiPromptDrawerProps) {
  const reduced = usePrefersReducedMotion();
  const [mounted, setMounted] = useState(open);
  const [visible, setVisible] = useState(open);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    let timer = 0;
    let raf1 = 0;
    let raf2 = 0;

    if (open) {
      setMounted(true);
      if (reduced) {
        setVisible(true);
      } else {
        raf1 = window.requestAnimationFrame(() => {
          raf2 = window.requestAnimationFrame(() => setVisible(true));
        });
      }
      document.body.style.overflow = 'hidden';
    } else {
      setVisible(false);
      document.body.style.overflow = '';
      if (reduced) {
        setMounted(false);
      } else {
        timer = window.setTimeout(() => setMounted(false), 340);
      }
    }

    return () => {
      window.clearTimeout(timer);
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, [open, reduced]);

  useEffect(() => {
    return () => {
      document.body.style.overflow = '';
    };
  }, []);

  useEffect(() => {
    if (visible && open) {
      const ta = textareaRef.current;
      if (ta) {
        ta.scrollTop = 0;
        ta.focus();
      }
    }
  }, [visible, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!mounted) return null;

  const activeReport = retest ? retest.after : report;
  const safety = activeReport.safety;
  const safetyBadge = formatSafetyOverallBadge(safety.overall, safety.counts);
  const symObj = getSymptomOption(symptom);
  const outcome = retest?.outcome ?? null;

  const tags: string[] =
    focus === 'security'
      ? ['安全体检摘要', os, browser, envDisplayLabel, safetyBadge]
      : [`${activeReport.measuredCount} 项体检数据`, os, browser, envDisplayLabel];

  if (focus === 'security') {
    if (retest?.safetyDelta && retest.safetyDelta.beforeOverall !== retest.safetyDelta.afterOverall) {
      tags.push(retest.safetyDelta.badgeText);
    }
  } else {
    if (symObj) tags.push(`卡在${symObj.label}`);
    if (safety.overall === 'risk' || safety.overall === 'warn') {
      tags.push(`附带：${safetyBadge}`);
    }
    if (retest?.basis && retest.basis !== 'same') tags.push('暂不比较');
    else if (retest?.before.bottleneck === 'healthy' && activeReport.bottleneck === 'healthy') tags.push('两次均健康');
    else if (outcome === 'no_change') tags.push('复测未见明显改善');
    else if (outcome === 'worse') tags.push('复测分数下降');
    else if ((outcome === 'improved' || outcome === 'partial') && feedback === 'slow') {
      tags.push(slowTarget.trim() ? `定向：${slowTarget.trim()}` : '已写入：读数正常但体感仍慢');
    }
  }

  const modeDesc = MODE_DESC[mode];
  const guardText = GUARD_TEXT[`${focus}:${mode}`];
  const drawerTitle = focus === 'security' ? '交给 AI 深查安全风险' : '交给 AI 帮我提速';
  const showSecurityDot = safety.overall === 'risk' || safety.overall === 'warn';

  const handleCopy = async () => {
    await copyToClipboard(text);
    onCopied();
  };

  return (
    <div
      className={`${s.drawerBackdrop}${visible ? ` ${s.drawerBackdropOpen}` : ''}`}
      aria-hidden={!open}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        className={s.drawer}
        role="dialog"
        aria-modal="true"
        aria-labelledby="nb-drawer-title"
      >
        <div className={s.drawerGrab} aria-hidden="true" />
        <div className={s.drawerHead}>
          <h2 id="nb-drawer-title">{drawerTitle}</h2>
          <button type="button" className={s.iconBtn} aria-label="关闭抽屉" onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className={s.drawerBody}>
          <div
            className={`${s.segMode}${mode === 'chat' ? ` ${s.segModeChat}` : ''}`}
            role="tablist"
            aria-label="选择 AI 工具类型"
          >
            <span className={s.segThumb} aria-hidden="true" />
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'agent'}
              onClick={() => {
                onModeChange('agent');
                if (textareaRef.current) textareaRef.current.scrollTop = 0;
              }}
            >
              本地 AI 助手
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'chat'}
              onClick={() => {
                onModeChange('chat');
                if (textareaRef.current) textareaRef.current.scrollTop = 0;
              }}
            >
              对话 AI
            </button>
          </div>

          <div className={`${s.drawerModeDesc} ${s.isSoftSwap}`} key={`desc-${mode}`}>
            {modeDesc}
          </div>

          <div className={s.focusRow}>
            <span className={s.focusLabel}>排查重点：</span>
            <div className={s.focusPills} role="group" aria-label="切换 AI 提示词排查重点">
              <button
                type="button"
                className={s.focusPill}
                aria-pressed={focus === 'speed'}
                onClick={() => {
                  onFocusChange('speed');
                  if (textareaRef.current) textareaRef.current.scrollTop = 0;
                }}
              >
                提速排查
              </button>
              <button
                type="button"
                className={s.focusPill}
                aria-pressed={focus === 'security'}
                onClick={() => {
                  onFocusChange('security');
                  if (textareaRef.current) textareaRef.current.scrollTop = 0;
                }}
              >
                {showSecurityDot ? (
                  <span
                    className={`${s.focusDot} ${safety.overall === 'risk' ? s.focusDotBad : s.focusDotWarn}`}
                    aria-hidden="true"
                  />
                ) : null}
                安全深查
              </button>
            </div>
          </div>

          <div className={s.ctxTags} aria-label="已自动附带的脱敏上下文">
            <span className={s.muted} style={{ fontSize: 12 }}>
              已带上：
            </span>
            {tags.map((tag) => (
              <span key={tag} className={s.ctxTag}>
                {tag}
              </span>
            ))}
          </div>

          {!symptom && focus === 'speed' && (
            <p className={s.retestStickyMsg}>可在下方补充使用场景和具体症状，例如「家里开视频会议时卡顿」。</p>
          )}
          <textarea
            ref={textareaRef}
            className={s.drawerTa}
            aria-label={focus === 'security' ? '可编辑 AI 安全深查提示词' : '可编辑 AI 提速提示词'}
            value={text}
            onChange={(e) => onTextChange(e.target.value)}
          />

          <div className={`${s.drawerGuard} ${s.isSoftSwap}`} key={`guard-${focus}-${mode}`}>
            <ShieldCheck size={14} className={s.drawerGuardIcon} aria-hidden="true" />
            <span>{guardText}</span>
          </div>
        </div>

        <div className={s.drawerFoot}>
          <div className={s.drawerFootRow}>
            <button
              type="button"
              className={s.btnLink}
              onClick={() => {
                onResetDraft();
                if (textareaRef.current) textareaRef.current.scrollTop = 0;
              }}
            >
              恢复默认
            </button>
            <button
              type="button"
              className={`${s.btnPrimary} ${s.btnSm}${copied ? ` ${s.isCopiedBtn}` : ''}`}
              onClick={handleCopy}
            >
              {copied ? (
                <>
                  <Check size={15} aria-hidden="true" />
                  已复制 ✓
                </>
              ) : (
                <>
                  <Copy size={15} aria-hidden="true" />
                  复制提示词
                </>
              )}
            </button>
          </div>

          <div
            className={`${s.accPanel} ${s.drawerAfterWrap}${copied ? ` ${s.isOpen}` : ''}`}
            aria-hidden={!copied}
          >
            <div className={s.accInner}>
              <div className={s.drawerAfterCopy}>
                <span>
                  {focus === 'security'
                    ? '粘贴给 AI 核查，加固完回到这里复测'
                    : '粘贴给 AI 执行，改完回到这里复测'}
                </span>
                <button
                  type="button"
                  className={`${s.btnOutline} ${s.btnXs}`}
                  onClick={onCloseAndRetest}
                >
                  关闭并去复测
                </button>
              </div>
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
