import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { marked } from 'marked';
import { api } from '../api';
import { fmtDelta, fmtTime } from '../format';
import type { ArenaState, Config, SessionSummary, TaskInfo } from '../types';
import { useArenaState, useFrame } from './useArena';
import { useFocusTracking } from './focus';
import { Panes } from './Panes';
import { RecheckButton } from './RecheckButton';
import { buildBlock } from './buildBlock';

export function Arena({ config, visible = true }: { config: Config; visible?: boolean }) {
  const { state, now } = useArenaState();
  const [tasks, setTasks] = useState<TaskInfo[]>([]);
  const [taskId, setTaskId] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<SessionSummary[]>([]);

  useEffect(() => {
    api.tasks().then((t) => {
      setTasks(t);
      setTaskId((cur) => cur || t[0]?.id || '');
    });
  }, []);
  useEffect(() => {
    if (state?.taskId) setTaskId(state.taskId);
  }, [state?.taskId]);
  useEffect(() => {
    if (state?.phase === 'finished' || state?.phase === 'ready' || state?.phase === 'idle') api.sessions().then(setHistory).catch(() => {});
  }, [state?.phase]);

  const running = state?.phase === 'running';
  useFrame(visible && (running || state?.phase === 'inspecting'));
  useFocusTracking(running);

  const task = tasks.find((t) => t.id === taskId);
  const host = location.hostname;
  const urls = useMemo(() => ({
    backend: `http://${host}:${config.ports.ideBackend}/?folder=/workspace/backend`,
    frontend: `http://${host}:${config.ports.ideFrontend}/?folder=/workspace/frontend`,
    app: `http://${host}:${config.ports.app}/`,
  }), [host, config]);

  const act = useCallback(async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  // Personal bests for this task, for live split comparison.
  const best = useMemo(() => bestFor(history, taskId, state?.sessionId ?? null), [history, taskId, state?.sessionId]);

  if (!state) return <div className="boot">Łączenie z conductorem…</div>;

  const elapsed = running && state.startedAt ? now() - state.startedAt
    : state.phase === 'finished' && state.startedAt && state.endedAt ? state.endedAt - state.startedAt : 0;
  const inspectLeft = state.phase === 'inspecting' && state.inspectionEndsAt ? Math.max(0, state.inspectionEndsAt - now()) : 0;

  return (
    <div className="arena">
      <div className="bar">
        <select value={taskId} onChange={(e) => setTaskId(e.target.value)} disabled={running || state.phase === 'inspecting' || state.phase === 'preparing'}>
          {tasks.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
        </select>
        <PhaseButtons state={state} taskId={taskId} act={act} />
        {error && <span className="error-text">{error}</span>}
        {state.message && (state.phase === 'running' || state.phase === 'finished') && <span className="error-text">⚠ {state.message}</span>}
        <div className="spacer" />
        <EnvDots state={state} />
        <div className={`timer ${state.phase} ${state.status ?? ''}`}>
          {state.phase === 'inspecting' ? Math.ceil(inspectLeft / 1000) : state.status === 'dnf' ? 'DNF' : fmtTime(elapsed)}
        </div>
      </div>
      <SplitStrip state={state} task={task} best={best} elapsed={elapsed} />
      <div className="arena-body">
        <Panes urls={urls} state={state} task={task} />
        <Overlay state={state} task={task} act={act} best={best} inspectLeft={inspectLeft} taskId={taskId} />
      </div>
    </div>
  );
}

/** Best earlier solve of this task (the current attempt excluded, so splits compare against the record to beat). */
function bestFor(history: SessionSummary[], taskId: string, currentId: string | null) {
  const solved = history.filter((s) => s.taskId === taskId && s.status === 'solved' && s.totalMs !== null && s.id !== currentId);
  const pb = solved.reduce<SessionSummary | null>((a, s) => (!a || s.totalMs! < a.totalMs! ? s : a), null);
  return { pb, count: solved.length };
}

function PhaseButtons({ state, taskId, act }: { state: ArenaState; taskId: string; act: (fn: () => Promise<unknown>) => void }) {
  switch (state.phase) {
    case 'idle':
    case 'finished':
      return <button className="primary" onClick={() => act(() => api.prepare(taskId))}>🔀 Scramble</button>;
    case 'preparing':
      return <button disabled>⏳ Przygotowuję…</button>;
    case 'ready':
      return <>
        <button className="primary" onClick={() => act(api.inspect)}>👁 Inspekcja</button>
        <button onClick={() => act(api.go)}>▶ Start</button>
        <button className="ghost" onClick={() => act(() => api.prepare(taskId))}>🔀</button>
      </>;
    case 'inspecting':
      return <button className="primary" onClick={() => act(api.go)}>▶ Start teraz</button>;
    case 'running':
      return <>
        <RecheckButton state={state} label="Sprawdź wszystko" />
        <button className="danger" onClick={() => { if (confirm('Przerwać próbę? Zostanie zapisana jako DNF.')) act(api.finish); }}>■ DNF</button>
      </>;
  }
}

function EnvDots({ state }: { state: ArenaState }) {
  const e = state.env;
  const dot = (ok: boolean, label: string, title: string, warn = false) => (
    <span className={`dot ${ok ? (warn ? 'warn' : 'ok') : 'off'}`} title={title}>{label}</span>
  );
  return (
    <div className="env">
      {dot(e.api, 'API', e.build.backend === 'error' ? e.buildErrors.backend.join('\n') : 'ASP.NET :5000', e.build.backend === 'error')}
      {dot(e.app, 'APP', e.build.frontend === 'error' ? e.buildErrors.frontend.join('\n') : 'Angular :4200', e.build.frontend === 'error')}
      {dot(e.ideBackend && e.ideFrontend, 'IDE', 'code-server')}
    </div>
  );
}

/** One small line under the split name: what the judge is doing with it, or what is still missing. */
function SplitStatus({ state, id, done }: { state: ArenaState; id: string; done: boolean }) {
  if (state.phase !== 'running') return null;
  const c = state.checks.find((x) => x.id === id);
  let text = '';
  let cls = '';
  const blocked = c?.ok !== true ? buildBlock(state, c?.kind) : null;
  if (blocked) { text = `⚠ ${blocked}`; cls = 'build'; }
  else if (state.current === id) { text = 'sprawdzam…'; cls = 'now'; }
  else if (c?.ok === false && c.message) { text = c.message; cls = done ? 'regress' : 'fail'; }
  else if (!done && (c?.ok === null || c?.ok === undefined)) text = c?.kind === 'ui' && !state.env.app ? 'czeka na Angulara' : 'czeka na sprawdzenie';
  if (!text) return null;
  return <span className={`split-status ${cls}`}>{text}</span>;
}

function SplitStrip({ state, task, best, elapsed }: { state: ArenaState; task?: TaskInfo; best: ReturnType<typeof bestFor>; elapsed: number }) {
  const defs = state.splits.length ? state.splits : task?.splits.map((s) => ({ ...s, at: null })) ?? [];
  const checks = new Map(state.checks.map((c) => [c.id, c]));
  const nextIdx = defs.findIndex((s) => s.at === null);
  return (
    <div className="splits">
      {defs.map((s, i) => {
        const c = checks.get(s.id);
        const pbAt = best.pb?.splits.find((x) => x.id === s.id)?.at ?? null;
        const blocked = state.phase === 'running' && c?.ok !== true ? buildBlock(state, s.kind) : null;
        const cls = [s.at !== null ? 'done' : blocked ? 'build' : c?.ok === false ? 'fail' : i === nextIdx && state.phase === 'running' ? 'next' : '',
          s.at !== null && blocked ? 'build' : ''].join(' ');
        const conditions = task?.splits.find((x) => x.id === s.id)?.conditions ?? [];
        const title = [blocked ? `⚠ ${blocked}: test nie ma czego sprawdzić, dopóki kod się nie skompiluje` : '',
          c?.ok === false && c.message ? `✘ ${c.message}` : '', ...conditions.map((x) => `• ${x}`)].filter(Boolean).join('\n');
        return (
          <div key={s.id} className={`split ${cls}`} title={title}>
            <span className="split-name">{s.name}</span>
            {state.phase === 'running' && <RecheckButton state={state} ids={[s.id]} className="split-recheck" />}
            <SplitStatus state={state} id={s.id} done={s.at !== null} />
            <span className="split-time">
              {s.at !== null ? fmtTime(s.at, 1) : state.phase === 'running' && i === nextIdx ? fmtTime(elapsed, 0) : ''}
              {s.at !== null && pbAt !== null && <em className={s.at <= pbAt ? 'ahead' : 'behind'}>{fmtDelta(s.at - pbAt)}</em>}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Overlay({ state, task, act, best, inspectLeft, taskId }: {
  state: ArenaState; task?: TaskInfo; act: (fn: () => Promise<unknown>) => void;
  best: ReturnType<typeof bestFor>; inspectLeft: number; taskId: string;
}) {
  const specHtml = useMemo(() => (task ? marked.parse(task.spec, { async: false }) as string : ''), [task]);
  const scrollRef = useRef<HTMLDivElement>(null);
  // The overlay can be hidden to browse the preview and the code (e.g. after a solve); a new phase shows it again.
  const [hiddenIn, setHiddenIn] = useState<string | null>(null);
  if (state.phase === 'running') return null;
  const hideable = state.phase === 'idle' || state.phase === 'ready' || state.phase === 'finished';
  if (hideable && hiddenIn === `${state.phase}:${state.sessionId}`) {
    return (
      <button className="overlay-restore" onClick={() => setHiddenIn(null)}>
        ▲ {state.phase === 'finished' ? 'Pokaż wynik' : 'Pokaż panel'}
      </button>
    );
  }
  const hideButton = hideable && (
    <button className="ghost small card-close" title="Ukryj, żeby przeglądać podgląd i kod" onClick={() => setHiddenIn(`${state.phase}:${state.sessionId}`)}>✕</button>
  );

  let card;
  if (state.phase === 'idle') {
    card = <>
      <h2>{task?.title ?? 'Wybierz zadanie'}</h2>
      <p className="muted">{task?.summary}</p>
      <p>
        <b>Scramble</b> przywraca oba projekty do szablonu i restartuje <code>dotnet watch</code> oraz <code>ng serve</code>.
        Potem masz {task?.inspectionSeconds ?? 15} s inspekcji na przeczytanie zadania i zegar rusza.
        Zegar staje sam w chwili zaliczenia ostatniego etapu.
      </p>
      <button className="primary big" onClick={() => act(() => api.prepare(taskId))}>🔀 Scramble</button>
    </>;
  } else if (state.phase === 'preparing') {
    card = <>
      <div className="spinner" />
      <h2>Przygotowuję środowisko</h2>
      <p className="muted">{state.message}</p>
      <EnvList state={state} />
    </>;
  } else if (state.phase === 'ready') {
    card = <>
      <h2>Gotowe</h2>
      {state.message && <p className="error-text">{state.message}</p>}
      <p>Oba projekty są w stanie początkowym, serwery działają.</p>
      <div className="row">
        <button className="primary big" onClick={() => act(api.inspect)}>👁 Inspekcja ({task?.inspectionSeconds ?? 15} s)</button>
        <button className="big" onClick={() => act(api.go)}>▶ Start od razu</button>
      </div>
      {best.pb && <p className="muted">PB: <b>{fmtTime(best.pb.totalMs)}</b> · ułożone {best.count}×</p>}
    </>;
  } else if (state.phase === 'inspecting') {
    return (
      <div className="overlay inspect">
        <div className="inspect-head">
          <div className="countdown">{Math.ceil(inspectLeft / 1000)}</div>
          <button className="primary big" onClick={() => act(api.go)}>▶ Start teraz</button>
        </div>
        <div className="spec card wide" ref={scrollRef} dangerouslySetInnerHTML={{ __html: specHtml }} />
      </div>
    );
  } else if (state.phase === 'finished') {
    const solved = state.status === 'solved';
    const isPb = solved && (!best.pb || state.totalMs! < best.pb.totalMs!);
    card = <>
      <h2>{solved ? (isPb ? '🏆 Nowy rekord!' : 'Ułożone') : 'DNF'}</h2>
      <div className={`result ${solved ? '' : 'dnf'}`}>{solved ? fmtTime(state.totalMs) : 'DNF'}</div>
      {best.pb && solved && <p className="muted">{isPb ? 'Poprzedni PB' : 'PB'} {fmtTime(best.pb.totalMs)} ({fmtDelta(state.totalMs! - best.pb.totalMs!)})</p>}
      <table className="mini">
        <tbody>
          {state.splits.map((s) => (
            <tr key={s.id}><td>{s.name}</td><td className="num">{fmtTime(s.at, 1)}</td></tr>
          ))}
        </tbody>
      </table>
      <div className="row">
        <a className="button primary big" href={`#/replay/${state.sessionId}`}>▶ Replay i analiza</a>
        <button className="big" onClick={() => act(() => api.prepare(taskId))}>🔀 Kolejna próba</button>
      </div>
    </>;
  }
  return (
    <div className="overlay" onClick={(e) => { if (hideable && e.target === e.currentTarget) setHiddenIn(`${state.phase}:${state.sessionId}`); }}>
      <div className="card">{hideButton}{card}</div>
    </div>
  );
}

function EnvList({ state }: { state: ArenaState }) {
  const e = state.env;
  const item = (ok: boolean, label: string) => <li className={ok ? 'ok' : ''}>{ok ? '✔' : '…'} {label}</li>;
  return (
    <ul className="envlist">
      {item(e.ideBackend, 'VS Code: backend')}
      {item(e.ideFrontend, 'VS Code: frontend')}
      {item(e.api, 'dotnet watch → :5000')}
      {item(e.app, 'ng serve → :4200')}
    </ul>
  );
}
