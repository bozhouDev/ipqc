import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import type { ReactElement, ReactNode } from 'react';
import {
  AI_RISK_TIERS,
  type AiRiskColorToken,
} from '@/lib/scoring/ai-risk-rules';
import { CLEAN_BACKBONE_SCORE, SCORING_CONSTANTS } from '@/lib/scoring/rules-metadata';
import { HomePreview, ScoreOrb } from '@/lib/og/score-preview';

export const OG_IMAGE_SIZE = {
  width: 1200,
  height: 630,
} as const;

export const OG_IMAGE_CONTENT_TYPE = 'image/png';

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
  ok: { bar: '#10B981', label: '极低' },
  info: { bar: '#38BDF8', label: '较低' },
  warn: { bar: '#FBBF24', label: '中等' },
  danger: { bar: '#FB923C', label: '较高' },
  critical: { bar: '#EF4444', label: '极高' },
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

function OgShell({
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
      {/* Left Narrative Column */}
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
              fontSize: 22,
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
            fontSize: 50,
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
            fontSize: 20,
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
                padding: '8px 16px',
                borderRadius: 999,
                backgroundColor: '#FFFFFF',
                border: '1px solid #E2E6EC',
                fontSize: 15,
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
            fontSize: 15,
            fontWeight: 500,
            color: '#6B7280',
            marginTop: 22,
          }}
        >
          {left.footnote}
        </div>
      </div>

      {/* Right Preview Card */}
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

async function createOgPng(element: ReactElement): Promise<ImageResponse> {
  const fonts = await loadOgFonts();
  return new ImageResponse(element, {
    ...OG_IMAGE_SIZE,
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

export async function renderHomeOgImage(): Promise<ImageResponse> {
  return createOgPng(<HomePreview locale="zh" />);
}

export async function renderClaudeOgImage(): Promise<ImageResponse> {
  const topTier = AI_RISK_TIERS[0];
  const sampleScore = 91;

  const domainRows = [
    { host: 'claude.ai', region: 'US · SJC', status: '支持地区 · 118ms', ok: true },
    { host: 'api.anthropic.com', region: 'US', status: '401 到达鉴权层', ok: true },
    { host: 'platform.claude.com', region: 'US · SJC', status: '支持地区 · 124ms', ok: true },
    { host: 'console.anthropic.com', region: 'US · SJC', status: '出口一致 · 129ms', ok: true },
  ] as const;

  return createOgPng(
    <OgShell
      accentGlow="rgba(16, 185, 129, 0.14)"
      left={{
        pathLabel: 'ipqc.cc/claude',
        badgeText: 'AI 专检 · 9 维风控',
        badgeBg: '#ECFDF5',
        badgeColor: '#047857',
        badgeBorder: '#A7F3D0',
        title: 'Claude IP 检测',
        subtitle: '9 维综合环境核查 · 网页 vs Claude Code 终端联动',
        pills: [
          { dotColor: '#10B981', label: '4 域名实测' },
          { dotColor: '#14B8A6', label: '401 / 403 探针' },
          { dotColor: '#0EA5E9', label: `${AI_RISK_TIERS.length} 档风控` },
          { dotColor: '#64748B', label: '双端出口对比' },
        ],
        footnote: '仅评估网络与浏览器环境风控信号 · 不代表账号资格',
      }}
      right={
        <div style={{ display: 'flex', flexDirection: 'column', width: '100%' }}>
          {/* Top Score */}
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
                  Claude 综合环境评分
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
                  <span>
                    {topTier.label} · {topTier.banLikelihoodLabel}
                  </span>
                </div>
              </div>
            </div>
            <div
              style={{
                display: 'flex',
                padding: '4px 10px',
                borderRadius: 8,
                backgroundColor: '#F3F4F6',
                color: '#4B5563',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              9 维核查
            </div>
          </div>

          {/* 5-Tier AI Risk Bar */}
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
                {AI_RISK_TIERS.length} 档 AI 风控标尺
              </span>
              <span style={{ color: '#047857', fontWeight: 700 }}>
                {topTier.range} · {topTier.banLikelihoodLabel}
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

          {/* 4-Domain Table */}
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
              <span style={{ width: 178 }}>4 域名实测</span>
              <span style={{ width: 82 }}>出口</span>
              <span style={{ flex: 1, textAlign: 'right' }}>探针状态</span>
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

          {/* CLI Footer */}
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
            <span>网页端 vs Claude Code 终端</span>
            <span>198.51.100.** == 双端一致 ✓</span>
          </div>
        </div>
      }
    />,
  );
}

export async function renderChatGptOgImage(): Promise<ImageResponse> {
  const lowTier = AI_RISK_TIERS[1];
  const sampleScore = 84;

  const checks = [
    { label: '机房 ASN & 同 /24 污染密度', value: '未见高频共享代理 / 邻段干净', tone: '#047857' },
    { label: '浏览器自动化与自洽特征', value: '无 headless / 时钟矛盾', tone: '#047857' },
    { label: '网页 vs Codex CLI 终端出口', value: '支持 2 分钟只读命令行核对', tone: '#0369A1' },
  ] as const;

  return createOgPng(
    <OgShell
      accentGlow="rgba(14, 165, 233, 0.14)"
      left={{
        pathLabel: 'ipqc.cc/chatgpt',
        badgeText: 'OpenAI & Codex 排查',
        badgeBg: '#F0F9FF',
        badgeColor: '#0369A1',
        badgeBorder: '#BAE6FD',
        title: 'ChatGPT IP 检测',
        subtitle: '网页与 API / Codex 分流 · Turnstile 诱因排查',
        pills: [
          { dotColor: '#0EA5E9', label: 'Cloudflare 边缘' },
          { dotColor: '#10B981', label: 'Azure API / Codex' },
          { dotColor: '#F59E0B', label: 'Turnstile 诱因' },
          { dotColor: '#14B8A6', label: 'cookie_requirements' },
        ],
        footnote: '区分地区限制与机房风控 · 客观可复现网络指标',
      }}
      right={
        <div style={{ display: 'flex', flexDirection: 'column', width: '100%' }}>
          {/* Top Score */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 16 }}>
              <ScoreOrb score={sampleScore} sky />
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <div style={{ display: 'flex', fontSize: 13, fontWeight: 500, color: '#6B7280' }}>
                  ChatGPT 环境评分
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
                    backgroundColor: '#F0F9FF',
                    color: '#0369A1',
                    fontSize: 13,
                    fontWeight: 700,
                  }}
                >
                  <div
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: 999,
                      backgroundColor: '#0EA5E9',
                    }}
                  />
                  <span>
                    {lowTier.label} · {lowTier.banLikelihoodLabel}
                  </span>
                </div>
              </div>
            </div>
            <div
              style={{
                display: 'flex',
                padding: '4px 10px',
                borderRadius: 8,
                backgroundColor: '#F3F4F6',
                color: '#4B5563',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              9 维核查
            </div>
          </div>

          {/* Split-route cards */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              gap: 12,
              marginTop: 18,
            }}
          >
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                flex: 1,
                padding: 14,
                borderRadius: 12,
                backgroundColor: '#F9FAFB',
                border: '1px solid #EAEDF1',
              }}
            >
              <div style={{ display: 'flex', fontSize: 11, fontWeight: 700, color: '#0369A1' }}>
                WEB · CLOUDFLARE
              </div>
              <div style={{ display: 'flex', fontSize: 16, fontWeight: 700, color: '#0B0C0E', marginTop: 4 }}>
                chatgpt.com
              </div>
              <div style={{ display: 'flex', fontSize: 12.5, fontWeight: 500, color: '#4B5361', marginTop: 6 }}>
                出口 US · SJC
              </div>
              <div style={{ display: 'flex', fontSize: 12, fontWeight: 700, color: '#047857', marginTop: 4 }}>
                ✓ 边缘节点一致
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                flex: 1,
                padding: 14,
                borderRadius: 12,
                backgroundColor: '#F9FAFB',
                border: '1px solid #EAEDF1',
              }}
            >
              <div style={{ display: 'flex', fontSize: 11, fontWeight: 700, color: '#047857' }}>
                API / CODEX · AZURE
              </div>
              <div style={{ display: 'flex', fontSize: 16, fontWeight: 700, color: '#0B0C0E', marginTop: 4 }}>
                api.openai.com
              </div>
              <div style={{ display: 'flex', fontSize: 12.5, fontWeight: 500, color: '#4B5361', marginTop: 6 }}>
                合规 支持地区
              </div>
              <div style={{ display: 'flex', fontSize: 12, fontWeight: 700, color: '#047857', marginTop: 4 }}>
                ✓ cookie_requirements
              </div>
            </div>
          </div>

          {/* Turnstile Checklist */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              marginTop: 16,
              padding: 16,
              borderRadius: 14,
              backgroundColor: '#FFFFFF',
              border: '1px solid #EAEDF1',
            }}
          >
            <div style={{ display: 'flex', fontSize: 13, fontWeight: 700, color: '#0B0C0E', marginBottom: 10 }}>
              Turnstile 人机验证与 403 诱因核查
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {checks.map((item) => (
                <div
                  key={item.label}
                  style={{
                    display: 'flex',
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: 12.5,
                  }}
                >
                  <span style={{ color: '#4B5361', fontWeight: 500 }}>{item.label}</span>
                  <span style={{ color: item.tone, fontWeight: 700 }}>{item.value}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      }
    />,
  );
}

