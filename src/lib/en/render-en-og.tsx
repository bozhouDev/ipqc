import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import type { ReactElement, ReactNode } from 'react';
import { AI_RISK_TIERS, type AiRiskColorToken } from '@/lib/scoring/ai-risk-rules';
import { HomePreview, ScoreOrb } from '@/lib/og/score-preview';

export const EN_OG_SIZE = {
  width: 1200,
  height: 630,
} as const;

export const EN_OG_CONTENT_TYPE = 'image/png';

interface OgFonts {
  medium: ArrayBuffer;
  bold: ArrayBuffer;
}

let cachedFontsPromise: Promise<OgFonts> | null = null;

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return copy.buffer;
}

function loadOgFonts(): Promise<OgFonts> {
  if (!cachedFontsPromise) {
    const fontsDir = join(process.cwd(), 'src', 'lib', 'og', 'fonts');
    cachedFontsPromise = Promise.all([
      readFile(join(fontsDir, 'noto-sans-sc-500.ttf')),
      readFile(join(fontsDir, 'noto-sans-sc-700.ttf')),
    ]).then(([mediumBuf, boldBuf]) => ({
      medium: toArrayBuffer(mediumBuf),
      bold: toArrayBuffer(boldBuf),
    }));
  }
  return cachedFontsPromise;
}

const AI_TIER_COLORS: Record<AiRiskColorToken, { bar: string; label: string }> = {
  ok: { bar: '#10B981', label: 'Minimal' },
  info: { bar: '#38BDF8', label: 'Low' },
  warn: { bar: '#FBBF24', label: 'Elev.' },
  danger: { bar: '#FB923C', label: 'High' },
  critical: { bar: '#EF4444', label: 'Crit.' },
};

interface OgPill {
  dotColor: string;
  label: string;
}

interface OgLeftConfig {
  pathLabel: string;
  badgeText: string;
  badgeBg: string;
  badgeColor: string;
  badgeBorder: string;
  badgeDot?: string;
  title: string;
  subtitle: string;
  pills: readonly OgPill[];
  footnote: string;
}

function IpqcLogoMark() {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 40,
        height: 40,
        borderRadius: 10,
        backgroundColor: '#1A1916',
        border: '1px solid rgba(15, 23, 42, 0.14)',
      }}
    >
      <svg viewBox="0 0 64 64" width="28" height="28" fill="none">
        <circle cx="28" cy="28" r="14" stroke="#F5F2EB" strokeWidth="6.5" />
        <line
          x1="18.5"
          y1="18.5"
          x2="49"
          y2="49"
          stroke="#D9483B"
          strokeWidth="7"
          strokeLinecap="round"
        />
      </svg>
    </div>
  );
}

