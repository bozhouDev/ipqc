import { describe, expect, it } from 'vitest';
import renderFingerprintOg from '@/app/browser-fingerprint-test/opengraph-image';
import renderEnFingerprintOg from '@/app/en/browser-fingerprint-test/opengraph-image';
import {
  buildEnglishEvidenceList,
  buildEnglishMarkdown,
  buildEnglishPosterData,
  buildEnglishVsPayload,
} from '@/lib/en/fingerprint-en';
import {
  buildFingerprintDossier,
  collectLocalFingerprintSnapshot,
} from '@/lib/probes/fingerprint-profile';
import { makeReport } from '@/lib/purity/__tests__/fixtures';
import {
  buildRedactedMarkdown,
  buildRedactedPosterData,
  buildVsPayload,
  decodeVsHash,
  encodeVsHash,
} from '../poster-renderer';

describe('fingerprint poster-renderer & #vs= codec', () => {
  it('strictly redacts IP, city, and hashes from poster data, markdown, and #vs= payload', async () => {
    const local = await collectLocalFingerprintSnapshot();
    const report = makeReport({
      ip: '198.51.100.42',
    });
    const dossier = buildFingerprintDossier(local, { ipReport: report });

    const poster = buildRedactedPosterData(dossier, { hideDeviceDetails: false });
    const posterHidden = buildRedactedPosterData(dossier, { hideDeviceDetails: true });
    const md = buildRedactedMarkdown(dossier);
    const vs = buildVsPayload(dossier);
    const encoded = encodeVsHash(vs);
    const decoded = decodeVsHash(`https://ipqc.cc/browser-fingerprint-test${encoded}`);

    expect(decoded).toEqual(vs);
    expect(encoded.startsWith('#vs=')).toBe(true);
    expect(poster.lines).toHaveLength(3);
    expect(poster.tags.length).toBeGreaterThanOrEqual(2);
    expect(poster.tags.length).toBeLessThanOrEqual(3);

    for (const serialized of [
      JSON.stringify(poster),
      JSON.stringify(posterHidden),
      md,
      JSON.stringify(vs),
    ]) {
      expect(serialized).not.toContain('198.51.100.42');
      expect(serialized).not.toContain(local.fpid);
      expect(serialized).not.toContain(local.hwid);
    }
  });

  it('safely rejects malformed #vs= hashes', () => {
    expect(decodeVsHash('')).toBeNull();
    expect(decodeVsHash('#vs=not-valid-base64!!!')).toBeNull();
    expect(decodeVsHash('#vs=e30')).toBeNull();
  });

  it('renders the eye-free v4 opengraph-image PNG cleanly (ZH & EN)', async () => {
    for (const fn of [renderFingerprintOg, renderEnFingerprintOg]) {
      const res = await fn();
      expect(res.status).toBe(200);
      const buf = Buffer.from(await res.arrayBuffer());
      expect(buf.byteLength).toBeGreaterThan(5000);
      expect(buf[0]).toBe(0x89);
      expect(buf[1]).toBe(0x50);
      expect(buf[2]).toBe(0x4e);
      expect(buf[3]).toBe(0x47);
    }
  });

  it('produces zero-CJK, strictly redacted English poster, markdown, evidence, and #vs= payload', async () => {
    const local = await collectLocalFingerprintSnapshot();
    const report = makeReport({ ip: '198.51.100.42' });
    const dossier = buildFingerprintDossier(local, { ipReport: report });

    const poster = buildEnglishPosterData(dossier, { hideDeviceDetails: false });
    const posterHidden = buildEnglishPosterData(dossier, { hideDeviceDetails: true });
    const md = buildEnglishMarkdown(dossier);
    const vs = buildEnglishVsPayload(dossier);
    const evidence = buildEnglishEvidenceList(dossier, local, {
      ipReport: report,
      webrtc: null,
      dns: null,
      egress: null,
    });

    expect(evidence.length).toBeGreaterThanOrEqual(24);
    expect(decodeVsHash(`https://ipqc.cc/en/browser-fingerprint-test${encodeVsHash(vs)}`)).toEqual(
      vs,
    );

    const evidenceJson = JSON.stringify(evidence);
    expect(evidenceJson).not.toMatch(/[\u4e00-\u9fff]/);
    expect(evidenceJson).not.toContain('198.51.100.42');

    for (const serialized of [
      JSON.stringify(poster),
      JSON.stringify(posterHidden),
      md,
      JSON.stringify(vs),
    ]) {
      expect(serialized).not.toMatch(/[\u4e00-\u9fff]/);
      expect(serialized).not.toContain('198.51.100.42');
      expect(serialized).not.toContain(local.fpid);
      expect(serialized).not.toContain(local.hwid);
    }
  });
});
