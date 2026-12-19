import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { fmtDate, fmtDelta, fmtTime } from '../format';
import type { BlitzEvent, SessionRecord, SessionSummary } from '../types';
import { analyze, type Analysis } from './analysis';
import { CodeView } from './CodeView';
import { ReplayEngine } from './engine';
import { Timeline } from './Timeline';
import { stackLabel, stackOf } from '../stacks';
import { useStacks } from '../useStacks';

const SPEEDS = [1, 2, 4, 8, 16, 32];

export function ReplayPage({ id, viewer }: { id: string | null; viewer: boolean }) {
  const [rec, setRec] = useState<SessionRecord | null>(null);
  const [others, setOthers] = useState<SessionSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRec(null);
    setError(null);
    if (!id) return;
    api.session(id).then(setRec).catch((e) => setError(e.message));
    if (!viewer) api.sessions().then(setOthers).catch(() => {});
  }, [id, viewer]);

  if (!id && !rec) return <Picker viewer={viewer} onLoad={setRec} />;
  if (error) return <div className="center"><p className="error-text">{error}</p></div>;
  if (!rec) return <div className="boot">Wczytuję replay…</div>;
  return <Player rec={rec} others={others} />;
}

function Picker({ viewer, onLoad }: { viewer: boolean; onLoad: (r: SessionRecord) => void }) {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!viewer) api.sessions().then(setSessions).catch(() => {});
  }, [viewer]);
  const load = async (file: File) => {
    try {
      const rec = JSON.parse(await file.text()) as SessionRecord;
      if (!Array.isArray(rec.events)) throw new Error('To nie jest plik sesji CodeBlitz.');
      onLoad(rec);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <div
      className="center picker"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const f = e.dataTransfer.files[0];
        if (f) void load(f);
      }}
    >
      <div className="card">
        <h2>Replay</h2>
        <p>Upuść tutaj plik sesji <code>.json</code> (eksport z Historii) albo wybierz go:</p>
        <input type="file" accept="application/json,.json" onChange={(e) => e.target.files?.[0] && load(e.target.files[0])} />
        {err && <p className="error-text">{err}</p>}
        {!viewer && sessions.length > 0 && <>
          <h3>Ostatnie sesje</h3>
          <ul className="plain">
            {sessions.slice(0, 10).map((s) => (
              <li key={s.id}><a href={`#/replay/${s.id}`}>{fmtDate(s.startedAt)} · {s.taskTitle} · {s.status === 'solved' ? fmtTime(s.totalMs) : 'DNF'}</a></li>
            ))}
          </ul>
        </>}
      </div>
    </div>
  );
}

