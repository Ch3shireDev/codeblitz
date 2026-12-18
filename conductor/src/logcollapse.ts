/**
 * Collapses repeated multi-line log blocks (stack traces) before they are recorded.
 *
 * A block is a line that starts at column 0 followed by indented or empty lines (ASP.NET's
 * "fail: …" + stack, ng's "✘ [ERROR] …" + code frame). The judge hits the same endpoints every
 * cycle, so one exception can repeat hundreds of times: on 2026-12-18 760 identical stacks filled the
 * 20k-line limit and the last half-minute of logs was lost. The first `verbatim` copies of a block are
 * recorded in full; later copies become one line with a counter. Only blocks with stack frames
 * (`   at …`) are collapsed; other lines are recorded as they are.
 */
export class LogCollapser {
  private block: { lines: string[]; t: number } | null = null;
  private seen = new Map<string, number>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly emit: (line: string, t: number) => void;
  private readonly verbatim: number;

  constructor(emit: (line: string, t: number) => void, verbatim = 2) {
    this.emit = emit;
    this.verbatim = verbatim;
  }

  push(line: string, t = Date.now()): void {
    const continuation = line === '' || /^\s/.test(line);
    if (continuation && this.block) this.block.lines.push(line);
    else {
      this.flush();
      this.block = { lines: [line], t };
    }
    // Lines arrive in bursts; a quiet moment ends the block.
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 400);
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const b = this.block;
    this.block = null;
    if (!b) return;
    while (b.lines.length > 1 && b.lines[b.lines.length - 1].trim() === '') b.lines.pop();
    // Only stack traces are collapsed: build output blocks stay readable in the replay.
    if (b.lines.length < 3 || !b.lines.some((l) => /^\s+at \S/.test(l))) {
      for (const l of b.lines) this.emit(l, b.t);
      return;
    }
    const sig = b.lines.map(normalize).join('\n');
    const n = (this.seen.get(sig) ?? 0) + 1;
    this.seen.set(sig, n);
    if (n <= this.verbatim) {
      for (const l of b.lines) this.emit(l, b.t);
      return;
    }
    const rest = b.lines.slice(1);
    const detail = (rest.find((l) => /\w(Exception|Error):/.test(l)) ?? rest.find((l) => /exception|error/i.test(l)) ?? rest[0]).trim();
    this.emit(`${b.lines[0]} ⟲ ten sam blok po raz ${n} (${b.lines.length} linii zwinięte): ${detail}`.slice(0, 500), b.t);
  }
}

/** Ids, ports, timings and hashes differ between otherwise identical blocks. */
function normalize(line: string): string {
  return line.replace(/[0-9a-f]{8,}/gi, '#').replace(/\d+(\.\d+)?/g, '#').trim();
}
