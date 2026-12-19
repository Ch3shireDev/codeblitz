// Helpers shared by task checks. Messages are shown to the participant: Polish, concrete.
import type { CheckContext } from '../../conductor/src/tasks.ts';

export function fail(msg: string): never {
  throw new Error(msg);
}

export function okStatus(status: number, allowed: number[], what: string, text = '') {
  if (!allowed.includes(status)) fail(`${what}: oczekiwano ${allowed.join('/')}, jest ${status}${text ? ` (${text.slice(0, 120)})` : ''}`);
}

export async function waitFor(cond: () => Promise<boolean>, timeoutMs = 2500): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timeout');
}

export async function openApp(ctx: CheckContext, route = '/') {
  ctx.page.on('dialog', (d) => void d.accept());
  const res = await ctx.page.goto(new URL(route, ctx.app).href, { waitUntil: 'domcontentloaded' });
  if (!res || res.status() >= 400) fail(`Frontend nie odpowiada pod ${route} (${res?.status() ?? 'brak odpowiedzi'})`);
}

/**
 * Numbers in a text as the UI may show them: "24", "24.00", "24,00 zł", "1 234,50", "1,119.88", "1.119,88".
 * An ambiguous token ("1,119") yields both readings: the check only asks whether the expected amount is among them.
 */
export function numbersIn(text: string): number[] {
  const out: number[] = [];
  for (const m of text.replace(/[\u00a0\u202f]/g, ' ').matchAll(/-?\d(?:[\d.,]|[ ](?=\d{3}\b))*/g)) {
    // "4 250.00" may be 4250 or two cells: read the space-separated parts on their own too.
    if (m[0].includes(' ')) out.push(...m[0].split(' ').flatMap((part) => numbersIn(part)));
    const t = m[0].replace(/ /g, '').replace(/[.,]$/, '');
    const lastDot = t.lastIndexOf('.'), lastComma = t.lastIndexOf(',');
    if (lastDot >= 0 && lastComma >= 0) {
      const dec = lastDot > lastComma ? '.' : ',';
      out.push(Number(t.split(dec === '.' ? ',' : '.').join('').replace(',', '.')));
    } else if (lastComma >= 0 || lastDot >= 0) {
      const sep = lastComma >= 0 ? ',' : '.';
      out.push(Number(t.split(sep).length > 2 ? t.split(sep).join('') : t.replace(sep, '.')));
      if (/^\-?\d{1,3}([.,]\d{3})+$/.test(t)) out.push(Number(t.replace(/[.,]/g, '')));
    } else out.push(Number(t));
  }
  return out.filter((n) => Number.isFinite(n));
}

export function showsAmount(text: string, amount: number): boolean {
  return numbersIn(text).some((n) => Math.abs(n - amount) < 0.005);
}

/**
 * Bootstrap 5 is part of the task, so here (and only here) the judge looks at classes and CSS:
 * Bootstrap's CSS variables must be loaded and the given elements must use its components.
 */
export async function requireBootstrap(ctx: CheckContext) {
  await waitFor(async () => (await ctx.page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bs-primary').trim())) !== '', 3000)
    .catch(() => fail('Bootstrap 5 nie jest załadowany: brak zmiennych CSS --bs-* (podłącz CSS Bootstrapa do aplikacji)'));
}

export async function requireClass(ctx: CheckContext, testId: string, cls: string, scope?: ReturnType<CheckContext['page']['getByTestId']>) {
  const el = (scope ?? ctx.page).getByTestId(testId).first();
  const classes = (await el.getAttribute('class').catch(() => null)) ?? '';
  if (!classes.split(/\s+/).includes(cls)) fail(`[data-testid=${testId}] bez klasy Bootstrapa „${cls}” (jest: „${classes || 'brak klas'}”)`);
}

/** The element (e.g. a row) must sit inside an element with the given class (e.g. a Bootstrap `table`). */
export async function requireInside(ctx: CheckContext, testId: string, cls: string, what: string) {
  const inside = await ctx.page.getByTestId(testId).first().evaluate((el, c) => !!el.closest(`.${c}`), cls).catch(() => false);
  if (!inside) fail(`[data-testid=${testId}] nie jest wewnątrz elementu z klasą „${cls}” (${what})`);
}
