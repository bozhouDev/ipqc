import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { getLegacyEntryRedirect, middleware } from './middleware';

describe('legacy entry redirects', () => {
  it('redirects the observed full-width parenthesis IPQC typo to the home page', () => {
    expect(getLegacyEntryRedirect('/%EF%BC%88IPQC')).toBe('/');
    expect(getLegacyEntryRedirect('/（IPQC')).toBe('/');
  });

  it('redirects observed Claude misspellings and capitalization to the canonical route', () => {
    for (const pathname of ['/Claude', '/CLAUDE', '/cdlaude']) {
      expect(getLegacyEntryRedirect(pathname)).toBe('/claude');
    }
  });

  it('does not redirect the canonical Claude path or unrelated paths', () => {
    for (const pathname of ['/claude', '/claude/extra', '/unknown', '/%ZZ']) {
      expect(getLegacyEntryRedirect(pathname)).toBeNull();
    }
  });

  it('returns a permanent redirect for the exact variants without redirecting /claude to itself', () => {
    const response = middleware(new NextRequest('https://ipqc.cc/Claude?from=typo'));
    expect(response?.status).toBe(308);
    expect(response?.headers.get('location')).toBe('https://ipqc.cc/claude?from=typo');

    const canonicalResponse = middleware(new NextRequest('https://ipqc.cc/claude'));
    expect(canonicalResponse?.status).toBe(200);
    expect(canonicalResponse?.headers.get('location')).toBeNull();
  });
});
