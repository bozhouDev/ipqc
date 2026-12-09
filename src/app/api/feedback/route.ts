import crypto from 'node:crypto';
import { z } from 'zod';
import { parseIp } from '@/lib/datasets/ip-utils';
import { getDatasetStore } from '@/lib/datasets/store';
import {
  checkRateLimit,
  getRateLimitIdentity,
  jsonNoStore,
  verifyFeedbackToken,
} from '@/lib/server/security';
import { getStorage } from '@/lib/server/storage';
import type { FeedbackKind, FeedbackResponse } from '@/types/ipqc';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const KIND_ENUM = z.enum(['normal', 'challenge', 'blocked', 'correction']);
const LEGACY_STATUS_ENUM = z.enum(['normal', 'challenge', 'blocked']);

const feedbackSchema = z
  .object({
    ip: z.string().min(3).max(64),
    kind: KIND_ENUM.optional(),
    outcome: LEGACY_STATUS_ENUM.optional(),
    status: LEGACY_STATUS_ENUM.optional(),
    feedbackToken: z.string().min(8).max(128).optional(),
    platform: z.enum(['claude', 'chatgpt', 'gemini', 'general']).default('general'),
    note: z.string().max(200).optional(),
    suggestedType: z.string().max(40).optional(),
    suggestedCountry: z.string().max(40).optional(),
  })
  .refine((d) => Boolean(d.kind || d.outcome || d.status), {
    message: '缺少反馈类型（kind / outcome / status）',
  });

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonNoStore<FeedbackResponse>(
      { ok: false, message: '请求体 JSON 格式错误。' },
      { status: 400 }
    );
  }

  const parsedBody = feedbackSchema.safeParse(body);
  if (!parsedBody.success) {
    return jsonNoStore<FeedbackResponse>(
      { ok: false, message: '提交参数不合法，请检查 IP、反馈类型、平台与备注长度（≤ 200 字）。' },
      { status: 400 }
    );
  }

  const kind: FeedbackKind =
    parsedBody.data.kind ??
    parsedBody.data.outcome ??
    parsedBody.data.status ??
    'normal';

  const callerKey = getRateLimitIdentity(request.headers);
  const isCorrection = kind === 'correction';
  const rateLimit = checkRateLimit(
    isCorrection ? `api:feedback:correction:${callerKey}` : `api:feedback:${callerKey}`,
    isCorrection ? 10 : 15,
    60 * 60 * 1000
  );
  if (!rateLimit.allowed) {
    return jsonNoStore<FeedbackResponse>(
      { ok: false, message: '提交过于频繁，请稍后再试。' },
      { status: 429, headers: { 'Retry-After': String(rateLimit.retryAfterSec) } }
    );
  }

  const parsedIp = parseIp(parsedBody.data.ip);
  if (!parsedIp || parsedIp.isPrivate) {
    return jsonNoStore<FeedbackResponse>(
      { ok: false, message: '仅接受合法公网 IPv4 / IPv6 地址。' },
      { status: 400 }
    );
  }

  // 防投毒校验：
  // - 体验回报（normal / challenge / blocked）要求携带当前会话测过该 IP 的签名令牌；
  // - 数据纠错（correction）允许对任意合法公网 IP 提交（受按 IP 限流保护），但须写明纠错说明。
  if (!isCorrection) {
    if (
      !parsedBody.data.feedbackToken ||
      !verifyFeedbackToken(parsedIp.normalized, parsedBody.data.feedbackToken)
    ) {
      return jsonNoStore<FeedbackResponse>(
        {
          ok: false,
          message: '会话校验令牌无效或已过期，请重新检测该 IP 后再提交回报。',
        },
        { status: 403 }
      );
    }
  } else {
    const hasReason =
      Boolean(parsedBody.data.note?.trim() && parsedBody.data.note.trim().length >= 2) ||
      Boolean(parsedBody.data.suggestedType?.trim()) ||
      Boolean(parsedBody.data.suggestedCountry?.trim());
    if (!hasReason) {
      return jsonNoStore<FeedbackResponse>(
        {
          ok: false,
          message: '提交纠错时请简述具体误判情况（如实际应为家宽或归属国家）。',
        },
        { status: 400 }
      );
    }
  }

  const noteParts: string[] = [];
  if (parsedBody.data.suggestedType?.trim()) {
    noteParts.push(`[期望类型:${parsedBody.data.suggestedType.trim()}]`);
  }
  if (parsedBody.data.suggestedCountry?.trim()) {
    noteParts.push(`[期望地区:${parsedBody.data.suggestedCountry.trim()}]`);
  }
  if (parsedBody.data.note?.trim()) {
    noteParts.push(parsedBody.data.note.trim());
  }
  const combinedNote = noteParts.length > 0 ? noteParts.join(' ').slice(0, 260) : null;

  const offline = getDatasetStore().lookup(parsedIp);
  const id = crypto.randomUUID();
  await getStorage().saveFeedback({
    id,
    ip: parsedIp.normalized,
    cidr24: parsedIp.cidr24,
    asn: offline.asn.asn,
    outcome: kind,
    platform: parsedBody.data.platform,
    note: combinedNote,
    createdAt: new Date().toISOString(),
  });

  return jsonNoStore<FeedbackResponse>(
    {
      ok: true,
      id,
      kind,
      message: isCorrection
        ? '纠错线索已记录！复核确认后会更新规则并公开记入纠错记录。'
        : '感谢回报！记录已匿名入库，仅用于持续校准评分模型。',
    },
    { status: 201 }
  );
}
