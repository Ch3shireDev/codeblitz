import { useEffect, useMemo, useRef, useState } from 'react';
import { marked } from 'marked';
import { Snippets } from './Snippets';
import { RecheckButton } from './RecheckButton';
import { buildBlock } from './buildBlock';
import { fmtTime } from '../format';
import type { ArenaState, TaskInfo, StackInfo } from '../types';

const KEY = 'codeblitz.panes';

/** Three resizable columns: backend IDE | frontend IDE | preview + task/judge drawer. */
export function Panes({ urls, state, task, spec, live }: {
  urls: { backend: string; frontend: string; app: string }; state: ArenaState; task?: TaskInfo; spec: string;
  live: { backend: StackInfo; frontend: StackInfo };
}) {
  const [cols, setCols] = useState<number[]>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(KEY) ?? '');
      if (Array.isArray(v) && v.length === 3) return v;
    } catch { /* default */ }
    return [36, 36, 28];
  });
  const [dragging, setDragging] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => localStorage.setItem(KEY, JSON.stringify(cols)), [cols]);

  useEffect(() => {
    if (dragging === null) return;
    const move = (e: PointerEvent) => {
      const box = ref.current!.getBoundingClientRect();
      const x = ((e.clientX - box.left) / box.width) * 100;
      setCols((c) => {
        const next = [...c];
        const left = c.slice(0, dragging).reduce((a, b) => a + b, 0);
        const pair = c[dragging] + c[dragging + 1];
        const w = Math.min(Math.max(x - left, 8), pair - 8);
        next[dragging] = w;
        next[dragging + 1] = pair - w;
        return next;
      });
    };
    const up = () => setDragging(null);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  }, [dragging]);

  const template = `${cols[0]}fr 6px ${cols[1]}fr 6px ${cols[2]}fr`;
  return (
    <div className={`panes ${dragging !== null ? 'dragging' : ''}`} ref={ref} style={{ gridTemplateColumns: template }}>
      <Pane title={`Backend · ${live.backend.label}`} badge={state.env.build.backend}>
        <iframe data-pane="backend" src={urls.backend} title="VS Code backend" />
      </Pane>
      <div className="gutter" onPointerDown={() => setDragging(0)} />
      <Pane title={`Frontend · ${live.frontend.label}`} badge={state.env.build.frontend}>
        <iframe data-pane="frontend" src={urls.frontend} title="VS Code frontend" />
      </Pane>
      <div className="gutter" onPointerDown={() => setDragging(1)} />
      <RightColumn url={urls.app} state={state} task={task} spec={spec} frontend={live.frontend} />
    </div>
  );
}

function Pane({ title, badge, children }: { title: string; badge?: string; children: React.ReactNode }) {
  return (
    <section className="pane">
      <header>
        <span>{title}</span>
        {badge && badge !== 'unknown' && <span className={`badge ${badge}`}>{badge === 'ok' ? 'build ok' : 'build error'}</span>}
      </header>
      <div className="pane-body">{children}</div>
    </section>
  );
}

