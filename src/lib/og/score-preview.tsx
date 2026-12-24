import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SCORING_CONSTANTS, SCORING_TIERS } from '@/lib/scoring/rules-metadata';

const edge = '1px solid #E1E7E9';
const muted = '#687586';
const ink = '#101418';
const emerald = '#047857';

// ImageResponse 没有浏览器画布。这两张透明底图由网站的 WebGL 水面和 2D 光环合成，
// 取 settled 状态 t=1.45s（绿色脉冲 0.72，蓝色 0.75）；文字单独排版，保留清晰的分数和本地化档位。
export function ScoreOrb({ score, label, sky = false }: { score: number; label?: string; sky?: boolean }) {
  const size = label ? 310 : 112;
  const png = readFileSync(join(process.cwd(), 'src/lib/og', sky ? 'orb-sky.png' : 'orb-emerald.png'));
  return (
    <div style={{
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      position: 'relative', width: size, height: size, paddingBottom: size * 0.055,
      color: sky ? '#0369A1' : emerald, fontWeight: 700,
    }}>
      <img
        src={`data:image/png;base64,${png.toString('base64')}`} alt="" width={size} height={size}
        style={{ position: 'absolute', left: 0, top: 0 }}
      />
      <span style={{ fontSize: label ? 92 : 38, lineHeight: 1, letterSpacing: '-0.045em' }}>{score}</span>
      {label && <span style={{ fontSize: 27, marginTop: 10 }}>{label}</span>}
    </div>
  );
}

const sample = {
  zh: {
    title: 'IP 纯净度检测与查询',
    tagline: '打开即测 · 免登录 · 评分公开',
    heading: 'IP 质检身份页',
    demo: '示例报告',
    grade: SCORING_TIERS[0].shortLabel,
    country: '美国',
    summary: '美国原生家宽 IP，未命中公开黑名单',
    facts: [
      ['网络类型', '住宅宽带'], ['原生 / 广播', '原生 · US'], ['黑名单', '未命中'],
      ['多库定位', '3 库一致'], ['代理 / VPN / Tor', '未见标记'], ['同网段邻居', '0 / 256 标记'],
    ],
  },
  en: {
    title: 'IP Purity Check',
    tagline: 'Instant results · No sign-up · Public scoring',
    heading: 'IP identity',
    demo: 'Sample report',
    grade: 'Pure',
    country: 'United States',
    summary: 'US residential IP with no blocklist hits',
    facts: [
      ['Network type', 'Residential'], ['IP origin', 'Native · US'], ['Blocklists', 'No hits'],
      ['Geolocation', '3 sources agree'], ['Proxy / VPN / Tor', 'No flags'], ['Subnet neighbors', '0 / 256 flagged'],
    ],
  },
} as const;

// 公开分享只用固定的脱敏示例，绝不把当前访客的检测结果带进图片。
export function HomePreview({ locale }: { locale: keyof typeof sample }) {
  const copy = sample[locale];
  const logo = readFileSync(join(process.cwd(), 'public/icon.svg'));
  return (
    <div style={{
      display: 'flex', flexDirection: 'column', width: '100%', height: '100%',
      backgroundColor: '#F5F7F9', color: ink, fontFamily: '"Noto Sans SC"',
      backgroundImage: 'radial-gradient(circle at 28% 0%, rgba(16,185,129,0.13), rgba(16,185,129,0) 58%), radial-gradient(circle at 98% 88%, rgba(56,189,248,0.09), rgba(56,189,248,0) 48%)',
      padding: '52px 56px 0',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', height: 64, padding: '0 18px' }}>
        <img src={`data:image/svg+xml;base64,${logo.toString('base64')}`} width={48} height={48} alt="" />
        <div style={{ display: 'flex', alignItems: 'center', fontSize: 36, fontWeight: 700, marginLeft: 12, letterSpacing: '-0.035em' }}>
          <span>ipqc</span><span style={{ color: muted }}>.cc</span>
        </div>
        <div style={{ width: 2, height: 38, backgroundColor: '#BFCECD', margin: '0 26px' }} />
        <span style={{ fontSize: 46, letterSpacing: '-0.035em', fontWeight: 700 }}>{copy.title}</span>
        <span style={{ marginLeft: 'auto', color: '#475663', fontSize: locale === 'zh' ? 21 : 18 }}>{copy.tagline}</span>
      </div>

      {/* 底部留给社交平台叠加的链接标题。 */}
      <div style={{
        display: 'flex', marginTop: 34, backgroundColor: '#FFFFFF', border: edge,
        borderRadius: 28, overflow: 'hidden', boxShadow: '0 16px 36px -14px rgba(23, 59, 59, 0.14)',
      }}>
        <div style={{
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          width: 350, borderRight: edge, backgroundImage: 'linear-gradient(150deg, #DAF6EE, #F9FCFB 82%)',
        }}>
          <ScoreOrb score={SCORING_CONSTANTS.baseScore} label={copy.grade} />
          <span style={{ fontSize: 19, color: '#54636D' }}>
            {locale === 'zh'
              ? `满分 ${SCORING_CONSTANTS.baseScore}  ·  当前档 ${SCORING_TIERS[0].range}`
              : `Out of ${SCORING_CONSTANTS.baseScore}  ·  ${SCORING_TIERS[0].range}`}
          </span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
          <div style={{ display: 'flex', flexDirection: 'column', padding: '24px 32px 26px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: muted, fontSize: 19 }}>
              <span>{copy.heading}</span>
              <span style={{ color: '#526271', fontSize: 17, borderRadius: 8, backgroundColor: '#F0F4F6', padding: '4px 12px' }}>{copy.demo}</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', marginTop: 9 }}>
              <span style={{ fontSize: 41, fontWeight: 700, lineHeight: 1.2 }}>203.0.***.42</span>
              <span style={{ fontSize: 21, color: '#536171', marginLeft: 22 }}>{copy.country} · San Jose</span>
            </div>
            <span style={{ marginTop: 12, fontWeight: 700, fontSize: 28, lineHeight: 1.4 }}>{copy.summary}</span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap' }}>
            {copy.facts.map(([key, value], i) => (
              <div key={key} style={{
                width: '33.33%', height: 97, display: 'flex', flexDirection: 'column', justifyContent: 'center',
                paddingLeft: 30, borderTop: edge, borderLeft: i % 3 ? edge : 'none',
              }}>
                <span style={{ color: muted, fontSize: 18 }}>{key}</span>
                <div style={{ display: 'flex', alignItems: 'center', marginTop: 6 }}>
                  <div style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: '#10B981', marginRight: 10 }} />
                  <span style={{ fontWeight: 700, color: emerald, fontSize: 22 }}>{value}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
