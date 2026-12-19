// Test runner for the test stage, the same for every backend stack (stack.json → variants.<v>.tests says how):
//   1. build the API and the tests (optional),
//   2. start the participant's API with coverage on its own port and run their tests against it (API_URL),
//   3. stop it, read the coverage report (Cobertura, JaCoCo or Go's textfmt),
//   4. run the tests against the task's reference API and its spec mutants (served by the conductor):
//      they must pass on the reference and fail on as many mutants as possible.
// Runs in the backend container. The judge asks for a run by writing a JSON request to /runtime/control/tests.request;
// the result goes to /runtime/tests/result.json, the output to /runtime/logs/tests.log. A newer request cancels the
// run in progress. Works on a copy of the workspace: building next to the dev server in the same output dirs breaks both.
import { spawn } from 'node:child_process';
import http from 'node:http';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const WORKSPACE = process.env.CODEBLITZ_WORKDIR || '/workspace/backend';
const CONDUCTOR = (process.env.CODEBLITZ_CONDUCTOR || 'http://conductor:8080').replace(/\/$/, '');
const REQUEST = '/runtime/control/tests.request';
const OUT_DIR = '/runtime/tests';
const RESULT = path.join(OUT_DIR, 'result.json');
const LOG = '/runtime/logs/tests.log';
// Under /workspace (not /tmp): Node resolves packages upwards, and the image keeps node_modules in /workspace.
const COPY = '/workspace/.codeblitz-tests/ws';
const ARTIFACTS = '/workspace/.codeblitz-tests/out';
const PORT = 5055;
const PARALLEL = 4;
const PROXY_BASE = 6100; // one local port per mutant: API_URL stays a bare origin, as for the participant's API
// Keep in sync with conductor/src/workspace.ts: build output, test output and SQLite files are not source.
const SKIP = /(^|\/)(bin|obj|TestResults|StrykerOutput|node_modules|\.git|target|__pycache__|\.venv|\.gradle|\.pytest_cache)(\/|$)|\.(db|db-shm|db-wal|db-journal|sqlite|sqlite3)$/;

let current = null; // { req, children: Set }

function log(line) {
  try { appendFileSync(LOG, line.endsWith('\n') ? line : line + '\n'); } catch { /* runtime volume missing */ }
}

function writeResult(r) {
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(RESULT + '.tmp', JSON.stringify(r));
  renameSync(RESULT + '.tmp', RESULT);
}

function readRequest() {
  try {
    const r = JSON.parse(readFileSync(REQUEST, 'utf8'));
    return r && r.id ? r : null;
  } catch {
    return null;
  }
}

