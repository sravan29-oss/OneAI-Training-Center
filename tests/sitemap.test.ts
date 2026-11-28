import assert from 'node:assert/strict';
import test from 'node:test';
import sitemap from '../api/sitemap.js';

function responseRecorder() {
  return {
    statusCode: 0,
    body: '',
    headers: new Map<string, string>(),
    setHeader(name: string, value: string) { this.headers.set(name, value); },
    status(code: number) { this.statusCode = code; return this; },
    end(body = '') { this.body = body; },
  };
}

test('sitemap lists only the homepage, catalog and unique published public course URLs', async t => {
  const published = { slug: 'public-course', published: true, publicVisible: true, status: 'PUBLISHED' };
  t.mock.method(globalThis, 'fetch', async () => Response.json([
    published, published, { ...published, slug: 'private-course', publicVisible: false },
    { ...published, slug: 'draft-course', published: false, status: 'DRAFT' },
    { ...published, slug: 'archived-course', status: 'ARCHIVED' },
    { ...published, slug: 'invalid&slug' },
  ]));
  const response = responseRecorder();
  await sitemap({ method: 'GET' }, response);
  assert.equal(response.statusCode, 200);
  assert.match(response.headers.get('Content-Type') ?? '', /application\/xml/);
  assert.deepEqual([...response.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]), [
    'https://one-ai-training-center.vercel.app/',
    'https://one-ai-training-center.vercel.app/curriculum',
    'https://one-ai-training-center.vercel.app/courses/public-course',
  ]);
});

test('sitemap signals a temporary outage when the public catalog is unavailable', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const response = responseRecorder();
  await sitemap({ method: 'GET' }, response);
  assert.equal(response.statusCode, 503);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Retry-After'), '60');
});
