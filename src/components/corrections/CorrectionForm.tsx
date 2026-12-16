'use client';

import { CheckCircle2, Loader2, Send } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useUi } from '@/components/layout/ToastProvider';
import { extractIpFromUserInput } from '@/components/ui/theme-tokens';
import { trackEvent } from '@/lib/analytics/client';
import type { FeedbackResponse } from '@/types/ipqc';

interface CorrectionFormProps {
  initialIp?: string | null;
}

const TYPE_OPTIONS = [
  { value: '', label: '未指定 / 仅地区或黑名单纠错' },
  { value: 'residential', label: '实际应为：住宅家宽（ISP）' },
  { value: 'isp_unverified', label: '实际应为：运营商网络 · 未确认家宽' },
  { value: 'mobile', label: '实际应为：移动蜂窝网络' },
  { value: 'business', label: '实际应为：商业专线 / 企业宽带' },
  { value: 'backbone_transit', label: '实际应为：骨干网（骨干转接网络）' },
  { value: 'education', label: '实际应为：教育 / 科研 / 政府机构' },
  { value: 'datacenter', label: '实际应为：数据中心 / 云服务器 / VPS' },
  { value: 'vpn_proxy', label: '实际应为：商业 VPN / 共享代理' },
];

export function CorrectionForm({ initialIp = '' }: CorrectionFormProps) {
  const { showToast } = useUi();
  const [ipInput, setIpInput] = useState(initialIp ?? '');
  const [suggestedType, setSuggestedType] = useState('');
  const [suggestedCountry, setSuggestedCountry] = useState('');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ id: string; ip: string; message: string } | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const extracted = extractIpFromUserInput(ipInput);
    if (!extracted) {
      setErrorMsg('请输入合法的公网 IPv4 或 IPv6 地址（支持直接粘贴 ip:端口 或链接）');
      return;
    }

    const trimmedNote = note.trim();
    const trimmedCountry = suggestedCountry.trim();
    if (!trimmedNote && !suggestedType && !trimmedCountry) {
      setErrorMsg('请至少填写一项期望类型、期望地区或简短说明（最多 200 字）。');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ip: extracted.ip,
          kind: 'correction',
          platform: 'general',
          suggestedType: suggestedType || undefined,
          suggestedCountry: trimmedCountry || undefined,
          note: trimmedNote || undefined,
        }),
      });
      const data = (await res.json().catch(() => null)) as FeedbackResponse | null;
      if (res.ok && data?.ok) {
        trackEvent('correction_submit', {
          expected_type: suggestedType || 'unspecified',
        });
        setReceipt({
          id: data.id || '已入库',
          ip: extracted.ip,
          message: data.message,
        });
        setIpInput(extracted.ip);
        showToast('纠错线索已提交，核实后将公开记入本页');
      } else {
        setErrorMsg(data?.message || '提交未能完成，请检查输入后再试。');
      }
    } catch {
      setErrorMsg('网络连接异常，暂时无法提交，请稍后再试。');
    } finally {
      setSubmitting(false);
    }
  };

  if (receipt) {
    return (
      <div
        data-replay-block=""
        className="rounded-xl border p-4 text-[13px]"
        style={{
          borderColor: 'color-mix(in srgb, var(--tone-ok) 35%, transparent)',
          background: 'var(--tone-ok-bg)',
        }}
      >
        <div className="flex items-start gap-2.5">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--tone-ok)' }} />
          <div className="min-w-0 flex-1">
            <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
              已收到关于 <code className="font-mono-qc">{receipt.ip}</code> 的纠错反馈
            </div>
            <p className="m-0 mt-1 text-[12.5px]" style={{ color: 'var(--ink-secondary)' }}>
              {receipt.message}
            </p>
            <div className="mt-2.5 flex flex-wrap items-center gap-3">
              <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                回执编号：{receipt.id.slice(0, 8)}
              </span>
              <button
                type="button"
                onClick={() => {
                  setReceipt(null);
                  setNote('');
                  setSuggestedType('');
                  setSuggestedCountry('');
                }}
                className="cursor-pointer text-[12px] font-semibold underline underline-offset-3"
                style={{ color: 'var(--ink-primary)' }}
              >
                继续提交另一条纠错
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3" data-replay-block="">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label
            htmlFor="corr-ip"
            className="mb-1 block text-[12px] font-semibold"
            style={{ color: 'var(--ink-primary)' }}
          >
            误判的公网 IP <span style={{ color: 'var(--tone-bad)' }}>*</span>
          </label>
          <input
            id="corr-ip"
            type="text"
            value={ipInput}
            onChange={(e) => {
              setIpInput(e.target.value);
              if (errorMsg) setErrorMsg(null);
            }}
            placeholder="例如 73.158.20.5 或 2606::1"
            autoComplete="off"
            spellCheck={false}
            className="font-mono-qc h-9 w-full rounded-lg border px-3 text-[13px] outline-none transition-colors focus:border-[var(--border-strong)]"
            style={{
              background: 'var(--bg-paper)',
              borderColor: 'var(--border-default)',
              color: 'var(--ink-primary)',
            }}
          />
        </div>

        <div>
          <label
            htmlFor="corr-type"
            className="mb-1 block text-[12px] font-semibold"
            style={{ color: 'var(--ink-primary)' }}
          >
            你认为实际网络类型（可选）
          </label>
          <select
            id="corr-type"
            value={suggestedType}
            onChange={(e) => setSuggestedType(e.target.value)}
            className="h-9 w-full rounded-lg border px-2.5 text-[12.5px] outline-none transition-colors focus:border-[var(--border-strong)]"
            style={{
              background: 'var(--bg-paper)',
              borderColor: 'var(--border-default)',
              color: 'var(--ink-primary)',
            }}
          >
            {TYPE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label
            htmlFor="corr-country"
            className="mb-1 block text-[12px] font-semibold"
            style={{ color: 'var(--ink-primary)' }}
          >
            实际归属国家 / 城市（可选）
          </label>
          <input
            id="corr-country"
            type="text"
            maxLength={40}
            value={suggestedCountry}
            onChange={(e) => setSuggestedCountry(e.target.value)}
            placeholder="例如：日本 · 东京 或 US"
            className="h-9 w-full rounded-lg border px-3 text-[12.5px] outline-none transition-colors focus:border-[var(--border-strong)]"
            style={{
              background: 'var(--bg-paper)',
              borderColor: 'var(--border-default)',
              color: 'var(--ink-primary)',
            }}
          />
        </div>

        <div className="flex items-end">
          <p className="m-0 text-[11.5px] leading-[1.5]" style={{ color: 'var(--ink-muted)' }}>
            提交无需登录，按来源限流防刷。如能附带公开佐证（如运营商名称、RIR 登记记录）核实更快。
          </p>
        </div>
      </div>

      <div>
        <div className="mb-1 flex items-center justify-between text-[12px]">
          <label
            htmlFor="corr-note"
            className="font-semibold"
            style={{ color: 'var(--ink-primary)' }}
          >
            误判说明或公开佐证
          </label>
          <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {note.length} / 200
          </span>
        </div>
        <textarea
          id="corr-note"
          rows={3}
          maxLength={200}
          value={note}
          onChange={(e) => {
            setNote(e.target.value);
            if (errorMsg) setErrorMsg(null);
          }}
          placeholder="例如：该段为某运营商新分配的家庭光纤宽带，但当前被判为数据中心机房。"
          className="w-full resize-none rounded-lg border px-3 py-2 text-[12.5px] leading-[1.55] outline-none transition-colors focus:border-[var(--border-strong)]"
          style={{
            background: 'var(--bg-paper)',
            borderColor: 'var(--border-default)',
            color: 'var(--ink-primary)',
          }}
        />
      </div>

      {errorMsg ? (
        <p className="m-0 text-[12px] font-medium" style={{ color: 'var(--tone-bad)' }} role="alert">
          {errorMsg}
        </p>
      ) : null}

      <div className="flex items-center justify-end">
        <button
          type="submit"
          disabled={submitting}
          className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-4 text-[13px] font-semibold transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
          style={{ background: 'var(--bg-inverse)', color: 'var(--ink-inverse)' }}
        >
          {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
          <span>{submitting ? '提交中…' : '提交误判纠错'}</span>
        </button>
      </div>
    </form>
  );
}
