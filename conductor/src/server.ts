import express from 'express';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { Arena } from './arena.ts';
import { loadTasks } from './tasks.ts';
import { loadStacks } from './stacks.ts';
import { loadSnippets } from './snippets.ts';
import type { BlitzEvent } from './types.ts';

const env = (k: string, d: string) => process.env[k] ?? d;
const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = Number(env('PORT', '8080'));

// A failed background task (judge, persist) must not take the whole arena down mid-attempt.
process.on('unhandledRejection', (e) => console.error('unhandled rejection', e));

const tasks = await loadTasks(env('TASKS_DIR', path.resolve(ROOT, '../tasks')));
const stacks = await loadStacks(env('STACKS_DIR', path.resolve(ROOT, '../stacks')));
const arena = new Arena(
  {
    paths: {
      workspaces: env('WORKSPACES_DIR', '/ws'),
      runtime: env('RUNTIME_DIR', '/runtime'),
    },
    dataDir: env('DATA_DIR', path.resolve(ROOT, '../data')),
    api: env('JUDGE_API_URL', 'http://backend:5000'),
    app: env('JUDGE_APP_URL', 'http://frontend:4200'),
    ide: { backend: env('IDE_BACKEND_URL', 'http://backend:8080'), frontend: env('IDE_FRONTEND_URL', 'http://frontend:8080') },
  },
  tasks,
  stacks,
);
arena.start();

const app = express();
app.use(express.json({ limit: '25mb' }));

const wrap = (fn: (req: express.Request, res: express.Response) => Promise<unknown> | unknown) =>
  async (req: express.Request, res: express.Response) => {
    try {
      const out = await fn(req, res);
      if (!res.headersSent) res.json(out ?? { ok: true });
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
    }
  };

/** Ports the browser should use; the shell combines them with its own hostname. */
app.get('/api/config', wrap(() => ({
  mode: 'arena',
  ports: {
    ideBackend: Number(env('PUBLIC_IDE_BACKEND_PORT', '8081')),
    ideFrontend: Number(env('PUBLIC_IDE_FRONTEND_PORT', '8082')),
    app: Number(env('PUBLIC_APP_PORT', '4200')),
    api: Number(env('PUBLIC_API_PORT', '5000')),
  },
})));
app.get('/api/tasks', wrap(() => arena.taskList()));
app.get('/api/stacks', wrap(() => arena.stackList()));
app.get('/api/preview', wrap((req) => arena.preview(String(req.query.taskId ?? ''), {
  ...(req.query.backend ? { backend: String(req.query.backend) } : {}),
  ...(req.query.frontend ? { frontend: String(req.query.frontend) } : {}),
})));
app.get('/api/snippets', wrap(() => loadSnippets(env('SNIPPETS_DIR', path.resolve(ROOT, '../snippets')))));
app.get('/api/state', wrap(() => arena.getState()));

app.get('/api/stream', (req, res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  const send = (state: unknown) => res.write(`data: ${JSON.stringify(state)}\n\n`);
  send(arena.getState());
  arena.on('state', send);
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  req.on('close', () => {
    clearInterval(ping);
    arena.off('state', send);
  });
});

// Spec mutants for the test stage: the participant's tests call API_URL=http://conductor:8080/mutants/<task>/<run>~<id>.
// Outside /api/ on purpose: the shell's catch-all and the arena API stay apart.
app.all(/^\/mutants\/([^/]+)\/([^/]+)(\/.*)?$/, (req, res) => {
  const [, taskId, key, rest] = /^\/mutants\/([^/]+)\/([^/]+)(\/.*)?$/.exec(req.path)!;
  const out = arena.mutantRequest(taskId, key, req.method, rest ?? '/', req.body);
  if (out.json === undefined) res.status(out.status).end();
  else res.status(out.status).json(out.json);
});

app.post('/api/session/prepare', wrap(async (req) => {
  const taskId = String(req.body?.taskId ?? '');
  const stack = req.body?.stack && typeof req.body.stack === 'object' ? req.body.stack : {};
  // Validated before answering: an unsupported task + stack pair is an error the arena shows, not a silent no-op.
  arena.checkPrepare(taskId, stack);
  void arena.prepare(taskId, stack).catch((e) => console.error('prepare failed', e));
  return { ok: true };
}));
app.post('/api/session/inspect', wrap(() => arena.inspect()));
// Agents testing the arena start with {"actor":"ai"}: the attempt is recorded but hidden from history/PBs.
app.post('/api/session/go', wrap((req) => arena.go(req.body?.actor === 'ai' ? 'ai' : 'human')));
app.post('/api/session/finish', wrap(() => arena.finish('dnf')));
app.post('/api/judge/check', wrap(async (req) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : undefined;
  return { results: await arena.checkNow(ids) };
}));

app.post('/api/events', wrap((req) => {
  const body = req.body as BlitzEvent[] | BlitzEvent;
  arena.ingest(Array.isArray(body) ? body : [body]);
  return { ok: true };
}));
app.get('/api/ext/poll', wrap((req) => ({ commands: arena.takeExtCommands(String(req.query.src ?? '')) })));

app.get('/api/sessions', wrap((req) => arena.listSessions(req.query.ai === '1')));
app.get('/api/sessions/:id', wrap(async (req, res) => {
  const rec = await arena.readSession(String(req.params.id));
  if (!rec) return res.status(404).json({ error: 'not found' });
  return rec;
}));
app.delete('/api/sessions/:id', wrap(async (req) => ({ ok: await arena.deleteSession(String(req.params.id)) })));

const publicDir = env('PUBLIC_DIR', path.resolve(ROOT, 'public'));
if (existsSync(publicDir)) {
  app.use(express.static(publicDir));
  app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(publicDir, 'index.html')));
}

app.listen(PORT, () => console.log(`CodeBlitz conductor on :${PORT} with ${tasks.length} task(s)`));
