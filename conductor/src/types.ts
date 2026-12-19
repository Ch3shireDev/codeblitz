export type Side = 'backend' | 'frontend';

/** Stack id per side (stacks/<side>/<id>). Sessions without it were ASP.NET + Angular. */
export interface StackChoice {
  backend: string;
  frontend: string;
}

/** One recorded thing that happened during a session. `t` is epoch ms. */
export interface BlitzEvent {
  t: number;
  src: string;
  type: string;
  [key: string]: unknown;
}

export interface SplitResult {
  id: string;
  name: string;
  kind: 'api' | 'ui';
  /** ms from session start when the check first passed */
  at: number | null;
}

export interface CheckState {
  id: string;
  name: string;
  kind: 'api' | 'ui';
  ok: boolean | null;
  message?: string;
  /** When this check began: the moment its verdict applies to (used for split times). */
  startedAt?: number;
  checkedAt?: number;
}

export type SessionStatus = 'solved' | 'dnf' | 'running';

export interface SessionRecord {
  version: 1;
  id: string;
  taskId: string;
  taskTitle: string;
  startedAt: number;
  endedAt: number | null;
  status: SessionStatus;
  totalMs: number | null;
  splits: SplitResult[];
  /** Missing in sessions from before exchangeable stacks: those are { backend: 'aspnet', frontend: 'angular' }. */
  stack?: StackChoice;
  /** 'ai': a test run by an agent. Kept on disk (replayable by id) but left out of history, PBs and stats. */
  actor?: 'human' | 'ai';
  events: BlitzEvent[];
}

export interface SessionSummary extends Omit<SessionRecord, 'events'> {
  eventCount: number;
}

export type Phase = 'idle' | 'preparing' | 'ready' | 'inspecting' | 'running' | 'finished';