export async function renderCodexOgImage(): Promise<ImageResponse> {
  const lowTier = AI_RISK_TIERS[1];
  const sampleScore = 84;

  const checks = [
    { label: 'api.openai.com（Azure）合规探测', value: 'cookie_requirements 正常', tone: '#047857' },
    { label: 'OAuth localhost:1455 回调 / NO_PROXY', value: '本地环回与端口只读核查', tone: '#0369A1' },
    { label: '403 / 429 / Turnstile 5 类报错归因', value: '100% 本地只读 · 零上传', tone: '#047857' },
  ] as const;

  return createOgPng(
    <OgShell
      accentGlow="rgba(14, 165, 233, 0.14)"
      left={{
        pathLabel: 'ipqc.cc/codex',
        badgeText: 'Codex CLI & App 排查',
        badgeBg: '#F0F9FF',
        badgeColor: '#0369A1',
        badgeBorder: '#BAE6FD',
        title: 'Codex IP 检测',
        subtitle: 'api.openai.com 分流 · 网页 vs 终端出口联动 · 5 类报错归因',
        pills: [
          { dotColor: '#10B981', label: 'api.openai.com' },
          { dotColor: '#0EA5E9', label: 'CLI 终端出口联动' },
          { dotColor: '#F59E0B', label: 'localhost:1455' },
          { dotColor: '#14B8A6', label: '403 / 429 排查' },
        ],
        footnote: '仅网络与环境层客观诊断 · 不做降智检测 · 不代表账号状态',
      }}
      right={
        <div style={{ display: 'flex', flexDirection: 'column', width: '100%' }}>
          {/* Top Score */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 16 }}>
              <ScoreOrb score={sampleScore} sky />
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <div style={{ display: 'flex', fontSize: 13, fontWeight: 500, color: '#6B7280' }}>
                  Codex 环境评分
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
                    backgroundColor: '#F0F9FF',
                    color: '#0369A1',
                    fontSize: 13,
                    fontWeight: 700,
                  }}
                >
                  <div
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: 999,
                      backgroundColor: '#0EA5E9',
                    }}
                  />
                  <span>
                    {lowTier.label} · {lowTier.banLikelihoodLabel}
                  </span>
                </div>
              </div>
            </div>
            <div
              style={{
                display: 'flex',
                padding: '4px 10px',
                borderRadius: 8,
                backgroundColor: '#F3F4F6',
                color: '#4B5563',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              9 维核查
            </div>
          </div>

          {/* Web vs Codex CLI Cards */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              gap: 12,
              marginTop: 18,
            }}
          >
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                flex: 1,
                padding: 14,
                borderRadius: 12,
                backgroundColor: '#F9FAFB',
                border: '1px solid #EAEDF1',
              }}
            >
              <div style={{ display: 'flex', fontSize: 11, fontWeight: 700, color: '#047857' }}>
                CODEX CLI · AZURE
              </div>
              <div style={{ display: 'flex', fontSize: 16, fontWeight: 700, color: '#0B0C0E', marginTop: 4 }}>
                api.openai.com
              </div>
              <div style={{ display: 'flex', fontSize: 12.5, fontWeight: 500, color: '#4B5361', marginTop: 6 }}>
                出口 198.51.100.**
              </div>
              <div style={{ display: 'flex', fontSize: 12, fontWeight: 700, color: '#047857', marginTop: 4 }}>
                ✓ 合规地区 · 终端联动
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                flex: 1,
                padding: 14,
                borderRadius: 12,
                backgroundColor: '#F9FAFB',
                border: '1px solid #EAEDF1',
              }}
            >
              <div style={{ display: 'flex', fontSize: 11, fontWeight: 700, color: '#0369A1' }}>
                WEB / OAUTH · CLOUDFLARE
              </div>
              <div style={{ display: 'flex', fontSize: 16, fontWeight: 700, color: '#0B0C0E', marginTop: 4 }}>
                chatgpt.com
              </div>
              <div style={{ display: 'flex', fontSize: 12.5, fontWeight: 500, color: '#4B5361', marginTop: 6 }}>
                出口 198.51.100.**
              </div>
              <div style={{ display: 'flex', fontSize: 12, fontWeight: 700, color: '#047857', marginTop: 4 }}>
                ✓ 网页与终端一致
              </div>
            </div>
          </div>

          {/* Codex Diagnostics Checklist */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              marginTop: 16,
              padding: 16,
              borderRadius: 14,
              backgroundColor: '#FFFFFF',
              border: '1px solid #EAEDF1',
            }}
          >
            <div style={{ display: 'flex', fontSize: 13, fontWeight: 700, color: '#0B0C0E', marginBottom: 10 }}>
              Codex 终端出口与高频报错排查项
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {checks.map((item) => (
                <div
                  key={item.label}
                  style={{
                    display: 'flex',
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: 12.5,
                  }}
                >
                  <span style={{ color: '#4B5361', fontWeight: 500 }}>{item.label}</span>
                  <span style={{ color: item.tone, fontWeight: 700 }}>{item.value}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      }
    />,
  );
}

