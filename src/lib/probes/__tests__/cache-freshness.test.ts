import { describe, expect, it } from 'vitest';
import {
  formatCompletedAgeEn,
  formatCompletedAgeZh,
} from '../cache-freshness';

describe('cache-freshness formatting helpers', () => {
  const baseMs = Date.parse('2026-12-17T08:00:00.000Z');

  it('formats Chinese live and cached completion ages at minute boundaries', () => {
    expect(formatCompletedAgeZh(baseMs, baseMs, false)).toBe('检测完成 · 刚刚');
    expect(formatCompletedAgeZh(baseMs, baseMs + 59_999, false)).toBe('检测完成 · 刚刚');
    expect(formatCompletedAgeZh(baseMs, baseMs, true)).toBe('上次检测 · 刚刚');
    expect(formatCompletedAgeZh(baseMs, baseMs + 59_999, true)).toBe('上次检测 · 刚刚');

    expect(formatCompletedAgeZh(baseMs, baseMs + 60_000, false)).toBe('上次检测 · 1 分钟前');
    expect(formatCompletedAgeZh(baseMs, baseMs + 60_000, true)).toBe('上次检测 · 1 分钟前');
    expect(formatCompletedAgeZh(baseMs, baseMs + 5 * 60_000 + 30_000, true)).toBe(
      '上次检测 · 5 分钟前',
    );
    expect(formatCompletedAgeZh(baseMs, baseMs + 9 * 60_000, false)).toBe('上次检测 · 9 分钟前');
  });

  it('formats English live and cached completion ages at minute boundaries', () => {
    expect(formatCompletedAgeEn(baseMs, baseMs, false)).toBe('Scan complete · just now');
    expect(formatCompletedAgeEn(baseMs, baseMs + 59_999, false)).toBe(
      'Scan complete · just now',
    );
    expect(formatCompletedAgeEn(baseMs, baseMs, true)).toBe('Last checked · just now');
    expect(formatCompletedAgeEn(baseMs, baseMs + 59_999, true)).toBe('Last checked · just now');

    expect(formatCompletedAgeEn(baseMs, baseMs + 60_000, false)).toBe('Last checked · 1 min ago');
    expect(formatCompletedAgeEn(baseMs, baseMs + 60_000, true)).toBe('Last checked · 1 min ago');
    expect(formatCompletedAgeEn(baseMs, baseMs + 5 * 60_000 + 30_000, true)).toBe(
      'Last checked · 5 min ago',
    );
    expect(formatCompletedAgeEn(baseMs, baseMs + 9 * 60_000, false)).toBe(
      'Last checked · 9 min ago',
    );
  });

  it('clamps clock skew and guards non-finite timestamps', () => {
    expect(formatCompletedAgeZh(baseMs + 30_000, baseMs, true)).toBe('上次检测 · 刚刚');
    expect(formatCompletedAgeEn(baseMs + 30_000, baseMs, false)).toBe('Scan complete · just now');
    expect(formatCompletedAgeZh(Number.NaN, baseMs, false)).toBe('检测完成 · 刚刚');
    expect(formatCompletedAgeEn(baseMs, Number.POSITIVE_INFINITY, true)).toBe(
      'Last checked · just now',
    );
  });
});
