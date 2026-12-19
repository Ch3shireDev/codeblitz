import { chromium, type Browser } from 'playwright';
import path from 'node:path';
import type { CheckContext, SplitDef, TestRun } from './tasks.ts';
import type { CheckState } from './types.ts';

const HTTP_TIMEOUT = 4000;

async function http(method: string, url: string, body?: unknown) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), HTTP_TIMEOUT);
  try {
    const res = await fetch(url, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json', accept: 'application/json' } : { accept: 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json: unknown = undefined;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      /* not JSON */
    }
    return { status: res.status, json, text };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    if (err.name === 'AbortError') throw new Error(`${method} ${new URL(url).pathname}: timeout`);
    throw new Error(`${method} ${new URL(url).pathname}: ${err.cause?.code ?? err.message}`);
  } finally {
    clearTimeout(timer);
  }
}

let counter = 0;
function uid(prefix = 'Blitz') {
  counter = (counter + 1) % 1000;
  return `${prefix}${Date.now().toString(36).slice(-5)}${counter}`;
}

export interface JudgeConfig {
  api: string;
  app: string;
  workspaces: string;
  runtime: string;
}

/** Per-run context that depends on the attempt, not on the judge. */
export interface RunContext {
  sessionStartedAt: number;
  tests?: TestRun;
}

/** Runs a task's checks against the participant's running apps. */
export class Judge {
  private browser: Browser | null = null;
  private readonly cfg: JudgeConfig;

  constructor(cfg: JudgeConfig) {
    this.cfg = cfg;
  }

  private async getBrowser(): Promise<Browser> {
    if (!this.browser || !this.browser.isConnected()) {
      this.browser = await chromium.launch({ args: ['--no-sandbox'] });
    }
    return this.browser;
  }

  /**
   * `onStart` is told which split is being checked right now (shown live in the arena); `onResult` gets each
   * result as soon as its check (and cleanup) is done, so a stage turns green without waiting for the cycle.
   */
  async run(splits: SplitDef[], kinds: Array<'api' | 'ui'>, run: RunContext, onStart?: (id: string) => void,
    onResult?: (r: CheckState) => void): Promise<CheckState[]> {
    const results: CheckState[] = [];
    for (const split of splits.filter((s) => kinds.includes(s.kind))) {
      onStart?.(split.id);
      const cleanups: Array<() => Promise<unknown>> = [];
      const startedAt = Date.now();
      let page: CheckContext['page'] | null = null;
      let browserCtx: Awaited<ReturnType<Browser['newContext']>> | null = null;
      try {
        if (split.kind === 'ui') {
          browserCtx = await (await this.getBrowser()).newContext({ viewport: { width: 1280, height: 900 } });
          page = await browserCtx.newPage();
          page.setDefaultTimeout(3000);
          page.setDefaultNavigationTimeout(8000);
        }
        const ctx: CheckContext = {
          api: this.cfg.api,
          app: this.cfg.app,
          page: page as CheckContext['page'],
          uid,
          http,
          cleanup: (fn) => cleanups.push(fn),
          workspaceDir: (side) => path.join(this.cfg.workspaces, side),
          runtimeDir: this.cfg.runtime,
          sessionStartedAt: run.sessionStartedAt,
          tests: run.tests,
        };
        const outcome = await split.run(ctx);
        const at = outcome && typeof outcome.at === 'number' ? outcome.at : Date.now();
        results.push({ id: split.id, name: split.name, kind: split.kind, ok: true, startedAt, checkedAt: at });
      } catch (e) {
        results.push({ id: split.id, name: split.name, kind: split.kind, ok: false, message: cleanMessage(e), startedAt, checkedAt: Date.now() });
      } finally {
        for (const fn of cleanups.reverse()) await fn().catch(() => {});
        await browserCtx?.close().catch(() => {});
      }
      onResult?.(results[results.length - 1]);
    }
    return results;
  }

  async close(): Promise<void> {
    await this.browser?.close().catch(() => {});
  }
}

function cleanMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  // Playwright messages carry a long call log; the first lines say what matters.
  return msg.split('\n').filter((l) => l.trim() && !l.includes('Call log')).slice(0, 2).join(' — ').slice(0, 300);
}
