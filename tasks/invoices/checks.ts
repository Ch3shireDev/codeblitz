import type { CheckContext, SplitDef } from '../../conductor/src/tasks.ts';
import { fail, okStatus, openApp, requireBootstrap, requireClass, requireInside, showsAmount, waitFor } from '../_lib/common.ts';
import { requireInSqlite, requireNotInSqlite } from '../_lib/sqlite.ts';
import { testStage } from '../_lib/tests.ts';

type Id = number | string;
type Item = { id: Id; description: string; quantity: number; unitPrice: number; total: number };
type Invoice = { id: Id; number: string; customer: string; issueDate: string; total: number; items?: Item[] };

const DATE = '2026-12-01';
const near = (a: unknown, b: number) => typeof a === 'number' && Math.abs(a - b) < 0.005;

async function list(ctx: CheckContext): Promise<Invoice[]> {
  const r = await ctx.http('GET', `${ctx.api}/api/invoices`);
  okStatus(r.status, [200], 'GET /api/invoices', r.text);
  if (!Array.isArray(r.json)) fail('GET /api/invoices: odpowiedź nie jest tablicą JSON');
  return r.json;
}

async function get(ctx: CheckContext, id: Id): Promise<Invoice> {
  const r = await ctx.http('GET', `${ctx.api}/api/invoices/${id}`);
  okStatus(r.status, [200], `GET /api/invoices/${id}`, r.text);
  const inv = r.json as Invoice;
  if (!Array.isArray(inv?.items)) fail(`GET /api/invoices/${id}: brak tablicy "items" z pozycjami`);
  return inv;
}

async function create(ctx: CheckContext, extra: Partial<Invoice> = {}): Promise<Invoice> {
  const body = { number: ctx.uid('FV/'), customer: ctx.uid('Firma '), issueDate: DATE, ...extra };
  const r = await ctx.http('POST', `${ctx.api}/api/invoices`, body);
  okStatus(r.status, [200, 201], 'POST /api/invoices', r.text);
  const inv = r.json as Invoice;
  if (!inv || inv.id === undefined || inv.id === null) fail('POST /api/invoices: odpowiedź bez pola "id"');
  if (inv.number !== body.number || inv.customer !== body.customer) fail('POST /api/invoices: zwrócona faktura ma inne number/customer');
  if (!String(inv.issueDate ?? '').startsWith(body.issueDate)) fail(`POST /api/invoices: zwrócona faktura ma inne issueDate (${inv.issueDate ?? 'brak'})`);
  ctx.cleanup(() => ctx.http('DELETE', `${ctx.api}/api/invoices/${inv.id}`));
  return inv;
}

async function addItem(ctx: CheckContext, inv: Invoice, description: string, quantity: number, unitPrice: number): Promise<Item> {
  const r = await ctx.http('POST', `${ctx.api}/api/invoices/${inv.id}/items`, { description, quantity, unitPrice });
  okStatus(r.status, [200, 201], `POST /api/invoices/${inv.id}/items`, r.text);
  const it = r.json as Item;
  if (!it || it.id === undefined || it.id === null) fail('POST …/items: odpowiedź bez pola "id"');
  if (it.description !== description || it.quantity !== quantity || !near(it.unitPrice, unitPrice)) fail('POST …/items: zwrócona pozycja ma inne description/quantity/unitPrice');
  if (!near(it.total, quantity * unitPrice)) fail(`POST …/items: total pozycji ${it.total}, oczekiwano ${quantity * unitPrice} (quantity × unitPrice)`);
  return it;
}

function expectTotal(inv: Invoice, total: number, when: string) {
  if (!near(inv.total, total)) fail(`${when}: total faktury ${JSON.stringify(inv.total)}, oczekiwano ${total}`);
}

function invoiceRow(ctx: CheckContext, number: string) {
  return ctx.page.getByTestId('invoice-row').filter({ hasText: number });
}

function itemRow(ctx: CheckContext, description: string) {
  return ctx.page.getByTestId('item-row').filter({ hasText: description });
}

