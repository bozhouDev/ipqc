/**
 * IANA RDAP Bootstrap 路由表（CC0 公共领域数据）。
 * 由 scripts/build-rdap-bootstrap.mjs 从官方源自动生成：
 * - IPv4: https://data.iana.org/rdap/ipv4.json (publication: 2019-06-07T19:00:02Z)
 * - IPv6: https://data.iana.org/rdap/ipv6.json (publication: 2024-11-01T22:00:01Z)
 *
 * 零 Node.js 依赖纯 TypeScript 模块，可供浏览器前端、Serverless 与 ipqc-toolkit 直接复用。
 */

export const RDAP_BOOTSTRAP_VERSION = 'iana-cc0:v4=2019-06-07,v6=2024-11-01';

export type RdapRegistry = 'arin' | 'ripe' | 'apnic' | 'lacnic' | 'afrinic';

export interface RdapRegistryResolution {
  registry: RdapRegistry;
  rdapBaseUrls: string[];
  officialUrl: string;
  matchedPrefix: string;
  prefixLength: number;
}

export const RDAP_REGISTRY_BASE_URLS: Readonly<Record<RdapRegistry, readonly string[]>> = {
  arin: ["https://rdap.arin.net/registry/"],
  ripe: ["https://rdap.db.ripe.net/"],
  apnic: ["https://rdap.apnic.net/"],
  lacnic: ["https://rdap.lacnic.net/rdap/"],
  afrinic: ["https://rdap.afrinic.net/rdap/"],
};

/**
 * 构造五大注册局（及巴西 NIC.br）的官方 Web 查询链接。
 */
export function buildOfficialRegistryUrl(
  registry: RdapRegistry | 'registro_br',
  ip?: string | null
): string {
  const trimmed = typeof ip === 'string' ? ip.trim() : '';
  const encoded = trimmed ? encodeURIComponent(trimmed) : '';
  switch (registry) {
    case 'arin':
      return encoded
        ? `https://search.arin.net/rdap/?query=${encoded}`
        : 'https://search.arin.net/rdap/';
    case 'ripe':
      return encoded
        ? `https://apps.db.ripe.net/db-web-ui/query?searchtext=${encoded}`
        : 'https://apps.db.ripe.net/db-web-ui/query';
    case 'apnic':
      return encoded
        ? `https://wq.apnic.net/static/search.html?query=${encoded}`
        : 'https://wq.apnic.net/static/search.html';
    case 'lacnic':
      return encoded
        ? `https://rdap.lacnic.net/rdap/ip/${encoded}`
        : 'https://query.milacnic.lacnic.net/';
    case 'afrinic':
      return encoded
        ? `https://afrinic.net/whois?searchtext=${encoded}`
        : 'https://afrinic.net/whois';
    case 'registro_br':
      return encoded
        ? `https://rdap.registro.br/ip/${encoded}`
        : 'https://registro.br/tecnologia/ferramentas/whois/';
  }
}

export function buildRdapIpQueryUrl(baseUrl: string, ip: string): string {
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return `${normalizedBase}ip/${encodeURIComponent(ip.trim())}`;
}

type V4RouteTuple = readonly [netInt: number, prefixLen: number, registry: RdapRegistry, cidr: string];
type V6RouteTuple = readonly [netInt: bigint, prefixLen: number, registry: RdapRegistry, cidr: string];

