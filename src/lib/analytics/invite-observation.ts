import { CHECK_TOPICS, isCheckInvite, type CheckTopic } from '@/lib/tools/check-invite';
import { trackFeature } from './client';

type InviteLocation = Pick<Location, 'pathname' | 'search' | 'hash'>;

// 受邀页加载时就记录到达，不依赖完成后才出现的回复按钮。每次进入该页最多计一次同项成功。
export function createInviteObservation(send = trackFeature) {
  let active: CheckTopic | undefined;
  let completed = false;

  function visit(location: InviteLocation) {
    const topic = CHECK_TOPICS.find((item) => isCheckInvite(item, location));
    if (active === topic) return;
    active = topic;
    completed = false;
    if (active) send('check_invite_action', { topic: active, action: 'landing' });
  }

  function complete(topic: CheckTopic, location: InviteLocation) {
    if (completed || active !== topic || !isCheckInvite(topic, location)) return;
    completed = true;
    send('check_invite_action', { topic, action: 'complete' });
  }

  return { visit, complete };
}

export const inviteObservation = createInviteObservation();