export async function renderGeminiOgImage(): Promise<ImageResponse> {
  const topTier = AI_RISK_TIERS[0];
  const sampleScore = 88;

  const signals = [
    { label: 'IPv6 双栈优先级', value: 'IPv4 / IPv6 归属同区 (US)', tone: '#047857' },
    { label: '跨区广播段滞后 (RIR vs Geo)', value: 'ARIN 登记一致 · 无跨区冲突', tone: '#047857' },
    { label: '多地理库位置分歧', value: 'DB-IP / GeoIP 均一致', tone: '#0B0C0E' },
  ] as const;

  return createOgPng(
    <OgShell
      accentGlow="rgba(14, 165, 233, 0.14)"
      left={{
        pathLabel: 'ipqc.cc/gemini',
        badgeText: 'Google 双轨排查',
        badgeBg: '#F0F9FF',
        badgeColor: '#0369A1',
        badgeBorder: '#BAE6FD',
        title: 'Gemini IP 检测',
        subtitle: 'App / API 双轨地区名单 · IPv6 双栈优先级 · 跨区广播滞后',
        pills: [
          { dotColor: '#0EA5E9', label: 'App / API 双轨名单' },
          { dotColor: '#F59E0B', label: 'IPv6 双栈优先' },
          { dotColor: '#10B981', label: '跨区广播滞后' },
          { dotColor: '#14B8A6', label: '多地理库交叉' },
        ],
        footnote: '排查 Google GeoIP 收敛滞后与双栈分流 · 网络层信号核验',
      }}
      right={
        <div style={{ display: 'flex', flexDirection: 'column', width: '100%' }}>
          {/* Top Score */}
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
                  Gemini 环境评分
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
                  <span>{topTier.label} · 双轨地区一致</span>
                </div>
              </div>
            </div>
            <div
              style={{
                display: 'flex',
                padding: '4px 10px',
                borderRadius: 8,
                backgroundColor: '#F3F4F6',
                color: '#4B5563',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              9 维核查
            </div>
          </div>

          {/* Dual Tracks */}
          <div style={{ display: 'flex', flexDirection: 'row', gap: 12, marginTop: 18 }}>
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                flex: 1,
                padding: 14,
                borderRadius: 12,
                backgroundColor: '#ECFDF5',
                border: '1px solid #A7F3D0',
              }}
            >
              <div style={{ display: 'flex', fontSize: 11, fontWeight: 700, color: '#047857' }}>
                轨道 A · 网页与 APP
              </div>
              <div style={{ display: 'flex', fontSize: 15, fontWeight: 700, color: '#0B0C0E', marginTop: 4 }}>
                Gemini Web / App
              </div>
              <div style={{ display: 'flex', fontSize: 12, fontWeight: 700, color: '#047857', marginTop: 6 }}>
                ✓ 支持地区名单内
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                flex: 1,
                padding: 14,
                borderRadius: 12,
                backgroundColor: '#F0F9FF',
                border: '1px solid #BAE6FD',
              }}
            >
              <div style={{ display: 'flex', fontSize: 11, fontWeight: 700, color: '#0369A1' }}>
                轨道 B · 开发者 API
              </div>
              <div style={{ display: 'flex', fontSize: 15, fontWeight: 700, color: '#0B0C0E', marginTop: 4 }}>
                Gemini API (googleapis)
              </div>
              <div style={{ display: 'flex', fontSize: 12, fontWeight: 700, color: '#0369A1', marginTop: 6 }}>
                ✓ 400 到达鉴权层
              </div>
            </div>
          </div>

          {/* Google Ecosystem Signals */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              marginTop: 16,
              padding: 16,
              borderRadius: 14,
              backgroundColor: '#FFFFFF',
              border: '1px solid #EAEDF1',
            }}
          >
            <div
              style={{
                display: 'flex',
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 10,
              }}
            >
              <span style={{ fontSize: 13, fontWeight: 700, color: '#0B0C0E' }}>
                Google 生态高敏感信号核查
              </span>
              <span
                style={{
                  padding: '2px 8px',
                  borderRadius: 6,
                  backgroundColor: '#FFF8EB',
                  color: '#B45309',
                  fontSize: 11,
                  fontWeight: 700,
                }}
              >
                高权重项
              </span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {signals.map((sig) => (
                <div
                  key={sig.label}
                  style={{
                    display: 'flex',
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: 12.5,
                  }}
                >
                  <span style={{ color: '#4B5361', fontWeight: 500 }}>{sig.label}</span>
                  <span style={{ color: sig.tone, fontWeight: 700 }}>{sig.value}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      }
    />,
  );
}

