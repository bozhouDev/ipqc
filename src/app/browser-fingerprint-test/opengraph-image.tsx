import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';

export const alt = '网站眼中的你 - IPQC 浏览器指纹与隐私档案（纯本地计算、零指纹上传）';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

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

export default async function Image() {
  const fonts = await loadOgFonts();
  const pills = [
    { dot: '#18646B', label: '四节读心侧写' },
    { dot: '#C97A2B', label: '两地时钟对照' },
    { dot: '#2E8B6A', label: '纯本地零上传' },
    { dot: '#1F5F7A', label: '15+ 源 IP 纯净度' },
  ];
  const tickHeights = [10, 16, 9, 13, 18, 10, 12, 16, 9, 14, 18, 11, 14, 10, 17, 12, 18, 18, 11, 15];

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '44px 54px',
          backgroundColor: '#F4F5F7',
          fontFamily: '"Noto Sans SC"',
          color: '#12161E',
        }}
      >
        {/* Left Narrative Column */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            width: 530,
            paddingRight: 18,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 40,
                height: 40,
                borderRadius: 10,
                backgroundColor: '#14181F',
              }}
            >
              <svg viewBox="0 0 64 64" width="28" height="28" fill="none">
                <circle cx="28" cy="28" r="14" stroke="#FFFFFF" strokeWidth="6.5" />
                <line
                  x1="18.5"
                  y1="18.5"
                  x2="49"
                  y2="49"
                  stroke="#DC4A4A"
                  strokeWidth="7"
                  strokeLinecap="round"
                />
              </svg>
            </div>
            <div style={{ display: 'flex', fontSize: 19, fontWeight: 700, color: '#12161E' }}>
              ipqc.cc/browser-fingerprint-test
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              marginTop: 18,
              padding: '5px 12px',
              borderRadius: 999,
              backgroundColor: 'rgba(24, 100, 107, 0.09)',
              border: '1px solid rgba(24, 100, 107, 0.25)',
              color: '#18646B',
              fontSize: 13.5,
              fontWeight: 700,
              alignSelf: 'flex-start',
            }}
          >
            <div
              style={{
                width: 7,
                height: 7,
                borderRadius: 999,
                backgroundColor: '#18646B',
              }}
            />
            <span>浏览器指纹与隐私档案 · 纯本地计算 · 0 指纹上传</span>
          </div>

          <div
            style={{
              display: 'flex',
              fontSize: 52,
              fontWeight: 700,
              lineHeight: 1.14,
              letterSpacing: '-0.03em',
              color: '#12161E',
              marginTop: 18,
            }}
          >
            网站眼中的你
          </div>

          <div
            style={{
              display: 'flex',
              fontSize: 19.5,
              fontWeight: 500,
              lineHeight: 1.55,
              color: '#5A6475',
              marginTop: 12,
            }}
          >
            免授权实时侧写设备、显卡、字体与两地时差，同步核验 15+ 源 IP 纯净度与 WebRTC / DNS 泄露。
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              flexWrap: 'wrap',
              gap: 9,
              marginTop: 22,
            }}
          >
            {pills.map((pill) => (
              <div
                key={pill.label}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '7px 14px',
                  borderRadius: 999,
                  backgroundColor: '#FFFFFF',
                  border: '1px solid #E5E8EE',
                  fontSize: 14,
                  fontWeight: 700,
                  color: '#12161E',
                }}
              >
                <div
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: 999,
                    backgroundColor: pill.dot,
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
              color: '#626C7D',
              marginTop: 20,
            }}
          >
            F12 查包验真 · 1200×900 默认脱敏晒图 · 无后端 #vs= 对比
          </div>
        </div>

        {/* Right v4 Slate & Mineral Teal Dossier Card Preview (Zero Eye Graphic) */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            width: 540,
            backgroundColor: '#FFFFFF',
            borderRadius: 20,
            border: '1px solid #E5E8EE',
            overflow: 'hidden',
            boxShadow: '0 20px 48px -20px rgba(15, 23, 42, 0.16)',
          }}
        >
          {/* Single 4px mineral accent top edge */}
          <div style={{ display: 'flex', width: '100%', height: 4, backgroundColor: '#18646B' }} />

          <div style={{ display: 'flex', flexDirection: 'column', padding: '24px 28px 20px' }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: 12,
                color: '#8C95A4',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <div
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: 999,
                    backgroundColor: '#18646B',
                  }}
                />
                <span style={{ color: '#18646B', fontWeight: 700 }}>纯本地实时计算 · 0 上传</span>
              </div>
              <span>脱敏档案预览</span>
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'baseline',
                gap: 12,
                marginTop: 14,
                fontSize: 32,
                fontWeight: 700,
                letterSpacing: '-0.02em',
              }}
            >
              <span style={{ color: '#9A5218' }}>双时区</span>
              <span style={{ color: '#8C95A4', fontSize: 22 }}>·</span>
              <span style={{ color: '#12161E' }}>多屏桌面访客</span>
            </div>

            {/* 3 Clean Duotone Lines */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                marginTop: 18,
                fontSize: 16.5,
                lineHeight: 1.5,
                color: '#5A6475',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: '#8C95A4' }}>01</span>
                <span>
                  设备连着 <strong style={{ color: '#12161E' }}>高分屏与多显示器</strong>，界面开着深色模式。
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: '#8C95A4' }}>02</span>
                <span>
                  开着 <strong style={{ color: '#12161E' }}>广告拦截</strong>，清 Cookie 后硬件与字体仍稳定。
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: '#9A5218' }}>03</span>
                <span>
                  网络出口还在 <strong style={{ color: '#9A5218' }}>昨天</strong>，浏览器已经到了{' '}
                  <strong style={{ color: '#9A5218' }}>今天</strong>。
                </span>
              </div>
            </div>

            {/* Bottom 3-column metrics strip */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'row',
                justifyContent: 'space-between',
                marginTop: 22,
                paddingTop: 16,
                borderTop: '1px solid #E5E8EE',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', width: 164 }}>
                <span style={{ fontSize: 12, color: '#626C7D' }}>本地可读特征</span>
                <span style={{ fontSize: 24, fontWeight: 700, color: '#12161E', marginTop: 4 }}>
                  42 项
                </span>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'flex-end',
                    gap: 3,
                    marginTop: 8,
                    height: 18,
                  }}
                >
                  {tickHeights.map((h, i) => (
                    <div
                      key={i}
                      style={{
                        width: 4,
                        height: h,
                        borderRadius: 1,
                        backgroundColor:
                          i === 16 || i === 17 ? '#C97A2B' : i % 5 === 0 ? '#8994A4' : '#CDD3DC',
                      }}
                    />
                  ))}
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', width: 150 }}>
                <span style={{ fontSize: 12, color: '#626C7D' }}>本地估算熵</span>
                <span style={{ fontSize: 24, fontWeight: 700, color: '#18646B', marginTop: 4 }}>
                  ~18.4 bits
                </span>
                <span style={{ fontSize: 11.5, color: '#8C95A4', marginTop: 8 }}>纯本地 0 上传</span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', width: 144 }}>
                <span style={{ fontSize: 12, color: '#626C7D' }}>IP 纯净度</span>
                <span style={{ fontSize: 24, fontWeight: 700, color: '#1F5F7A', marginTop: 4 }}>
                  74 / 100
                </span>
                <span style={{ fontSize: 11.5, color: '#1B6B50', marginTop: 8 }}>0 跨界泄露</span>
              </div>
            </div>
          </div>

          {/* MRZ footer */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '12px 24px',
              backgroundColor: '#F8F9FB',
              borderTop: '1px solid #E5E8EE',
              fontSize: 11.5,
              fontWeight: 500,
              letterSpacing: '0.1em',
              color: '#8C95A4',
            }}
          >
            <span>{'IPQC<<DOSSIER<<LOCAL<0<UPLOAD<<MASKED'}</span>
            <span>ipqc.cc</span>
          </div>
        </div>
      </div>
    ),
    {
      ...size,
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
    },
  );
}