/** Mirrors the workspace into COPY, keeping COPY's own build output (incremental builds). */
function sync(src, dst, rel = '') {
  mkdirSync(dst, { recursive: true });
  const seen = new Set();
  for (const e of readdirSync(src, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (SKIP.test(r)) continue;
    seen.add(e.name);
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) sync(s, d, r);
    else if (e.isFile()) {
      const ss = statSync(s);
      let same = false;
      try { const ds = statSync(d); same = ds.size === ss.size && ds.mtimeMs >= ss.mtimeMs; } catch { /* new */ }
      if (!same) copyFileSync(s, d);
    }
  }
  for (const e of readdirSync(dst, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (seen.has(e.name) || SKIP.test(r)) continue;
    rmSync(path.join(dst, e.name), { recursive: true, force: true });
  }
}

const fill = (cmd) => cmd.replaceAll('{out}', ARTIFACTS).replaceAll('{port}', String(PORT));

function kill(child, signal = 'SIGKILL') {
  try { process.kill(-child.pid, signal); } catch { /* already gone */ }
}

/** Runs a shell command in the copy; resolves with exit code and output. `quiet` keeps it out of the log. */
function run(job, cmd, { env = {}, timeoutMs = 240_000, quiet = false } = {}) {
  return new Promise((resolve) => {
    if (!quiet) log(`$ ${cmd}`);
    const child = spawn('bash', ['-c', cmd], { cwd: COPY, detached: true, env: { ...process.env, DOTNET_CLI_UI_LANGUAGE: 'en', ...env } });
    job.children.add(child);
    if (current !== job) kill(child);
    let out = '';
    const onData = (b) => { const t = b.toString(); out += t; if (!quiet) log(t); };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setTimeout(() => { out += '\n[codeblitz] timeout\n'; kill(child); }, timeoutMs);
    child.on('close', (code) => { clearTimeout(timer); job.children.delete(child); resolve({ code: code ?? 1, out }); });
  });
}

/** Starts the instrumented API and waits until it answers on PORT. */
async function serve(job, cmd) {
  log(`$ ${cmd}`);
  const child = spawn('bash', ['-c', cmd], { cwd: COPY, detached: true, env: { ...process.env, PORT: String(PORT), ASPNETCORE_URLS: `http://127.0.0.1:${PORT}` } });
  job.children.add(child);
  let out = '';
  let exited = false;
  child.stdout.on('data', (b) => { out += b; log(b.toString()); });
  child.stderr.on('data', (b) => { out += b; log(b.toString()); });
  child.on('close', () => { exited = true; job.children.delete(child); });
  const stop = () => new Promise((resolve) => {
    if (exited) return resolve();
    const timer = setTimeout(() => { kill(child); }, 20_000);
    child.once('close', () => { clearTimeout(timer); resolve(); });
    kill(child, 'SIGTERM');
  });
  const end = Date.now() + 120_000;
  while (Date.now() < end && !exited && current === job) {
    try {
      await fetch(`http://127.0.0.1:${PORT}/`, { signal: AbortSignal.timeout(1000) });
      return { stop, out: () => out };
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 400));
  }
  await stop();
  return { error: exited ? 'serwer z pokryciem zakończył się przy starcie' : 'serwer z pokryciem nie odpowiada', out: () => out };
}

function findFiles(dir, test) {
  const found = [];
  if (!existsSync(dir)) return found;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) found.push(...findFiles(p, test));
    else if (test(e.name, p)) found.push(p);
  }
  return found;
}

/** "{out}/junit.xml", "target/surefire-reports/*.xml": files matching a simple pattern (one * in the name). */
function resolveFiles(pattern) {
  const abs = path.isAbsolute(pattern) ? pattern : path.join(COPY, pattern);
  const dir = path.dirname(abs);
  const re = new RegExp(`^${path.basename(abs).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  return existsSync(dir) ? readdirSync(dir).filter((n) => re.test(n)).map((n) => path.join(dir, n)) : [];
}

const attr = (s, name) => (s.match(new RegExp(`\\b${name}="([^"]*)"`)) || [])[1];
const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#10;/g, ' ').replace(/&amp;/g, '&');
const short = (s) => unxml(s ?? '').trim().split('\n').slice(0, 3).join(' ').slice(0, 300);

// ---------- test results ----------

function parseTrx(files) {
  const r = { total: 0, passed: 0, failed: 0, failures: [] };
  for (const f of files) {
    const x = readFileSync(f, 'utf8');
    const c = x.match(/<Counters\b[^>]*>/)?.[0] ?? '';
    r.total += Number(attr(c, 'total') ?? 0);
    r.passed += Number(attr(c, 'passed') ?? 0);
    r.failed += Number(attr(c, 'failed') ?? 0);
    for (const m of x.matchAll(/<UnitTestResult\b([^>]*)>([\s\S]*?)<\/UnitTestResult>/g)) {
      if (attr(m[1], 'outcome') === 'Failed') r.failures.push({ name: unxml(attr(m[1], 'testName') ?? '?'), message: short(m[2].match(/<Message>([\s\S]*?)<\/Message>/)?.[1]) });
    }
  }
  return r;
}

