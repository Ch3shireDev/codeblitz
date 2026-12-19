import type { CheckContext, SplitDef } from '../../conductor/src/tasks.ts';
import { fail, okStatus, openApp, waitFor } from '../_lib/common.ts';
import { requireInSqlite, requireNotInSqlite } from '../_lib/sqlite.ts';

type Todo = { id: number | string; title: string; done: boolean };

async function list(ctx: CheckContext): Promise<Todo[]> {
  const r = await ctx.http('GET', `${ctx.api}/api/todos`);
  okStatus(r.status, [200], 'GET /api/todos', r.text);
  if (!Array.isArray(r.json)) fail('GET /api/todos: odpowiedź nie jest tablicą JSON');
  return r.json;
}

async function get(ctx: CheckContext, id: Todo['id']) {
  return ctx.http('GET', `${ctx.api}/api/todos/${id}`);
}

async function create(ctx: CheckContext, title = ctx.uid('Kup mleko ')): Promise<Todo> {
  const r = await ctx.http('POST', `${ctx.api}/api/todos`, { title });
  okStatus(r.status, [200, 201], 'POST /api/todos', r.text);
  const t = r.json as Todo;
  if (!t || t.id === undefined || t.id === null) fail('POST /api/todos: odpowiedź bez pola "id"');
  if (t.title !== title) fail(`POST /api/todos: zwrócone zadanie ma inny title (${t.title})`);
  if (t.done !== false) fail(`POST /api/todos: nowe zadanie musi mieć done = false (jest ${JSON.stringify(t.done)})`);
  ctx.cleanup(() => ctx.http('DELETE', `${ctx.api}/api/todos/${t.id}`));
  return t;
}

async function update(ctx: CheckContext, t: Todo, change: Partial<Todo>): Promise<Todo> {
  const body = { title: t.title, done: t.done, ...change };
  const r = await ctx.http('PUT', `${ctx.api}/api/todos/${t.id}`, body);
  okStatus(r.status, [200, 204], `PUT /api/todos/${t.id}`, r.text);
  return { ...t, ...body };
}

async function find(ctx: CheckContext, title: string): Promise<Todo | undefined> {
  return (await list(ctx)).find((t) => t.title === title);
}

function row(ctx: CheckContext, title: string) {
  return ctx.page.getByTestId('todo-row').filter({ hasText: title });
}

async function visibleRow(ctx: CheckContext, title: string) {
  const r = row(ctx, title).first();
  await r.waitFor({ state: 'visible' }).catch(() => fail(`Brak [data-testid=todo-row] z tytułem ${title}`));
  return r;
}

async function isChecked(ctx: CheckContext, title: string) {
  const box = row(ctx, title).first().getByTestId('todo-done');
  if (!(await box.count())) fail('Brak pola [data-testid=todo-done] w wierszu');
  return box.isChecked().catch(() => fail('[data-testid=todo-done] musi być checkboxem (input type="checkbox")'));
}

async function remainingShown(ctx: CheckContext): Promise<string> {
  return (await ctx.page.getByTestId('remaining').first().innerText().catch(() => fail('Brak licznika [data-testid=remaining]'))).trim();
}

/** The counter must show the number of not-done todos as a separate number ("3", "Zostało: 3", "3 do zrobienia"). */
function showsCount(text: string, n: number) {
  return (text.match(/\d+/g) ?? []).map(Number).includes(n);
}

