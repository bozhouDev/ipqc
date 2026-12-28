'use client';

/**
 * /codex 主卡首屏 3 枚轻动作按钮（复用 tasks.module.css，对齐 ClaudeTasks 风格）：
 * 1. 查看 N 项扣分（无扣分则「查看环境明细」）→ 切至 Tab 1 并定位扣分/环境区
 * 2. 核对 Codex 终端 → 切至 Tab 2（Codex 终端核对）
 * 3. 5 类报错排查 → 切至 Tab 3（报错归因）
 * 不挂载 CheckInvite，不触发 claude_desktop 实验。
 */
import { ListChecks, Terminal, Wrench } from 'lucide-react';
import s from '@/components/purity/tasks.module.css';

interface CodexTasksProps {
  issueCount: number;
  terminalChecked: boolean;
  onWhy: () => void;
  onTerminal: () => void;
  onErrorMatcher: () => void;
}

export function CodexTasks({
  issueCount,
  terminalChecked,
  onWhy,
  onTerminal,
  onErrorMatcher,
}: CodexTasksProps) {
  return (
    <div className={s.wrap}>
      <div className={s.actions} role="group" aria-label="Codex 快速排查">
        <button type="button" onClick={onWhy}>
          <ListChecks />
          {issueCount > 0 ? `查看 ${issueCount} 项扣分` : '查看环境明细'}
        </button>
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
