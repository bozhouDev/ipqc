'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Smartphone,
} from 'lucide-react';
import { trackEvent } from '@/lib/analytics/client';
import { countryCodeToEnName, formatIpTypeEn } from '@/lib/en/formatters';
import { resolveFastPublicIpv4 } from '@/lib/probes/egress';
import { parseCloudflareTrace } from '@/lib/probes/utils';
import {
  countryCodeToFlag,
  formatDisplayIp,
  isPrivateOrLoopbackIp,
} from '@/components/ui/theme-tokens';

export interface EnMobileSyncViewProps {
  token: string;
}

type SyncState = 'invalid-token' | 'probing' | 'synced' | 'error';

interface MobileSyncSnapshot {
  mobileIp: string | null;
  mobileCountryCode: string | null;
  mobileIpTypeRaw: string | null;
  claudeIp: string | null;
  claudeCountry: string | null;
  claudeColo: string | null;
  syncedAt: string | null;
}

const VALID_TOKEN_RE = /^[a-z0-9_-]{6,32}$/i;

function translateHttpSyncError(status: number): string {
  if (status === 404 || status === 410) {
    return 'This sync session has expired or could not be found. Refresh the QR code on desktop and scan again.';
  }
  if (status === 400) {
    return 'Invalid sync request or malformed session token.';
  }
  if (status === 429) {
    return 'Too many sync attempts. Wait a few seconds and tap Retry Sync.';
  }
  return `Sync request failed (HTTP ${status}). Check your connection and tap Retry Sync.`;
}

