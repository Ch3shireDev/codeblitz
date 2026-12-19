import type { ArenaState, Config, SessionRecord, SessionSummary, SnippetInfo, StackChoice, StackInfo, TaskInfo } from './types';

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
  return data as T;
}

export const api = {
  config: () => req<Config>('GET', 'api/config'),
  tasks: () => req<TaskInfo[]>('GET', 'api/tasks'),
  snippets: () => req<SnippetInfo[]>('GET', 'api/snippets'),
  state: () => req<ArenaState>('GET', 'api/state'),
  stacks: () => req<StackInfo[]>('GET', 'api/stacks'),
  /** Main files of the templates a scramble would give (task picker preview). */
  preview: (taskId: string, stack: StackChoice) =>
    req<Record<'backend' | 'frontend', { path: string; content: string }[]>>('GET',
      `api/preview?taskId=${encodeURIComponent(taskId)}&backend=${encodeURIComponent(stack.backend)}&frontend=${encodeURIComponent(stack.frontend)}`),
  prepare: (taskId: string, stack?: StackChoice) => req('POST', 'api/session/prepare', { taskId, stack }),
  inspect: () => req('POST', 'api/session/inspect', {}),
  go: () => req('POST', 'api/session/go', {}),
  finish: () => req('POST', 'api/session/finish', {}),
  /** Run the given splits (or all of them) now instead of waiting for the judge cycle. */
  check: (ids?: string[]) => req('POST', 'api/judge/check', { ids }),
  sessions: () => req<SessionSummary[]>('GET', 'api/sessions'),
  session: (id: string) => req<SessionRecord>('GET', `api/sessions/${encodeURIComponent(id)}`),
  deleteSession: (id: string) => req('DELETE', `api/sessions/${encodeURIComponent(id)}`),
  events: (events: unknown[]) => req('POST', 'api/events', events),
};

/** Server-sent arena state, with a clock offset so timers match the conductor. */
export function subscribeState(onState: (s: ArenaState, clockOffset: number) => void): () => void {
  let es: EventSource | null = null;
  let closed = false;
  let retry: number | undefined;
  const connect = () => {
    es = new EventSource('api/stream');
    es.onmessage = (m) => {
      const s = JSON.parse(m.data) as ArenaState;
      onState(s, s.serverNow - Date.now());
    };
    es.onerror = () => {
      es?.close();
      if (!closed) retry = window.setTimeout(connect, 1500);
    };
  };
  connect();
  return () => {
    closed = true;
    clearTimeout(retry);
    es?.close();
  };
}
