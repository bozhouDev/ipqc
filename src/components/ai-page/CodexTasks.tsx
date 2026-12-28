'use client';

/**
 * /codex 主卡首屏 2 枚克制轻动作按钮（复用 tasks.module.css；书脊已有「为什么是 N 分 ↓」，此处不再重复放扣分按钮）：
 * 1. 核对 Codex 终端 → 切至 Tab 2（Codex 终端核对）
 * 2. 5 类报错排查 → 切至 Tab 3（报错归因）
 * 不挂载 CheckInvite，不触发 claude_desktop 实验。
 */
import { Terminal, Wrench } from 'lucide-react';
import s from '@/components/purity/tasks.module.css';

interface CodexTasksProps {
  issueCount?: number;
  terminalChecked: boolean;
  onWhy?: () => void;
  onTerminal: () => void;
  onErrorMatcher: () => void;
}

export function CodexTasks({
  terminalChecked,
  onTerminal,
  onErrorMatcher,
}: CodexTasksProps) {
  return (
    <div className={s.wrap}>
      <div className={s.actions} role="group" aria-label="Codex 快速排查">
        <button type="button" onClick={onTerminal}>
          <Terminal />
          {terminalChecked ? 'Codex 终端结果' : '核对 Codex 终端'}
        </button>
        <button type="button" onClick={onErrorMatcher}>
          <Wrench />
          5 类报错排查
        </button>
      </div>
    </div>
  );
}