function EnOgShell({
  left,
  right,
  accentGlow,
}: {
  left: OgLeftConfig;
  right: ReactNode;
  accentGlow: string;
}) {
  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '44px 56px',
        backgroundColor: '#F6F7F9',
        backgroundImage: `radial-gradient(circle at 88% 14%, ${accentGlow}, transparent 52%), radial-gradient(circle at 10% 88%, rgba(16, 185, 129, 0.08), transparent 46%)`,
        fontFamily: '"Noto Sans SC"',
        color: '#0B0C0E',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          width: 556,
          paddingRight: 20,
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <IpqcLogoMark />
          <div
            style={{
              display: 'flex',
              fontSize: 21,
              fontWeight: 700,
              color: '#0B0C0E',
              letterSpacing: '-0.02em',
            }}
          >
            {left.pathLabel}
          </div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '5px 12px',
              borderRadius: 999,
              backgroundColor: left.badgeBg,
              color: left.badgeColor,
              border: `1px solid ${left.badgeBorder}`,
              fontSize: 13,
              fontWeight: 700,
            }}
          >
            {left.badgeDot ? (
              <div
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: 999,
                  backgroundColor: left.badgeDot,
                }}
              />
            ) : null}
            <span>{left.badgeText}</span>
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            fontSize: 48,
            fontWeight: 700,
            lineHeight: 1.14,
            letterSpacing: '-0.03em',
            color: '#0B0C0E',
            marginTop: 22,
          }}
        >
          {left.title}
        </div>

        <div
          style={{
            display: 'flex',
            fontSize: 19,
            fontWeight: 500,
            lineHeight: 1.48,
            color: '#4B5361',
            marginTop: 14,
          }}
        >
          {left.subtitle}
        </div>

        <div
          style={{
            display: 'flex',
            flexDirection: 'row',
            flexWrap: 'wrap',
            gap: 10,
            marginTop: 24,
          }}
        >
          {left.pills.map((pill) => (
            <div
              key={pill.label}
              style={{
                display: 'flex',
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                padding: '8px 15px',
                borderRadius: 999,
                backgroundColor: '#FFFFFF',
                border: '1px solid #E2E6EC',
                fontSize: 14,
                fontWeight: 700,
                color: '#1F2937',
                boxShadow: '0 2px 6px rgba(15, 23, 42, 0.04)',
              }}
            >
              <div
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 999,
                  backgroundColor: pill.dotColor,
                }}
              />
              <span>{pill.label}</span>
            </div>
          ))}
        </div>

        <div
          style={{
            display: 'flex',
            fontSize: 14.5,
            fontWeight: 500,
            color: '#6B7280',
            marginTop: 22,
          }}
        >
          {left.footnote}
        </div>
      </div>

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          width: 492,
          backgroundColor: '#FFFFFF',
          borderRadius: 22,
          border: '1px solid #E2E6EC',
          padding: 26,
          boxShadow: '0 22px 54px -18px rgba(15, 23, 42, 0.14)',
        }}
      >
        {right}
      </div>
    </div>
  );
}

async function createEnOgPng(element: ReactElement): Promise<ImageResponse> {
  const fonts = await loadOgFonts();
  return new ImageResponse(element, {
    ...EN_OG_SIZE,
    fonts: [
      {
        name: 'Noto Sans SC',
        data: fonts.medium,
        weight: 500,
        style: 'normal',
      },
      {
        name: 'Noto Sans SC',
        data: fonts.bold,
        weight: 700,
        style: 'normal',
      },
    ],
  });
}

export async function renderEnHomeOgImage(): Promise<ImageResponse> {
  return createEnOgPng(<HomePreview locale="en" />);
}

