// Mirrors conductor/src/types.ts — the session file format is the contract between them.
export type Side = 'backend' | 'frontend';
/** Stack id per side (stacks/<side>/<id>). Sessions without it were ASP.NET + Angular. */
export interface StackChoice {
  backend: string;
  frontend: string;
}

export type Phase = 'idle' | 'preparing' | 'ready' | 'inspecting' | 'running' | 'finished';

export interface BlitzEvent {
  t: number;
  src: string;
  type: string;
  [key: string]: any;
}

export interface SplitResult {
  id: string;
  name: string;
  kind: 'api' | 'ui';
  at: number | null;
}

export interface CheckState {
  id: string;
  name: string;
  kind: 'api' | 'ui';
  ok: boolean | null;
  message?: string;
  startedAt?: number;
  checkedAt?: number;
}

export interface SessionSummary {
  version: 1;
  id: string;
  taskId: string;
  taskTitle: string;
  startedAt: number;
  endedAt: number | null;
  status: 'solved' | 'dnf' | 'running';
  totalMs: number | null;
  splits: SplitResult[];
  actor?: 'human' | 'ai';
  eventCount?: number;
  /** Missing in sessions from before exchangeable stacks: those are ASP.NET + Angular. */
  stack?: StackChoice;
}

export interface SessionRecord extends SessionSummary {
  events: BlitzEvent[];
}

export interface TaskInfo {
  id: string;
  title: string;
  summary: string;
  difficulty?: string;
  inspectionSeconds: number;
  spec: string;
  /** Stack-specific additions to the spec (tasks/<id>/notes/<stack>.md), keyed by stack id. */
  notes: Record<string, string>;
  /** "side:stack" → why that stack cannot run this task (missing template or test runner). */
  unsupported: Record<string, string>;
  splits: { id: string; name: string; kind: 'api' | 'ui'; conditions?: string[] }[];
}

export interface StackInfo {
  id: string;
  side: Side;
  label: string;
  language: string;
  devServer: string;
  hints: string;
}

export interface ArenaState {
  phase: Phase;
  taskId: string | null;
  stack: StackChoice;
  sessionId: string | null;
  startedAt: number | null;
  inspectionEndsAt: number | null;
  endedAt: number | null;
  totalMs: number | null;
  status: SessionSummary['status'] | null;
  splits: SplitResult[];
  checks: CheckState[];
  env: {
    api: boolean;
    app: boolean;
    ideBackend: boolean;
    ideFrontend: boolean;
    build: Record<Side, 'ok' | 'error' | 'unknown'>;
    buildErrors: Record<Side, string[]>;
  };
  message: string | null;
  checking: string[];
  current?: string | null;
  serverNow: number;
}

export interface Config {
  mode: 'arena' | 'viewer';
  ports: { ideBackend: number; ideFrontend: number; app: number; api: number };
}

export interface SnippetInfo {
  file: string;
  name: string;
  prefix: string[];
  scope: string;
  description: string;
  body: string;
}