function Player({ rec, others }: { rec: SessionRecord; others: SessionSummary[] }) {
  const engine = useMemo(() => new ReplayEngine(rec), [rec]);
  const analysis = useMemo(() => analyze(rec, engine.events, engine.duration, others), [rec, engine, others]);
  const [pos, setPos] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(4);
  const [skipIdle, setSkipIdle] = useState(true);
  const [tab, setTab] = useState<'analysis' | 'events' | 'logs'>('analysis');
  const stacks = useStacks();
  const posRef = useRef(0);
  posRef.current = pos;

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const dt = (now - last) * speed;
      last = now;
      let next = posRef.current + dt;
      if (skipIdle) {
        const ne = engine.nextEventAfter(posRef.current);
        if (ne !== null && ne - posRef.current > 3000) next = Math.max(next, ne - 500);
      }
      if (next >= engine.duration) {
        next = engine.duration;
        setPlaying(false);
      }
      setPos(next);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, skipIdle, engine]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'SELECT') return;
      if (e.code === 'Space') { e.preventDefault(); setPlaying((p) => !p); }
      if (e.code === 'ArrowRight') setPos((p) => Math.min(engine.duration, p + (e.shiftKey ? 30000 : 5000)));
      if (e.code === 'ArrowLeft') setPos((p) => Math.max(0, p - (e.shiftKey ? 30000 : 5000)));
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [engine]);

  const seek = useCallback((ms: number) => setPos(ms), []);
  const frame = engine.frameAt(pos);
  const now = engine.t0 + pos;

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(rec)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `codeblitz-${rec.taskId}-${rec.id}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="replay">
      <div className="bar">
        <b>{rec.taskTitle}</b>
        <span className="muted">{stackLabel(stacks, stackOf(rec))}</span>
        <span className="muted">{fmtDate(rec.startedAt)}</span>
        <span className={`result-chip ${rec.status}`}>{rec.status === 'solved' ? fmtTime(rec.totalMs) : rec.status === 'dnf' ? 'DNF' : 'w toku'}</span>
        {frame.desync > 0 && <span className="muted" title="Część edycji nie zgadzała się z oczekiwaną długością pliku">⚠ desync {frame.desync}</span>}
        <div className="spacer" />
        <button className="ghost" onClick={exportJson}>⤓ Eksport JSON</button>
      </div>
      <div className="replay-body">
        <div className="replay-code">
          <CodeView side="backend" frame={frame} now={now} focused={frame.focus === 'backend'} fallback={engine.firstEdited.backend} />
          <CodeView side="frontend" frame={frame} now={now} focused={frame.focus === 'frontend'} fallback={engine.firstEdited.frontend} />
        </div>
        <aside className="replay-side">
          <div className="tabs">
            <button className={tab === 'analysis' ? 'active' : ''} onClick={() => setTab('analysis')}>Analiza</button>
            <button className={tab === 'events' ? 'active' : ''} onClick={() => setTab('events')}>Zdarzenia</button>
            <button className={tab === 'logs' ? 'active' : ''} onClick={() => setTab('logs')}>Logi</button>
          </div>
          {tab === 'analysis' && <AnalysisPanel a={analysis} onSeek={seek} />}
          {tab === 'events' && <EventsPanel events={engine.events} t0={engine.t0} pos={pos} onSeek={seek} />}
          {tab === 'logs' && <LogsPanel events={engine.events} t0={engine.t0} pos={pos} />}
        </aside>
      </div>
      <div className="transport">
        <button className="primary" onClick={() => { if (pos >= engine.duration) setPos(0); setPlaying((p) => !p); }}>{playing ? '❚❚' : '▶'}</button>
        <span className="clock">{fmtTime(pos, 1)} / {fmtTime(engine.duration, 1)}</span>
        <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
          {SPEEDS.map((s) => <option key={s} value={s}>{s}×</option>)}
        </select>
        <label className="check"><input type="checkbox" checked={skipIdle} onChange={(e) => setSkipIdle(e.target.checked)} /> pomijaj przerwy</label>
        <span className="focus-chip">fokus: <b>{paneName(frame.focus)}</b></span>
        <div className="legend">
          <span className="lg backend">backend</span><span className="lg frontend">frontend</span><span className="lg split">split</span>
          <span className="lg red">build ✘</span><span className="lg idle">przerwa</span>
        </div>
      </div>
      <Timeline rec={rec} analysis={analysis} pos={pos} onSeek={seek} />
    </div>
  );
}

function paneName(p: string | null) {
  return ({ backend: 'VS Code backend', frontend: 'VS Code frontend', preview: 'podgląd', shell: 'CodeBlitz', away: 'poza oknem' } as Record<string, string>)[p ?? ''] ?? '—';
}

function AnalysisPanel({ a, onSeek }: { a: Analysis; onSeek: (ms: number) => void }) {
  const focusTotal = Object.values(a.focus).reduce((s, v) => s + v, 0) || 1;
  return (
    <div className="analysis">
      <h4>Wnioski</h4>
      <ul className="insights">{a.insights.map((s, i) => <li key={i}>{s}</li>)}</ul>

      <h4>Etapy</h4>
      <table className="mini">
        <thead><tr><th>etap</th><th>czas</th><th>segment</th><th>vs best</th></tr></thead>
        <tbody>
          {a.segments.map((s) => (
            <tr key={s.id} className={s.at !== null ? 'clickable' : 'muted'} onClick={() => s.at !== null && onSeek(Math.max(0, s.at - (s.seg ?? 0)))}>
              <td>{s.name}</td>
              <td className="num">{fmtTime(s.at, 1)}</td>
              <td className="num">{fmtTime(s.seg, 1)}</td>
              <td className={`num ${s.seg !== null && s.bestSeg !== null ? (s.seg <= s.bestSeg ? 'ahead' : 'behind') : ''}`}>
                {s.seg !== null && s.bestSeg !== null ? fmtDelta(s.seg - s.bestSeg) : ''}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h4>Gdzie był fokus</h4>
      <div className="bars">
        {Object.entries(a.focus).sort((x, y) => y[1] - x[1]).map(([k, v]) => (
          <div key={k} className="barrow">
            <span>{paneName(k)}</span>
            <div className="barbox"><div className={`barfill ${k}`} style={{ width: `${(v / focusTotal) * 100}%` }} /></div>
            <span className="num">{fmtTime(v, 0)}</span>
          </div>
        ))}
      </div>

      <h4>Pisanie</h4>
      <table className="mini">
        <tbody>
          <tr><td>edycje backend / frontend</td><td className="num">{a.edits.backend} / {a.edits.frontend}</td></tr>
          <tr><td>wpisane znaki</td><td className="num">{a.typed.backend} / {a.typed.frontend}</td></tr>
          <tr><td>usunięte znaki</td><td className="num">{a.deleted.backend} / {a.deleted.frontend}</td></tr>
          <tr><td>undo · zapisy</td><td className="num">{a.undo} · {a.saves}</td></tr>
          <tr><td>snippety / wklejki</td><td className="num">{a.blocks.n} · {a.blocks.chars} zn.</td></tr>
        </tbody>
      </table>
      <h4>Najczęściej edytowane pliki</h4>
      <ul className="plain small">
        {a.fileEdits.slice(0, 8).map((f) => <li key={f.side + f.path}><span className={`tag ${f.side}`}>{f.side[0].toUpperCase()}</span> {f.path} <span className="muted">({f.n})</span></li>)}
      </ul>

      {a.idle.length > 0 && <>
        <h4>Przerwy &gt; 15 s</h4>
        <ul className="plain small">
          {a.idle.map((g, i) => <li key={i} className="clickable" onClick={() => onSeek(g.from)}>{fmtTime(g.from, 0)} → {fmtTime(g.to, 0)} <span className="muted">({fmtTime(g.to - g.from, 0)})</span></li>)}
        </ul>
      </>}

      {a.failures.length > 0 && <>
        <h4>Komunikaty sędziego</h4>
        <ul className="plain small">
          {a.failures.slice(0, 30).map((f, i) => <li key={i} className="clickable" onClick={() => onSeek(f.t)}><span className="num muted">{fmtTime(f.t, 0)}</span> {f.message}</li>)}
        </ul>
      </>}

      {a.terminal.length > 0 && <>
        <h4>Terminal</h4>
        <ul className="plain small mono">
          {a.terminal.map((c, i) => (
            <li key={i} className="clickable" onClick={() => onSeek(c.t)}>
              <span className="num muted">{fmtTime(c.t, 0)}</span> <span className={c.exit ? 'error-text' : ''}>{c.cmd}</span>
            </li>
          ))}
        </ul>
      </>}
    </div>
  );
}

const INTERESTING = new Set(['split', 'check', 'build', 'term', 'termEnd', 'save', 'active', 'focus', 'delete', 'start', 'end', 'diag', 'recheck']);

function describe(e: BlitzEvent): string {
  switch (e.type) {
    case 'split': return `🏁 split: ${e.name}`;
    case 'check': return `${e.ok ? '✔' : '✘'} ${e.id}${e.message ? ': ' + e.message : ''}`;
    case 'build': return `build ${e.src}: ${e.status}${e.errors?.[0] ? ' — ' + e.errors[0] : ''}`;
    case 'term': return `$ ${e.cmd}`;
    case 'termEnd': return `exit ${e.exit}: ${e.cmd}`;
    case 'save': return `💾 ${e.src}/${e.path}`;
    case 'active': return `📄 ${e.src}/${e.path ?? '—'}`;
    case 'focus': return `👁 ${paneName(e.pane)}`;
    case 'delete': return `🗑 ${e.src}/${e.path}`;
    case 'diag': return `diagnostyka ${e.src}: ${e.errors} błędów`;
    case 'recheck': return `⟳ sprawdzenie ręczne: ${(e.ids ?? []).join(', ')}`;
    case 'start': return '▶ start';
    case 'end': return `■ koniec (${e.status})`;
    default: return e.type;
  }
}

function EventsPanel({ events, t0, pos, onSeek }: { events: BlitzEvent[]; t0: number; pos: number; onSeek: (ms: number) => void }) {
  const list = useMemo(() => events.filter((e) => INTERESTING.has(e.type)), [events]);
  const curRef = useRef<HTMLLIElement>(null);
  const idx = list.findIndex((e) => e.t - t0 > pos);
  const cur = idx === -1 ? list.length - 1 : idx - 1;
  useEffect(() => curRef.current?.scrollIntoView({ block: 'nearest' }), [cur]);
  return (
    <ul className="events">
      {list.map((e, i) => (
        <li key={i} ref={i === cur ? curRef : undefined} className={`${i === cur ? 'current' : ''} ${i > cur ? 'future' : ''} ev-${e.type}`} onClick={() => onSeek(e.t - t0)}>
          <span className="num muted">{fmtTime(e.t - t0, 1)}</span> {describe(e)}
        </li>
      ))}
    </ul>
  );
}

function LogsPanel({ events, t0, pos }: { events: BlitzEvent[]; t0: number; pos: number }) {
  const lines = useMemo(() => events.filter((e) => e.type === 'log'), [events]);
  const visible = lines.filter((e) => e.t - t0 <= pos).slice(-300);
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [visible.length]);
  return (
    <pre className="logs" ref={ref}>
      {visible.map((e, i) => <div key={i} className={`log-${e.src}`}><span className="muted">{fmtTime(e.t - t0, 0)}</span> [{e.src === 'backend' ? 'dotnet' : 'ng'}] {e.line}</div>)}
    </pre>
  );
}
