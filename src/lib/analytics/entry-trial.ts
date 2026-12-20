export type EntryTest = 'home_mobile' | 'claude_desktop';
type TrialMode = 'aa' | 'ab';
export type Assignment = {
  test: EntryTest;
  mode: TrialMode;
  arm: 'control' | 'variant';
  expires: number;
};
const KEY = 'ipqc:entry-trial:v1';

export function trialMode(test: EntryTest): TrialMode | null {
  const mode = test === 'home_mobile'
    ? process.env.NEXT_PUBLIC_HOME_ENTRY_TRIAL
    : process.env.NEXT_PUBLIC_CLAUDE_ENTRY_TRIAL;
  return mode === 'aa' || mode === 'ab' ? mode : null;
}

// No user identifier. One expiring choice across both tests, never a URL or a target address.
export function readAssignment(storage: Storage, now: number): Assignment | null {
  const saved = storage.getItem(KEY);
  if (!saved) return null;
  let item: Assignment;
  try {
    item = JSON.parse(saved);
  } catch {
    return null;
  }
  if (!item || (item.test !== 'home_mobile' && item.test !== 'claude_desktop') ||
      !['control', 'variant'].includes(item.arm) || !Number.isFinite(item.expires) ||
      item.expires <= now || !item.mode || trialMode(item.test) !== item.mode) return null;
  return item;
}

export function assignEntry(test: EntryTest, storage: Storage, now = Date.now()): Assignment | null {
  const mode = trialMode(test);
  if (!mode) return null;
  const prior = readAssignment(storage, now);
  if (prior) return prior.test === test ? prior : null;
  const assignment: Assignment = {
    test, mode, arm: Math.random() < 0.5 ? 'control' : 'variant',
    expires: now + 28 * 86400000,
  };
  storage.setItem(KEY, JSON.stringify(assignment));
  return assignment;
}

const RELATED_EVENTS = new Set([
  'scan_result', 'scan_error', 'ai_nav_click', 'home_task_click', 'tool_result',
  'connectivity_pack_import', 'workbench_tab_switch', 'cli_cmd_copy', 'cli_linkage_result',
  'exit_terminal_click', 'error_matcher_run', 'availability_details', 'panel_view',
]);

export function trialFields(name: string): { experiment: string; arm: string } | null {
  if (!RELATED_EVENTS.has(name) || (!trialMode('home_mobile') && !trialMode('claude_desktop'))) return null;
  try {
    const choice = readAssignment(window.localStorage, Date.now());
    return choice ? { experiment: choice.test + '_' + choice.mode, arm: choice.arm } : null;
  } catch {
    return null;
  }
}