export async function renderCliOgImage(): Promise<ImageResponse> {
  const cliTools = ['Claude Code', 'Codex', 'Gemini CLI'] as const;

  return createOgPng(
    <OgShell
      accentGlow="rgba(20, 184, 166, 0.14)"
      left={{
        pathLabel: 'ipqc.cc/cli',
        badgeText: '只读终端联动',
        badgeBg: '#F9FAFB',
        badgeColor: '#374151',
        badgeBorder: '#E2E6EC',
        badgeDot: '#0B0C0E',
        title: '网页 vs 终端出口对比',
        subtitle: '2 分钟只读 curl 命令 · 10 秒核对 Claude Code / Codex / Gemini CLI 出口',
        pills: [
          { dotColor: '#10B981', label: '只读 HTTP GET' },
          { dotColor: '#0EA5E9', label: '2 分钟临时令牌' },
          { dotColor: '#14B8A6', label: '不执行远端脚本' },
          { dotColor: '#64748B', label: '纯文本报告' },
        ],
        footnote: '解决「浏览器正常但命令行工具报地区受限」的路由割裂问题',
      }}
      right={
        <div style={{ display: 'flex', flexDirection: 'column', width: '100%' }}>
          {/* Terminal Box */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              padding: 18,
              borderRadius: 16,
              backgroundColor: '#0D1117',
              color: '#E6EDF3',
            }}
          >
            <div
              style={{
                display: 'flex',
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <div style={{ width: 9, height: 9, borderRadius: 999, backgroundColor: '#EF4444' }} />
                <div style={{ width: 9, height: 9, borderRadius: 999, backgroundColor: '#F59E0B' }} />
                <div style={{ width: 9, height: 9, borderRadius: 999, backgroundColor: '#10B981' }} />
                <span style={{ fontSize: 12, color: '#9CA3AF', marginLeft: 6 }}>
                  zsh · 只读出口探针
                </span>
              </div>
              <div
                style={{
                  display: 'flex',
                  padding: '2px 8px',
                  borderRadius: 6,
                  backgroundColor: 'rgba(16, 185, 129, 0.16)',
                  color: '#34D399',
                  fontSize: 11,
                  fontWeight: 700,
                }}
              >
                TTL 01:48
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                fontSize: 14,
                fontWeight: 700,
                color: '#F9FAFB',
                marginTop: 14,
              }}
            >
              $ curl -s &quot;https://ipqc.cc/cli?t=9f2a8c&quot;
            </div>
            <div
              style={{
                display: 'flex',
                fontSize: 13,
                fontWeight: 500,
                color: '#D1D5DB',
                marginTop: 8,
              }}
            >
              &gt; CLI Exit : 198.51.100.** (US · 已确认家宽)
            </div>
            <div
              style={{
                display: 'flex',
                flexDirection: 'row',
                gap: 6,
                fontSize: 13,
                fontWeight: 500,
                color: '#D1D5DB',
                marginTop: 4,
              }}
            >
              <span>&gt; Anthropic:</span>
              <span style={{ color: '#34D399', fontWeight: 700 }}>HTTP 401</span>
              <span>(到达鉴权层)</span>
            </div>
          </div>

          {/* Browser vs CLI comparison */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              marginTop: 16,
            }}
          >
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                flex: 1,
                padding: 12,
                borderRadius: 12,
                backgroundColor: '#F9FAFB',
                border: '1px solid #EAEDF1',
              }}
            >
              <span style={{ fontSize: 11.5, color: '#6B7280', fontWeight: 500 }}>
                浏览器网页出口
              </span>
              <span style={{ fontSize: 15, color: '#0B0C0E', fontWeight: 700, marginTop: 3 }}>
                198.51.100.**
              </span>
              <span style={{ fontSize: 11.5, color: '#6B7280', marginTop: 2 }}>
                美国 · 92 分极净
              </span>
            </div>

            <div
              style={{
                display: 'flex',
                padding: '6px 10px',
                borderRadius: 999,
                backgroundColor: '#ECFDF5',
                border: '1px solid #A7F3D0',
                color: '#047857',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              == 一致 ✓
            </div>

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                flex: 1,
                padding: 12,
                borderRadius: 12,
                backgroundColor: '#F9FAFB',
                border: '1px solid #EAEDF1',
              }}
            >
              <span style={{ fontSize: 11.5, color: '#6B7280', fontWeight: 500 }}>
                终端 CLI 出口
              </span>
              <span style={{ fontSize: 15, color: '#0B0C0E', fontWeight: 700, marginTop: 3 }}>
                198.51.100.**
              </span>
              <span style={{ fontSize: 11.5, color: '#6B7280', marginTop: 2 }}>
                美国 · 路由对齐
              </span>
            </div>
          </div>

          {/* Applicable Tools */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginTop: 16,
              paddingTop: 12,
              borderTop: '1px solid #EAEDF1',
            }}
          >
            <span style={{ fontSize: 12.5, fontWeight: 500, color: '#6B7280' }}>
              适用命令行对比场景
            </span>
            <div style={{ display: 'flex', flexDirection: 'row', gap: 6 }}>
              {cliTools.map((tool) => (
                <div
                  key={tool}
                  style={{
                    display: 'flex',
                    padding: '4px 9px',
                    borderRadius: 7,
                    backgroundColor: '#F3F4F6',
                    color: '#111827',
                    fontSize: 12,
                    fontWeight: 700,
                  }}
                >
                  {tool}
                </div>
              ))}
            </div>
          </div>
        </div>
      }
    />,
  );
}

