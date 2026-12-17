/** 83456 -> "1:23.45"; under a minute -> "23.45". */
export function fmtTime(ms: number | null | undefined, digits = 2): string {
  if (ms === null || ms === undefined || !isFinite(ms)) return '—';
  const neg = ms < 0;
  ms = Math.abs(ms);
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  const frac = digits > 0 ? '.' + String(Math.floor((ms % 1000) / Math.pow(10, 3 - digits))).padStart(digits, '0') : '';
  const body = m > 0 ? `${m}:${String(s).padStart(2, '0')}${frac}` : `${s}${frac}`;
  return (neg ? '-' : '') + body;
}

export function fmtDelta(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !isFinite(ms)) return '';
  return (ms > 0 ? '+' : ms < 0 ? '−' : '±') + fmtTime(Math.abs(ms), 1);
}

export function fmtDate(t: number): string {
  return new Date(t).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' });
}

/** Speedcubing average: drop best and worst, DNF counts as worst; 2+ DNFs => DNF. */
export function averageOf(times: (number | null)[], n: number): number | null {
  if (times.length < n) return null;
  const last = times.slice(0, n);
  const dnfs = last.filter((t) => t === null).length;
  if (dnfs > 1) return Infinity;
  const sorted = last.map((t) => (t === null ? Infinity : t)).sort((a, b) => a - b);
  const mid = sorted.slice(1, -1);
  return mid.reduce((a, b) => a + b, 0) / mid.length;
}