function RightColumn({ url, state, task, spec, frontend }: { url: string; state: ArenaState; task?: TaskInfo; spec: string; frontend: StackInfo }) {
  const [reloadKey, setReloadKey] = useState(0);
  const [tab, setTab] = useState<'spec' | 'judge' | 'snippets'>('spec');
  const [split, setSplit] = useState(58);
  const specHtml = useMemo(() => marked.parse(spec, { async: false }) as string, [spec]);
  const failing = state.checks.filter((c) => c.ok === false).length;
  // Reload the preview when the dev server comes back (after a scramble or a crash).
  useEffect(() => {
    if (state.env.app) setReloadKey((k) => k + 1);
  }, [state.env.app]);

  return (
    <section className="pane right" style={{ gridTemplateRows: `${split}% 6px 1fr` }}>
      <div className="preview">
        <header>
          <span>Podgląd</span>
          <a className="url" href={url} target="_blank" rel="noreferrer">{url}</a>
          <button className="ghost small" onClick={() => setReloadKey((k) => k + 1)} title="Przeładuj">⟳</button>
        </header>
        <div className="pane-body">
          {/* While the dev server is down the browser would show its own (light) error page. */}
          {state.env.app ? (
            <iframe key={reloadKey} data-pane="preview" src={url} title="Podgląd aplikacji" />
          ) : (
            <div className="preview-down">
              <div className="spinner" />
              <p>Aplikacja {frontend.label} nie odpowiada.<br /><span className="muted">Podgląd wróci sam, gdy <code>{frontend.devServer}</code> wystartuje.</span></p>
            </div>
          )}
        </div>
      </div>
      <div className="gutter h" onPointerDown={(e) => {
        const box = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect();
        document.body.classList.add('dragging');
        const move = (ev: PointerEvent) => setSplit(Math.min(85, Math.max(15, ((ev.clientY - box.top) / box.height) * 100)));
        const up = () => {
          document.body.classList.remove('dragging');
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      }} />
      <div className="drawer">
        <div className="tabs">
          <button className={tab === 'spec' ? 'active' : ''} onClick={() => setTab('spec')}>Zadanie</button>
          <button className={tab === 'judge' ? 'active' : ''} onClick={() => setTab('judge')}>
            Sędzia {failing > 0 && <span className="count">{failing}</span>}
          </button>
          <button className={tab === 'snippets' ? 'active' : ''} onClick={() => setTab('snippets')}>Snippety</button>
        </div>
        {tab === 'spec' && <div className="spec" dangerouslySetInnerHTML={{ __html: specHtml }} />}
        {tab === 'judge' && <JudgePanel state={state} task={task} />}
        {tab === 'snippets' && <Snippets />}
      </div>
    </section>
  );
}

function JudgePanel({ state, task }: { state: ArenaState; task?: TaskInfo }) {
  const checks = new Map(state.checks.map((c) => [c.id, c]));
  const at = new Map(state.splits.map((x) => [x.id, x.at]));
  return (
    <div className="judge">
      <div className="judge-head">
        <span className="muted small">
          {state.phase === 'running' ? 'Sędzia sprawdza API co ~2 s, UI co ~7 s. ⟳ wymusza sprawdzenie od razu.' : 'Testy ruszą razem z zegarem.'}
        </span>
        {state.phase === 'running' && <RecheckButton state={state} label="Wszystko" />}
      </div>
      <ul className="checks">
        {(task?.splits ?? []).map((s) => {
          const c = checks.get(s.id);
          const done = at.get(s.id);
          return (
            <li key={s.id} className={c?.ok === true ? 'ok' : c?.ok === false ? 'fail' : ''}>
              <span className="mark">{c?.ok === true ? '✔' : c?.ok === false ? '✘' : '·'}</span>
              <div className="check-body">
                <div className="check-title">
                  <span>{s.name}</span>
                  {done !== undefined && done !== null && <span className="num muted small">{fmtTime(done, 1)}</span>}
                  {state.phase === 'running' && <RecheckButton state={state} ids={[s.id]} />}
                </div>
                {c?.ok !== true && buildBlock(state, s.kind) ? (
                  <div className="msg build">⚠ {buildBlock(state, s.kind)}: najpierw napraw kompilację (błędy niżej)</div>
                ) : c?.ok === false && c.message && <div className="msg">{c.message}</div>}
                {!!s.conditions?.length && (
                  <ol className="conditions">{s.conditions.map((x, i) => <li key={i}>{x}</li>)}</ol>
                )}
              </div>
            </li>
          );
        })}
        {(['backend', 'frontend'] as const).map((side) => state.env.build[side] === 'error' && (
          <li key={side} className="fail">
            <span className="mark">⚠</span>
            <div className="check-body">
              <div>Build {side}</div>
              <pre className="msg">{state.env.buildErrors[side].slice(0, 5).join('\n')}</pre>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
