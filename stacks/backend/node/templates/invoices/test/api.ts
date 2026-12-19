/**
 * The API under test, over HTTP. The judge sets API_URL: first to your API (run with coverage),
 * then to its reference API and to broken versions of it. Without API_URL: your dev server.
 */
export const API = (process.env.API_URL ?? 'http://localhost:5000').replace(/\/+$/, '');

export async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const isJson = res.headers.get('content-type')?.includes('json');
  return { status: res.status, json: isJson && text ? JSON.parse(text) : undefined };
}
