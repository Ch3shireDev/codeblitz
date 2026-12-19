// Spec mutants for the test stage: the reference invoices API, and versions of it with one realistic bug each.
// The participant's tests run against every version (API_URL points here); a good suite passes on the reference
// and fails on as many mutants as possible. Stack-independent: what is mutated is the behaviour, not the code.
import type { MutantApi, MutantDef } from '../../conductor/src/tasks.ts';

export const mutants: MutantDef[] = [
  { id: 'item-total-ignores-quantity', description: 'wartość pozycji = cena jednostkowa (bez mnożenia przez ilość)' },
  { id: 'invoice-total-skips-last', description: 'suma faktury pomija ostatnią pozycję' },
  { id: 'invoice-total-rounded', description: 'suma faktury zaokrąglona do pełnych złotych' },
  { id: 'list-total-zero', description: 'lista GET /api/invoices zwraca total = 0 (sumę liczy tylko szczegół)' },
  { id: 'detail-without-items', description: 'GET /api/invoices/{id} zwraca pustą tablicę items' },
  { id: 'get-missing-200', description: 'GET nieistniejącej faktury zwraca 200 zamiast 404' },
  { id: 'number-not-required', description: 'faktura z pustym number przechodzi walidację' },
  { id: 'customer-not-required', description: 'faktura z pustym customer przechodzi walidację' },
  { id: 'duplicate-number-allowed', description: 'drugi raz ten sam number nie daje 409' },
  { id: 'date-shifted', description: 'issueDate zapisywane o dzień wcześniej' },
  { id: 'put-ignores-customer', description: 'PUT faktury nie zmienia customer' },
  { id: 'put-missing-200', description: 'PUT nieistniejącej faktury zwraca 200 zamiast 404' },
  { id: 'delete-invoice-noop', description: 'DELETE faktury zwraca sukces, ale faktura zostaje' },
  { id: 'quantity-zero-allowed', description: 'pozycja z quantity = 0 przechodzi walidację' },
  { id: 'negative-price-allowed', description: 'pozycja z ujemnym unitPrice przechodzi walidację' },
  { id: 'item-to-missing-invoice', description: 'POST pozycji do nieistniejącej faktury zwraca 201 zamiast 404' },
  { id: 'put-item-ignores-quantity', description: 'PUT pozycji nie zmienia quantity' },
  { id: 'item-cross-invoice', description: 'PUT i DELETE pozycji działają przez cudzą fakturę' },
  { id: 'delete-item-noop', description: 'DELETE pozycji zwraca sukces, ale pozycja zostaje' },
];

type Item = { id: number; invoiceId: number; description: string; quantity: number; unitPrice: number };
type Invoice = { id: number; number: string; customer: string; issueDate: string };