export function EnMobileSyncView({ token }: EnMobileSyncViewProps) {
  const normalizedToken = token.trim();
  const isTokenValid = VALID_TOKEN_RE.test(normalizedToken);

  const [state, setState] = useState<SyncState>(isTokenValid ? 'probing' : 'invalid-token');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [maskIp, setMaskIp] = useState(false);
  const [snapshot, setSnapshot] = useState<MobileSyncSnapshot | null>(null);
  const runIdRef = useRef(0);
  const viewTrackedRef = useRef(false);

  useEffect(() => {
    if (viewTrackedRef.current) return;
    viewTrackedRef.current = true;
    trackEvent('mobile_sync_view', {
      page: 'en_claude',
      lang: 'en',
    });
  }, []);

  const runMobileSync = useCallback(async () => {
    if (!isTokenValid) {
      setState('invalid-token');
      return;
    }

    const runId = ++runIdRef.current;
    setState('probing');
    setErrorMessage(null);

    const whoamiCtrl = new AbortController();
    const whoamiTimer = window.setTimeout(() => whoamiCtrl.abort(), 4500);
    const traceCtrl = new AbortController();
    const traceTimer = window.setTimeout(() => traceCtrl.abort(), 3500);

    try {
      const whoamiPromise = (async (): Promise<{ ip: string | null; cc: string | null }> => {
        try {
          const res = await fetch('/api/whoami', {
            cache: 'no-store',
            signal: whoamiCtrl.signal,
          });
          if (res.ok) {
            const data = (await res.json()) as {
              ip?: string | null;
              countryCode?: string | null;
            };
            const ip = data.ip?.trim() || null;
            if (ip && !isPrivateOrLoopbackIp(ip)) {
              return { ip, cc: data.countryCode?.trim().toUpperCase() || null };
            }
          }
        } catch {
          // Fall through to fast IPv4 fallback
        }

        const fast = await resolveFastPublicIpv4({
          signal: whoamiCtrl.signal,
          timeoutMs: 3200,
        });
        return { ip: fast?.ip ?? null, cc: null };
      })();

      const tracePromise = (async (): Promise<{
        ip: string | null;
        loc: string | null;
        colo: string | null;
      }> => {
        try {
          const res = await fetch('https://claude.ai/cdn-cgi/trace', {
            cache: 'no-store',
            signal: traceCtrl.signal,
          });
          if (!res.ok) return { ip: null, loc: null, colo: null };
          const text = await res.text();
          const parsed = parseCloudflareTrace(text);
          return {
            ip: parsed.ip?.trim() || null,
            loc: parsed.loc?.trim().toUpperCase() || null,
            colo: parsed.colo?.trim().toUpperCase() || null,
          };
        } catch {
          return { ip: null, loc: null, colo: null };
        }
      })();

      const [whoami, trace] = await Promise.all([whoamiPromise, tracePromise]);
      if (runId !== runIdRef.current) return;

      const effectiveMobileIp = whoami.ip || trace.ip || null;
      const syncRes = await fetch(`/api/cli-session/${encodeURIComponent(normalizedToken)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'mobile',
          mobileIp: effectiveMobileIp,
          claudeIp: trace.ip,
          claudeCountry: trace.loc,
          claudeColo: trace.colo,
        }),
      });

      if (runId !== runIdRef.current) return;

      if (!syncRes.ok) {
        setState('error');
        setErrorMessage(translateHttpSyncError(syncRes.status));
        return;
      }

      // Safely read non-CJK structured fields from sync response if returned
      let serverMobileType: string | null = null;
      let serverMobileCc: string | null = whoami.cc || trace.loc || null;
      let serverSyncedAt: string | null = new Date().toISOString();

      try {
        const body = (await syncRes.json()) as {
          mobileSync?: {
            mobileIpType?: string | null;
            mobileCountryCode?: string | null;
            syncedAt?: string | null;
          } | null;
        };
        if (body.mobileSync) {
          serverMobileType = body.mobileSync.mobileIpType ?? null;
          serverMobileCc = body.mobileSync.mobileCountryCode || serverMobileCc;
          serverSyncedAt = body.mobileSync.syncedAt || serverSyncedAt;
        }
      } catch {
        // Empty or minimal JSON response is still valid on HTTP 200
      }

      setSnapshot({
        mobileIp: effectiveMobileIp,
        mobileCountryCode: serverMobileCc,
        mobileIpTypeRaw: serverMobileType,
        claudeIp: trace.ip,
        claudeCountry: trace.loc,
        claudeColo: trace.colo,
        syncedAt: serverSyncedAt,
      });
      setState('synced');
    } catch {
      if (runId !== runIdRef.current) return;
      setState('error');
      setErrorMessage('Network interruption while syncing mobile exit. Check your connection and tap Retry Sync.');
    } finally {
      window.clearTimeout(whoamiTimer);
      window.clearTimeout(traceTimer);
    }
  }, [isTokenValid, normalizedToken]);

  useEffect(() => {
    void runMobileSync();
  }, [runMobileSync]);

  const effectiveCountry = (snapshot?.claudeCountry || snapshot?.mobileCountryCode || '').toUpperCase();
  const networkTypeLabel = snapshot?.mobileIpTypeRaw
    ? formatIpTypeEn('unknown', snapshot.mobileIpTypeRaw)
    : 'Unclassified';

  return (
    <main className="mx-auto max-w-xl px-4 py-8 sm:py-12" data-nosnippet="" data-replay-block="">
      <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-card)] p-5 shadow-xs sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]">
              <Smartphone className="h-4.5 w-4.5 text-[var(--ink-primary)]" />
            </div>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                IPQC &middot; Path 3 Sync
              </p>
              <h1 className="text-base font-semibold text-[var(--ink-primary)]">
                Mobile Claude Exit Check
              </h1>
            </div>
          </div>

          {state === 'synced' && (
            <button
              type="button"
              onClick={() => setMaskIp((m) => !m)}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-1 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            >
              {maskIp ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              {maskIp ? 'Unmask IP' : 'Mask IP'}
            </button>
          )}
        </div>

        {/* Invalid / Missing Token State (never echoes raw invalid token) */}
        {state === 'invalid-token' && (
          <div className="mt-5 space-y-4">
            <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-950">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <div className="space-y-1">
                <p className="font-semibold">Invalid or Missing Sync Link</p>
                <p className="leading-relaxed">
                  The QR session parameter is missing or malformed. Open the 3-Path Sync tab on your desktop{' '}
                  <code className="font-mono">/en/claude</code> page and scan a fresh QR code, or run a standalone check directly on this phone.
                </p>
              </div>
            </div>
            <Link
              href="/en/claude"
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--ink-primary)] px-4 py-2.5 text-sm font-medium text-white hover:opacity-90"
            >
              Run Full Claude Check on This Phone
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        )}

        {/* Probing State */}
        {state === 'probing' && (
          <div className="mt-6 flex flex-col items-center justify-center py-8 text-center">
            <Loader2 className="h-7 w-7 animate-spin text-sky-700" />
            <p className="mt-3 text-sm font-medium text-[var(--ink-primary)]">
              Measuring mobile IP and Claude edge...
            </p>
            <p className="mt-1 text-xs text-[var(--ink-muted)]">
              Checking public exit and <code className="font-mono">claude.ai/cdn-cgi/trace</code>
            </p>
          </div>
        )}

        {/* Error State */}
        {state === 'error' && (
          <div className="mt-5 space-y-4">
            <div className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-950">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-700" />
              <div className="space-y-1">
                <p className="font-semibold">Unable to Sync Mobile Exit</p>
                <p className="leading-relaxed">
                  {errorMessage || 'Could not sync this mobile snapshot to your desktop session.'}
                </p>
              </div>
            </div>

            <div className="flex flex-col gap-2.5 sm:flex-row">
              <button
                type="button"
                onClick={() => void runMobileSync()}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-4 py-2.5 text-sm font-medium text-[var(--ink-primary)] hover:border-slate-400"
              >
                <RefreshCw className="h-4 w-4" />
                Retry Sync
              </button>
              <Link
                href="/en/claude"
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--ink-primary)] px-4 py-2.5 text-sm font-medium text-white hover:opacity-90"
              >
                Run Full Claude Check on This Phone
                <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </div>
        )}

        {/* Synced Result State */}
        {state === 'synced' && snapshot && (
          <div className="mt-5 space-y-4">
            <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-950">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
              <div>
                <p className="font-semibold">Synced to Desktop Workbench</p>
                <p className="mt-0.5 leading-relaxed">
                  Your desktop browser will show this mobile snapshot automatically within ~2 seconds.
                </p>
              </div>
            </div>

            <dl className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-4 text-xs sm:grid-cols-2">
              <div>
                <dt className="text-[11px] text-[var(--ink-muted)]">Mobile Public IP</dt>
                <dd className="mt-0.5 font-mono text-sm font-semibold text-[var(--ink-primary)]">
                  {formatDisplayIp(snapshot.mobileIp, maskIp)}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-[var(--ink-muted)]">Mobile Claude Edge IP</dt>
                <dd className="mt-0.5 font-mono text-sm font-semibold text-[var(--ink-primary)]">
                  {snapshot.claudeIp
                    ? formatDisplayIp(snapshot.claudeIp, maskIp)
                    : 'Edge trace unreachable'}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-[var(--ink-muted)]">Country &amp; Edge Colo</dt>
                <dd className="mt-0.5 font-medium text-[var(--ink-primary)]">
                  {effectiveCountry
                    ? `${countryCodeToFlag(effectiveCountry)} ${countryCodeToEnName(effectiveCountry)} (${effectiveCountry})`
                    : 'Unknown'}
                  {snapshot.claudeColo ? ` · ${snapshot.claudeColo}` : ''}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-[var(--ink-muted)]">Network Classification</dt>
                <dd className="mt-0.5 font-medium text-[var(--ink-primary)]">{networkTypeLabel}</dd>
              </div>
            </dl>

            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-card)] p-3 text-[11px] leading-relaxed text-[var(--ink-muted)]">
              <strong>System tunnel boundary:</strong> Mobile Safari or Chrome probes reflect your phone&apos;s Wi-Fi, cellular, or system VPN exit. If you use per-app routing or switch between Wi-Fi and LTE/5G, native apps can route through a different IP than this browser check.
            </div>

            <div className="flex flex-col gap-2.5 sm:flex-row">
              <button
                type="button"
                onClick={() => void runMobileSync()}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-4 py-2.5 text-sm font-medium text-[var(--ink-primary)] hover:border-slate-400"
              >
                <RefreshCw className="h-4 w-4" />
                Retry Sync
              </button>
              <Link
                href="/en/claude"
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-[var(--ink-primary)] px-4 py-2.5 text-sm font-medium text-white hover:opacity-90"
              >
                Run Full Claude Check on This Phone
                <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
