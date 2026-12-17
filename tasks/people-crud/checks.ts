import type { CheckContext, SplitDef } from '../../conductor/src/tasks.ts';

type Person = { id: number | string; firstName: string; lastName: string; email?: string };

function fail(msg: string): never {
  throw new Error(msg);
}

function okStatus(status: number, allowed: number[], what: string, text = '') {
  if (!allowed.includes(status)) fail(`${what}: oczekiwano ${allowed.join('/')}, jest ${status}${text ? ` (${text.slice(0, 120)})` : ''}`);
}

async function list(ctx: CheckContext): Promise<Person[]> {
  const r = await ctx.http('GET', `${ctx.api}/api/people`);
  okStatus(r.status, [200], 'GET /api/people', r.text);
  if (!Array.isArray(r.json)) fail('GET /api/people: odpowiedź nie jest tablicą JSON');
  return r.json;
}

async function create(ctx: CheckContext, extra: Partial<Person> = {}): Promise<Person> {
  const body = { firstName: ctx.uid('Ada'), lastName: ctx.uid('Test'), email: `${ctx.uid('m')}@blitz.dev`, ...extra };
  const r = await ctx.http('POST', `${ctx.api}/api/people`, body);
  okStatus(r.status, [200, 201], 'POST /api/people', r.text);
  const p = r.json as Person;
  if (!p || p.id === undefined || p.id === null) fail('POST /api/people: odpowiedź bez pola "id"');
  if (p.firstName !== body.firstName || p.lastName !== body.lastName) fail('POST /api/people: zwrócona osoba ma inne firstName/lastName');
  ctx.cleanup(() => ctx.http('DELETE', `${ctx.api}/api/people/${p.id}`));
  return p;
}

async function findByName(ctx: CheckContext, firstName: string): Promise<Person | undefined> {
  return (await list(ctx)).find((p) => p.firstName === firstName);
}

async function openApp(ctx: CheckContext) {
  ctx.page.on('dialog', (d) => void d.accept());
  const res = await ctx.page.goto(ctx.app, { waitUntil: 'domcontentloaded' });
  if (!res || res.status() >= 400) fail(`Aplikacja Angular nie odpowiada (${res?.status() ?? 'brak odpowiedzi'})`);
}

async function waitFor(cond: () => Promise<boolean>, timeoutMs = 2500): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timeout');
}

function row(ctx: CheckContext, text: string) {
  return ctx.page.getByTestId('person-row').filter({ hasText: text });
}