function parseJunit(files) {
  const r = { total: 0, passed: 0, failed: 0, failures: [] };
  for (const f of files) {
    const x = readFileSync(f, 'utf8');
    for (const m of x.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
      const body = m[3] ?? '';
      if (/<skipped\b/.test(body)) continue;
      r.total++;
      const fail = body.match(/<(failure|error)\b([^>]*)(\/>|>([\s\S]*?)<\/\1>)/);
      if (fail) {
        r.failed++;
        const name = [attr(m[1], 'classname'), attr(m[1], 'name')].filter(Boolean).join('.');
        r.failures.push({ name: unxml(name || '?'), message: short(attr(fail[2], 'message') ?? fail[4]) });
      } else r.passed++;
    }
  }
  return r;
}

/** `go test -json` (test2json) lines on stdout. */
function parseGoJson(out) {
  const r = { total: 0, passed: 0, failed: 0, failures: [] };
  const output = new Map();
  for (const line of out.split('\n')) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e.Test) continue;
    if (e.Action === 'output') output.set(e.Test, (output.get(e.Test) ?? '') + e.Output);
    if (e.Action === 'pass') { r.total++; r.passed++; }
    if (e.Action === 'fail') {
      r.total++; r.failed++;
      const msg = (output.get(e.Test) ?? '').split('\n').filter((l) => /\.go:\d+:/.test(l)).join(' ').trim();
      r.failures.push({ name: e.Test, message: msg.slice(0, 300) });
    }
  }
  return r;
}

// ---------- coverage ----------

function summarize(lines, exclude) {
  const ex = exclude ? new RegExp(exclude) : null;
  let covered = 0, total = 0;
  const files = [];
  for (const [f, per] of lines) {
    if (ex && ex.test(f)) continue;
    const c = [...per.values()].filter(Boolean).length;
    covered += c; total += per.size;
    if (per.size) files.push({ file: f, percent: Math.round((c / per.size) * 1000) / 10, lines: per.size });
  }
  return { percent: total ? Math.round((covered / total) * 1000) / 10 : 0, lines: total, files };
}

const rel = (f) => {
  const p = f.replace(/\\/g, '/');
  for (const base of [`${COPY}/`, `${COPY.slice(1)}/`]) if (p.startsWith(base)) return p.slice(base.length);
  return p;
};

function parseCobertura(file, exclude) {
  const x = readFileSync(file, 'utf8');
  const lines = new Map();
  for (const m of x.matchAll(/<class\b([^>]*)>([\s\S]*?)<\/class>/g)) {
    const f = rel(unxml(attr(m[1], 'filename') ?? ''));
    if (!f || /(^|\/)obj\//.test(f) || /\.g(enerated)?\.cs$/.test(f)) continue;
    const per = lines.get(f) ?? new Map();
    for (const l of m[2].matchAll(/<line\b([^>]*)\/?>/g)) {
      const n = attr(l[1], 'number');
      per.set(n, (per.get(n) ?? false) || Number(attr(l[1], 'hits') ?? 0) > 0);
    }
    lines.set(f, per);
  }
  return summarize(lines, exclude);
}

function parseJacoco(file, exclude) {
  const x = readFileSync(file, 'utf8');
  const lines = new Map();
  for (const pkg of x.matchAll(/<package\b[^>]*name="([^"]*)"[^>]*>([\s\S]*?)<\/package>/g)) {
    for (const sf of pkg[2].matchAll(/<sourcefile\b[^>]*name="([^"]*)"[^>]*>([\s\S]*?)<\/sourcefile>/g)) {
      const per = new Map();
      for (const l of sf[2].matchAll(/<line\b([^>]*)\/>/g)) per.set(attr(l[1], 'nr'), Number(attr(l[1], 'ci') ?? 0) > 0);
      lines.set(`src/main/java/${pkg[1]}/${sf[1]}`, per);
    }
  }
  return summarize(lines, exclude);
}

