// CodeBlitz Recorder — streams editor activity to the conductor so a session can be replayed.
// Plain CommonJS on purpose: no build step, packaged straight into a .vsix inside Docker.
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

const SOURCE = process.env.CODEBLITZ_SOURCE || 'unknown';
const CONDUCTOR = (process.env.CODEBLITZ_CONDUCTOR || 'http://conductor:8080').replace(/\/$/, '');
const LOG_FILE = process.env.CODEBLITZ_LOG || '';
const LOG_TERMINAL = process.env.CODEBLITZ_LOG_TERMINAL || 'dev server';

// Keep in sync with conductor/src/workspace.ts and .dockerignore. SQLite files are binary and change on every request.
const IGNORED = /(^|\/)(node_modules|bin|obj|\.angular|dist|\.git|\.vscode-server|TestResults|StrykerOutput|target|__pycache__|\.venv|\.gradle|\.pytest_cache|\.ruff_cache)(\/|$)|\.(db|db-shm|db-wal|db-journal|sqlite|sqlite3)$/;
const MAX_FILE = 512 * 1024;
const KEYFRAME_EVERY = 40;

let root = '';
let queue = [];
let flushing = false;
const known = new Map(); // relative path -> last content we know of (buffer or disk)
const editCount = new Map();
const pendingDisk = new Map();

function rel(uri) {
  if (!uri || uri.scheme !== 'file' || !root) return null;
  const r = path.relative(root, uri.fsPath).split(path.sep).join('/');
  if (!r || r.startsWith('..') || IGNORED.test(r)) return null;
  return r;
}

// One id per window (extension host): two browser tabs with the same IDE must not mix their streams.
const WINDOW_ID = Math.random().toString(36).slice(2, 8);

function emit(type, data) {
  queue.push({ t: Date.now(), src: SOURCE, win: WINDOW_ID, type, ...data });
  if (queue.length > 50000) queue.splice(0, queue.length - 50000);
}