/** 按前缀长度降序排列的 IPv4 Bootstrap 路由表 */
export const RDAP_IPV4_ROUTES: readonly V4RouteTuple[] = [
  [16777216, 8, 'apnic', '1.0.0.0/8'],
  [33554432, 8, 'ripe', '2.0.0.0/8'],
  [50331648, 8, 'arin', '3.0.0.0/8'],
  [67108864, 8, 'arin', '4.0.0.0/8'],
  [83886080, 8, 'ripe', '5.0.0.0/8'],
  [100663296, 8, 'arin', '6.0.0.0/8'],
  [117440512, 8, 'arin', '7.0.0.0/8'],
  [134217728, 8, 'arin', '8.0.0.0/8'],
  [150994944, 8, 'arin', '9.0.0.0/8'],
  [184549376, 8, 'arin', '11.0.0.0/8'],
  [201326592, 8, 'arin', '12.0.0.0/8'],
  [218103808, 8, 'arin', '13.0.0.0/8'],
  [234881024, 8, 'apnic', '14.0.0.0/8'],
  [251658240, 8, 'arin', '15.0.0.0/8'],
  [268435456, 8, 'arin', '16.0.0.0/8'],
  [285212672, 8, 'arin', '17.0.0.0/8'],
  [301989888, 8, 'arin', '18.0.0.0/8'],
  [318767104, 8, 'arin', '19.0.0.0/8'],
  [335544320, 8, 'arin', '20.0.0.0/8'],
  [352321536, 8, 'arin', '21.0.0.0/8'],
  [369098752, 8, 'arin', '22.0.0.0/8'],
  [385875968, 8, 'arin', '23.0.0.0/8'],
  [402653184, 8, 'arin', '24.0.0.0/8'],
  [419430400, 8, 'ripe', '25.0.0.0/8'],
  [436207616, 8, 'arin', '26.0.0.0/8'],
  [452984832, 8, 'apnic', '27.0.0.0/8'],
  [469762048, 8, 'arin', '28.0.0.0/8'],
  [486539264, 8, 'arin', '29.0.0.0/8'],
  [503316480, 8, 'arin', '30.0.0.0/8'],
  [520093696, 8, 'ripe', '31.0.0.0/8'],
  [536870912, 8, 'arin', '32.0.0.0/8'],
  [553648128, 8, 'arin', '33.0.0.0/8'],
  [570425344, 8, 'arin', '34.0.0.0/8'],
  [587202560, 8, 'arin', '35.0.0.0/8'],
  [603979776, 8, 'apnic', '36.0.0.0/8'],
  [620756992, 8, 'ripe', '37.0.0.0/8'],
  [637534208, 8, 'arin', '38.0.0.0/8'],
  [654311424, 8, 'apnic', '39.0.0.0/8'],
  [671088640, 8, 'arin', '40.0.0.0/8'],
  [687865856, 8, 'afrinic', '41.0.0.0/8'],
  [704643072, 8, 'apnic', '42.0.0.0/8'],
  [721420288, 8, 'apnic', '43.0.0.0/8'],
  [738197504, 8, 'arin', '44.0.0.0/8'],
  [754974720, 8, 'arin', '45.0.0.0/8'],
  [771751936, 8, 'ripe', '46.0.0.0/8'],
  [788529152, 8, 'arin', '47.0.0.0/8'],
  [805306368, 8, 'arin', '48.0.0.0/8'],
  [822083584, 8, 'apnic', '49.0.0.0/8'],
  [838860800, 8, 'arin', '50.0.0.0/8'],
  [855638016, 8, 'ripe', '51.0.0.0/8'],
  [872415232, 8, 'arin', '52.0.0.0/8'],
  [889192448, 8, 'ripe', '53.0.0.0/8'],
  [905969664, 8, 'arin', '54.0.0.0/8'],
  [922746880, 8, 'arin', '55.0.0.0/8'],
  [939524096, 8, 'arin', '56.0.0.0/8'],
  [956301312, 8, 'ripe', '57.0.0.0/8'],
  [973078528, 8, 'apnic', '58.0.0.0/8'],
  [989855744, 8, 'apnic', '59.0.0.0/8'],
  [1006632960, 8, 'apnic', '60.0.0.0/8'],
  [1023410176, 8, 'apnic', '61.0.0.0/8'],
  [1040187392, 8, 'ripe', '62.0.0.0/8'],
  [1056964608, 8, 'arin', '63.0.0.0/8'],
  [1073741824, 8, 'arin', '64.0.0.0/8'],
  [1090519040, 8, 'arin', '65.0.0.0/8'],
  [1107296256, 8, 'arin', '66.0.0.0/8'],
  [1124073472, 8, 'arin', '67.0.0.0/8'],
  [1140850688, 8, 'arin', '68.0.0.0/8'],
  [1157627904, 8, 'arin', '69.0.0.0/8'],
  [1174405120, 8, 'arin', '70.0.0.0/8'],
  [1191182336, 8, 'arin', '71.0.0.0/8'],
  [1207959552, 8, 'arin', '72.0.0.0/8'],
  [1224736768, 8, 'arin', '73.0.0.0/8'],
  [1241513984, 8, 'arin', '74.0.0.0/8'],
  [1258291200, 8, 'arin', '75.0.0.0/8'],
  [1275068416, 8, 'arin', '76.0.0.0/8'],
  [1291845632, 8, 'ripe', '77.0.0.0/8'],
  [1308622848, 8, 'ripe', '78.0.0.0/8'],
  [1325400064, 8, 'ripe', '79.0.0.0/8'],
  [1342177280, 8, 'ripe', '80.0.0.0/8'],
  [1358954496, 8, 'ripe', '81.0.0.0/8'],
  [1375731712, 8, 'ripe', '82.0.0.0/8'],
  [1392508928, 8, 'ripe', '83.0.0.0/8'],
  [1409286144, 8, 'ripe', '84.0.0.0/8'],
  [1426063360, 8, 'ripe', '85.0.0.0/8'],
  [1442840576, 8, 'ripe', '86.0.0.0/8'],
  [1459617792, 8, 'ripe', '87.0.0.0/8'],
  [1476395008, 8, 'ripe', '88.0.0.0/8'],
  [1493172224, 8, 'ripe', '89.0.0.0/8'],
  [1509949440, 8, 'ripe', '90.0.0.0/8'],
  [1526726656, 8, 'ripe', '91.0.0.0/8'],
  [1543503872, 8, 'ripe', '92.0.0.0/8'],
  [1560281088, 8, 'ripe', '93.0.0.0/8'],
  [1577058304, 8, 'ripe', '94.0.0.0/8'],
  [1593835520, 8, 'ripe', '95.0.0.0/8'],
  [1610612736, 8, 'arin', '96.0.0.0/8'],
  [1627389952, 8, 'arin', '97.0.0.0/8'],
  [1644167168, 8, 'arin', '98.0.0.0/8'],
  [1660944384, 8, 'arin', '99.0.0.0/8'],
  [1677721600, 8, 'arin', '100.0.0.0/8'],
  [1694498816, 8, 'apnic', '101.0.0.0/8'],
  [1711276032, 8, 'afrinic', '102.0.0.0/8'],
  [1728053248, 8, 'apnic', '103.0.0.0/8'],
  [1744830464, 8, 'arin', '104.0.0.0/8'],
  [1761607680, 8, 'afrinic', '105.0.0.0/8'],
  [1778384896, 8, 'apnic', '106.0.0.0/8'],
  [1795162112, 8, 'arin', '107.0.0.0/8'],
  [1811939328, 8, 'arin', '108.0.0.0/8'],
  [1828716544, 8, 'ripe', '109.0.0.0/8'],
  [1845493760, 8, 'apnic', '110.0.0.0/8'],
  [1862270976, 8, 'apnic', '111.0.0.0/8'],
  [1879048192, 8, 'apnic', '112.0.0.0/8'],
  [1895825408, 8, 'apnic', '113.0.0.0/8'],
  [1912602624, 8, 'apnic', '114.0.0.0/8'],
  [1929379840, 8, 'apnic', '115.0.0.0/8'],
  [1946157056, 8, 'apnic', '116.0.0.0/8'],
  [1962934272, 8, 'apnic', '117.0.0.0/8'],
  [1979711488, 8, 'apnic', '118.0.0.0/8'],
  [1996488704, 8, 'apnic', '119.0.0.0/8'],
  [2013265920, 8, 'apnic', '120.0.0.0/8'],
  [2030043136, 8, 'apnic', '121.0.0.0/8'],
  [2046820352, 8, 'apnic', '122.0.0.0/8'],
  [2063597568, 8, 'apnic', '123.0.0.0/8'],
  [2080374784, 8, 'apnic', '124.0.0.0/8'],
  [2097152000, 8, 'apnic', '125.0.0.0/8'],
  [2113929216, 8, 'apnic', '126.0.0.0/8'],
  [2147483648, 8, 'arin', '128.0.0.0/8'],
  [2164260864, 8, 'arin', '129.0.0.0/8'],
  [2181038080, 8, 'arin', '130.0.0.0/8'],
  [2197815296, 8, 'arin', '131.0.0.0/8'],
  [2214592512, 8, 'arin', '132.0.0.0/8'],
  [2231369728, 8, 'apnic', '133.0.0.0/8'],
  [2248146944, 8, 'arin', '134.0.0.0/8'],
  [2264924160, 8, 'arin', '135.0.0.0/8'],
  [2281701376, 8, 'arin', '136.0.0.0/8'],
  [2298478592, 8, 'arin', '137.0.0.0/8'],
  [2315255808, 8, 'arin', '138.0.0.0/8'],
  [2332033024, 8, 'arin', '139.0.0.0/8'],
  [2348810240, 8, 'arin', '140.0.0.0/8'],
  [2365587456, 8, 'ripe', '141.0.0.0/8'],
  [2382364672, 8, 'arin', '142.0.0.0/8'],
  [2399141888, 8, 'arin', '143.0.0.0/8'],
  [2415919104, 8, 'arin', '144.0.0.0/8'],
  [2432696320, 8, 'ripe', '145.0.0.0/8'],
  [2449473536, 8, 'arin', '146.0.0.0/8'],
  [2466250752, 8, 'arin', '147.0.0.0/8'],
  [2483027968, 8, 'arin', '148.0.0.0/8'],
  [2499805184, 8, 'arin', '149.0.0.0/8'],
  [2516582400, 8, 'apnic', '150.0.0.0/8'],
  [2533359616, 8, 'ripe', '151.0.0.0/8'],
  [2550136832, 8, 'arin', '152.0.0.0/8'],
  [2566914048, 8, 'apnic', '153.0.0.0/8'],
  [2583691264, 8, 'afrinic', '154.0.0.0/8'],
  [2600468480, 8, 'arin', '155.0.0.0/8'],
  [2617245696, 8, 'arin', '156.0.0.0/8'],
  [2634022912, 8, 'arin', '157.0.0.0/8'],
  [2650800128, 8, 'arin', '158.0.0.0/8'],
  [2667577344, 8, 'arin', '159.0.0.0/8'],
  [2684354560, 8, 'arin', '160.0.0.0/8'],
  [2701131776, 8, 'arin', '161.0.0.0/8'],
  [2717908992, 8, 'arin', '162.0.0.0/8'],
  [2734686208, 8, 'apnic', '163.0.0.0/8'],
  [2751463424, 8, 'arin', '164.0.0.0/8'],
  [2768240640, 8, 'arin', '165.0.0.0/8'],
  [2785017856, 8, 'arin', '166.0.0.0/8'],
  [2801795072, 8, 'arin', '167.0.0.0/8'],
  [2818572288, 8, 'arin', '168.0.0.0/8'],
  [2835349504, 8, 'arin', '169.0.0.0/8'],
  [2852126720, 8, 'arin', '170.0.0.0/8'],
  [2868903936, 8, 'apnic', '171.0.0.0/8'],
  [2885681152, 8, 'arin', '172.0.0.0/8'],
  [2902458368, 8, 'arin', '173.0.0.0/8'],
  [2919235584, 8, 'arin', '174.0.0.0/8'],
  [2936012800, 8, 'apnic', '175.0.0.0/8'],
  [2952790016, 8, 'ripe', '176.0.0.0/8'],
  [2969567232, 8, 'lacnic', '177.0.0.0/8'],
  [2986344448, 8, 'ripe', '178.0.0.0/8'],
  [3003121664, 8, 'lacnic', '179.0.0.0/8'],
  [3019898880, 8, 'apnic', '180.0.0.0/8'],
  [3036676096, 8, 'lacnic', '181.0.0.0/8'],
  [3053453312, 8, 'apnic', '182.0.0.0/8'],
  [3070230528, 8, 'apnic', '183.0.0.0/8'],
  [3087007744, 8, 'arin', '184.0.0.0/8'],
  [3103784960, 8, 'ripe', '185.0.0.0/8'],
  [3120562176, 8, 'lacnic', '186.0.0.0/8'],
  [3137339392, 8, 'lacnic', '187.0.0.0/8'],
  [3154116608, 8, 'ripe', '188.0.0.0/8'],
  [3170893824, 8, 'lacnic', '189.0.0.0/8'],
  [3187671040, 8, 'lacnic', '190.0.0.0/8'],
  [3204448256, 8, 'lacnic', '191.0.0.0/8'],
  [3221225472, 8, 'arin', '192.0.0.0/8'],
  [3238002688, 8, 'ripe', '193.0.0.0/8'],
  [3254779904, 8, 'ripe', '194.0.0.0/8'],
  [3271557120, 8, 'ripe', '195.0.0.0/8'],
  [3288334336, 8, 'afrinic', '196.0.0.0/8'],
  [3305111552, 8, 'afrinic', '197.0.0.0/8'],
  [3321888768, 8, 'arin', '198.0.0.0/8'],
  [3338665984, 8, 'arin', '199.0.0.0/8'],
  [3355443200, 8, 'lacnic', '200.0.0.0/8'],
  [3372220416, 8, 'lacnic', '201.0.0.0/8'],
  [3388997632, 8, 'apnic', '202.0.0.0/8'],
  [3405774848, 8, 'apnic', '203.0.0.0/8'],
  [3422552064, 8, 'arin', '204.0.0.0/8'],
  [3439329280, 8, 'arin', '205.0.0.0/8'],
  [3456106496, 8, 'arin', '206.0.0.0/8'],
  [3472883712, 8, 'arin', '207.0.0.0/8'],
  [3489660928, 8, 'arin', '208.0.0.0/8'],
  [3506438144, 8, 'arin', '209.0.0.0/8'],
  [3523215360, 8, 'apnic', '210.0.0.0/8'],
  [3539992576, 8, 'apnic', '211.0.0.0/8'],
  [3556769792, 8, 'ripe', '212.0.0.0/8'],
  [3573547008, 8, 'ripe', '213.0.0.0/8'],
  [3590324224, 8, 'arin', '214.0.0.0/8'],
  [3607101440, 8, 'arin', '215.0.0.0/8'],
  [3623878656, 8, 'arin', '216.0.0.0/8'],
  [3640655872, 8, 'ripe', '217.0.0.0/8'],
  [3657433088, 8, 'apnic', '218.0.0.0/8'],
  [3674210304, 8, 'apnic', '219.0.0.0/8'],
  [3690987520, 8, 'apnic', '220.0.0.0/8'],
  [3707764736, 8, 'apnic', '221.0.0.0/8'],
  [3724541952, 8, 'apnic', '222.0.0.0/8'],
  [3741319168, 8, 'apnic', '223.0.0.0/8'],
];