/** `go tool covdata textfmt`: "file:l1.c1,l2.c2 statements count" per block; counted per line. */
function parseGoCover(file, exclude) {
  const lines = new Map();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^(.+):(\d+)\.\d+,(\d+)\.\d+ \d+ (\d+)$/.exec(line.trim());
    if (!m) continue;
    const f = m[1].replace(/^[^/]+\//, ''); // module path prefix → path in the module ("api/main.go" → "main.go")
    const per = lines.get(f) ?? new Map();
    for (let n = Number(m[2]); n <= Number(m[3]); n++) per.set(String(n), (per.get(String(n)) ?? false) || Number(m[4]) > 0);
    lines.set(f, per);
  }
  return summarize(lines, exclude);
}

/** The coverage with paths of the live workspace, for Coverage Gutters in VS Code (TestResults is not recorded). */
function publishCoverage(file, format) {
  if (format === 'gocover') return;
  try {
    const dir = path.join(WORKSPACE, 'TestResults');
    mkdirSync(dir, { recursive: true });
    const text = readFileSync(file, 'utf8').split(COPY).join(WORKSPACE).split(COPY.slice(1)).join(WORKSPACE.slice(1));
    writeFileSync(path.join(dir, format === 'jacoco' ? 'jacoco.xml' : 'coverage.cobertura.xml'), text);
  } catch { /* coverage display is a convenience */ }
}

function buildErrors(out) {
  const lines = out.split('\n').map((l) => l.trim()).filter((l) => /error|ERROR|Error:|\.go:\d+:\d+:|SyntaxError|cannot find/.test(l));
  return [...new Set(lines)].slice(0, 4).map((l) => l.replace(/^\S*\/(\S+\(\d+,\d+\))/, '$1').slice(0, 200));
}

/**
 * Local port → conductor's /mutants/<task>/<key>. A path in API_URL would break tests that call "/api/…" with a
 * leading slash (URL resolution drops the base path), so every mutant gets its own origin instead.
 */
function proxy(port, target) {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    try {
      const r = await fetch(target + req.url, {
        method: req.method,
        headers: { 'content-type': req.headers['content-type'] ?? 'application/json' },
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks),
      });
      const body = Buffer.from(await r.arrayBuffer());
      res.writeHead(r.status, body.length ? { 'content-type': r.headers.get('content-type') ?? 'application/json' } : {});
      res.end(body);
    } catch {
      res.writeHead(502).end();
    }
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}

