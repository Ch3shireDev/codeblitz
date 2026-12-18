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
  if (extra.email === undefined && p.email !== body.email) fail(`POST /api/people: zwrócona osoba ma inny email (${p.email ?? 'brak'})`);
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
    conditions: [
      'GET /api/people → 200',
      'odpowiedź to tablica JSON',
    ],
    run: async (ctx) => {
      await list(ctx);
    },
  },
  {
    id: 'api-create',
    name: 'API: dodawanie',
    kind: 'api',
    conditions: [
      'POST /api/people {firstName, lastName, email} → 200 lub 201',
      'odpowiedź ma id i te same firstName, lastName, email',
      'GET /api/people/{id} → 200, ta sama osoba',
      'osoba jest na liście GET /api/people',
    ],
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
    conditions: [
      'tworzy osobę przez POST',
      'PUT /api/people/{id} ze zmienionym lastName → 200 lub 204',
      'GET /api/people/{id} zwraca nowe lastName',
    ],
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
    conditions: [
      'tworzy osobę przez POST',
      'DELETE /api/people/{id} → 200 lub 204',
      'GET /api/people/{id} → 404',
    ],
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
    conditions: [
      'POST bez firstName → 400',
      'POST bez lastName → 400',
      'POST z pustymi firstName i lastName → 400',
    ],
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
    conditions: [
      'tworzy osobę przez API i otwiera :4200',
      'jest [data-testid=person-row] z jej imieniem',
      'ten sam wiersz zawiera nazwisko i e-mail',
    ],
    run: async (ctx) => {
      const p = await create(ctx);
      await openApp(ctx);
      await row(ctx, p.firstName).first().waitFor({ state: 'visible' })
        .catch(() => fail(`Brak [data-testid=person-row] z imieniem ${p.firstName}`));
      const text = await row(ctx, p.firstName).first().innerText();
      if (!text.includes(p.lastName)) fail('Wiersz nie zawiera nazwiska');
      if (p.email && !text.includes(p.email)) fail(`Wiersz nie zawiera e-maila (${p.email})`);
    },
  },
  {
    id: 'ui-create',
    name: 'UI: dodawanie',
    kind: 'ui',
    conditions: [
      'otwiera :4200',
      'wpisuje dane w first-name, last-name, email',
      'klika save',
      'bez przeładowania pojawia się person-row z nowym imieniem',
      'osoba jest w API z tym nazwiskiem i e-mailem',
    ],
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
      const email = `${firstName.toLowerCase()}@blitz.dev`;
      await ctx.page.getByTestId('email').fill(email).catch(() => fail('Brak pola [data-testid=email]'));
      await ctx.page.getByTestId('save').click().catch(() => fail('Brak przycisku [data-testid=save]'));
      await row(ctx, firstName).first().waitFor({ state: 'visible' }).catch(() => fail('Po zapisie nowa osoba nie pojawia się na liście'));
      const p = await findByName(ctx, firstName);
      if (!p) fail('Osoba dodana w UI nie istnieje w API');
      if (p.lastName !== lastName) fail('Osoba dodana w UI ma złe nazwisko w API');
      if (p.email !== email) fail(`Osoba dodana w UI ma zły e-mail w API (${p.email ?? 'brak'})`);
    },
  },
  {
    id: 'ui-edit',
    name: 'UI: edycja',
    kind: 'ui',
    conditions: [
      'tworzy osobę przez API i otwiera :4200',
      'klika edit w jej wierszu (przycisk wewnątrz person-row)',
      'pole last-name zawiera jej nazwisko',
      'zmienia last-name i klika save',
      'lista pokazuje nowe nazwisko',
      'w API zmienione nazwisko, bez nowej osoby',
      'potem formularz znowu DODAJE: nowe dane + save → nowa osoba, edytowana bez zmian',
    ],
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

      // After saving an edit the form must go back to adding (a common bug: it stays in edit mode
      // and the next "save" overwrites the person edited a moment ago).
      const nextFirst = ctx.uid('Po');
      const nextLast = ctx.uid('Edycji');
      ctx.cleanup(async () => {
        const q = await findByName(ctx, nextFirst);
        if (q) await ctx.http('DELETE', `${ctx.api}/api/people/${q.id}`);
      });
      await ctx.page.getByTestId('first-name').fill(nextFirst);
      await ctx.page.getByTestId('last-name').fill(nextLast);
      await ctx.page.getByTestId('email').fill(`${nextFirst.toLowerCase()}@blitz.dev`).catch(() => {});
      await ctx.page.getByTestId('save').click();
      await row(ctx, nextFirst).first().waitFor({ state: 'visible' })
        .catch(() => fail('Po zapisie edycji formularz nie dodaje nowej osoby (zostaje w trybie edycji?)'));
      const after = await list(ctx);
      const edited = after.find((x) => String(x.id) === String(p.id));
      if (!edited || edited.firstName !== p.firstName || edited.lastName !== lastName)
        fail('Zapis po edycji nadpisał edytowaną osobę zamiast dodać nową: po zapisie edycji wróć do trybu dodawania');
      if (!after.some((x) => x.firstName === nextFirst && x.lastName === nextLast)) fail('Osoby dodanej po edycji nie ma w API');
    },
  },
  {
    id: 'ui-delete',
    name: 'UI: usuwanie',
    kind: 'ui',
    conditions: [
      'tworzy osobę przez API i otwiera :4200',
      'klika delete w jej wierszu (przycisk wewnątrz person-row)',
      'wiersz znika z listy',
      'osoby nie ma w API',
    ],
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