export async function renderCardOgImage(): Promise<ImageResponse> {
  return createOgPng(
    <OgShell
      accentGlow="rgba(16, 185, 129, 0.14)"
      left={{
        pathLabel: 'ipqc.cc/card',
        badgeText: '纯离线 SVG · 零存储',
        badgeBg: '#ECFDF5',
        badgeColor: '#047857',
        badgeBorder: '#A7F3D0',
        badgeDot: '#10B981',
        title: '访客 IP 信息卡片',
        subtitle: '嵌入博客侧边栏、论坛签名与 README · 默认脱敏零存储',
        pills: [
          { dotColor: '#10B981', label: '纯离线 1ms 渲染' },
          { dotColor: '#0EA5E9', label: '默认 mask=1 脱敏' },
          { dotColor: '#14B8A6', label: '深浅色自动适配' },
          { dotColor: '#64748B', label: 'HTML / MD / BBCode' },
        ],
        footnote: 'CDN-Cache-Control: no-store 防串号 · 超限静态降级永不裂图',
      }}
      right={
        <div style={{ display: 'flex', flexDirection: 'column', width: '100%', gap: 16 }}>
          {/* Light SVG Preview Mock */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: 18,
              borderRadius: 16,
              backgroundColor: '#FFFFFF',
              border: '1.5px solid #E2E6EC',
              boxShadow: '0 8px 20px -10px rgba(15, 23, 42, 0.12)',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: '#0B0C0E' }}>ipqc.cc</span>
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    color: '#374151',
                    backgroundColor: '#F3F4F6',
                    padding: '2px 8px',
                    borderRadius: 999,
                  }}
                >
                  算法公开 · 免验证
                </span>
              </div>
              <div style={{ display: 'flex', fontSize: 20, fontWeight: 700, color: '#0B0C0E' }}>
                73.158.x.x
              </div>
              <div style={{ display: 'flex', fontSize: 12.5, fontWeight: 500, color: '#4B5361' }}>
                美国 · 住宅家宽 · 疑似原生
              </div>
              <div style={{ display: 'flex', fontSize: 11, fontWeight: 500, color: '#6B7280' }}>
                AS7922 · Comcast Cable
              </div>
            </div>
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 6,
                paddingLeft: 14,
                borderLeft: '1px solid #EEF0F3',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: 56,
                  height: 56,
                  borderRadius: 999,
                  border: '4px solid #10B981',
                  fontSize: 20,
                  fontWeight: 700,
                  color: '#0B0C0E',
                }}
              >
                100
              </div>
              <div
                style={{
                  display: 'flex',
                  padding: '3px 9px',
                  borderRadius: 999,
                  backgroundColor: '#ECFDF5',
                  color: '#047857',
                  fontSize: 11,
                  fontWeight: 700,
                }}
              >
                极度纯净
              </div>
            </div>
          </div>

          {/* Dark SVG Preview Mock */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: 18,
              borderRadius: 16,
              backgroundColor: '#0F1114',
              border: '1.5px solid #262B33',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 12.5, fontWeight: 700, color: '#EDEEF0' }}>ipqc.cc</span>
                <span style={{ fontSize: 11, fontWeight: 500, color: '#858D9B' }}>
                  · 紧凑徽章 / 深色模式
                </span>
              </div>
              <div style={{ display: 'flex', fontSize: 18, fontWeight: 700, color: '#EDEEF0' }}>
                2606:4700::xxxx
              </div>
              <div style={{ display: 'flex', fontSize: 12, fontWeight: 500, color: '#A3A9B3' }}>
                澳大利亚 · 数据中心/机房 · Anycast
              </div>
            </div>
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 5,
                paddingLeft: 14,
                borderLeft: '1px solid #1F242C',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: 48,
                  height: 48,
                  borderRadius: 999,
                  border: '3.5px solid #2DD4BF',
                  fontSize: 17,
                  fontWeight: 700,
                  color: '#EDEEF0',
                }}
              >
                85
              </div>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#2DD4BF' }}>纯净</span>
            </div>
          </div>
        </div>
      }
    />,
  );
}

