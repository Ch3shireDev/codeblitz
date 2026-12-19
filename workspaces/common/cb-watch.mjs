#!/usr/bin/env node
// Restarts a dev process when source files change. Polls mtimes: inotify instances are a host-wide per-uid
// resource that containers share with the desktop (see CLAUDE.md), so file watchers based on it fail at random.
//
//   cb-watch --ext go,mod -- go run .
//       restart `go run .` when a .go or .mod file changes
//   cb-watch --ext java,properties --restart-ext xml --on-change "mvn -q -o compile" -- mvn -q -o spring-boot:run
//       on a .java change run `mvn compile` (Spring DevTools restarts the app from target/classes),
//       on a pom.xml change restart the whole process
//
// Prints "[cb-watch] …" lines that stack.json log patterns can match (exit codes, compile results).
import { spawn } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const SKIP = /^(node_modules|bin|obj|target|build|dist|\.git|\.gradle|\.venv|__pycache__|TestResults|StrykerOutput|\.angular)$/;
const args = process.argv.slice(2);
const sep = args.indexOf('--');
if (sep < 0) {
  console.error('usage: cb-watch [--ext a,b] [--restart-ext c] [--on-change "cmd"] [--quiet ms] -- command...');
  process.exit(2);
}
const opts = args.slice(0, sep);
const command = args.slice(sep + 1);
const opt = (name, def) => {
  const i = opts.indexOf(name);
  return i >= 0 ? opts[i + 1] : def;
};
const list = (s) => (s ? s.split(',').map((x) => x.trim().replace(/^\./, '')).filter(Boolean) : []);
const ext = list(opt('--ext', ''));
const restartExt = list(opt('--restart-ext', ''));
const onChange = opt('--on-change', null);
const quietMs = Number(opt('--quiet', '400'));
const watched = new Set([...ext, ...restartExt]);

function snapshot(dir = '.', out = new Map()) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (SKIP.test(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) snapshot(p, out);
    else if (e.isFile() && watched.has(path.extname(e.name).slice(1))) {
      try {
        const st = statSync(p);
        out.set(p, `${st.mtimeMs}:${st.size}`);
      } catch {
        /* removed meanwhile */
      }
    }
  }
  return out;
}

function changes(before, after) {
  const changed = [];
  for (const [p, v] of after) if (before.get(p) !== v) changed.push(p);
  for (const p of before.keys()) if (!after.has(p)) changed.push(p);
  return changed;
}

let main = null;
function startMain() {
  console.log(`[cb-watch] starting: ${command.join(' ')}`);
  const child = spawn(command[0], command.slice(1), { stdio: 'inherit', detached: true });
  main = child;
  child.on('exit', (code, signal) => {
    if (main === child) main = null;
    if (signal !== 'SIGTERM' && signal !== 'SIGKILL') console.log(`[cb-watch] process exited with code ${code ?? signal}; waiting for changes`);
  });
}

function stopMain() {
  return new Promise((resolve) => {
    const child = main;
    if (!child) return resolve();
    main = null;
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }, 4000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    try { process.kill(-child.pid, 'SIGTERM'); } catch { clearTimeout(timer); resolve(); }
  });
}

function runOnChange() {
  return new Promise((resolve) => {
    console.log(`[cb-watch] change: ${onChange}`);
    const child = spawn('bash', ['-c', onChange], { stdio: 'inherit' });
    child.on('exit', (code) => {
      console.log(code === 0 ? '[cb-watch] compiled ok' : `[cb-watch] compile failed (code ${code})`);
      resolve(code === 0);
    });
  });
}

let state = snapshot();
startMain();
let pending = null; // { files, since }
let busy = false;
setInterval(async () => {
  if (busy) return;
  const now = snapshot();
  const changed = changes(state, now);
  state = now;
  if (changed.length) {
    pending = { files: new Set([...(pending?.files ?? []), ...changed]), since: Date.now() };
    return;
  }
  // Act once the files have been quiet for a moment: autosave writes every 400 ms while typing.
  if (!pending || Date.now() - pending.since < quietMs) return;
  const files = [...pending.files];
  pending = null;
  busy = true;
  try {
    const needsRestart = !onChange || files.some((f) => restartExt.includes(path.extname(f).slice(1)));
    if (needsRestart) {
      console.log(`[cb-watch] change in ${files.slice(0, 3).join(', ')}: restarting`);
      await stopMain();
      startMain();
    } else {
      const ok = await runOnChange();
      if (ok && !main) startMain();
    }
  } finally {
    busy = false;
  }
}, 500);

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    await stopMain();
    process.exit(0);
  });
}
