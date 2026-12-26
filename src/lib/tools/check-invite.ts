// 只允许预先定义的工具与文字。分享内容永远不从当前地址、查询参数、报告或剪贴板拼接。
const checks = {
  purity: {
    label: 'IP 纯净度',
    path: '/',
    request: '请在要检查的网络上打开这个链接，看看各站点的出口是否一致。只回复结论就好，不用发 IP 或截图。',
  },
  residential: {
    label: '住宅 IP',
    path: '/residential-ip-check',
    request: '请用要核验的线路打开这个链接，看看四项家宽证据。告诉我支持、冲突和未确认各有几项就好，不用发 IP。',
  },
  outbound: {
    label: '多站出口',
    path: '/ip-outbound-test',
    request: '请用刚才的网络打开这个链接，核对各站点的出口。只需告诉我是否一致，不用发地址或截图。',
  },
  claude: {
    label: 'Claude 连接',
    path: '/claude',
    request: '请在遇到问题的设备上检查 Claude 连接，告诉我有几个域名可以连通。请勿转发终端命令或同步链接。',
  },
} as const;

export type CheckTopic = keyof typeof checks;
export const CHECK_TOPICS = Object.keys(checks) as CheckTopic[];

export function buildCheckInvite(topic: CheckTopic) {
  const { path, label, request } = checks[topic];
  const url = `https://ipqc.cc${path}#self-check`;
  return { label, url, request, message: request + '\n' + url };
}

export function isCheckInvite(topic: CheckTopic, location: Pick<Location, 'hash' | 'pathname' | 'search'>) {
  return location.hash === '#self-check' && location.pathname === checks[topic].path && !location.search;
}

export type CheckObservation =
  | { topic: 'purity' | 'outbound'; different: boolean | null }
  | { topic: 'residential'; conflicts: number; unknown: number }
  | { topic: 'claude'; reachable: number; total: number };

// 接收者主动复制的简短回复也只允许固定枚举或受限计数。不能传入报告原文或任意标签。
export function buildCheckReply(result: CheckObservation) {
  const count = (v: number) => Number.isInteger(v) && v >= 0 && v <= 4;
  switch (result.topic) {
    case 'residential': {
      const { conflicts, unknown } = result;
      if (!count(conflicts) || !count(unknown) || conflicts + unknown > 4) return null;
      return `IPQC 家宽核验：${4 - conflicts - unknown} 项支持，${conflicts} 项冲突，${unknown} 项未确认。`;
    }
    case 'claude':
      if (!count(result.total) || !count(result.reachable) || result.total === 0 ||
          result.reachable > result.total) return null;
      return `IPQC 浏览器检测：Claude 的 ${result.total} 个域名中，${result.reachable} 个可连通。终端连接需另行核对。`;
    case 'purity':
    case 'outbound':
      return result.different === true ? 'IPQC 检测发现，已核对的站点中有不同出口。'
        : result.different === false ? 'IPQC 检测中，可比较的站点出口一致。'
        : 'IPQC 检测未获得足够的可比结果，暂时无法判断出口是否一致。';
    default:
      return null;
  }
}
