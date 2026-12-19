// Test stage, the same for every backend stack: asks the backend container's runner (workspaces/common/testrun.mjs)
// to run the participant's tests against their API started with coverage, then against the task's reference API and
// its spec mutants (tasks/<id>/mutants.ts, served by the conductor), and judges the result against task.json `tests`.
// The stage passes at the moment the tested code was saved, not when the (slow) run finished.
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { CheckContext, CheckOutcome } from '../../conductor/src/tasks.ts';

const SKIP = /^(bin|obj|TestResults|StrykerOutput|node_modules|\.git|target|__pycache__|\.venv|\.pytest_cache)$/;
// Source of any backend stack (the hash decides when tests run again).
const SOURCE = /\.(cs|csproj|slnx?|props|targets|json|py|toml|cfg|ini|go|mod|sum|java|xml|properties|ts|js|mjs)$/;
/** Code must stay unchanged this long before a run starts (autosave writes every 400 ms while typing). */
const QUIET_MS = 3000;

interface RunResult {
  id: string;
  hash: string;
  codeAt: number;
  requestedAt: number;
  state: 'running' | 'done';
  phase?: 'build' | 'test' | 'mutation';
  error?: string;
  tests?: { total: number; passed: number; failed: number; failures: { name: string; message: string }[] };
  coverage?: { percent: number; files: { file: string; percent: number }[] };
  mutation?: { score: number; killed: number; total: number; survivors: string[] };
}

const state = { hash: '', seenAt: 0, requested: '' };

async function sourceHash(dir: string): Promise<string> {
  const h = createHash('sha1');
  async function walk(d: string, rel: string) {
    const entries = (await readdir(d, { withFileTypes: true }).catch(() => [])).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (SKIP.test(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path.join(d, e.name), r);
      else if (e.isFile() && SOURCE.test(e.name)) {
        h.update(r).update('\0').update(await readFile(path.join(d, e.name)).catch(() => Buffer.alloc(0))).update('\0');
      }
    }
  }
  await walk(dir, '');
  return h.digest('hex');
}

async function readResult(ctx: CheckContext): Promise<RunResult | null> {
  try {
    return JSON.parse(await readFile(path.join(ctx.runtimeDir, 'tests', 'result.json'), 'utf8'));
  } catch {
    return null;
  }
}

async function request(ctx: CheckContext, hash: string, codeAt: number) {
  const t = ctx.tests!;
  const dir = path.join(ctx.runtimeDir, 'control');
  await mkdir(dir, { recursive: true });
  const req = {
    id: `${Date.now()}-${hash.slice(0, 8)}`, hash, codeAt, requestedAt: Date.now(),
    task: t.task, testing: t.testing, mutants: t.mutants.map((m) => m.id), coverage: t.coverage, minTests: t.minTests,
  };
  await writeFile(path.join(dir, 'tests.request.tmp'), JSON.stringify(req));
  await rename(path.join(dir, 'tests.request.tmp'), path.join(dir, 'tests.request'));
}


export async function testStage(ctx: CheckContext): Promise<CheckOutcome> {
  const t = ctx.tests;
  if (!t) throw new Error('Zadanie nie ma ustawień testów (task.json: tests)');
  const hash = await sourceHash(ctx.workspaceDir('backend'));
  if (hash !== state.hash) {
    state.hash = hash;
    state.seenAt = Date.now();
  }
  const r = await readResult(ctx);
  const fresh = r && r.hash === hash && r.requestedAt >= ctx.sessionStartedAt;
  if (!fresh) {
    if (Date.now() - state.seenAt < QUIET_MS) throw new Error('testy: kod się zmienia, ruszą po 3 s bez zmian');
    if (state.requested !== hash) {
      state.requested = hash;
      await request(ctx, hash, state.seenAt);
    }
    throw new Error('testy: uruchamiam…');
  }
  if (r.state === 'running') {
    throw new Error(r.phase === 'mutation'
      ? `testy zielone (${r.tests?.passed}), pokrycie ${r.coverage?.percent}%: sprawdzam je na ${t.mutants.length} zepsutych wersjach API…`
      : r.phase === 'build' ? 'testy: kompilacja…' : 'testy: API z pomiarem pokrycia, testy na nim…');
  }
  if (r.error) throw new Error(r.error);
  const tests = r.tests!;
  if (tests.failed > 0) {
    const f = tests.failures[0];
    throw new Error(`${tests.failed} z ${tests.total} testów nie przechodzi${f ? `: ${f.name}: ${f.message}` : ''}`);
  }
  if (tests.total < t.minTests) throw new Error(`Za mało testów: ${tests.total}, wymagane co najmniej ${t.minTests}`);
  const cov = r.coverage!;
  if (cov.percent < t.coverage) {
    const worst = [...cov.files].sort((a, b) => a.percent - b.percent).slice(0, 2).map((f) => `${f.file} ${f.percent}%`).join(', ');
    throw new Error(`Pokrycie linii ${cov.percent}% < ${t.coverage}% (najsłabiej: ${worst})`);
  }
  const m = r.mutation;
  if (!m) throw new Error('Brak wyniku testu mutacyjnego');
  if (m.score < t.mutation) {
    const say = (id: string) => t.mutants.find((x) => x.id === id)?.description ?? id;
    const ex = m.survivors.slice(0, 2).map((id) => `„${say(id)}”`).join(', ');
    throw new Error(`Testy wykryły ${m.killed} z ${m.total} zepsutych wersji API (${m.score}% < ${t.mutation}%). Nie wykryły np.: ${ex}`);
  }
  return { at: r.codeAt };
}