export async function renderBackboneGuideOgImage(): Promise<ImageResponse> {
  const sampleRows = [
    { ip: '129.250.35.250', asn: 'AS2914 NTT', label: '骨干网', score: String(CLEAN_BACKBONE_SCORE), tone: '#B45309', bg: '#FFF8EB' },
    { ip: '154.54.1.1', asn: 'AS174 Cogent', label: '骨干网', score: String(CLEAN_BACKBONE_SCORE), tone: '#B45309', bg: '#FFF8EB' },
    { ip: '67.223.x.x', asn: 'AS11339 Haxtun', label: '未确认家宽', score: '96', tone: '#0369A1', bg: '#F0F9FF' },
    { ip: '86.140.x.x', asn: 'AS2856 BT', label: '住宅家宽 (FCrDNS)', score: '100', tone: '#047857', bg: '#ECFDF5' },
  ] as const;

  return createOgPng(
    <OgShell
      accentGlow="rgba(14, 165, 233, 0.14)"
      left={{
        pathLabel: 'ipqc.cc/guides',
        badgeText: '实证研究 · 68 IP 基准集',
        badgeBg: '#F0F9FF',
        badgeColor: '#0369A1',
        badgeBorder: '#BAE6FD',
        badgeDot: '#0EA5E9',
        title: '怎么识别假家宽',
        subtitle: '骨干网 ASN、未确认运营商与 PTR 正向回验实证拆解',
        pills: [
          { dotColor: '#F59E0B', label: '16 纯骨干 ASN' },
          { dotColor: '#0EA5E9', label: '68 跨类样本' },
          { dotColor: '#10B981', label: '22 组 PTR 归属规则' },
          { dotColor: '#64748B', label: '源码单一真源' },
        ],
        footnote: '仅基于 IPQC 自建公开基准与规则源码 · 算法公开透明',
      }}
      right={
        <div style={{ display: 'flex', flexDirection: 'column', width: '100%' }}>
          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingBottom: 12,
              borderBottom: '1px solid #EAEDF1',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              <span style={{ fontSize: 12.5, fontWeight: 500, color: '#6B7280' }}>
                IPQC 自建基准集实测对照
              </span>
              <span style={{ fontSize: 17, fontWeight: 700, color: '#0B0C0E', marginTop: 2 }}>
                骨干网 vs 未确认 ISP vs 真家宽
              </span>
            </div>
            <div
              style={{
                display: 'flex',
                padding: '4px 10px',
                borderRadius: 8,
                backgroundColor: '#ECFDF5',
                color: '#047857',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              0/6 误判家宽
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 14 }}>
            {sampleRows.map((row) => (
              <div
                key={row.ip}
                style={{
                  display: 'flex',
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '10px 12px',
                  borderRadius: 12,
                  backgroundColor: '#F9FAFB',
                  border: '1px solid #EAEDF1',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  <span style={{ fontSize: 14, fontWeight: 700, color: '#0B0C0E' }}>
                    {row.ip}
                  </span>
                  <span style={{ fontSize: 11.5, fontWeight: 500, color: '#6B7280', marginTop: 2 }}>
                    {row.asn}
                  </span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <span
                    style={{
                      display: 'flex',
                      padding: '3px 9px',
                      borderRadius: 999,
                      backgroundColor: row.bg,
                      color: row.tone,
                      fontSize: 11.5,
                      fontWeight: 700,
                    }}
                  >
                    {row.label}
                  </span>
                  <span style={{ fontSize: 15, fontWeight: 700, color: '#0B0C0E', width: 32, textAlign: 'right' }}>
                    {row.score}
                  </span>
                </div>
              </div>
            ))}
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              justifyContent: 'space-between',
              marginTop: 14,
              paddingTop: 10,
              borderTop: '1px solid #EAEDF1',
              fontSize: 12,
              color: '#6B7280',
            }}
          >
            <span>骨干网属性 {SCORING_CONSTANTS.backboneTransit.delta} 分 · 仍标为骨干网</span>
            <span style={{ fontWeight: 700, color: '#0B0C0E' }}>ipqc.cc</span>
          </div>
        </div>
      }
    />,
  );
}

