import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';

export const alt =
  'Browser Fingerprint Test – What Websites See About You | IPQC (100% Local, Zero Upload)';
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
    { dot: '#18646B', label: '4-Part Live Dossier' },
    { dot: '#C97A2B', label: 'Dual-Clock Diff' },
    { dot: '#2E8B6A', label: '100% Local · 0 Upload' },
    { dot: '#1F5F7A', label: '15+ Source IP Purity' },
  ];
  const tickHeights = [
    10, 16, 9, 13, 18, 10, 12, 16, 9, 14, 18, 11, 14, 10, 17, 12, 18, 18, 11, 15,
  ];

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
        {/* Left Column */}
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
            <div style={{ display: 'flex', fontSize: 17.5, fontWeight: 700, color: '#12161E' }}>
              ipqc.cc/en/browser-fingerprint-test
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
            <span>Browser Fingerprint Test · 100% Local · 0 Uploaded</span>
          </div>

          <div
            style={{
              display: 'flex',
              fontSize: 48,
              fontWeight: 700,
              lineHeight: 1.12,
              letterSpacing: '-0.03em',
              color: '#12161E',
              marginTop: 18,
            }}
          >
            What Websites See
          </div>

          <div
            style={{
              display: 'flex',
              fontSize: 18.5,
              fontWeight: 500,
              lineHeight: 1.5,
              color: '#5A6475',
              marginTop: 12,
            }}
          >
            Inspect 40+ permission-free device, GPU, font, and dual-clock clues locally, paired with 15+ source IP purity and WebRTC/DNS checks.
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
                  fontSize: 13.5,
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
              fontSize: 14,
              fontWeight: 500,
              color: '#626C7D',
              marginTop: 20,
            }}
          >
            Verify 0 upload in DevTools · 1200x900 Redacted Card · #vs= Compare
          </div>
        </div>

        {/* Right Preview Card */}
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
                <span style={{ color: '#18646B', fontWeight: 700 }}>100% LOCAL · 0 UPLOAD</span>
              </div>
              <span>Redacted Dossier Preview</span>
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                marginTop: 14,
                fontSize: 24,
                fontWeight: 700,
                letterSpacing: '-0.02em',
                whiteSpace: 'nowrap',
              }}
            >
              <span style={{ color: '#9A5218' }}>Dual Timezone</span>
              <span style={{ color: '#8C95A4', fontSize: 18 }}>·</span>
              <span style={{ color: '#12161E' }}>Multi-Screen Desktop</span>
            </div>

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                marginTop: 18,
                fontSize: 15,
                lineHeight: 1.5,
                color: '#5A6475',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 12.5, fontWeight: 700, color: '#8C95A4', marginRight: 4 }}>
                  01
                </span>
                <span>Spotted</span>
                <span style={{ color: '#12161E', fontWeight: 700 }}>HiDPI &amp; multi-monitor</span>
                <span>with dark mode active.</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span style={{ fontSize: 12.5, fontWeight: 700, color: '#8C95A4', marginRight: 5 }}>
                  02
                </span>
                <span>Running an</span>
                <span style={{ color: '#12161E', fontWeight: 700 }}>ad blocker</span>
                <span>— render &amp; fonts stay stable.</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span style={{ fontSize: 12.5, fontWeight: 700, color: '#9A5218', marginRight: 5 }}>
                  03
                </span>
                <span>Exit IP is in</span>
                <span style={{ color: '#9A5218', fontWeight: 700 }}>yesterday</span>
                <span>while browser is in</span>
                <span style={{ color: '#9A5218', fontWeight: 700 }}>today.</span>
              </div>
            </div>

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
                <span style={{ fontSize: 12, color: '#626C7D' }}>Readable Signals</span>
                <span style={{ fontSize: 24, fontWeight: 700, color: '#12161E', marginTop: 4 }}>
                  42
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
                <span style={{ fontSize: 12, color: '#626C7D' }}>Local Entropy</span>
                <span style={{ fontSize: 24, fontWeight: 700, color: '#18646B', marginTop: 4 }}>
                  ~18.4 bits
                </span>
                <span style={{ fontSize: 11.5, color: '#8C95A4', marginTop: 8 }}>0 uploaded</span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', width: 144 }}>
                <span style={{ fontSize: 12, color: '#626C7D' }}>IP Purity</span>
                <span style={{ fontSize: 24, fontWeight: 700, color: '#1F5F7A', marginTop: 4 }}>
                  74 / 100
                </span>
                <span style={{ fontSize: 11.5, color: '#1B6B50', marginTop: 8 }}>0 channel leaks</span>
              </div>
            </div>
          </div>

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
            <span>ipqc.cc/en</span>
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