export async function renderEnClaudeOgImage(): Promise<ImageResponse> {
  const sampleScore = 91;

  const domainRows = [
    { host: 'claude.ai', region: 'US · SJC', status: 'Supported · 118ms', ok: true },
    { host: 'api.anthropic.com', region: 'US', status: 'HTTP 401 Auth Layer', ok: true },
    { host: 'platform.claude.com', region: 'US · SJC', status: 'Supported · 124ms', ok: true },
    { host: 'console.anthropic.com', region: 'US · SJC', status: 'Parity OK · 129ms', ok: true },
  ] as const;

  return createEnOgPng(
    <EnOgShell
      accentGlow="rgba(16, 185, 129, 0.14)"
      left={{
        pathLabel: 'ipqc.cc/en/claude',
        badgeText: 'AI Check · 9-Factor Audit',
        badgeBg: '#ECFDF5',
        badgeColor: '#047857',
        badgeBorder: '#A7F3D0',
        title: 'Claude IP Check',
        subtitle: 'Compare browser and Claude Code IP addresses',
        pills: [
          { dotColor: '#10B981', label: '4-Host Live Probe' },
          { dotColor: '#14B8A6', label: '401 / 403 Endpoint Check' },
          { dotColor: '#0EA5E9', label: `${AI_RISK_TIERS.length}-Tier Risk Scale` },
          { dotColor: '#64748B', label: 'Browser vs. CLI Parity' },
        ],
        footnote: 'Evaluates network & browser signals only · Account & billing separate',
      }}
      right={
        <div style={{ display: 'flex', flexDirection: 'column', width: '100%' }}>
          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 16 }}>
              <ScoreOrb score={sampleScore} />
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <div style={{ display: 'flex', fontSize: 13, fontWeight: 500, color: '#6B7280' }}>
                  Claude Environment Score
                </div>
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                    marginTop: 8,
                    padding: '5px 12px',
                    borderRadius: 999,
                    backgroundColor: '#ECFDF5',
                    color: '#047857',
                    fontSize: 13,
                    fontWeight: 700,
                  }}
                >
                  <div
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: 999,
                      backgroundColor: '#10B981',
                    }}
                  />
                  <span>Natural Environment · Minimal Risk</span>
                </div>
              </div>
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              marginTop: 14,
              padding: 12,
              borderRadius: 12,
              backgroundColor: '#F9FAFB',
              border: '1px solid #EAEDF1',
            }}
          >
            <div
              style={{
                display: 'flex',
                flexDirection: 'row',
                justifyContent: 'space-between',
                fontSize: 12,
              }}
            >
              <span style={{ color: '#4B5563', fontWeight: 700 }}>
                {AI_RISK_TIERS.length}-Tier Risk Scale
              </span>
              <span style={{ color: '#047857', fontWeight: 700 }}>
                86–100 · Minimal Risk
              </span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'row', gap: 4, marginTop: 8 }}>
              {AI_RISK_TIERS.map((tier) => {
                const token = AI_TIER_COLORS[tier.colorToken];
                return (
                  <div
                    key={tier.tier}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      flex: 1,
                    }}
                  >
                    <div
                      style={{
                        width: '100%',
                        height: 6,
                        borderRadius: 999,
                        backgroundColor: token.bar,
                      }}
                    />
                    <div
                      style={{
                        display: 'flex',
                        fontSize: 11,
                        fontWeight: tier.tier === 'minimal' ? 700 : 500,
                        color: tier.tier === 'minimal' ? '#047857' : '#6B7280',
                        marginTop: 4,
                      }}
                    >
                      {token.label}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', marginTop: 14 }}>
            <div
              style={{
                display: 'flex',
                flexDirection: 'row',
                justifyContent: 'space-between',
                fontSize: 12,
                fontWeight: 500,
                color: '#6B7280',
                paddingBottom: 6,
                borderBottom: '1px solid #EAEDF1',
              }}
            >
              <span style={{ width: 178 }}>4-Host Probe</span>
              <span style={{ width: 82 }}>Exit</span>
              <span style={{ flex: 1, textAlign: 'right' }}>Probe Status</span>
            </div>
            {domainRows.map((row) => (
              <div
                key={row.host}
                style={{
                  display: 'flex',
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  paddingTop: 8,
                  paddingBottom: 8,
                  borderBottom: '1px solid #F1F3F6',
                  fontSize: 12.5,
                }}
              >
                <span style={{ width: 178, fontWeight: 700, color: '#0B0C0E' }}>{row.host}</span>
                <span style={{ width: 82, fontWeight: 500, color: '#4B5563' }}>{row.region}</span>
                <span
                  style={{
                    flex: 1,
                    textAlign: 'right',
                    fontWeight: 700,
                    color: row.ok ? '#047857' : '#B45309',
                  }}
                >
                  {row.status}
                </span>
              </div>
            ))}
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginTop: 12,
              padding: '9px 12px',
              borderRadius: 10,
              backgroundColor: '#ECFDF5',
              border: '1px solid #A7F3D0',
              fontSize: 12.5,
              fontWeight: 700,
              color: '#047857',
            }}
          >
            <span>Browser vs. Claude Code CLI</span>
            <span>198.51.100.** == Egress Match</span>
          </div>
        </div>
      }
    />,
  );
}