export async function renderTikTokOgImage(): Promise<ImageResponse> {
  const sampleScore = 88;
  const checks = [
    { label: '住宅属性与子网转租核验', value: 'RDAP + FCrDNS 交叉核实', tone: '#047857' },
    { label: 'RIR 登记国与跨区广播比对', value: '五大机构登记一致', tone: '#047857' },
    { label: '9 路 DNSBL 与 /24 邻段信誉', value: '公开账单逐项可查', tone: '#0369A1' },
  ] as const;

  return createOgPng(
    <OgShell
      accentGlow="rgba(16, 185, 129, 0.14)"
      left={{
        pathLabel: 'ipqc.cc/tiktok-ip-check',
        badgeText: '双模式 · 免登录验货',
        badgeBg: '#ECFDF5',
        badgeColor: '#047857',
        badgeBorder: '#A7F3D0',
        badgeDot: '#10B981',
        title: 'TikTok IP 检测与环境自查',
        subtitle: '双模式自查 · 购前代理验货 · 透明公开账单',
        pills: [
          { dotColor: '#10B981', label: '本机环境自查' },
          { dotColor: '#0EA5E9', label: '购前代理验货' },
          { dotColor: '#14B8A6', label: '住宅归属核验' },
          { dotColor: '#64748B', label: '公开扣分账单' },
        ],
        footnote: '仅评估公开网络与浏览器环境信号 · 免登录无验证码 · 不承诺账号结果',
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
                  TikTok IP 环境评分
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
                  <span>纯净 · 公开信号透明</span>
                </div>
              </div>
            </div>
            <div
              style={{
                display: 'flex',
                padding: '4px 10px',
                borderRadius: 8,
                backgroundColor: '#F3F4F6',
                color: '#4B5563',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              双模式
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              gap: 12,
              marginTop: 18,
            }}
          >
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                flex: 1,
                padding: 14,
                borderRadius: 12,
                backgroundColor: '#ECFDF5',
                border: '1px solid #A7F3D0',
              }}
            >
              <div style={{ display: 'flex', fontSize: 11, fontWeight: 700, color: '#047857' }}>
                MODE A · 本机自查
              </div>
              <div style={{ display: 'flex', fontSize: 15, fontWeight: 700, color: '#0B0C0E', marginTop: 4 }}>
                当前环境与泄露
              </div>
              <div style={{ display: 'flex', fontSize: 12, fontWeight: 500, color: '#4B5361', marginTop: 6 }}>
                出口 198.51.100.**
              </div>
              <div style={{ display: 'flex', fontSize: 12, fontWeight: 700, color: '#047857', marginTop: 4 }}>
                WebRTC · DNS · 时区
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                flex: 1,
                padding: 14,
                borderRadius: 12,
                backgroundColor: '#F0F9FF',
                border: '1px solid #BAE6FD',
              }}
            >
              <div style={{ display: 'flex', fontSize: 11, fontWeight: 700, color: '#0369A1' }}>
                MODE B · 购前验货
              </div>
              <div style={{ display: 'flex', fontSize: 15, fontWeight: 700, color: '#0B0C0E', marginTop: 4 }}>
                代理 IP 纯净度
              </div>
              <div style={{ display: 'flex', fontSize: 12, fontWeight: 500, color: '#4B5361', marginTop: 6 }}>
                输入公网 IP 即查
              </div>
              <div style={{ display: 'flex', fontSize: 12, fontWeight: 700, color: '#0369A1', marginTop: 4 }}>
                ASN · RDAP · DNSBL
              </div>
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              marginTop: 16,
              padding: 16,
              borderRadius: 14,
              backgroundColor: '#FFFFFF',
              border: '1px solid #EAEDF1',
            }}
          >
            <div style={{ display: 'flex', fontSize: 13, fontWeight: 700, color: '#0B0C0E', marginBottom: 10 }}>
              核心核查维度（规则源码公开）
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {checks.map((item) => (
                <div
                  key={item.label}
                  style={{
                    display: 'flex',
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: 12.5,
                  }}
                >
                  <span style={{ color: '#4B5361', fontWeight: 500 }}>{item.label}</span>
                  <span style={{ color: item.tone, fontWeight: 700 }}>{item.value}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      }
    />,
  );
}

export async function renderEnTikTokOgImage(): Promise<ImageResponse> {
  const sampleScore = 88;
  const checks = [
    { label: 'Residential vs. Datacenter ASN', value: 'RDAP + FCrDNS check', tone: '#047857' },
    { label: 'RIR Native vs. Broadcast Country', value: '5 registries parity', tone: '#047857' },
    { label: '9 DNSBLs & /24 Neighbor Hygiene', value: 'Itemized score ledger', tone: '#0369A1' },
  ] as const;

  return createOgPng(
    <OgShell
      accentGlow="rgba(16, 185, 129, 0.14)"
      left={{
        pathLabel: 'ipqc.cc/en/tiktok-ip-check',
        badgeText: 'Dual-Mode Audit',
        badgeBg: '#ECFDF5',
        badgeColor: '#047857',
        badgeBorder: '#A7F3D0',
        badgeDot: '#10B981',
        title: 'TikTok IP Check',
        subtitle: 'Proxy, Residential & Risk Audit · No Login or CAPTCHA',
        pills: [
          { dotColor: '#10B981', label: 'Self-Check Mode' },
          { dotColor: '#0EA5E9', label: 'Pre-Buy IP Audit' },
          { dotColor: '#14B8A6', label: 'Residential Check' },
          { dotColor: '#64748B', label: 'Public Rulebook' },
        ],
        footnote: 'Public network & browser signals only · No account outcome promises',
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
                  TikTok IP Purity Score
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
                  <span>Clean · Verified Signals</span>
                </div>
              </div>
            </div>
            <div
              style={{
                display: 'flex',
                padding: '4px 10px',
                borderRadius: 8,
                backgroundColor: '#F3F4F6',
                color: '#4B5563',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              Dual Mode
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              gap: 12,
              marginTop: 18,
            }}
          >
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                flex: 1,
                padding: 14,
                borderRadius: 12,
                backgroundColor: '#ECFDF5',
                border: '1px solid #A7F3D0',
              }}
            >
              <div style={{ display: 'flex', fontSize: 11, fontWeight: 700, color: '#047857' }}>
                MODE A · SELF-CHECK
              </div>
              <div style={{ display: 'flex', fontSize: 15, fontWeight: 700, color: '#0B0C0E', marginTop: 4 }}>
                Browser &amp; Leaks
              </div>
              <div style={{ display: 'flex', fontSize: 12, fontWeight: 500, color: '#4B5361', marginTop: 6 }}>
                Exit 198.51.100.**
              </div>
              <div style={{ display: 'flex', fontSize: 12, fontWeight: 700, color: '#047857', marginTop: 4 }}>
                WebRTC · DNS · IPv6
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                flex: 1,
                padding: 14,
                borderRadius: 12,
                backgroundColor: '#F0F9FF',
                border: '1px solid #BAE6FD',
              }}
            >
              <div style={{ display: 'flex', fontSize: 11, fontWeight: 700, color: '#0369A1' }}>
                MODE B · PRE-BUY
              </div>
              <div style={{ display: 'flex', fontSize: 15, fontWeight: 700, color: '#0B0C0E', marginTop: 4 }}>
                Proxy IP Lookup
              </div>
              <div style={{ display: 'flex', fontSize: 12, fontWeight: 500, color: '#4B5361', marginTop: 6 }}>
                Paste any public IP
              </div>
              <div style={{ display: 'flex', fontSize: 12, fontWeight: 700, color: '#0369A1', marginTop: 4 }}>
                ASN · RDAP · DNSBL
              </div>
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              marginTop: 16,
              padding: 16,
              borderRadius: 14,
              backgroundColor: '#FFFFFF',
              border: '1px solid #EAEDF1',
            }}
          >
            <div style={{ display: 'flex', fontSize: 13, fontWeight: 700, color: '#0B0C0E', marginBottom: 10 }}>
              Core Signal Audit (Public Rulebook)
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {checks.map((item) => (
                <div
                  key={item.label}
                  style={{
                    display: 'flex',
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: 12.5,
                  }}
                >
                  <span style={{ color: '#4B5361', fontWeight: 500 }}>{item.label}</span>
                  <span style={{ color: item.tone, fontWeight: 700 }}>{item.value}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      }
    />,
  );
}

