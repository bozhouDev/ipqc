// Shared by the client, /api/e and read-only reports. Fixed task IDs only, never URLs or IPs.
export const homeProbeIds = /** @type {const} */ ([
  'ipv4', 'ipv6', 'china', 'china_cf', 'ipify_dual', 'geojs',
  'x', 'quora', 'medium', 'patreon', 'producthunt', 'shopify', 'shein',
  'upwork', 'fiverr', 'indeed', 'coinbase', 'notion', 'canva', 'zoom', 'udemy',
  'gitlab', 'npm', 'stackoverflow', 'cloudflare', 'digitalocean', 'namecheap', 'gitbook',
  'github', 'reddit', 'discord', 'amazon', 'facebook', 'youtube', 'tiktok', 'netflix',
  'instagram', 'ebay', 'paypal',
]);

export const probeBuckets = /** @type {const} */ ([
  '<250ms', '250-500ms', '500ms-1s', '1-2s', '2-3s', '3-4s', '4-5s', '5-8s', '8-12s', '12s+',
]);

// A logical task may use up to six sources. Record real deadline expirations even
// when another source succeeds. 'missing' includes non-timeout errors and unusable replies.
const outcomes = /** @type {const} */ ([
  'ok', 'missing',
  'ok_t1', 'ok_t2', 'ok_t3', 'ok_t4', 'ok_t5', 'ok_t6',
  'missing_t1', 'missing_t2', 'missing_t3', 'missing_t4', 'missing_t5', 'missing_t6',
]);

export const egressFields = /** @type {const} */ ({
  queue_mode: ['pooled', 'conservative'],
  scan_tail: ['egress', 'other'],
  scan_bucket: ['<3s', '3-5s', '5-8s', '8-12s', '12s+'],
  probe_id: homeProbeIds,
  probe_wait: probeBuckets,
  probe_run: probeBuckets,
  probe_end: outcomes,
  tail_id: homeProbeIds,
  tail_wait: probeBuckets,
  tail_run: probeBuckets,
  tail_end: outcomes,
  tail_gap: probeBuckets,
});