/** A fresh in-memory API; `mutant` null = the reference (the spec, done right). */
export function createApi(mutant: string | null): MutantApi {
  const m = (id: string) => mutant === id;
  const invoices = new Map<number, Invoice>();
  const items = new Map<number, Item>();
  let nextInvoice = 0;
  let nextItem = 0;

  const blank = (v: unknown) => typeof v !== 'string' || v.trim() === '';
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const itemTotal = (i: Item) => round2(m('item-total-ignores-quantity') ? i.unitPrice : i.quantity * i.unitPrice);
  const itemJson = (i: Item) => ({ id: i.id, description: i.description, quantity: i.quantity, unitPrice: i.unitPrice, total: itemTotal(i) });
  const itemsOf = (invoiceId: number) => [...items.values()].filter((i) => i.invoiceId === invoiceId);
  const totalOf = (invoiceId: number) => {
    let list = itemsOf(invoiceId);
    if (m('invoice-total-skips-last')) list = list.slice(0, -1);
    const sum = round2(list.reduce((a, i) => a + itemTotal(i), 0));
    return m('invoice-total-rounded') ? Math.round(sum) : sum;
  };
  const invoiceJson = (inv: Invoice, detail: boolean) => ({
    ...inv,
    total: !detail && m('list-total-zero') ? 0 : totalOf(inv.id),
    ...(detail ? { items: m('detail-without-items') ? [] : itemsOf(inv.id).map(itemJson) } : {}),
  });
  const date = (v: unknown) => {
    const s = String(v ?? '').slice(0, 10);
    if (!m('date-shifted') || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const d = new Date(`${s}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  };
  const invalidInvoice = (b: Record<string, unknown>) =>
    (blank(b.number) && !m('number-not-required')) || (blank(b.customer) && !m('customer-not-required'));
  const invalidItem = (b: Record<string, unknown>) =>
    blank(b.description) || typeof b.quantity !== 'number' || !Number.isInteger(b.quantity) || typeof b.unitPrice !== 'number' ||
    (b.quantity <= 0 && !(m('quantity-zero-allowed') && b.quantity === 0)) || (b.unitPrice < 0 && !m('negative-price-allowed'));

  return (method, path, body) => {
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const seg = path.replace(/\/+$/, '').split('/').filter(Boolean); // api, invoices, {id}, items, {itemId}
    if (seg[0] !== 'api') return { status: 404 };
    if (seg[1] === 'health') return { status: 200, json: { status: 'ok' } };
    if (seg[1] !== 'invoices') return { status: 404 };
    const id = seg[2] !== undefined ? Number(seg[2]) : null;
    const inv = id !== null ? invoices.get(id) : undefined;

    if (seg.length === 2) {
      if (method === 'GET') return { status: 200, json: [...invoices.values()].map((i) => invoiceJson(i, false)) };
      if (method === 'POST') {
        if (invalidInvoice(b)) return { status: 400 };
        if (!m('duplicate-number-allowed') && [...invoices.values()].some((i) => i.number === b.number)) return { status: 409 };
        const created: Invoice = { id: ++nextInvoice, number: String(b.number ?? ''), customer: String(b.customer ?? ''), issueDate: date(b.issueDate) };
        invoices.set(created.id, created);
        return { status: 201, json: invoiceJson(created, true) };
      }
      return { status: 405 };
    }
    if (seg.length === 3) {
      if (method === 'GET') return inv ? { status: 200, json: invoiceJson(inv, true) } : m('get-missing-200') ? { status: 200, json: {} } : { status: 404 };
      if (method === 'PUT') {
        if (!inv) return m('put-missing-200') ? { status: 200, json: {} } : { status: 404 };
        if (invalidInvoice(b)) return { status: 400 };
        if (!m('duplicate-number-allowed') && [...invoices.values()].some((i) => i.number === b.number && i.id !== inv.id)) return { status: 409 };
        inv.number = String(b.number);
        if (!m('put-ignores-customer')) inv.customer = String(b.customer);
        inv.issueDate = date(b.issueDate);
        return { status: 200, json: invoiceJson(inv, true) };
      }
      if (method === 'DELETE') {
        if (!inv) return { status: 404 };
        if (!m('delete-invoice-noop')) {
          invoices.delete(inv.id);
          for (const i of itemsOf(inv.id)) items.delete(i.id);
        }
        return { status: 204 };
      }
      return { status: 405 };
    }
    if (seg[3] !== 'items') return { status: 404 };
    if (seg.length === 4) {
      if (method !== 'POST') return { status: 405 };
      if (!inv && !m('item-to-missing-invoice')) return { status: 404 };
      if (invalidItem(b)) return { status: 400 };
      const it: Item = { id: ++nextItem, invoiceId: id!, description: String(b.description), quantity: Number(b.quantity), unitPrice: Number(b.unitPrice) };
      items.set(it.id, it);
      return { status: 201, json: itemJson(it) };
    }
    const it = items.get(Number(seg[4]));
    const mine = it && (it.invoiceId === id || m('item-cross-invoice'));
    if (method === 'PUT') {
      if (!it || !mine) return { status: 404 };
      if (invalidItem(b)) return { status: 400 };
      it.description = String(b.description);
      if (!m('put-item-ignores-quantity')) it.quantity = Number(b.quantity);
      it.unitPrice = Number(b.unitPrice);
      return { status: 200, json: itemJson(it) };
    }
    if (method === 'DELETE') {
      if (!it || !mine) return { status: 404 };
      if (!m('delete-item-noop')) items.delete(it.id);
      return { status: 204 };
    }
    return { status: 405 };
  };
}
