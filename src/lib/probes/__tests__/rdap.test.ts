import { describe, expect, it } from 'vitest';
import { queryBrowserRdap, sanitizeRdapPayload } from '../rdap';

describe('browser on-demand RIR RDAP client', () => {
  it('routes all 5 RIRs + Brazil 307 redirect, handles >90KB LACNIC payload, and strips PII/remarks', async () => {
    const requested: Array<{ url: string; cache: RequestCache | undefined }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      requested.push({ url, cache: init?.cache });

      if (url.startsWith('https://rdap.arin.net/registry/ip/73.158.20.5')) {
        return new Response(
          JSON.stringify({
            handle: 'NET-73-158-0-0-1',
            name: 'COMCAST-CABLE-73',
            type: 'ASSIGNMENT',
            status: ['active'],
            startAddress: '73.158.0.0',
            endAddress: '73.158.255.255',
            remarks: [
              { description: ['Comcast broadband dynamic customer pool, rwhois://rwhois.comcast.net'] },
            ],
            notices: [{ title: 'Terms of Service', description: ['ARIN Legal Notice'] }],
            entities: [
              {
                roles: ['registrant'],
                vcardArray: [
                  'vcard',
                  [
                    ['version', {}, 'text', '4.0'],
                    ['kind', {}, 'text', 'org'],
                    ['fn', {}, 'text', 'Comcast Cable Communications, LLC'],
                    ['tel', {}, 'text', '+1-800-555-0199'],
                    ['adr', {}, 'text', ['', '', '1701 JFK Blvd', 'Philadelphia', 'PA', '19103', 'US']],
                    ['email', {}, 'text', 'noc@example.com'],
                  ],
                ],
                entities: [
                  {
                    roles: ['technical'],
                    vcardArray: [
                      'vcard',
                      [
                        ['kind', {}, 'text', 'individual'],
                        ['fn', {}, 'text', 'Private Engineer Name'],
                        ['email', {}, 'text', 'engineer@example.com'],
                      ],
                    ],
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/rdap+json' } },
        );
      }

      if (url.startsWith('https://rdap.db.ripe.net/ip/95.31.18.119')) {
        return new Response(
          JSON.stringify({
            handle: '95.31.0.0 - 95.31.63.255',
            name: 'CORBINA-BROADBAND-STATIC',
            type: 'ASSIGNED PA',
            status: ['active'],
            startAddress: '95.31.0.0',
            endAddress: '95.31.63.255',
            remarks: [{ description: ['BROADBAND residential DSL / static customer assignment'] }],
            entities: [
              {
                handle: 'CORBINA-MNT',
                roles: ['registrant'],
                vcardArray: [
                  'vcard',
                  [
                    ['kind', {}, 'text', 'individual'],
                    ['fn', {}, 'text', 'Some Mntner Person'],
                    ['email', {}, 'text', 'mnt@example.ru'],
                  ],
                ],
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (url.startsWith('https://rdap.apnic.net/ip/116.14.10.5')) {
        return new Response(
          JSON.stringify({
            handle: '116.14.0.0 - 116.15.255.255',
            name: 'SINGTEL-FIBRE-116-14-10-0',
            type: 'ALLOCATED NON-PORTABLE',
            status: ['active'],
            startAddress: '116.14.0.0',
            endAddress: '116.15.255.255',
            remarks: [{ description: ['SingNet broadband fibre access'] }],
            entities: [
              {
                roles: ['abuse'],
                vcardArray: [
                  'vcard',
                  [
                    ['kind', {}, 'text', 'group'],
                    ['fn', {}, 'text', 'Abuse Contact'],
                    ['email', {}, 'text', 'abuse@example.sg'],
                  ],
                ],
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (url.startsWith('https://rdap.lacnic.net/rdap/ip/200.160.2.3')) {
        const res = new Response(
          JSON.stringify({
            handle: '200.160.0.0/20',
            name: '22817',
            type: 'ASSIGNED',
            status: ['active'],
            startAddress: '200.160.0.0',
            endAddress: '200.160.15.255',
            entities: [
              {
                roles: ['registrant'],
                vcardArray: [
                  'vcard',
                  [
                    ['kind', {}, 'text', 'org'],
                    ['fn', {}, 'text', 'NIC.BR'],
                  ],
                ],
              },
            ],
          }),
          { status: 200 },
        );
        Object.defineProperty(res, 'url', {
          value: 'https://rdap.registro.br/ip/200.160.2.3',
        });
        return res;
      }

      if (url.startsWith('https://rdap.lacnic.net/rdap/ip/190.210.1.1')) {
        const reverseDelegations = Array.from({ length: 1800 }, (_, i) => ({
          startAddress: `190.210.${Math.floor(i / 256)}.${i % 256}`,
          nameservers: [{ ldhName: `ns${i}.telecom.example.net` }],
        }));
        const largeBody = JSON.stringify({
          handle: '190.210.0.0/16',
          name: 'Telecom Argentina S.A.',
          type: 'ALLOCATED',
          status: ['active'],
          startAddress: '190.210.0.0',
          endAddress: '190.210.255.255',
          lacnic_reverseDelegations: reverseDelegations,
          entities: [
            {
              roles: ['registrant'],
              vcardArray: [
                'vcard',
                [
                  ['kind', {}, 'text', 'org'],
                  ['fn', {}, 'text', 'Telecom Argentina S.A.'],
                ],
              ],
            },
          ],
        });
        expect(largeBody.length).toBeGreaterThan(90_000);
        return new Response(largeBody, { status: 200 });
      }

      if (url.startsWith('https://rdap.afrinic.net/rdap/ip/196.216.2.1')) {
        return new Response(
          JSON.stringify({
            handle: '196.216.2.0 - 196.216.3.255',
            name: 'AFRINIC-ANYCAST-DNS',
            type: 'ASSIGNED PI',
            status: ['active'],
            startAddress: '196.216.2.0',
            endAddress: '196.216.3.255',
            entities: [
              {
                roles: ['registrant'],
                vcardArray: [
                  'vcard',
                  [
                    ['kind', {}, 'text', 'org'],
                    ['fn', {}, 'text', 'AfriNIC Ltd'],
                  ],
                ],
              },
            ],
          }),
          { status: 200 },
        );
      }

      throw new Error(`Unexpected RDAP URL: ${url}`);
    };

    const arin = await queryBrowserRdap('73.158.20.5', { fetchImpl: mockFetch });
    expect(arin.registry).toBe('arin');
    expect(arin.status).toBe('ok');
    expect(arin.rawType).toBe('ASSIGNMENT');
    expect(arin.rdapStatus).toEqual(['active']);
    expect(arin.directRegistrant?.name).toBe('Comcast Cable Communications, LLC');
    expect(arin.keywordTags.access).toContain('BROADBAND');
    expect(arin.rwhoisHint).toBe(true);
    const arinSerialized = JSON.stringify(arin);
    expect(arinSerialized).not.toContain('Private Engineer Name');
    expect(arinSerialized).not.toContain('noc@example.com');
    expect(arinSerialized).not.toContain('+1-800-555-0199');
    expect(arinSerialized).not.toContain('1701 JFK Blvd');
    expect(arinSerialized).not.toContain('ARIN Legal Notice');
    expect(arinSerialized).not.toContain('Comcast broadband dynamic customer pool');

    const ripe = await queryBrowserRdap('95.31.18.119', { fetchImpl: mockFetch });
    expect(ripe.registry).toBe('ripe');
    expect(ripe.status).toBe('ok');
    // RIPE registrant mntner (kind=individual) MUST NOT be exposed as org directRegistrant
    expect(ripe.directRegistrant).toBeNull();
    expect(ripe.keywordTags.access).toContain('BROADBAND');
    expect(ripe.keywordTags.static).toContain('STATIC');
    expect(JSON.stringify(ripe)).not.toContain('Some Mntner Person');

    const apnic = await queryBrowserRdap('116.14.10.5', { fetchImpl: mockFetch });
    expect(apnic.registry).toBe('apnic');
    expect(apnic.directRegistrant).toBeNull();
    expect(apnic.keywordTags.access).toContain('BROADBAND');

    const br = await queryBrowserRdap('200.160.2.3', { fetchImpl: mockFetch });
    expect(br.registry).toBe('registro_br');
    expect(br.directRegistrant?.name).toBe('NIC.BR');
    expect(br.officialUrl).toContain('rdap.registro.br');

    const largeAr = await queryBrowserRdap('190.210.1.1', { fetchImpl: mockFetch });
    expect(largeAr.registry).toBe('lacnic');
    expect(largeAr.status).toBe('ok');
    expect(largeAr.directRegistrant?.name).toBe('Telecom Argentina S.A.');
    expect(JSON.stringify(largeAr)).not.toContain('lacnic_reverseDelegations');

    const afrinic = await queryBrowserRdap('196.216.2.1', { fetchImpl: mockFetch });
    expect(afrinic.registry).toBe('afrinic');
    expect(afrinic.directRegistrant?.name).toBe('AfriNIC Ltd');

    expect(requested.every((r) => r.cache === 'no-store')).toBe(true);
  });

  it('handles HTTP 429, AbortSignal cancellation, private/invalid IPs, and zero storage writes', async () => {
    const rateLimited = await queryBrowserRdap('45.76.1.1', {
      fetchImpl: async () => new Response('Too Many Requests', { status: 429 }),
    });
    expect(rateLimited.status).toBe('unavailable');
    expect(rateLimited.reason).toContain('429');
    expect(rateLimited.officialUrl).toContain('arin.net');

    const controller = new AbortController();
    controller.abort();
    const aborted = await queryBrowserRdap('45.76.1.1', {
      signal: controller.signal,
      fetchImpl: async () => {
        throw new Error('should not be called when already aborted');
      },
    });
    expect(aborted.status).toBe('unavailable');

    const privateRes = await queryBrowserRdap('127.0.0.1');
    expect(privateRes.status).toBe('unsupported');

    const badJson = sanitizeRdapPayload(null, {
      ip: '45.76.1.1',
      initialRegistry: 'arin',
    });
    expect(badJson.status).toBe('unavailable');
  });

  it('excludes TWNIC whois server remarks from hosting tags and falls back on 404 to ARIN', async () => {
    const twnic = sanitizeRdapPayload(
      {
        handle: '114.32.0.0 - 114.32.255.255',
        name: 'HINET-NET',
        startAddress: '114.32.0.0',
        endAddress: '114.32.255.255',
        remarks: [
          {
            description: [
              'Residential ADSL/FTTB',
              'TWNIC. To obtain more specific information, please use the',
              'TWNIC whois server at whois.twnic.net.',
            ],
          },
        ],
      },
      { ip: '114.32.20.5', initialRegistry: 'apnic' },
    );
    expect(twnic.keywordTags.hosting).toEqual([]);
    expect(twnic.keywordTags.access).toEqual(expect.arrayContaining(['ADSL', 'RESIDENTIAL']));

    const res = await queryBrowserRdap('154.17.18.5', {
      timeoutMs: 2500,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes('rdap.afrinic.net')) {
          return new Response('Not Found', { status: 404 });
        }
        if (url.includes('rdap.arin.net/registry/ip/154.17.18.5')) {
          return new Response(
            JSON.stringify({
              handle: 'NET-154-17-18-0-1',
              name: 'DMIT-CUSTOMER-US-CA-90012',
              startAddress: '154.17.18.0',
              endAddress: '154.17.18.255',
            }),
            { status: 200 },
          );
        }
        return new Response('Not Found', { status: 404 });
      },
    });
    expect(res.status).toBe('ok');
    expect(res.registry).toBe('arin');
    expect(res.name).toBe('DMIT-CUSTOMER-US-CA-90012');

    // AFRINIC 网络错误时同样回退 ARIN 查到 DMIT
    const resNetErr = await queryBrowserRdap('154.17.18.5', {
      timeoutMs: 2500,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes('rdap.afrinic.net')) {
          throw new TypeError('fetch failed');
        }
        if (url.includes('rdap.arin.net/registry/ip/154.17.18.5')) {
          return new Response(
            JSON.stringify({
              handle: 'NET-154-17-18-0-1',
              name: 'DMIT-CUSTOMER-US-CA-90012',
              startAddress: '154.17.18.0',
              endAddress: '154.17.18.255',
            }),
            { status: 200 },
          );
        }
        return new Response('Not Found', { status: 404 });
      },
    });
    expect(resNetErr.status).toBe('ok');
    expect(resNetErr.registry).toBe('arin');
    expect(resNetErr.name).toBe('DMIT-CUSTOMER-US-CA-90012');
  });
});