/** 按前缀长度降序排列的 IPv6 Bootstrap 路由表 */
export const RDAP_IPV6_ROUTES: readonly V6RouteTuple[] = [
  [0x20011200000000000000000000000000n, 23, 'lacnic', '2001:1200::/23'],
  [0x20011800000000000000000000000000n, 23, 'arin', '2001:1800::/23'],
  [0x20011a00000000000000000000000000n, 23, 'ripe', '2001:1a00::/23'],
  [0x20010200000000000000000000000000n, 23, 'apnic', '2001:200::/23'],
  [0x20010400000000000000000000000000n, 23, 'arin', '2001:400::/23'],
  [0x20014000000000000000000000000000n, 23, 'ripe', '2001:4000::/23'],
  [0x20014200000000000000000000000000n, 23, 'afrinic', '2001:4200::/23'],
  [0x20014400000000000000000000000000n, 23, 'apnic', '2001:4400::/23'],
  [0x20014600000000000000000000000000n, 23, 'ripe', '2001:4600::/23'],
  [0x20014800000000000000000000000000n, 23, 'arin', '2001:4800::/23'],
  [0x20014a00000000000000000000000000n, 23, 'ripe', '2001:4a00::/23'],
  [0x20014c00000000000000000000000000n, 23, 'ripe', '2001:4c00::/23'],
  [0x20010600000000000000000000000000n, 23, 'ripe', '2001:600::/23'],
  [0x20010c00000000000000000000000000n, 23, 'apnic', '2001:c00::/23'],
  [0x20010e00000000000000000000000000n, 23, 'apnic', '2001:e00::/23'],
  [0x26100000000000000000000000000000n, 23, 'arin', '2610::/23'],
  [0x26200000000000000000000000000000n, 23, 'arin', '2620::/23'],
  [0x20011400000000000000000000000000n, 22, 'ripe', '2001:1400::/22'],
  [0x20011c00000000000000000000000000n, 22, 'ripe', '2001:1c00::/22'],
  [0x20010800000000000000000000000000n, 22, 'ripe', '2001:800::/22'],
  [0x20015000000000000000000000000000n, 20, 'ripe', '2001:5000::/20'],
  [0x2001a000000000000000000000000000n, 20, 'apnic', '2001:a000::/20'],
  [0x2001b000000000000000000000000000n, 20, 'apnic', '2001:b000::/20'],
  [0x20012000000000000000000000000000n, 19, 'ripe', '2001:2000::/19'],
  [0x20018000000000000000000000000000n, 19, 'apnic', '2001:8000::/19'],
  [0x20030000000000000000000000000000n, 18, 'ripe', '2003::/18'],
  [0x24000000000000000000000000000000n, 12, 'apnic', '2400::/12'],
  [0x24100000000000000000000000000000n, 12, 'apnic', '2410::/12'],
  [0x26000000000000000000000000000000n, 12, 'arin', '2600::/12'],
  [0x26300000000000000000000000000000n, 12, 'arin', '2630::/12'],
  [0x28000000000000000000000000000000n, 12, 'lacnic', '2800::/12'],
  [0x2a000000000000000000000000000000n, 12, 'ripe', '2a00::/12'],
  [0x2a100000000000000000000000000000n, 12, 'ripe', '2a10::/12'],
  [0x2c000000000000000000000000000000n, 12, 'afrinic', '2c00::/12'],
];

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function parseIpv4Int(raw: string): number | null {
  const m = IPV4_RE.exec(raw);
  if (!m) return null;
  for (let i = 1; i <= 4; i++) {
    if (m[i].length > 1 && m[i].startsWith('0')) return null;
  }
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = Number(m[3]);
  const d = Number(m[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) return null;
  return (((a << 24) >>> 0) + (b << 16) + (c << 8) + d) >>> 0;
}

function intToIpv4(n: number): string {
  const u = n >>> 0;
  return `${(u >>> 24) & 255}.${(u >>> 16) & 255}.${(u >>> 8) & 255}.${u & 255}`;
}

function isNonRoutableIpv4(u: number): boolean {
  const a = (u >>> 24) & 255;
  const b = (u >>> 16) & 255;
  const c = (u >>> 8) & 255;
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // 10.0.0.0/8 RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 RFC 6598 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 RFC 3927 link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC 1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 6to4 relay (deprecated)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 RFC 2544 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved / broadcast
  return false;
}

function parseIpv6BigInt(raw: string): bigint | null {
  let s = raw.trim().toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const zoneIdx = s.indexOf('%');
  if (zoneIdx !== -1) s = s.slice(0, zoneIdx);
  if (!s.includes(':')) return null;

  if (s.includes('.')) {
    const lastColon = s.lastIndexOf(':');
    const v4Int = parseIpv4Int(s.slice(lastColon + 1));
    if (v4Int === null) return null;
    const hi16 = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo16 = (v4Int & 0xffff).toString(16);
    s = `${s.slice(0, lastColon)}:${hi16}:${lo16}`;
  }

  const parts = s.split('::');
  if (parts.length > 2) return null;
  const left = parts[0] ? parts[0].split(':') : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const total = left.length + right.length;
  if (parts.length === 1 && total !== 8) return null;
  if (parts.length === 2 && total > 7) return null;

  const missing = parts.length === 2 ? 8 - total : 0;
  const groups = [
    ...left,
    ...Array.from({ length: missing }, () => '0'),
    ...right,
  ];
  if (groups.length !== 8) return null;

  let val = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    val = (val << 16n) | BigInt(Number.parseInt(g, 16));
  }
  return val;
}

