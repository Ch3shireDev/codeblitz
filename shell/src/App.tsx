import { lazy, Suspense, useEffect, useState } from 'react';
import { api } from './api';
import { Arena } from './arena/Arena';
import { History } from './history/History';
// Monaco is heavy: load the replay viewer only when it is opened.
const ReplayPage = lazy(() => import('./replay/ReplayPage').then((m) => ({ default: m.ReplayPage })));
import type { Config } from './types';

function useHashRoute(): string {
  const [hash, setHash] = useState(() => location.hash.slice(1) || '/');
  useEffect(() => {
    const on = () => setHash(location.hash.slice(1) || '/');
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return hash;
}

export function App() {
  const route = useHashRoute();
  const [config, setConfig] = useState<Config | null>(null);

  useEffect(() => {
    // No conductor (e.g. GitHub Pages) => read-only replay viewer.
    api.config().then(setConfig).catch(() => setConfig({ mode: 'viewer', ports: { ideBackend: 0, ideFrontend: 0, app: 0, api: 0 } }));
  }, []);

  if (!config) return <div className="boot">⚡</div>;

  const viewer = config.mode === 'viewer';
  const replayMatch = route.match(/^\/replay(?:\/(.+))?$/);

  let page = null;
  if (replayMatch) page = <ReplayPage id={replayMatch[1] ? decodeURIComponent(replayMatch[1]) : null} viewer={viewer} />;
  else if (route.startsWith('/history') && !viewer) page = <History />;
  else if (viewer) page = <ReplayPage id={null} viewer />;

  const tab = replayMatch || viewer ? 'replay' : route.startsWith('/history') ? 'history' : 'arena';
  const arenaVisible = !viewer && tab === 'arena';

  return (
    <div className="app">
      <nav className="nav">
        <a className="logo" href="#/">⚡ CodeBlitz</a>
        {!viewer && <a className={tab === 'arena' ? 'active' : ''} href="#/">Arena</a>}
        {!viewer && <a className={tab === 'history' ? 'active' : ''} href="#/history">Historia</a>}
        <a className={tab === 'replay' ? 'active' : ''} href="#/replay">Replay</a>
      </nav>
      {/* The arena stays mounted while other tabs are open: its VS Code iframes keep their state and
          do not reload (reloading flashed them white and lost open editors). */}
      {!viewer && (
        <main className="page" hidden={!arenaVisible}>
          <Arena config={config} visible={arenaVisible} />
        </main>
      )}
      {!arenaVisible && <main className="page"><Suspense fallback={<div className="boot">…</div>}>{page}</Suspense></main>}
    </div>
  );
}
