#!/usr/bin/env node
/**
 * 依据 SIL OFL 1.1 许可从 Google Fonts 拉取仅包含 OG 卡片所需字符集的
 * Noto Sans SC 500 / 700 子集 TTF 字体，输出到 src/lib/og/fonts/。
 *
 * 运行方式：node scripts/build-og-fonts.mjs
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, '..');
const OUT_DIR = join(ROOT_DIR, 'src', 'lib', 'og', 'fonts');

const RENDER_OG_PATH = join(ROOT_DIR, 'src', 'lib', 'og', 'render-og.tsx');
const FINGERPRINT_OG_PATH = join(ROOT_DIR, 'src', 'app', 'browser-fingerprint-test', 'opengraph-image.tsx');
const SCORE_PREVIEW_PATH = join(ROOT_DIR, 'src', 'lib', 'og', 'score-preview.tsx');
const RULES_META_PATH = join(ROOT_DIR, 'src', 'lib', 'scoring', 'rules-metadata.ts');
const AI_RULES_PATH = join(ROOT_DIR, 'src', 'lib', 'scoring', 'ai-risk-rules.ts');

const EXTRA_SYMBOLS = '，。·：；！？（）【】「」『』、—–…•✓×→←⇄≤≥';

function extractSection(content, startMarker, endMarker) {
  const start = content.indexOf(startMarker);
  if (start === -1) return content;
  const end = content.indexOf(endMarker, start);
  return end === -1 ? content.slice(start) : content.slice(start, end);
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
}

function collectRequiredText(sources) {
  const chars = new Set();

  // 全部可打印 ASCII（空格、字母、数字、常见符号）
  for (let code = 0x20; code <= 0x7e; code += 1) {
    chars.add(String.fromCharCode(code));
  }

  for (const ch of EXTRA_SYMBOLS) {
    chars.add(ch);
  }

  // 提取 OG 渲染模板与分档元数据中的全部非 ASCII 字符
  for (const content of sources) {
    for (const ch of stripComments(content)) {
      if (ch.charCodeAt(0) > 0x7e && !/\s/.test(ch)) {
        chars.add(ch);
      }
    }
  }

  return Array.from(chars).sort().join('');
}

async function fetchSubsetCss(text) {
  const url = new URL('https://fonts.googleapis.com/css2');
  url.searchParams.set('family', 'Noto Sans SC:wght@500;700');
  url.searchParams.set('text', text);

  // 不伪装现代浏览器 UA，确保 Google Fonts 返回 Satori 原生支持的 TTF (format('truetype'))
  const response = await fetch(url, {
    headers: {
      'User-Agent': 'node-fetch/1.0',
    },
  });

  if (!response.ok) {
    throw new Error(`Google Fonts CSS request failed: ${response.status} ${response.statusText}`);
  }
  return response.text();
}

function parseTtfUrls(css) {
  const urls = new Map();
  const blocks = css.split('@font-face').slice(1);
  for (const block of blocks) {
    const weightMatch = block.match(/font-weight:\s*(\d+)/);
    const urlMatch = block.match(/src:\s*url\(([^)]+)\)\s*format\('truetype'\)/);
    if (weightMatch && urlMatch) {
      urls.set(Number(weightMatch[1]), urlMatch[1].replace(/^['"]|['"]$/g, ''));
    }
  }
  return urls;
}

async function main() {
  const [renderOgSource, fingerprintOgSource, scorePreviewSource, rulesMetaSource, aiRulesSource] =
    await Promise.all([
      readFile(RENDER_OG_PATH, 'utf8'),
      readFile(FINGERPRINT_OG_PATH, 'utf8'),
      readFile(SCORE_PREVIEW_PATH, 'utf8'),
      readFile(RULES_META_PATH, 'utf8'),
      readFile(AI_RULES_PATH, 'utf8'),
    ]);
  const scoringTiersSection = extractSection(
    rulesMetaSource,
    'export const SCORING_TIERS',
    '] as const;',
  );
  const aiTiersSection = extractSection(
    aiRulesSource,
    'export const AI_RISK_TIERS',
    '] as const;',
  );
  const text = collectRequiredText([
    renderOgSource,
    fingerprintOgSource,
    scorePreviewSource,
    scoringTiersSection,
    aiTiersSection,
  ]);
  console.log(`Collected ${text.length} unique characters for Noto Sans SC subset.`);

  const css = await fetchSubsetCss(text);
  const ttfUrls = parseTtfUrls(css);

  for (const weight of [500, 700]) {
    const fontUrl = ttfUrls.get(weight);
    if (!fontUrl) {
      throw new Error(`Missing truetype font URL for weight ${weight} in Google Fonts CSS:\n${css}`);
    }
    const res = await fetch(fontUrl);
    if (!res.ok) {
      throw new Error(`Failed to download weight ${weight} TTF: ${res.status} ${res.statusText}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength < 1024 || buf.byteLength > 250 * 1024) {
      throw new Error(`Unexpected font byteLength for weight ${weight}: ${buf.byteLength}`);
    }

    await mkdir(OUT_DIR, { recursive: true });
    const outPath = join(OUT_DIR, `noto-sans-sc-${weight}.ttf`);
    await writeFile(outPath, buf);
    console.log(`Saved ${outPath} (${(buf.byteLength / 1024).toFixed(1)} KB)`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