export async function renderMuseOgImage(): Promise<ImageResponse> {
  const sampleScore = 88;
  const checks = [
    { label: '开放地区快照与多库国家分歧', value: '约 50 个地区对照', tone: '#047857' },
    { label: '住宅属性与子网转租核验', value: 'RDAP + FCrDNS 交叉核实', tone: '#047857' },
    { label: '9 路 DNSBL 与 /24 邻段信誉', value: '公开账单逐项可查', tone: '#0369A1' },
  ] as const;

  return createOgPng(
    <OgShell
      accentGlow="rgba(16, 185, 129, 0.14)"
      left={{
        pathLabel: 'ipqc.cc/muse',
        badgeText: '双模式 · 免登录验货',
        badgeBg: '#ECFDF5',
        badgeColor: '#047857',
        badgeBorder: '#A7F3D0',
        badgeDot: '#10B981',
        title: 'Muse IP 检测与环境自查',
        subtitle: '开放地区快照 · 4 关住宅核验 · 公开扣分账单',
        pills: [
          { dotColor: '#10B981', label: '本机环境自查' },
          { dotColor: '#0EA5E9', label: '购前代理验货' },
          { dotColor: '#14B8A6', label: '开放地区快照' },
          { dotColor: '#64748B', label: '公开扣分账单' },
        ],
        footnote: '仅评估公开网络与浏览器环境信号 · 免登录无验证码 · 不承诺账号结果',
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
                  Muse IP 环境评分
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
                  <span>纯净 · 公开信号透明</span>
                </div>
              </div>
            </div>
            <div
              style={{
                display: 'flex',
                padding: '4px 10px',
                borderRadius: 8,
                backgroundColor: '#F3F4F6',
                color: '#4B5563',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              双模式
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              gap: 12,
              marginTop: 18,
            }}
          >
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                flex: 1,
                padding: 14,
                borderRadius: 12,
                backgroundColor: '#ECFDF5',
                border: '1px solid #A7F3D0',
              }}
            >
              <div style={{ display: 'flex', fontSize: 11, fontWeight: 700, color: '#047857' }}>
                MODE A · 本机自查
              </div>
              <div style={{ display: 'flex', fontSize: 15, fontWeight: 700, color: '#0B0C0E', marginTop: 4 }}>
                当前环境与泄露
              </div>
              <div style={{ display: 'flex', fontSize: 12, fontWeight: 500, color: '#4B5361', marginTop: 6 }}>
                出口 198.51.100.**
              </div>
              <div style={{ display: 'flex', fontSize: 12, fontWeight: 700, color: '#047857', marginTop: 4 }}>
                WebRTC · DNS · 连通
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                flex: 1,
                padding: 14,
                borderRadius: 12,
                backgroundColor: '#F0F9FF',
                border: '1px solid #BAE6FD',
              }}
            >
              <div style={{ display: 'flex', fontSize: 11, fontWeight: 700, color: '#0369A1' }}>
                MODE B · 购前验货
              </div>
              <div style={{ display: 'flex', fontSize: 15, fontWeight: 700, color: '#0B0C0E', marginTop: 4 }}>
                代理 IP 纯净度
              </div>
              <div style={{ display: 'flex', fontSize: 12, fontWeight: 500, color: '#4B5361', marginTop: 6 }}>
                输入公网 IP 即查
              </div>
              <div style={{ display: 'flex', fontSize: 12, fontWeight: 700, color: '#0369A1', marginTop: 4 }}>
                ASN · RDAP · DNSBL
              </div>
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              marginTop: 16,
              padding: 16,
              borderRadius: 14,
              backgroundColor: '#FFFFFF',
              border: '1px solid #EAEDF1',
            }}
          >
            <div style={{ display: 'flex', fontSize: 13, fontWeight: 700, color: '#0B0C0E', marginBottom: 10 }}>
              核心核查维度（规则源码公开）
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {checks.map((item) => (
                <div
                  key={item.label}
                  style={{
                    display: 'flex',
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: 12.5,
                  }}
                >
                  <span style={{ color: '#4B5361', fontWeight: 500 }}>{item.label}</span>
                  <span style={{ color: item.tone, fontWeight: 700 }}>{item.value}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      }
    />,
  );
}