export const splits: SplitDef[] = [
  {
    id: 'api-list',
    name: 'API: lista',
    kind: 'api',
    run: async (ctx) => {
      await list(ctx);
    },
  },
  {
    id: 'api-create',
    name: 'API: dodawanie',
    kind: 'api',
    run: async (ctx) => {
      const p = await create(ctx);
      const r = await ctx.http('GET', `${ctx.api}/api/people/${p.id}`);
      okStatus(r.status, [200], `GET /api/people/${p.id}`, r.text);
      if (r.json?.firstName !== p.firstName) fail(`GET /api/people/${p.id}: inna osoba niż utworzona`);
      if (!(await findByName(ctx, p.firstName))) fail('Nowa osoba nie pojawia się w GET /api/people');
    },
  },
  {
    id: 'api-update',
    name: 'API: edycja',
    kind: 'api',
    run: async (ctx) => {
      const p = await create(ctx);
      const lastName = ctx.uid('Zmiana');
      const r = await ctx.http('PUT', `${ctx.api}/api/people/${p.id}`, { ...p, lastName });
      okStatus(r.status, [200, 204], `PUT /api/people/${p.id}`, r.text);
      const g = await ctx.http('GET', `${ctx.api}/api/people/${p.id}`);
      if (g.json?.lastName !== lastName) fail('Po PUT GET nie zwraca zmienionego lastName');
    },
  },
  {
    id: 'api-delete',
    name: 'API: usuwanie',
    kind: 'api',
    run: async (ctx) => {
      const p = await create(ctx);
      const r = await ctx.http('DELETE', `${ctx.api}/api/people/${p.id}`);
      okStatus(r.status, [200, 204], `DELETE /api/people/${p.id}`, r.text);
      const g = await ctx.http('GET', `${ctx.api}/api/people/${p.id}`);
      okStatus(g.status, [404], `GET usuniętej osoby`);
    },
  },
  {
    id: 'api-validation',
    name: 'API: walidacja',
    kind: 'api',
    run: async (ctx) => {
      for (const body of [{ lastName: 'Bez Imienia' }, { firstName: 'Bez Nazwiska' }, { firstName: '', lastName: '' }]) {
        const r = await ctx.http('POST', `${ctx.api}/api/people`, body);
        if (r.status < 300 && r.json?.id !== undefined) ctx.cleanup(() => ctx.http('DELETE', `${ctx.api}/api/people/${r.json.id}`));
        okStatus(r.status, [400], `POST ${JSON.stringify(body)}`);
      }
    },
  },
  {
    id: 'ui-list',
    name: 'UI: lista',
    kind: 'ui',
    run: async (ctx) => {
      const p = await create(ctx);
      await openApp(ctx);
      await row(ctx, p.firstName).first().waitFor({ state: 'visible' })
        .catch(() => fail(`Brak [data-testid=person-row] z imieniem ${p.firstName}`));
      const text = await row(ctx, p.firstName).first().innerText();
      if (!text.includes(p.lastName)) fail('Wiersz nie zawiera nazwiska');
    },
  },
  {
    id: 'ui-create',
    name: 'UI: dodawanie',
    kind: 'ui',
    run: async (ctx) => {
      await openApp(ctx);
      const firstName = ctx.uid('Ola');
      const lastName = ctx.uid('Nowak');
      ctx.cleanup(async () => {
        const p = await findByName(ctx, firstName);
        if (p) await ctx.http('DELETE', `${ctx.api}/api/people/${p.id}`);
      });
      await ctx.page.getByTestId('first-name').fill(firstName).catch(() => fail('Brak pola [data-testid=first-name]'));
      await ctx.page.getByTestId('last-name').fill(lastName).catch(() => fail('Brak pola [data-testid=last-name]'));
      await ctx.page.getByTestId('email').fill(`${firstName.toLowerCase()}@blitz.dev`).catch(() => fail('Brak pola [data-testid=email]'));
      await ctx.page.getByTestId('save').click().catch(() => fail('Brak przycisku [data-testid=save]'));
      await row(ctx, firstName).first().waitFor({ state: 'visible' }).catch(() => fail('Po zapisie nowa osoba nie pojawia się na liście'));
      const p = await findByName(ctx, firstName);
      if (!p) fail('Osoba dodana w UI nie istnieje w API');
      if (p.lastName !== lastName) fail('Osoba dodana w UI ma złe nazwisko w API');
    },
  },
  {
    id: 'ui-edit',
    name: 'UI: edycja',
    kind: 'ui',
    run: async (ctx) => {
      const p = await create(ctx);
      await openApp(ctx);
      const r = row(ctx, p.firstName).first();
      await r.waitFor({ state: 'visible' }).catch(() => fail(`Brak wiersza z ${p.firstName}`));
      await r.getByTestId('edit').click().catch(() => fail('Brak przycisku [data-testid=edit] w wierszu'));
      const field = ctx.page.getByTestId('last-name');
      await waitFor(async () => (await field.inputValue().catch(() => '')) === p.lastName)
        .catch(() => fail('Po kliknięciu edit pole last-name nie zawiera nazwiska edytowanej osoby'));
      const lastName = ctx.uid('Edyt');
      await field.fill(lastName);
      await ctx.page.getByTestId('save').click().catch(() => fail('Brak przycisku [data-testid=save]'));
      await row(ctx, lastName).first().waitFor({ state: 'visible' }).catch(() => fail('Lista nie pokazuje zmienionego nazwiska'));
      const all = await list(ctx);
      if (all.find((x) => String(x.id) === String(p.id))?.lastName !== lastName) fail('Edycja w UI nie zapisała się w API');
      if (all.filter((x) => x.firstName === p.firstName).length > 1) fail('Edycja utworzyła nową osobę zamiast zmienić istniejącą');
    },
  },
  {
    id: 'ui-delete',
    name: 'UI: usuwanie',
    kind: 'ui',
    run: async (ctx) => {
      const p = await create(ctx);
      await openApp(ctx);
      const r = row(ctx, p.firstName).first();
      await r.waitFor({ state: 'visible' }).catch(() => fail(`Brak wiersza z ${p.firstName}`));
      await r.getByTestId('delete').click().catch(() => fail('Brak przycisku [data-testid=delete] w wierszu'));
      await row(ctx, p.firstName).first().waitFor({ state: 'detached' }).catch(() => fail('Wiersz nie znika po usunięciu'));
      if (await findByName(ctx, p.firstName)) fail('Osoba usunięta w UI nadal jest w API');
    },
  },
];
