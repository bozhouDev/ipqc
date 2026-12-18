'use client';

/**
 * 首页「网络连通性」添加 / 导入测试弹窗
 * 三标签：导入列表（按场景/地区一键导入） / 添加自定义 / 列表管理
 * 严格遵循 IPQC v2 仪器风，纯本机 localStorage 管理，不上传任何测试目标。
 */

import { Check, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useModalA11y } from '@/components/ui/use-modal-a11y';
import {
  CONNECTIVITY_PACKS,
  MAX_CONNECTIVITY_SITES,
  parseCustomConnectivityInput,
  type ConnectivityPack,
  type ConnectivitySiteConfig,
} from '@/lib/probes/connectivity';
import { SiteBrandIcon } from './SiteBrandIcon';

type ModalTab = 'packs' | 'custom' | 'manage';

export interface ConnectivityModalProps {
  open: boolean;
  sites: readonly ConnectivitySiteConfig[];
  onClose: () => void;
  onImportPack: (pack: ConnectivityPack) => void;
  onAddCustom: (site: ConnectivitySiteConfig) => { added: boolean; error?: string };
  onRemoveSite: (id: string) => void;
  onResetDefault: () => void;
  onClearHistory: () => void;
}

export function ConnectivityModal({
  open,
  sites,
  onClose,
  onImportPack,
  onAddCustom,
  onRemoveSite,
  onResetDefault,
  onClearHistory,
}: ConnectivityModalProps) {
  const [tab, setTab] = useState<ModalTab>('packs');
  const [customName, setCustomName] = useState('');
  const [customUrl, setCustomUrl] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);

  useModalA11y({
    open,
    containerRef: dialogRef,
    initialFocusRef: closeBtnRef,
    onEscape: onClose,
  });

  useEffect(() => {
    if (!open) {
      setCustomError(null);
    }
  }, [open]);

  useEffect(() => {
    if (open && tab === 'custom') {
      requestAnimationFrame(() => urlInputRef.current?.focus());
    }
  }, [open, tab]);

  if (!open || typeof document === 'undefined') return null;

  const existingIds = new Set(sites.map((s) => s.id));
  const atLimit = sites.length >= MAX_CONNECTIVITY_SITES;

  const handleCustomSubmit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = parseCustomConnectivityInput(customName, customUrl);
    if (!parsed.ok) {
      setCustomError(parsed.error);
      return;
    }
    const res = onAddCustom(parsed.site);
    if (!res.added) {
      setCustomError(res.error || '未能添加到列表');
      return;
    }
    setCustomName('');
    setCustomUrl('');
    setCustomError(null);
    onClose();
  };

  return createPortal(
    <div
      className="qc-cmodal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="qc-cmodal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="qc-cmodal-title"
        data-nosnippet
        data-replay-block=""
      >
        {/* 顶部栏 */}
        <div className="qc-cmodal-h">
          <div className="qc-cmodal-title">
            <Plus className="h-4 w-4" aria-hidden="true" />
            <h3 id="qc-cmodal-title">添加 / 导入测试</h3>
            <span className="qc-cmodal-count qc-mono">
              {sites.length} / {MAX_CONNECTIVITY_SITES}
            </span>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="qc-cmodal-close"
            onClick={onClose}
            aria-label="关闭弹窗"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 三标签 */}
        <div className="qc-cmodal-tabs" role="tablist" aria-label="测试列表管理方式">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'packs'}
            className={`qc-cmodal-tab${tab === 'packs' ? ' is-on' : ''}`}
            onClick={() => setTab('packs')}
          >
            导入列表
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'custom'}
            className={`qc-cmodal-tab${tab === 'custom' ? ' is-on' : ''}`}
            onClick={() => setTab('custom')}
          >
            添加自定义
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'manage'}
            className={`qc-cmodal-tab${tab === 'manage' ? ' is-on' : ''}`}
            onClick={() => setTab('manage')}
          >
            当前列表 ({sites.length})
          </button>
        </div>

        {/* 内容区 */}
        <div className="qc-cmodal-body">
          {tab === 'packs' ? (
            <div className="qc-cpack-grid">
              {CONNECTIVITY_PACKS.map((pack) => {
                const alreadyCount = pack.sites.filter((s) => existingIds.has(s.id)).length;
                const allAdded = alreadyCount === pack.sites.length;
                const remaining = pack.sites.length - alreadyCount;
                return (
                  <div key={pack.id} className="qc-cpack">
                    <div className="qc-cpack-main">
                      <div className="qc-cpack-top">
                        <span className="qc-cpack-badge qc-mono">{pack.badge}</span>
                        <b>{pack.name}</b>
                      </div>
                      <div className="qc-cpack-icons">
                        <span className="qc-cpack-stack" aria-hidden="true">
                          {pack.sites.slice(0, 5).map((s) => (
                            <span key={s.id} className="qc-cpack-dot">
                              <SiteBrandIcon iconKey={s.iconKey} name={s.name} host={s.host} size={16} />
                            </span>
                          ))}
                        </span>
                        <span className="qc-cpack-num">
                          {pack.sites.length} 个网站
                          {alreadyCount > 0 && !allAdded ? ` · 已有 ${alreadyCount}` : ''}
                        </span>
                      </div>
                      <p className="qc-cpack-desc">{pack.description}</p>
                    </div>
                    <button
                      type="button"
                      className={`qc-cpack-btn${allAdded ? ' is-done' : ''}`}
                      disabled={allAdded || atLimit}
                      onClick={() => onImportPack(pack)}
                      title={
                        allAdded
                          ? '该组网站已全部在列表中'
                          : atLimit
                            ? `最多保留 ${MAX_CONNECTIVITY_SITES} 个站点`
                            : `一键导入未添加的 ${remaining} 个网站`
                      }
                      aria-label={allAdded ? `${pack.name}已全部添加` : `导入${pack.name}`}
                    >
                      {allAdded ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                );
              })}
            </div>
          ) : tab === 'custom' ? (
            <form className="qc-ccustom" onSubmit={handleCustomSubmit}>
              <p className="qc-ccustom-hint">
                输入任意公网域名或完整 URL，立即在本机浏览器直连测试连通耗时。测试列表只保存在当前浏览器，不会上传到服务器。
              </p>
              <label className="qc-cfield">
                <span>网站域名或 URL *</span>
                <input
                  ref={urlInputRef}
                  type="text"
                  value={customUrl}
                  onChange={(e) => {
                    setCustomUrl(e.target.value);
                    if (customError) setCustomError(null);
                  }}
                  placeholder="例如：github.com 或 https://example.com/favicon.ico"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label className="qc-cfield">
                <span>显示名称（可选）</span>
                <input
                  type="text"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder="留空则自动使用域名"
                  maxLength={28}
                  autoComplete="off"
                />
              </label>
              {customError ? (
                <p className="qc-cfield-err" role="alert">
                  {customError}
                </p>
              ) : null}
              <div className="qc-ccustom-acts">
                <button
                  type="submit"
                  className="qc-btn is-primary"
                  disabled={atLimit}
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{atLimit ? `已达上限（${MAX_CONNECTIVITY_SITES}）` : '添加并立即测试'}</span>
                </button>
              </div>
              <p className="qc-ccustom-note">
                说明：自定义站点采用浏览器 no-cors 请求测时；若对方托管于 Cloudflare，也可填写
                <code className="qc-mono"> https://域名/cdn-cgi/trace </code>
                以同步查看出口地区。
              </p>
            </form>
          ) : (
            <div className="qc-cmanage">
              <div className="qc-cmanage-bar">
                <span>拖动外的增删都会即时保存在本机浏览器</span>
                <div className="qc-cmanage-acts">
                  <button
                    type="button"
                    className="qc-mini"
                    onClick={onClearHistory}
                    title="清空每个站点底部的波动点阵历史"
                  >
                    清空波形
                  </button>
                  <button
                    type="button"
                    className="qc-mini"
                    onClick={onResetDefault}
                    title="恢复默认 7 个常用测试网站"
                  >
                    <RotateCcw className="h-3 w-3" />
                    恢复默认
                  </button>
                </div>
              </div>
              <div className="qc-cmanage-list">
                {sites.map((site) => (
                  <div key={site.id} className="qc-cmanage-row">
                    <SiteBrandIcon iconKey={site.iconKey} name={site.name} host={site.host} size={18} />
                    <div className="qc-cmanage-meta">
                      <b>{site.name}</b>
                      <span className="qc-mono">{site.host}</span>
                    </div>
                    <span className="qc-cmanage-tag qc-mono">
                      {site.method === 'cf-trace'
                        ? 'trace'
                        : site.method === 'cors'
                          ? 'cors'
                          : 'direct'}
                    </span>
                    <button
                      type="button"
                      className="qc-cmanage-del"
                      disabled={sites.length <= 1}
                      onClick={() => onRemoveSite(site.id)}
                      aria-label={`移除 ${site.name}`}
                      title={sites.length <= 1 ? '至少保留 1 个测试站点' : `移除 ${site.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