async function visible(loc: ReturnType<CheckContext['page']['getByTestId']>, msg: string) {
  await loc.first().waitFor({ state: 'visible' }).catch(() => fail(msg));
  return loc.first();
}

async function openDetail(ctx: CheckContext, inv: Invoice) {
  await openApp(ctx, `/invoices/${inv.id}`);
  await visible(ctx.page.getByTestId('invoice-header').filter({ hasText: inv.number }),
    `Pod /invoices/${inv.id} brak [data-testid=invoice-header] z numerem ${inv.number}`);
}

async function totalShows(ctx: CheckContext, amount: number) {
  const el = ctx.page.getByTestId('invoice-total').first();
  await waitFor(async () => showsAmount(await el.innerText().catch(() => ''), amount), 3000)
    .catch(async () => fail(`[data-testid=invoice-total] pokazuje „${(await el.innerText().catch(() => 'brak elementu')).trim()}”, oczekiwano ${amount}`));
}

export const splits: SplitDef[] = [
  {
    id: 'api-invoices',
    name: 'API: faktury',
    kind: 'api',
    conditions: [
      'POST /api/invoices {number, customer, issueDate} → 200 lub 201, z id',
      'GET /api/invoices/{id} → ta sama faktura, items = [], total = 0',
      'faktura jest na liście GET /api/invoices z total',
    ],
    run: async (ctx) => {
      const inv = await create(ctx);
      const g = await get(ctx, inv.id);
      if (g.number !== inv.number) fail(`GET /api/invoices/${inv.id}: inna faktura niż utworzona`);
      if (g.items!.length !== 0) fail('Nowa faktura ma już pozycje');
      expectTotal(g, 0, 'Nowa faktura');
      const listed = (await list(ctx)).find((x) => x.number === inv.number);
      if (!listed) fail('Nowa faktura nie pojawia się w GET /api/invoices');
      expectTotal(listed, 0, 'Faktura na liście');
    },
  },
  {
    id: 'api-sqlite',
    name: 'API: SQLite',
    kind: 'api',
    conditions: [
      'numer nowej faktury jest w tabeli bazy SQLite w katalogu backendu',
      'opis nowej pozycji też jest w bazie SQLite',
    ],
    run: async (ctx) => {
      const inv = await create(ctx);
      await requireInSqlite(ctx, inv.number, 'Nowa faktura');
      const desc = ctx.uid('Pozycja ');
      await addItem(ctx, inv, desc, 1, 1);
      await requireInSqlite(ctx, desc, 'Nowa pozycja faktury');
    },
  },
  {
    id: 'api-items',
    name: 'API: pozycje',
    kind: 'api',
    conditions: [
      'POST /api/invoices/{id}/items {description, quantity, unitPrice} → 200 lub 201, z id i total = quantity × unitPrice',
      'GET /api/invoices/{id} zawiera obie dodane pozycje',
      'total faktury = suma pozycji (2 × 10,50 + 3 × 1 = 24)',
      'pozycje do nieistniejącej faktury → 404',
    ],
    run: async (ctx) => {
      const inv = await create(ctx);
      const a = await addItem(ctx, inv, ctx.uid('Usługa '), 2, 10.5);
      const b = await addItem(ctx, inv, ctx.uid('Towar '), 3, 1);
      const g = await get(ctx, inv.id);
      for (const it of [a, b]) if (!g.items!.some((x) => String(x.id) === String(it.id))) fail(`GET /api/invoices/${inv.id}: brak pozycji ${it.description}`);
      expectTotal(g, 24, 'Faktura z dwiema pozycjami');
      const listed = (await list(ctx)).find((x) => x.number === inv.number);
      expectTotal(listed!, 24, 'Faktura z pozycjami na liście GET /api/invoices');
      const r = await ctx.http('POST', `${ctx.api}/api/invoices/987654/items`, { description: 'x', quantity: 1, unitPrice: 1 });
      okStatus(r.status, [404], 'POST /api/invoices/987654/items');
    },
  },
  {
    id: 'api-edit',
    name: 'API: edycja',
    kind: 'api',
    conditions: [
      'PUT /api/invoices/{id} zmienia number, customer, issueDate → 200 lub 204',
      'PUT /api/invoices/{id}/items/{itemId} zmienia pozycję → 200 lub 204',
      'total faktury przeliczony po zmianie pozycji',
      'PUT pozycji podanej z cudzą fakturą → 404',
    ],
    run: async (ctx) => {
      const inv = await create(ctx);
      const number = ctx.uid('FV/E');
      const customer = ctx.uid('Nowa ');
      const r = await ctx.http('PUT', `${ctx.api}/api/invoices/${inv.id}`, { number, customer, issueDate: '2026-12-15' });
      okStatus(r.status, [200, 204], `PUT /api/invoices/${inv.id}`, r.text);
      let g = await get(ctx, inv.id);
      if (g.number !== number || g.customer !== customer) fail('Po PUT faktury GET nie zwraca nowego number/customer');
      if (!String(g.issueDate).startsWith('2026-12-15')) fail(`Po PUT faktury GET zwraca issueDate ${g.issueDate}, oczekiwano 2026-12-15`);
      const it = await addItem(ctx, g, ctx.uid('Godziny '), 1, 100);
      const u = await ctx.http('PUT', `${ctx.api}/api/invoices/${inv.id}/items/${it.id}`, { description: it.description, quantity: 5, unitPrice: 80 });
      okStatus(u.status, [200, 204], `PUT /api/invoices/${inv.id}/items/${it.id}`, u.text);
      g = await get(ctx, inv.id);
      const changed = g.items!.find((x) => String(x.id) === String(it.id));
      if (changed?.quantity !== 5 || !near(changed.unitPrice, 80)) fail('Po PUT pozycji GET faktury nie zwraca nowych quantity/unitPrice');
      expectTotal(g, 400, 'Po zmianie pozycji na 5 × 80');
      const other = await create(ctx);
      const x = await ctx.http('PUT', `${ctx.api}/api/invoices/${other.id}/items/${it.id}`, { description: 'x', quantity: 1, unitPrice: 1 });
      okStatus(x.status, [404], 'PUT pozycji przez inną fakturę');
    },
  },
  {
    id: 'api-delete',
    name: 'API: usuwanie',
    kind: 'api',
    conditions: [
      'DELETE /api/invoices/{id}/items/{itemId} → 200 lub 204, total faktury maleje',
      'ponowny DELETE tej pozycji → 404',
      'DELETE /api/invoices/{id} → 200 lub 204, potem GET → 404',
      'usunięcie faktury usuwa jej pozycje z bazy SQLite (bez osieroconych wierszy)',
    ],
    run: async (ctx) => {
      const inv = await create(ctx);
      const a = await addItem(ctx, inv, ctx.uid('Do usunięcia '), 1, 5);
      const keep = ctx.uid('Zostaje ');
      await addItem(ctx, inv, keep, 1, 7);
      const d = await ctx.http('DELETE', `${ctx.api}/api/invoices/${inv.id}/items/${a.id}`);
      okStatus(d.status, [200, 204], `DELETE /api/invoices/${inv.id}/items/${a.id}`, d.text);
      expectTotal(await get(ctx, inv.id), 7, 'Po usunięciu pozycji 1 × 5');
      okStatus((await ctx.http('DELETE', `${ctx.api}/api/invoices/${inv.id}/items/${a.id}`)).status, [404], 'Ponowny DELETE usuniętej pozycji');
      const r = await ctx.http('DELETE', `${ctx.api}/api/invoices/${inv.id}`);
      okStatus(r.status, [200, 204], `DELETE /api/invoices/${inv.id}`, r.text);
      okStatus((await ctx.http('GET', `${ctx.api}/api/invoices/${inv.id}`)).status, [404], 'GET usuniętej faktury');
      await requireNotInSqlite(ctx, keep, 'Pozycja usuniętej faktury');
    },
  },
  {
    id: 'api-validation',
    name: 'API: walidacja',
    kind: 'api',
    conditions: [
      'faktura bez number albo customer (puste, białe) → 400',
      'drugi raz ten sam number → 409',
      'pozycja z pustym description, quantity ≤ 0 albo unitPrice < 0 → 400',
      'GET, PUT, DELETE nieistniejącej faktury → 404',
    ],
    run: async (ctx) => {
      for (const body of [{ customer: 'Bez numeru', issueDate: DATE }, { number: ctx.uid('FV/V'), issueDate: DATE }, { number: ' ', customer: ' ', issueDate: DATE }]) {
        const r = await ctx.http('POST', `${ctx.api}/api/invoices`, body);
        if (r.status < 300 && r.json?.id !== undefined) ctx.cleanup(() => ctx.http('DELETE', `${ctx.api}/api/invoices/${r.json.id}`));
        okStatus(r.status, [400], `POST /api/invoices ${JSON.stringify(body)}`);
      }
      const inv = await create(ctx);
      const dup = await ctx.http('POST', `${ctx.api}/api/invoices`, { number: inv.number, customer: 'Duplikat', issueDate: DATE });
      if (dup.status < 300 && dup.json?.id !== undefined) ctx.cleanup(() => ctx.http('DELETE', `${ctx.api}/api/invoices/${dup.json.id}`));
      okStatus(dup.status, [409], 'POST faktury z istniejącym numerem');
      for (const body of [{ description: '', quantity: 1, unitPrice: 1 }, { description: 'x', quantity: 0, unitPrice: 1 }, { description: 'x', quantity: 1, unitPrice: -0.01 }]) {
        const r = await ctx.http('POST', `${ctx.api}/api/invoices/${inv.id}/items`, body);
        okStatus(r.status, [400], `POST …/items ${JSON.stringify(body)}`);
      }
      okStatus((await ctx.http('GET', `${ctx.api}/api/invoices/987654`)).status, [404], 'GET /api/invoices/987654');
      okStatus((await ctx.http('PUT', `${ctx.api}/api/invoices/987654`, { number: 'x', customer: 'y', issueDate: DATE })).status, [404], 'PUT /api/invoices/987654');
      okStatus((await ctx.http('DELETE', `${ctx.api}/api/invoices/987654`)).status, [404], 'DELETE /api/invoices/987654');
    },
  },
  {
    id: 'tests',
    name: 'Testy',
    kind: 'api',
    conditions: [
      'Twoje testy (HTTP na API_URL) na Twoim API z pomiarem pokrycia: wszystkie zielone, co najmniej 8',
      'pokrycie linii kodu API (bez testów i kodu generowanego) ≥ 80%',
      'te same testy przechodzą na wzorcowym API sędziego',
      'i wykrywają ≥ 70% z 19 zepsutych wersji tego API (każda z jednym błędem)',
      'uruchamia się sam po 3 s bez zmian w backendzie; czas etapu = chwila zapisu testowanego kodu',
    ],
    run: (ctx) => testStage(ctx),
  },
  {
    id: 'ui-list',
    name: 'UI: lista faktur',
    kind: 'ui',
    conditions: [
      'tworzy fakturę z pozycją przez API i otwiera :4200/invoices',
      'Bootstrap 5 załadowany (zmienne --bs-*)',
      'jest [data-testid=invoice-row] z numerem, klientem i sumą faktury',
      'wiersze są w tabeli Bootstrapa (klasa table)',
    ],
    run: async (ctx) => {
      const inv = await create(ctx);
      await addItem(ctx, inv, ctx.uid('Usługa '), 3, 12.5);
      await openApp(ctx, '/invoices');
      await requireBootstrap(ctx);
      const row = await visible(invoiceRow(ctx, inv.number), `Pod /invoices brak [data-testid=invoice-row] z numerem ${inv.number}`);
      const text = await row.innerText();
      if (!text.includes(inv.customer)) fail('Wiersz faktury nie zawiera klienta');
      if (!showsAmount(text, 37.5)) fail(`Wiersz faktury nie pokazuje sumy 37,50 (jest: „${text.replace(/\s+/g, ' ').trim()}”)`);
      await requireInside(ctx, 'invoice-row', 'table', 'lista faktur ma być tabelą Bootstrapa');
    },
  },
  {
    id: 'ui-create',
    name: 'UI: nowa faktura',
    kind: 'ui',
    conditions: [
      'na /invoices wypełnia invoice-number, invoice-customer, invoice-date i klika invoice-save',
      'pola mają klasę form-control, przycisk btn',
      'bez przeładowania pojawia się invoice-row z nowym numerem',
      'faktura jest w API z tym klientem i datą',
    ],
    run: async (ctx) => {
      await openApp(ctx, '/invoices');
      const number = ctx.uid('FV/UI');
      const customer = ctx.uid('Klient ');
      ctx.cleanup(async () => {
        const inv = (await list(ctx)).find((x) => x.number === number);
        if (inv) await ctx.http('DELETE', `${ctx.api}/api/invoices/${inv.id}`);
      });
      await ctx.page.getByTestId('invoice-number').fill(number).catch(() => fail('Brak pola [data-testid=invoice-number]'));
      await ctx.page.getByTestId('invoice-customer').fill(customer).catch(() => fail('Brak pola [data-testid=invoice-customer]'));
      await ctx.page.getByTestId('invoice-date').fill('2026-12-03').catch(() => fail('Brak pola [data-testid=invoice-date] (input type="date")'));
      for (const id of ['invoice-number', 'invoice-customer', 'invoice-date']) await requireClass(ctx, id, 'form-control');
      await requireClass(ctx, 'invoice-save', 'btn');
      await ctx.page.getByTestId('invoice-save').click().catch(() => fail('Brak przycisku [data-testid=invoice-save]'));
      await visible(invoiceRow(ctx, number), 'Po zapisie nowa faktura nie pojawia się na liście');
      const inv = (await list(ctx)).find((x) => x.number === number);
      if (!inv) fail('Faktura dodana w UI nie istnieje w API');
      if (inv.customer !== customer) fail('Faktura dodana w UI ma w API innego klienta');
      if (!String(inv.issueDate).startsWith('2026-12-03')) fail(`Faktura dodana w UI ma w API datę ${inv.issueDate}, oczekiwano 2026-12-03`);
    },
  },
  {
    id: 'ui-detail',
    name: 'UI: szczegóły faktury',
    kind: 'ui',
    conditions: [
      'tworzy fakturę z dwiema pozycjami przez API',
      'klik invoice-open w jej wierszu na /invoices → adres /invoices/{id} (router, bez przeładowania)',
      'invoice-header z numerem i klientem',
      'item-row dla każdej pozycji: opis, ilość, cena i wartość',
      'invoice-total pokazuje sumę faktury',
    ],
    run: async (ctx) => {
      const inv = await create(ctx);
      const a = await addItem(ctx, inv, ctx.uid('Projekt '), 4, 250);
      const b = await addItem(ctx, inv, ctx.uid('Hosting '), 12, 9.99);
      await openApp(ctx, '/invoices');
      const row = await visible(invoiceRow(ctx, inv.number), `Brak [data-testid=invoice-row] z numerem ${inv.number}`);
      await ctx.page.evaluate(() => ((window as unknown as { __cbMarker: number }).__cbMarker = 1));
      await row.getByTestId('invoice-open').click().catch(() => fail('Brak [data-testid=invoice-open] w wierszu faktury'));
      await waitFor(async () => new URL(ctx.page.url()).pathname === `/invoices/${inv.id}`, 3000)
        .catch(() => fail(`Po kliknięciu invoice-open adres to ${new URL(ctx.page.url()).pathname}, oczekiwano /invoices/${inv.id}`));
      const kept = await ctx.page.evaluate(() => (window as unknown as { __cbMarker?: number }).__cbMarker === 1);
      if (!kept) fail('Przejście do szczegółów przeładowało stronę: użyj routera (routerLink w Angularze, <Link> w React Routerze), nie zwykłego linku');
      const header = await visible(ctx.page.getByTestId('invoice-header'), 'Brak [data-testid=invoice-header] na stronie faktury');
      const h = await header.innerText();
      if (!h.includes(inv.number) || !h.includes(inv.customer)) fail('invoice-header nie zawiera numeru i klienta faktury');
      for (const it of [a, b]) {
        const r = await visible(itemRow(ctx, it.description), `Brak [data-testid=item-row] z pozycją ${it.description}`);
        const t = await r.innerText();
        if (!showsAmount(t, it.quantity) || !showsAmount(t, it.unitPrice) || !showsAmount(t, it.total)) {
          fail(`Wiersz pozycji ${it.description} musi pokazać ilość ${it.quantity}, cenę ${it.unitPrice} i wartość ${it.total} (jest: „${t.replace(/\s+/g, ' ').trim()}”)`);
        }
      }
      await totalShows(ctx, 1119.88);
    },
  },
  {
    id: 'ui-items',
    name: 'UI: pozycje',
    kind: 'ui',
    conditions: [
      'otwiera /invoices/{id} faktury utworzonej przez API',
      'wypełnia item-description, item-quantity, item-price i klika item-save',
      'pojawia się item-row, invoice-total rośnie, pozycja jest w API',
      'item-delete w wierszu pozycji usuwa ją z listy i z API, suma wraca',
    ],
    run: async (ctx) => {
      const inv = await create(ctx);
      await addItem(ctx, inv, ctx.uid('Stała '), 1, 100);
      await openDetail(ctx, inv);
      const desc = ctx.uid('Nowa poz. ');
      await ctx.page.getByTestId('item-description').fill(desc).catch(() => fail('Brak pola [data-testid=item-description]'));
      await ctx.page.getByTestId('item-quantity').fill('3').catch(() => fail('Brak pola [data-testid=item-quantity]'));
      await ctx.page.getByTestId('item-price').fill('20.5').catch(() => fail('Brak pola [data-testid=item-price]'));
      await requireClass(ctx, 'item-save', 'btn');
      await ctx.page.getByTestId('item-save').click().catch(() => fail('Brak przycisku [data-testid=item-save]'));
      const r = await visible(itemRow(ctx, desc), 'Po zapisie nowa pozycja nie pojawia się na liście pozycji');
      await totalShows(ctx, 161.5);
      const g = await get(ctx, inv.id);
      const added = g.items!.find((x) => x.description === desc);
      if (!added) fail('Pozycja dodana w UI nie istnieje w API');
      if (added.quantity !== 3 || !near(added.unitPrice, 20.5)) fail(`Pozycja dodana w UI ma w API quantity ${added.quantity} i unitPrice ${added.unitPrice}, oczekiwano 3 i 20.5`);
      await r.getByTestId('item-delete').click().catch(() => fail('Brak przycisku [data-testid=item-delete] w wierszu pozycji'));
      await itemRow(ctx, desc).first().waitFor({ state: 'detached' }).catch(() => fail('Wiersz pozycji nie znika po usunięciu'));
      await totalShows(ctx, 100);
      if ((await get(ctx, inv.id)).items!.some((x) => x.description === desc)) fail('Pozycja usunięta w UI nadal jest w API');
    },
  },
  {
    id: 'ui-delete',
    name: 'UI: usuwanie faktury',
    kind: 'ui',
    conditions: ['na /invoices klika invoice-delete w wierszu faktury', 'wiersz znika', 'faktury nie ma w API'],
    run: async (ctx) => {
      const inv = await create(ctx);
      await openApp(ctx, '/invoices');
      const row = await visible(invoiceRow(ctx, inv.number), `Brak [data-testid=invoice-row] z numerem ${inv.number}`);
      await row.getByTestId('invoice-delete').click().catch(() => fail('Brak przycisku [data-testid=invoice-delete] w wierszu faktury'));
      await invoiceRow(ctx, inv.number).first().waitFor({ state: 'detached' }).catch(() => fail('Wiersz faktury nie znika po usunięciu'));
      okStatus((await ctx.http('GET', `${ctx.api}/api/invoices/${inv.id}`)).status, [404], 'Faktura usunięta w UI: GET');
    },
  },
];