export const splits: SplitDef[] = [
  {
    id: 'api-list',
    name: 'API: lista',
    kind: 'api',
    conditions: ['GET /api/todos → 200', 'odpowiedź to tablica JSON'],
    run: async (ctx) => {
      await list(ctx);
    },
  },
  {
    id: 'api-create',
    name: 'API: dodawanie',
    kind: 'api',
    conditions: [
      'POST /api/todos {title} → 200 lub 201',
      'odpowiedź ma id, ten sam title i done = false',
      'GET /api/todos/{id} → 200, to samo zadanie',
      'zadanie jest na liście GET /api/todos',
    ],
    run: async (ctx) => {
      const t = await create(ctx);
      const r = await get(ctx, t.id);
      okStatus(r.status, [200], `GET /api/todos/${t.id}`, r.text);
      if (r.json?.title !== t.title) fail(`GET /api/todos/${t.id}: inne zadanie niż utworzone`);
      if (!(await find(ctx, t.title))) fail('Nowe zadanie nie pojawia się w GET /api/todos');
    },
  },
  {
    id: 'api-sqlite',
    name: 'API: SQLite',
    kind: 'api',
    conditions: [
      'tworzy zadanie przez POST',
      'jego title jest w tabeli bazy SQLite w katalogu backendu',
      'po DELETE nie ma go już w bazie',
    ],
    run: async (ctx) => {
      const t = await create(ctx);
      await requireInSqlite(ctx, t.title, 'Nowe zadanie');
      await ctx.http('DELETE', `${ctx.api}/api/todos/${t.id}`);
      await requireNotInSqlite(ctx, t.title, 'Usunięte zadanie');
    },
  },
  {
    id: 'api-update',
    name: 'API: edycja',
    kind: 'api',
    conditions: [
      'tworzy zadanie przez POST',
      'PUT /api/todos/{id} {title, done: true} → 200 lub 204',
      'GET zwraca nowy title i done = true',
      'PUT z done: false cofa odhaczenie',
    ],
    run: async (ctx) => {
      const t = await create(ctx);
      const title = ctx.uid('Zmienione ');
      const u = await update(ctx, t, { title, done: true });
      let g = await get(ctx, t.id);
      if (g.json?.title !== title) fail('Po PUT GET nie zwraca zmienionego title');
      if (g.json?.done !== true) fail('Po PUT z done: true GET nie zwraca done = true');
      await update(ctx, u, { done: false });
      g = await get(ctx, t.id);
      if (g.json?.done !== false) fail('PUT z done: false nie cofa odhaczenia');
    },
  },
  {
    id: 'api-delete',
    name: 'API: usuwanie',
    kind: 'api',
    conditions: [
      'DELETE /api/todos/{id} → 200 lub 204, potem GET → 404',
      'DELETE /api/todos/completed → 200 lub 204: usuwa wszystkie zrobione, zostawia resztę',
    ],
    run: async (ctx) => {
      const t = await create(ctx);
      const r = await ctx.http('DELETE', `${ctx.api}/api/todos/${t.id}`);
      okStatus(r.status, [200, 204], `DELETE /api/todos/${t.id}`, r.text);
      okStatus((await get(ctx, t.id)).status, [404], 'GET usuniętego zadania');

      const done = await update(ctx, await create(ctx), { done: true });
      const open = await create(ctx);
      const c = await ctx.http('DELETE', `${ctx.api}/api/todos/completed`);
      okStatus(c.status, [200, 204], 'DELETE /api/todos/completed', c.text);
      const all = await list(ctx);
      if (all.some((x) => x.done)) fail('Po DELETE /api/todos/completed na liście nadal są zrobione zadania');
      if (all.some((x) => x.title === done.title)) fail('DELETE /api/todos/completed nie usunął zrobionego zadania');
      if (!all.some((x) => x.title === open.title)) fail('DELETE /api/todos/completed usunął też niezrobione zadanie');
    },
  },
  {
    id: 'api-validation',
    name: 'API: walidacja',
    kind: 'api',
    conditions: [
      'POST bez title albo z pustym/białym title → 400',
      'PUT z pustym title → 400',
      'PUT i DELETE nieistniejącego id → 404',
    ],
    run: async (ctx) => {
      for (const body of [{}, { title: '' }, { title: '   ' }]) {
        const r = await ctx.http('POST', `${ctx.api}/api/todos`, body);
        if (r.status < 300 && r.json?.id !== undefined) ctx.cleanup(() => ctx.http('DELETE', `${ctx.api}/api/todos/${r.json.id}`));
        okStatus(r.status, [400], `POST ${JSON.stringify(body)}`);
      }
      const t = await create(ctx);
      okStatus((await ctx.http('PUT', `${ctx.api}/api/todos/${t.id}`, { title: '', done: false })).status, [400], 'PUT z pustym title');
      okStatus((await ctx.http('PUT', `${ctx.api}/api/todos/987654`, { title: 'x', done: false })).status, [404], 'PUT /api/todos/987654');
      okStatus((await ctx.http('DELETE', `${ctx.api}/api/todos/987654`)).status, [404], 'DELETE /api/todos/987654');
    },
  },
  {
    id: 'ui-list',
    name: 'UI: lista',
    kind: 'ui',
    conditions: [
      'tworzy przez API dwa zadania, jedno odhaczone, i otwiera :4200',
      'oba są w [data-testid=todo-row]',
      'todo-done w wierszu to checkbox: zaznaczony tylko przy zrobionym',
    ],
    run: async (ctx) => {
      const open = await create(ctx);
      const done = await update(ctx, await create(ctx), { done: true });
      await openApp(ctx);
      await visibleRow(ctx, open.title);
      await visibleRow(ctx, done.title);
      if (await isChecked(ctx, open.title)) fail('Niezrobione zadanie ma zaznaczony todo-done');
      if (!(await isChecked(ctx, done.title))) fail('Zrobione zadanie nie ma zaznaczonego todo-done');
    },
  },
  {
    id: 'ui-create',
    name: 'UI: dodawanie',
    kind: 'ui',
    conditions: [
      'wpisuje tytuł w new-title i klika add',
      'bez przeładowania pojawia się todo-row z tym tytułem',
      'pole new-title jest potem puste',
      'zadanie jest w API z done = false',
    ],
    run: async (ctx) => {
      await openApp(ctx);
      const title = ctx.uid('Z UI ');
      ctx.cleanup(async () => {
        const t = await find(ctx, title);
        if (t) await ctx.http('DELETE', `${ctx.api}/api/todos/${t.id}`);
      });
      const input = ctx.page.getByTestId('new-title');
      await input.fill(title).catch(() => fail('Brak pola [data-testid=new-title]'));
      await ctx.page.getByTestId('add').click().catch(() => fail('Brak przycisku [data-testid=add]'));
      await visibleRow(ctx, title);
      await waitFor(async () => (await input.inputValue()) === '').catch(() => fail('Po dodaniu pole new-title nie jest wyczyszczone'));
      const t = await find(ctx, title);
      if (!t) fail('Zadanie dodane w UI nie istnieje w API');
      if (t.done !== false) fail('Zadanie dodane w UI ma w API done ≠ false');
    },
  },
  {
    id: 'ui-toggle',
    name: 'UI: odhaczanie',
    kind: 'ui',
    conditions: [
      'tworzy zadanie przez API i otwiera :4200',
      'klik w todo-done w jego wierszu → w API done = true',
      'drugi klik → w API done = false',
    ],
    run: async (ctx) => {
      const t = await create(ctx);
      await openApp(ctx);
      const r = await visibleRow(ctx, t.title);
      const box = r.getByTestId('todo-done');
      await box.click().catch(() => fail('Brak pola [data-testid=todo-done] w wierszu'));
      await waitFor(async () => (await get(ctx, t.id)).json?.done === true).catch(() => fail('Po kliknięciu todo-done zadanie w API nie ma done = true'));
      await box.click();
      await waitFor(async () => (await get(ctx, t.id)).json?.done === false).catch(() => fail('Po drugim kliknięciu todo-done zadanie w API nadal ma done = true'));
    },
  },
  {
    id: 'ui-delete',
    name: 'UI: usuwanie',
    kind: 'ui',
    conditions: ['klika todo-delete w wierszu zadania', 'wiersz znika z listy', 'zadania nie ma w API'],
    run: async (ctx) => {
      const t = await create(ctx);
      await openApp(ctx);
      const r = await visibleRow(ctx, t.title);
      await r.getByTestId('todo-delete').click().catch(() => fail('Brak przycisku [data-testid=todo-delete] w wierszu'));
      await row(ctx, t.title).first().waitFor({ state: 'detached' }).catch(() => fail('Wiersz nie znika po usunięciu'));
      if (await find(ctx, t.title)) fail('Zadanie usunięte w UI nadal jest w API');
    },
  },
  {
    id: 'ui-remaining',
    name: 'UI: licznik i czyszczenie',
    kind: 'ui',
    conditions: [
      '[data-testid=remaining] pokazuje liczbę niezrobionych zadań z API',
      'odhaczenie zadania zmniejsza licznik bez przeładowania',
      'clear-done usuwa zrobione z listy i z API, niezrobione zostają',
    ],
    run: async (ctx) => {
      const a = await create(ctx);
      const b = await create(ctx);
      await openApp(ctx);
      await visibleRow(ctx, b.title);
      const expected = async () => (await list(ctx)).filter((x) => !x.done).length;
      let n = await expected();
      await waitFor(async () => showsCount(await remainingShown(ctx), n))
        .catch(async () => fail(`Licznik remaining pokazuje „${await remainingShown(ctx)}”, a niezrobionych w API jest ${n}`));
      await row(ctx, a.title).first().getByTestId('todo-done').click().catch(() => fail('Brak pola [data-testid=todo-done] w wierszu'));
      await waitFor(async () => (await get(ctx, a.id)).json?.done === true).catch(() => fail('Odhaczenie nie zapisało się w API'));
      n = await expected();
      await waitFor(async () => showsCount(await remainingShown(ctx), n))
        .catch(async () => fail(`Po odhaczeniu licznik pokazuje „${await remainingShown(ctx)}”, a powinien ${n}`));
      await ctx.page.getByTestId('clear-done').click().catch(() => fail('Brak przycisku [data-testid=clear-done]'));
      await row(ctx, a.title).first().waitFor({ state: 'detached' }).catch(() => fail('Po clear-done zrobione zadanie nadal jest na liście'));
      await visibleRow(ctx, b.title);
      const all = await list(ctx);
      if (all.some((x) => x.title === a.title)) fail('Po clear-done zrobione zadanie nadal jest w API');
      if (!all.some((x) => x.title === b.title)) fail('clear-done usunął też niezrobione zadanie');
    },
  },
];
