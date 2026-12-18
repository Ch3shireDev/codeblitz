import { open, stat } from 'node:fs/promises';
import type { Side } from './types.ts';

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;

// Backend "Unhandled exception." only at line start: that is the process crashing. ASP.NET's per-request
// "An unhandled exception has occurred while executing the request." is not a build error (it marked the
// build red for minutes on 2026-12-18, every time the judge sent invalid JSON).
const PATTERNS: Record<Side, { error: RegExp[]; ok: RegExp[] }> = {
  backend: {
    error: [/\berror (CS|MSB|NU|ASP)\d+/i, /Build FAILED/i, /build failed/i, /^Unhandled exception\./,  /dotnet watch ❌/, /inotify/i, /address already in use/i],
    ok: [/Now listening on/i, /Application started/i, /Hot reload (of changes )?succeeded/i, /Build succeeded/i, /changes applied/i],
  },
  frontend: {
    error: [/\[ERROR\]/, /✘/, /Application bundle generation failed/i, /error TS\d+/i, /NG\d{4}:/, /ENOSPC|EMFILE|inotify/i, /Port \d+ is already in use/i],
    ok: [/Application bundle generation complete/i, /Page reload sent/i, /Component update sent/i, /Local:\s+http/i],
  },
};

export type BuildStatus = 'ok' | 'error' | 'unknown';

/**
 * Tails a dev-server log file, reporting new lines and a coarse build status.
 * The supervisor truncates the file on restart; a shrinking file resets the offset.
 */
export class LogTail {
  status: BuildStatus = 'unknown';
  /** Restart token of the dev server process currently writing the log (from the supervisor's start line). */
  startToken: string | null = null;
  private offset = 0;
  private carry = '';
  private errors: string[] = [];
  private timer: NodeJS.Timeout | null = null;
  readonly side: Side;
  private readonly file: string;
  private readonly onLine: (line: string) => void;
  private readonly onStatus: (status: BuildStatus, errors: string[]) => void;

  constructor(side: Side, file: string, onLine: (line: string) => void, onStatus: (status: BuildStatus, errors: string[]) => void) {
    this.side = side;
    this.file = file;
    this.onLine = onLine;
    this.onStatus = onStatus;
  }

  start(): void {
    this.timer = setInterval(() => void this.poll(), 400);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async poll(): Promise<void> {
    let size: number;
    try {
      size = (await stat(this.file)).size;
    } catch {
      return;
    }
    if (size < this.offset) {
      this.offset = 0;
      this.carry = '';
    }
    if (size === this.offset) return;
    const fh = await open(this.file, 'r');
    try {
      const len = Math.min(size - this.offset, 1024 * 1024);
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, this.offset);
      this.offset += len;
      const text = this.carry + buf.toString('utf8');
      const lines = text.split(/\r?\n/);
      this.carry = lines.pop() ?? '';
      for (const raw of lines) this.handle(raw.replace(ANSI, '').trimEnd());
    } finally {
      await fh.close();
    }
  }

  private handle(line: string): void {
    if (!line.trim()) return;
    this.onLine(line);
    const p = PATTERNS[this.side];
    if (line.startsWith('### codeblitz:')) {
      this.handleMarker(line);
    } else if (p.error.some((r) => r.test(line))) {
      if (this.errors.length < 20) this.errors.push(line.slice(0, 300));
      if (this.status !== 'error') {
        this.status = 'error';
        this.onStatus('error', this.errors);
      }
    } else if (p.ok.some((r) => r.test(line))) {
      this.errors = [];
      if (this.status !== 'ok') {
        this.status = 'ok';
        this.onStatus('ok', []);
      }
    }
  }

  private handleMarker(line: string): void {
    const token = /token=(\S+)/.exec(line);
    if (token) this.startToken = token[1];
    this.errors = [];
    if (this.status !== 'unknown') {
      this.status = 'unknown';
      this.onStatus('unknown', []);
    }
  }
}