function isNonRoutableIpv6(val: bigint): boolean {
  if (val === 0n || val === 1n) return true; // ::/128, ::1/128
  const first16 = Number((val >> 112n) & 0xffffn);
  const second16 = Number((val >> 96n) & 0xffffn);
  if ((first16 & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((first16 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first16 & 0xffc0) === 0xfec0) return true; // fec0::/10 deprecated site-local
  if ((first16 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (first16 === 0x2001 && second16 === 0x0db8) return true; // 2001:db8::/32 documentation
  if (first16 === 0x0100 && second16 === 0x0000 && (val >> 64n) === 0x0100000000000000n) {
    return true; // 100::/64 discard-only (RFC 6666)
  }
  return false;
}

function resolveIpv4(ipInt: number, displayIp: string): RdapRegistryResolution | null {
  if (isNonRoutableIpv4(ipInt)) return null;
  let best: V4RouteTuple | null = null;
  for (let i = 0; i < RDAP_IPV4_ROUTES.length; i++) {
    const route = RDAP_IPV4_ROUTES[i];
    const prefixLen = route[1];
    if (best && prefixLen <= best[1]) break;
    const matched =
      prefixLen === 0
        ? true
        : ((ipInt ^ route[0]) >>> (32 - prefixLen)) === 0;
    if (matched) {
      best = route;
      break;
    }
  }
  if (!best) return null;
  const registry = best[2];
  return {
    registry,
    rdapBaseUrls: [...RDAP_REGISTRY_BASE_URLS[registry]],
    officialUrl: buildOfficialRegistryUrl(registry, displayIp),
    matchedPrefix: best[3],
    prefixLength: best[1],
  };
}

function resolveIpv6(val: bigint, displayIp: string): RdapRegistryResolution | null {
  if (isNonRoutableIpv6(val)) return null;
  let best: V6RouteTuple | null = null;
  for (let i = 0; i < RDAP_IPV6_ROUTES.length; i++) {
    const route = RDAP_IPV6_ROUTES[i];
    const prefixLen = route[1];
    if (best && prefixLen <= best[1]) break;
    const shift = BigInt(128 - prefixLen);
    const matched = prefixLen === 0 ? true : (val >> shift) === (route[0] >> shift);
    if (matched) {
      best = route;
      break;
    }
  }
  if (!best) return null;
  const registry = best[2];
  return {
    registry,
    rdapBaseUrls: [...RDAP_REGISTRY_BASE_URLS[registry]],
    officialUrl: buildOfficialRegistryUrl(registry, displayIp),
    matchedPrefix: best[3],
    prefixLength: best[1],
  };
}

/**
 * 基于 IANA RDAP Bootstrap 路由表对公网 IPv4 / IPv6 执行最长前缀匹配。
 * 自动排除 RFC 私网、保留、回环、CGNAT、链路本地、文档与多播地址（返回 null）。
 */
export function resolveRdapRegistry(ip: string): RdapRegistryResolution | null {
  if (!ip || typeof ip !== 'string') return null;
  const trimmed = ip.trim();
  if (!trimmed || trimmed.length > 64) return null;

  const v4Int = parseIpv4Int(trimmed);
  if (v4Int !== null) {
    return resolveIpv4(v4Int, intToIpv4(v4Int));
  }

  const v6Val = parseIpv6BigInt(trimmed);
  if (v6Val === null) return null;

  // 解包 ::ffff:a.b.c.d / ::ffff:0:0/96 IPv4-mapped IPv6
  if ((v6Val >> 32n) === 0xffffn) {
    const unwrapped = Number(v6Val & 0xffffffffn) >>> 0;
    return resolveIpv4(unwrapped, intToIpv4(unwrapped));
  }

  return resolveIpv6(v6Val, trimmed);
}
