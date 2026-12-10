import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  collectBrowserAuthenticitySignals,
  detectPlatformConsistency,
  fnv1aHash,
  parseOsAndBrowser,
} from '../browser-signals';

describe('browser-signals', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('fnv1aHash', () => {
    it('returns deterministic 8-hex-char FNV-1a digests matching reference vectors', () => {
      expect(fnv1aHash('')).toBe('811c9dc5');
      expect(fnv1aHash('foobar')).toBe('bf9cf968');
      expect(fnv1aHash('ipqc-test')).toMatch(/^[0-9a-f]{8}$/);
      expect(fnv1aHash('ipqc-test')).toBe(fnv1aHash('ipqc-test'));
      expect(fnv1aHash('ipqc-test-a')).not.toBe(fnv1aHash('ipqc-test-b'));
    });
  });

  describe('detectPlatformConsistency', () => {
    it('treats legitimate macOS Apple Silicon, Windows 64-bit, Linux, iOS, and Android combos as consistent', () => {
      const macUa =
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
      expect(detectPlatformConsistency(macUa, 'MacIntel', 'macOS')).toEqual({
        status: 'consistent',
        detail: null,
      });

      const winUa =
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
      expect(detectPlatformConsistency(winUa, 'Win32', 'Windows')).toEqual({
        status: 'consistent',
        detail: null,
      });

      const linuxUa =
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
      expect(detectPlatformConsistency(linuxUa, 'Linux x86_64', 'Linux')).toEqual({
        status: 'consistent',
        detail: null,
      });

      const androidUa =
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
      expect(detectPlatformConsistency(androidUa, 'Linux armv8l', 'Android')).toEqual({
        status: 'consistent',
        detail: null,
      });

      const iosUa =
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
      expect(detectPlatformConsistency(iosUa, 'iPhone', null)).toEqual({
        status: 'consistent',
        detail: null,
      });
    });

    it('flags OS spoofing contradictions between UA, navigator.platform, and userAgentData.platform', () => {
      const winUa =
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
      const macPlatform = detectPlatformConsistency(winUa, 'MacIntel');
      expect(macPlatform.status).toBe('mismatch');
      expect(macPlatform.detail).toContain('Windows');
      expect(macPlatform.detail).toContain('MacIntel');

      const linuxPlatform = detectPlatformConsistency(winUa, 'Linux x86_64');
      expect(linuxPlatform.status).toBe('mismatch');
      expect(linuxPlatform.detail).toContain('Linux x86_64');

      const macUa =
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
      const winPlatform = detectPlatformConsistency(macUa, 'Win32');
      expect(winPlatform.status).toBe('mismatch');
      expect(winPlatform.detail).toContain('macOS');
      expect(winPlatform.detail).toContain('Win32');

      const uaDataMismatch = detectPlatformConsistency(winUa, 'Win32', 'macOS');
      expect(uaDataMismatch.status).toBe('mismatch');
      expect(uaDataMismatch.detail).toContain('userAgentData.platform');
    });

    it('returns unknown when OS or platform signals are missing', () => {
      expect(detectPlatformConsistency('', 'MacIntel')).toEqual({
        status: 'unknown',
        detail: null,
      });
      expect(
        detectPlatformConsistency('Mozilla/5.0 (Windows NT 10.0)', '', null),
      ).toEqual({
        status: 'unknown',
        detail: null,
      });
    });
  });

  describe('parseOsAndBrowser', () => {
    it('parses common desktop and mobile user agents cleanly', () => {
      expect(
        parseOsAndBrowser(
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        ),
      ).toEqual({ osLabel: 'macOS', browserLabel: 'Chrome 131' });

      expect(
        parseOsAndBrowser(
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.51',
        ),
      ).toEqual({ osLabel: 'Windows', browserLabel: 'Edge 131' });

      expect(
        parseOsAndBrowser(
          'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0',
        ),
      ).toEqual({ osLabel: 'Linux', browserLabel: 'Firefox 132' });

      expect(
        parseOsAndBrowser(
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1',
        ),
      ).toEqual({ osLabel: 'iOS', browserLabel: 'Safari 17.6' });

      expect(
        parseOsAndBrowser(
          'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
        ),
      ).toEqual({ osLabel: 'Android', browserLabel: 'Chrome 130' });

      expect(parseOsAndBrowser('')).toEqual({
        osLabel: 'Unknown',
        browserLabel: 'Unknown',
      });
    });
  });

  describe('collectBrowserAuthenticitySignals', () => {
    it('returns safe SSR defaults when window is undefined', async () => {
      vi.stubGlobal('window', undefined);
      const signals = await collectBrowserAuthenticitySignals();

      expect(signals).toEqual({
        geolocationPermission: 'unsupported',
        webdriver: false,
        headlessHints: [],
        platformConsistency: 'unknown',
        platformMismatchDetail: null,
        osLabel: 'Unknown',
        browserLabel: 'Unknown',
        cookieEnabled: false,
        hardwareConcurrency: null,
        deviceMemory: null,
        webglRenderer: null,
        canvasHash: null,
        webglHash: null,
        canvasConsistent: null,
        audioConsistent: null,
        webgpuInfo: null,
      });
    });

    it('collects permissions, webdriver, headless hints, WebGL renderer, and Canvas hash in mocked browser', async () => {
      const mock2dCtx = {
        textBaseline: '',
        fillStyle: '',
        font: '',
        fillRect: vi.fn(),
        fillText: vi.fn(),
        beginPath: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
      };
      const mockGlCtx = {
        RENDERER: 0x1f01,
        VENDOR: 0x1f00,
        VERSION: 0x1f02,
        SHADING_LANGUAGE_VERSION: 0x8b8c,
        getExtension: vi.fn((name: string) =>
          name === 'WEBGL_debug_renderer_info'
            ? {
                UNMASKED_RENDERER_WEBGL: 0x9246,
                UNMASKED_VENDOR_WEBGL: 0x9245,
              }
            : null,
        ),
        getParameter: vi.fn((param: number) => {
          if (param === 0x9246) return 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)';
          if (param === 0x9245) return 'Google Inc. (Apple)';
          if (param === 0x1f02) return 'WebGL 1.0';
          if (param === 0x8b8c) return 'WebGL GLSL ES 1.0';
          return null;
        }),
      };

      vi.stubGlobal('window', { __playwright: true });
      vi.stubGlobal('navigator', {
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36',
        platform: 'MacIntel',
        webdriver: true,
        cookieEnabled: true,
        hardwareConcurrency: 8,
        deviceMemory: 16,
        userAgentData: { platform: 'macOS' },
        permissions: {
          query: vi.fn(async () => ({ state: 'prompt' })),
        },
      });
      vi.stubGlobal('document', {
        createElement: vi.fn(() => ({
          width: 0,
          height: 0,
          getContext: vi.fn((type: string) => {
            if (type === '2d') return mock2dCtx;
            if (type === 'webgl') return mockGlCtx;
            return null;
          }),
          toDataURL: vi.fn(
            () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk',
          ),
        })),
      });

      const signals = await collectBrowserAuthenticitySignals();
      expect(signals.geolocationPermission).toBe('prompt');
      expect(signals.webdriver).toBe(true);
      expect(signals.headlessHints).toContain('HeadlessChrome');
      expect(signals.headlessHints).toContain('Playwright');
      expect(signals.platformConsistency).toBe('consistent');
      expect(signals.platformMismatchDetail).toBeNull();
      expect(signals.osLabel).toBe('macOS');
      expect(signals.browserLabel).toBe('HeadlessChrome 131');
      expect(signals.cookieEnabled).toBe(true);
      expect(signals.hardwareConcurrency).toBe(8);
      expect(signals.deviceMemory).toBe(16);
      expect(signals.webglRenderer).toContain('Apple M3');
      expect(signals.canvasHash).toMatch(/^[0-9a-f]{8}$/);
      expect(signals.webglHash).toMatch(/^[0-9a-f]{8}$/);
    });

    it('falls back gracefully when permissions timeout, WebGL debug ext throws, and canvas is blocked', async () => {
      vi.stubGlobal('window', {});
      vi.stubGlobal('navigator', {
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
        platform: 'MacIntel',
        webdriver: false,
        cookieEnabled: false,
        permissions: {
          query: vi.fn(() => new Promise(() => {})), // never resolves -> hits 300ms timeout
        },
      });
      vi.stubGlobal('document', {
        createElement: vi.fn(() => ({
          getContext: vi.fn((type: string) => {
            if (type === '2d') throw new Error('canvas blocked');
            if (type === 'webgl') {
              return {
                RENDERER: 1,
                VENDOR: 2,
                VERSION: 3,
                SHADING_LANGUAGE_VERSION: 4,
                getExtension: () => {
                  throw new Error('blocked');
                },
                getParameter: (p: number) => (p === 1 ? 'WebKit WebGL' : p === 2 ? 'WebKit' : null),
              };
            }
            return null;
          }),
        })),
      });

      const signals = await collectBrowserAuthenticitySignals();
      expect(signals.geolocationPermission).toBe('unsupported');
      expect(signals.platformConsistency).toBe('mismatch');
      expect(signals.platformMismatchDetail).toContain('MacIntel');
      expect(signals.canvasHash).toBeNull();
      expect(signals.canvasConsistent).toBeNull();
      expect(signals.audioConsistent).toBeNull();
      expect(signals.webgpuInfo).toBeNull();
      expect(signals.webglRenderer).toBe('WebKit WebGL');
      expect(signals.webglHash).toMatch(/^[0-9a-f]{8}$/);
    });

    it('detects Canvas 2D and OfflineAudioContext twice-same-params consistency and reads WebGPU basic info safely', async () => {
      const mock2dCtx = {
        textBaseline: '',
        fillStyle: '',
        font: '',
        fillRect: vi.fn(),
        fillText: vi.fn(),
        beginPath: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
      };
      let canvasDrawCount = 0;
      class MockOfflineAudioContext {
        destination = {};
        createOscillator() {
          return {
            type: 'sine',
            frequency: { value: 440, setValueAtTime: vi.fn() },
            connect: vi.fn(),
            start: vi.fn(),
          };
        }
        createDynamicsCompressor() {
          return {
            threshold: { setValueAtTime: vi.fn() },
            knee: { setValueAtTime: vi.fn() },
            ratio: { setValueAtTime: vi.fn() },
            attack: { setValueAtTime: vi.fn() },
            release: { setValueAtTime: vi.fn() },
            connect: vi.fn(),
          };
        }
        async startRendering() {
          const samples = new Float32Array(128).fill(0.25);
          return { getChannelData: () => samples };
        }
      }

      vi.stubGlobal('window', {
        OfflineAudioContext: MockOfflineAudioContext,
      });
      vi.stubGlobal('navigator', {
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
        platform: 'MacIntel',
        webdriver: false,
        cookieEnabled: true,
        gpu: {
          requestAdapter: vi.fn(async () => ({
            info: {
              vendor: 'apple',
              architecture: 'metal-3',
              isFallbackAdapter: false,
            },
          })),
        },
      });
      vi.stubGlobal('document', {
        createElement: vi.fn(() => ({
          width: 0,
          height: 0,
          getContext: vi.fn((type: string) => (type === '2d' ? mock2dCtx : null)),
          toDataURL: vi.fn(() => {
            canvasDrawCount += 1;
            // 两次调用返回不同像素串，模拟随机噪声防指纹扩展
            return `data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ_${canvasDrawCount}`;
          }),
        })),
      });

      const signals = await collectBrowserAuthenticitySignals();
      expect(signals.canvasConsistent).toBe(false);
      expect(signals.audioConsistent).toBe(true);
      expect(signals.webgpuInfo).toEqual({
        supported: true,
        vendor: 'apple',
        architecture: 'metal-3',
        isFallbackAdapter: false,
      });
    });

    it('degrades audio and WebGPU probes to null on 300ms timeout or randomization mismatch', async () => {
      let audioCall = 0;
      class NoisyOfflineAudioContext {
        destination = {};
        createOscillator() {
          return {
            type: 'sine',
            frequency: { value: 440, setValueAtTime: vi.fn() },
            connect: vi.fn(),
            start: vi.fn(),
          };
        }
        async startRendering() {
          audioCall += 1;
          const samples = new Float32Array(128).fill(audioCall === 1 ? 0.11 : 0.99);
          return { getChannelData: () => samples };
        }
      }

      vi.stubGlobal('window', {
        OfflineAudioContext: NoisyOfflineAudioContext,
      });
      vi.stubGlobal('navigator', {
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
        platform: 'Win32',
        gpu: {
          requestAdapter: vi.fn(() => new Promise(() => {})), // hangs -> 300ms timeout
        },
      });
      vi.stubGlobal('document', {
        createElement: vi.fn(() => ({
          getContext: vi.fn(() => ({
            textBaseline: '',
            fillStyle: '',
            font: '',
            fillRect: vi.fn(),
            fillText: vi.fn(),
            beginPath: vi.fn(),
            arc: vi.fn(),
            fill: vi.fn(),
          })),
          toDataURL: vi.fn(
            () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk',
          ),
        })),
      });

      const signals = await collectBrowserAuthenticitySignals();
      expect(signals.canvasConsistent).toBe(true);
      expect(signals.audioConsistent).toBe(false);
      expect(signals.webgpuInfo).toBeNull();
    });
  });
});
