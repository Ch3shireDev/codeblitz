// Exchangeable stacks in the shell: labels, the spec as seen with a given stack, and grouping of records.
import type { SessionSummary, StackChoice, StackInfo, TaskInfo } from './types';

/** Sessions from before exchangeable stacks were all ASP.NET + Angular. */
export const LEGACY_STACK: StackChoice = { backend: 'aspnet', frontend: 'angular' };

export function stackOf(s: { stack?: StackChoice }): StackChoice {
  return s.stack ?? LEGACY_STACK;
}

export function stackKey(c: StackChoice): string {
  return `${c.backend}+${c.frontend}`;
}

export function sameStack(a: { stack?: StackChoice }, b: StackChoice): boolean {
  return stackKey(stackOf(a)) === stackKey(b);
}

/** Labels when the conductor is not there (replay viewer on GitHub Pages). */
const KNOWN: Record<string, string> = {
  aspnet: 'ASP.NET', python: 'FastAPI', go: 'Go', java: 'Spring Boot', node: 'Express', angular: 'Angular', react: 'React',
};

export function stackInfo(stacks: StackInfo[], side: 'backend' | 'frontend', id: string): StackInfo {
  return stacks.find((s) => s.side === side && s.id === id)
    ?? { id, side, label: KNOWN[id] ?? id, language: '', devServer: side === 'backend' ? 'backend' : 'frontend', hints: '' };
}

export function stackLabel(stacks: StackInfo[], c: StackChoice): string {
  return `${stackInfo(stacks, 'backend', c.backend).label} + ${stackInfo(stacks, 'frontend', c.frontend).label}`;
}

/** Task spec + what is specific to the chosen stacks: their hints and the task's notes for them. */
export function specFor(task: TaskInfo, stacks: StackInfo[], c: StackChoice): string {
  const parts: string[] = [];
  for (const side of ['backend', 'frontend'] as const) {
    const info = stackInfo(stacks, side, c[side]);
    const note = task.notes?.[c[side]];
    if (info.hints || note) parts.push(`### ${side === 'backend' ? 'Backend' : 'Frontend'}: ${info.label}\n\n${[info.hints, note].filter(Boolean).join('\n\n')}`);
  }
  return parts.length ? `${task.spec}\n\n## Twój stos\n\n${parts.join('\n\n')}` : task.spec;
}

export function bySameTaskAndStack(list: SessionSummary[], taskId: string, c: StackChoice): SessionSummary[] {
  return list.filter((s) => s.taskId === taskId && sameStack(s, c));
}