async function execute(job) {
  const req = job.req;
  const t = req.testing;
  const base = { id: req.id, hash: req.hash, codeAt: req.codeAt, requestedAt: req.requestedAt, startedAt: Date.now() };
  const cancelled = () => current !== job;
  const result = (r) => { if (!cancelled()) writeResult({ ...base, ...r }); };
  const done = (r) => result({ state: 'done', finishedAt: Date.now(), ...r });
  try { writeFileSync(LOG, ''); } catch { /* ignore */ }
  result({ state: 'running', phase: 'build' });
  sync(WORKSPACE, COPY);
  rmSync(ARTIFACTS, { recursive: true, force: true });
  mkdirSync(ARTIFACTS, { recursive: true });

  if (t.build) {
    const b = await run(job, fill(t.build));
    if (cancelled()) return;
    if (b.code !== 0) {
      const errors = buildErrors(b.out);
      return done({ error: `błąd kompilacji API albo testów${errors.length ? `: ${errors.join(' | ')}` : ' (szczegóły w /runtime/logs/tests.log)'}` });
    }
  }

  // Tests against the participant's own API, run with coverage.
  result({ state: 'running', phase: 'test' });
  const server = await serve(job, fill(t.serve));
  if (cancelled()) return;
  if (server.error) {
    const errors = buildErrors(server.out());
    return done({ error: `${server.error}${errors.length ? `: ${errors.join(' | ')}` : ''} (port ${PORT} z PORT / --urls / --server.port)` });
  }
  const test = await run(job, fill(t.test), { env: { API_URL: `http://127.0.0.1:${PORT}` } });
  await server.stop();
  if (cancelled()) return;
  let tests;
  if (t.results.format === 'gojson') tests = parseGoJson(test.out);
  else {
    const files = resolveFiles(fill(t.results.file));
    if (!files.length) {
      const errors = buildErrors(test.out);
      return done({ error: `testy nie dały wyników${errors.length ? `: ${errors.join(' | ')}` : ' (szczegóły w /runtime/logs/tests.log)'}` });
    }
    tests = t.results.format === 'trx' ? parseTrx(files) : parseJunit(files);
  }
  tests.failures = tests.failures.slice(0, 5);

  if (t.coverageReport) await run(job, fill(t.coverageReport), { timeoutMs: 120_000 });
  if (cancelled()) return;
  const covFile = resolveFiles(fill(t.coverage.file))[0];
  let coverage = { percent: 0, lines: 0, files: [] };
  if (covFile) {
    const parse = { cobertura: parseCobertura, jacoco: parseJacoco, gocover: parseGoCover }[t.coverage.format];
    coverage = parse(covFile, t.coverage.exclude);
    publishCoverage(covFile, t.coverage.format);
  }
  if (tests.failed > 0 || tests.total < (req.minTests ?? 1)) return done({ tests, coverage });

  // The same tests against the reference API and every spec mutant: pass on the reference, fail on mutants.
  result({ state: 'running', phase: 'mutation', tests, coverage });
  const quick = fill(t.quick ?? t.test);
  const runId = req.id.replace(/[^\w-]/g, '');
  const keys = ['ref', ...req.mutants];
  const servers = await Promise.all(keys.map((m, i) => proxy(PROXY_BASE + i, `${CONDUCTOR}/mutants/${req.task}/${runId}~${m}`)));
  job.cleanup = () => servers.forEach((s) => s.close());
  const urlFor = (m) => `http://127.0.0.1:${PROXY_BASE + keys.indexOf(m)}`;
  const ref = await run(job, quick, { env: { API_URL: urlFor('ref') }, quiet: true });
  if (cancelled()) return job.cleanup();
  if (ref.code !== 0) {
    job.cleanup();
    log('--- tests against the reference API ---\n' + ref.out);
    const hint = buildErrors(ref.out)[0] ?? ref.out.trim().split('\n').slice(-3).join(' ').slice(0, 200);
    return done({ tests, coverage, error: `testy nie przechodzą na wzorcowym API (sprawdzają coś spoza specyfikacji?): ${hint}` });
  }
  const outcomes = await pool(req.mutants, PARALLEL, async (m) => ({ id: m, killed: (await run(job, quick, { env: { API_URL: urlFor(m) }, quiet: true })).code !== 0 }));
  job.cleanup();
  if (cancelled()) return;
  const killed = outcomes.filter((o) => o.killed).length;
  done({
    tests, coverage,
    mutation: {
      score: outcomes.length ? Math.round((killed / outcomes.length) * 1000) / 10 : 0,
      killed, total: outcomes.length, survivors: outcomes.filter((o) => !o.killed).map((o) => o.id),
    },
  });
}

async function loop() {
  let lastId = null;
  for (;;) {
    const req = readRequest();
    if (req && req.id !== lastId) {
      lastId = req.id;
      if (current) {
        for (const c of current.children) kill(c);
        current.cleanup?.();
      }
      const job = { req, children: new Set() };
      current = job;
      execute(job).catch((e) => {
        if (current === job) writeResult({ id: req.id, hash: req.hash, codeAt: req.codeAt, requestedAt: req.requestedAt, state: 'done', finishedAt: Date.now(), error: String(e?.message ?? e) });
      });
    }
    await new Promise((r) => setTimeout(r, 700));
  }
}

mkdirSync(path.dirname(REQUEST), { recursive: true });
void loop();