async function flush() {
  if (flushing || queue.length === 0) return;
  flushing = true;
  const batch = queue;
  queue = [];
  try {
    const res = await fetch(`${CONDUCTOR}/api/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(batch),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch {
    queue = batch.concat(queue); // conductor not reachable yet — retry later
  } finally {
    flushing = false;
  }
}

function readText(fsPath) {
  try {
    const st = fs.statSync(fsPath);
    if (!st.isFile() || st.size > MAX_FILE) return null;
    const buf = fs.readFileSync(fsPath);
    if (buf.includes(0)) return null;
    return buf.toString('utf8');
  } catch {
    return null;
  }
}

function isOpenInEditor(uri) {
  return vscode.workspace.textDocuments.some((d) => d.uri.scheme === 'file' && d.uri.fsPath === uri.fsPath);
}

function onDisk(uri) {
  const r = rel(uri);
  if (!r) return;
  // An open document already reports every change (typing, and reloads when the file changes on disk).
  // Reading the disk here would race autosave, which lags behind the buffer, and record stale content.
  if (isOpenInEditor(uri)) return;
  clearTimeout(pendingDisk.get(r));
  // Debounce so an editor reload (which fires a document change) is processed first.
  pendingDisk.set(r, setTimeout(() => {
    pendingDisk.delete(r);
    if (isOpenInEditor(uri)) return;
    const content = readText(uri.fsPath);
    if (content === null) return;
    if (known.get(r) === content) return;
    known.set(r, content);
    emit('snapshot', { path: r, content });
  }, 300));
}

let cursorTimer = null;
let lastCursor = null;

async function poll() {
  try {
    const res = await fetch(`${CONDUCTOR}/api/ext/poll?src=${encodeURIComponent(SOURCE)}`);
    if (!res.ok) return;
    const { commands } = await res.json();
    for (const cmd of commands || []) {
      if (cmd === 'closeAll') {
        await vscode.commands.executeCommand('workbench.action.files.saveAll').then(undefined, () => {});
        await vscode.commands.executeCommand('workbench.action.closeAllEditors').then(undefined, () => {});
        known.clear();
        editCount.clear();
      } else if (cmd === 'showLog') {
        showLogTerminal(true);
      }
    }
  } catch {
    /* conductor down — ignore */
  }
}

function showLogTerminal(reveal) {
  if (!LOG_FILE) return;
  let term = vscode.window.terminals.find((t) => t.name === LOG_TERMINAL);
  if (!term) {
    term = vscode.window.createTerminal({
      name: LOG_TERMINAL,
      shellPath: '/bin/bash',
      // ---disable-inotify: inotify instances are a scarce host-wide resource (see backend.Dockerfile)
      shellArgs: ['-c', `touch ${LOG_FILE}; tail ---disable-inotify -s 0.5 -n 200 -F ${LOG_FILE}`],
      iconPath: new vscode.ThemeIcon('pulse'),
      isTransient: true,
    });
  }
  if (reveal) term.show(true);
}

function activate(context) {
  const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
  root = folder ? folder.uri.fsPath : '';
  const sub = (d) => context.subscriptions.push(d);

  sub(vscode.workspace.onDidChangeTextDocument((e) => {
    const r = rel(e.document.uri);
    if (!r || e.contentChanges.length === 0) return;
    const text = e.document.getText();
    // Typing leaves the document dirty; a reload from disk (e.g. a second window on the same folder
    // echoing autosave) leaves it clean. The replay uses this flag to drop echoes. Window focus is not
    // used: inside an iframe it is not reported reliably and gating on it lost real edits.
    const dirty = e.document.isDirty;
    const n = (editCount.get(r) || 0) + 1;
    editCount.set(r, n);
    const reason = e.reason === vscode.TextDocumentChangeReason.Undo ? 'undo'
      : e.reason === vscode.TextDocumentChangeReason.Redo ? 'redo' : undefined;
    if (e.contentChanges.length === 1 && n % KEYFRAME_EVERY !== 0) {
      const c = e.contentChanges[0];
      emit('edit', { path: r, o: c.rangeOffset, l: c.rangeLength, x: c.text, len: text.length, reason, dirty });
    } else {
      // multi-cursor edits or periodic keyframe: send the whole buffer
      const ins = e.contentChanges.reduce((a, c) => a + c.text.length, 0);
      const del = e.contentChanges.reduce((a, c) => a + c.rangeLength, 0);
      emit('full', { path: r, content: text, ins, del, reason, dirty });
    }
    known.set(r, text);
  }));

  sub(vscode.workspace.onDidSaveTextDocument((doc) => {
    const r = rel(doc.uri);
    if (r) emit('save', { path: r });
  }));

  sub(vscode.window.onDidChangeActiveTextEditor((ed) => {
    emit('active', { path: ed ? rel(ed.document.uri) : null });
  }));

  sub(vscode.window.onDidChangeTextEditorSelection((e) => {
    const r = rel(e.textEditor.document.uri);
    if (!r) return;
    const doc = e.textEditor.document;
    const s = e.selections[0];
    lastCursor = { path: r, o: doc.offsetAt(s.active), a: doc.offsetAt(s.anchor) };
    if (cursorTimer) return;
    cursorTimer = setTimeout(() => {
      cursorTimer = null;
      if (lastCursor) emit('cursor', lastCursor);
    }, 120);
  }));

  sub(vscode.window.onDidChangeWindowState((s) => emit('window', { focused: s.focused })));

  if (vscode.window.onDidStartTerminalShellExecution) {
    sub(vscode.window.onDidStartTerminalShellExecution((e) => {
      emit('term', { cmd: e.execution.commandLine.value });
    }));
    sub(vscode.window.onDidEndTerminalShellExecution((e) => {
      emit('termEnd', { cmd: e.execution.commandLine.value, exit: e.exitCode });
    }));
  }

  let diagTimer = null;
  sub(vscode.languages.onDidChangeDiagnostics(() => {
    if (diagTimer) return;
    diagTimer = setTimeout(() => {
      diagTimer = null;
      let errors = 0, warnings = 0;
      const files = [];
      for (const [uri, diags] of vscode.languages.getDiagnostics()) {
        const r = rel(uri);
        if (!r) continue;
        const e = diags.filter((d) => d.severity === vscode.DiagnosticSeverity.Error);
        errors += e.length;
        warnings += diags.filter((d) => d.severity === vscode.DiagnosticSeverity.Warning).length;
        if (e.length) files.push({ path: r, n: e.length, first: e[0].message.slice(0, 200), line: e[0].range.start.line + 1 });
      }
      emit('diag', { errors, warnings, files: files.slice(0, 10) });
    }, 800);
  }));

  if (root) {
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '**/*'));
    sub(watcher);
    sub(watcher.onDidCreate(onDisk));
    sub(watcher.onDidChange(onDisk));
    sub(watcher.onDidDelete((uri) => {
      const r = rel(uri);
      if (!r) return;
      for (const k of [...known.keys()]) if (k === r || k.startsWith(r + '/')) known.delete(k);
      emit('delete', { path: r });
    }));
  }

  const flushTimer = setInterval(flush, 250);
  const pollTimer = setInterval(poll, 1000);
  sub({ dispose: () => { clearInterval(flushTimer); clearInterval(pollTimer); } });

  showLogTerminal(false);
  emit('hello', { root });
}

function deactivate() {
  return flush();
}

module.exports = { activate, deactivate };
